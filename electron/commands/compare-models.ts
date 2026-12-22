/**
 * Runs one small crop of an image through several models so they can be
 * judged side by side before committing to a full upscale.
 */
import { loadSharp } from "../utils/sharp";
import { app, ipcMain } from "electron";
import fs from "fs";
import path from "path";
import { ELECTRON_COMMANDS } from "../../common/electron-commands";
import { send } from "../main-window";
import { engineArguments } from "../utils/get-arguments";
import { execPath } from "../utils/get-resource-paths";
import { runProgram, stopJobs } from "../utils/jobs";
import logit from "../utils/logit";
import { readable } from "../utils/readable";
import { ENGINE_FAILED, modelFolder } from "./upscale";

type Payload = {
  imagePath: string;
  /** the square to test, in pixels of the photo as shown */
  left: number;
  top: number;
  size: number;
  models: string[];
  gpuId: string | null;
  tileSize: number | null;
  ttaMode: boolean;
};

let latest = 0; // only the newest comparison may go on

async function runModel(input: string, model: string, output: string, payload: Payload) {
  try {
    const run = await runProgram(
      execPath,
      engineArguments({
        input,
        output,
        modelsPath: modelFolder(model),
        model,
        scale: "4",
        format: "png",
        gpuId: payload.gpuId,
        tileSize: payload.tileSize,
        ttaMode: payload.ttaMode,
      }),
      { group: "compare", failOn: ENGINE_FAILED },
    );
    if (run.failed) logit("Compare models: ", run.text);
    return run.code === 0 && !run.failed && !run.stopped && fs.existsSync(output);
  } catch (error: any) {
    logit("Compare models: ", error?.message ?? error);
    return false;
  }
}

export function registerCompareModels() {
  ipcMain.handle(ELECTRON_COMMANDS.COMPARE_MODELS, async (_e, payload: Payload) => {
    const id = ++latest;
    const dir = path.join(app.getPath("userData"), "compare");
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    const crop = path.join(dir, `crop-${id}-${Date.now()}.png`);
    await loadSharp()(await readable(payload.imagePath), { limitInputPixels: false })
      .extract({ left: Math.round(payload.left), top: Math.round(payload.top), width: payload.size, height: payload.size })
      .png()
      .toFile(crop);
    const runId = Date.now();
    const models = payload.models.slice(0, 4);
    const results: { model: string; path: string | null }[] = [];
    for (let i = 0; i < models.length && id === latest; i++) {
      send(ELECTRON_COMMANDS.COMPARE_PROGRESS, { index: i, total: models.length, model: models[i] });
      const outFile = path.join(dir, `result-${runId}-${i}.png`);
      const ok = await runModel(crop, models[i], outFile, payload);
      results.push({ model: models[i], path: ok ? outFile : null });
    }
    return { cancelled: id !== latest, crop, results };
  });

  ipcMain.on(ELECTRON_COMMANDS.COMPARE_CANCEL, () => {
    latest++;
    stopJobs("compare");
  });
}
