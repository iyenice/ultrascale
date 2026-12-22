/** Upscales one picture with the built-in engine or an add-on engine. */
import { loadSharp } from "../utils/sharp";
import { app, ipcMain } from "electron";
import crypto from "crypto";
import fs from "fs";
import path from "path";
import { ELECTRON_COMMANDS } from "../../common/electron-commands";
import { MODELS } from "../../common/models-list";
import { UpscaleJob } from "../../common/types/types";
import { getMainWindow, send } from "../main-window";
import { savedCustomModelsPath } from "../utils/config-variables";
import { copyMetadata } from "../utils/copy-metadata";
import { engineArguments } from "../utils/get-arguments";
import { execPath, modelsPath } from "../utils/get-resource-paths";
import { runProgram, stopJobs } from "../utils/jobs";
import logit from "../utils/logit";
import { keepAwake } from "../utils/keep-awake";
import { NOT_SAVED, PHOTO_GONE, plainError } from "../utils/plain-error";
import { isWhole } from "../utils/whole-file";
import { percentReader } from "../utils/percent";
import { ResultPlan, ResultRequest, Results } from "../utils/results";
import { runAddOn } from "./engines";

/** The built-in engine reports failures as text and still exits with code 0. */
export const ENGINE_FAILED = /\b(error|failed)\b/i;

class Stopped extends Error {}

/** Folder holding a model, or an error that says what is wrong. */
export function modelFolder(model: string): string {
  const folder = model in MODELS ? modelsPath : (savedCustomModelsPath ?? modelsPath);
  if (![".param", ".bin"].every((ext) => fs.existsSync(path.join(folder, model + ext))))
    throw new Error(`The model "${model}" is not installed. Choose another model.`);
  return folder;
}

async function runEngine(args: string[], output: string, onPercent: (value: number) => void) {
  logit("📢 Engine command: ", args.join(" "));
  const percent = percentReader();
  const run = await runProgram(execPath, args, {
    group: "upscale",
    failOn: ENGINE_FAILED,
    onText: (text) => {
      const value = percent(text);
      if (value !== null) onPercent(value);
    },
  });
  if (run.stopped) throw new Stopped();
  if (run.text) logit(run.text);
  if (run.failed) {
    const line = run.text.split("\n").find((l) => ENGINE_FAILED.test(l)) ?? run.text;
    throw new Error(
      /couldn't read the image/i.test(line)
        ? "This file is damaged or is not an image."
        : /invalid gpu device/i.test(line)
          ? "The chosen graphics card is not available. Choose another one in Settings."
          : line.slice(0, 240),
    );
  }
  if (run.code !== 0) throw new Error(`The engine stopped unexpectedly (code ${run.code}).`);
  if (!isWhole(output)) throw new Error(NOT_SAVED);
}

async function upscale(job: UpscaleJob, work: string) {
  const progress = (fraction: number) => {
    getMainWindow()?.setProgressBar(fraction);
    send(ELECTRON_COMMANDS.UPSCALE_PROGRESS, fraction);
  };
  if (job.engine) {
    if (!(await runAddOn(job, work, (value) => progress(value / 100)))) throw new Stopped();
  } else {
    const common = { ...job, modelsPath: modelFolder(job.model) };
    let input = job.imagePath;
    // A lossless picture between the passes, so lossy formats are compressed once.
    const middle = path.join(app.getPath("userData"), "temp", `twice-${crypto.randomUUID()}.png`);
    try {
      if (job.twice) {
        fs.mkdirSync(path.dirname(middle), { recursive: true });
        await runEngine(
          engineArguments({ ...common, input, output: middle, format: "png", customWidth: null, compression: "0", ttaMode: false }),
          middle,
          (value) => progress(value / 200),
        );
        input = middle;
      }
      await runEngine(engineArguments({ ...common, input, output: work }), work, (value) =>
        progress(job.twice ? 0.5 + value / 200 : value / 100),
      );
    } finally {
      fs.rmSync(middle, { force: true });
    }
  }
  if (!job.copyMetadata) return;
  try {
    await copyMetadata(job.metadataFrom, work);
  } catch (error: any) {
    logit("❌ Error copying metadata: ", error?.message ?? error);
    send(ELECTRON_COMMANDS.METADATA_ERROR, error?.message ?? String(error));
  }
  if (!isWhole(work)) throw new Error(NOT_SAVED);
}

/** The engine numbers the cards itself, and not always as Windows does. So it
 *  is asked: every run starts with a list such as "[0 NVIDIA RTX A2000]". */
export function cardsIn(text: string): { index: number; name: string }[] {
  const found = new Map<number, string>();
  for (const [, index, name] of text.matchAll(/^\[(\d+) (.+?)\]\s+queueC/gm)) found.set(Number(index), name);
  return [...found].map(([index, name]) => ({ index, name }));
}
let cards: Promise<{ index: number; name: string }[]> | null = null;
async function askForCards() {
  const folder = path.join(app.getPath("userData"), "temp");
  fs.mkdirSync(folder, { recursive: true });
  const [input, output] = ["in", "out"].map((n) => path.join(folder, `cards-${n}-${crypto.randomUUID()}.png`));
  try {
    await loadSharp()({ create: { width: 8, height: 8, channels: 3, background: "#808080" } }).png().toFile(input);
    const model = "ultrascale-lite-4x";
    const run = await runProgram(
      execPath,
      engineArguments({ input, output, modelsPath: modelFolder(model), model, scale: "4", format: "png" }),
      { group: "cards" },
    );
    return cardsIn(run.text);
  } catch (error) {
    logit("Could not list the graphics cards: ", plainError(error));
    return [];
  } finally {
    for (const file of [input, output]) fs.rmSync(file, { force: true });
  }
}


export function registerUpscale() {
  const results = new Results(path.join(app.getPath("userData"), "results.json"));
  results.cleanUp();

  ipcMain.handle(ELECTRON_COMMANDS.PLAN_RESULT, (_e, request: ResultRequest) => {
    try {
      return results.plan(request);
    } catch (error) {
      return { error: plainError(error) };
    }
  });
  ipcMain.handle(ELECTRON_COMMANDS.TEMP_FILE, (_e, ext: string) => {
    const folder = path.join(app.getPath("userData"), "temp");
    fs.mkdirSync(folder, { recursive: true });
    return path.join(folder, `picture-${crypto.randomUUID()}.${ext}`);
  });
  ipcMain.handle(ELECTRON_COMMANDS.FINISH_RESULT, async (_e, plan: ResultPlan) => {
    try {
      return { ok: true, file: await results.finish(plan) };
    } catch (error) {
      return { ok: false, error: `The result could not be saved: ${plainError(error)}` };
    }
  });
  ipcMain.handle(ELECTRON_COMMANDS.DISCARD_RESULT, (_e, work: string) => results.discard(work));

  ipcMain.handle(ELECTRON_COMMANDS.UPSCALE, async (_e, payload: { job: UpscaleJob; work: string }) => {
    try {
      await keepAwake(() => upscale(payload.job, payload.work));
      return { ok: true };
    } catch (error) {
      if (error instanceof Stopped) return { ok: false, stopped: true };
      if (!fs.existsSync(payload.job.metadataFrom)) error = new Error(PHOTO_GONE);
      logit("❌ Upscale failed: ", plainError(error));
      return { ok: false, error: plainError(error) };
    } finally {
      getMainWindow()?.setProgressBar(-1);
    }
  });
  ipcMain.handle(ELECTRON_COMMANDS.GET_ENGINE_CARDS, () => (cards ??= askForCards()));
  ipcMain.on(ELECTRON_COMMANDS.STOP, () => {
    logit("🛑 Stopping");
    stopJobs("upscale");
  });
}
