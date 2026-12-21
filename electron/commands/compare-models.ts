/**
 * Runs one small crop of an image through several models so they can be
 * judged side by side before committing to a full upscale.
 */
import { app, ipcMain } from "electron";
import fs from "fs";
import path from "path";
import { ELECTRON_COMMANDS } from "../../common/electron-commands";
import { MODELS } from "../../common/models-list";
import { getMainWindow } from "../main-window";
import { savedCustomModelsPath } from "../utils/config-variables";
import { getSingleImageArguments } from "../utils/get-arguments";
import { modelsPath } from "../utils/get-resource-paths";
import logit from "../utils/logit";
import { spawnEngine } from "../utils/spawn-engine";

type Payload = {
  cropBase64: string;
  models: string[];
  gpuId: string | null;
  tileSize: number | null;
  ttaMode: boolean;
};

let current: { kill: () => boolean } | null = null;
let cancelled = false;

const runModel = (dir: string, model: string, outFile: string, payload: Payload) =>
  new Promise<boolean>((resolve) => {
    const engine = spawnEngine(
      getSingleImageArguments({
        inputDir: dir,
        fileNameWithExt: "crop.png",
        outFile,
        modelsPath:
          model in MODELS ? modelsPath : (savedCustomModelsPath ?? modelsPath),
        model,
        scale: "4",
        gpuId: payload.gpuId as string,
        saveImageAs: "png",
        customWidth: "",
        compression: "0",
        tileSize: payload.tileSize as number,
        ttaMode: payload.ttaMode,
      }),
      logit,
    );
    current = engine;
    let failed = false;
    engine.process.stderr.on("data", (data) => {
      const text = data.toString();
      if (/\b(error|failed)\b/i.test(text) && !/^\s*[\d.,]+\s*%\s*$/m.test(text)) {
        failed = true;
        logit("Compare model stderr: ", text.trim());
      }
    });
    engine.process.on("error", () => resolve(false));
    engine.process.on("close", (code) =>
      resolve(code === 0 && !failed && !cancelled && fs.existsSync(outFile)),
    );
  });

export function registerCompareModels() {
  ipcMain.handle(ELECTRON_COMMANDS.COMPARE_MODELS, async (_e, payload: Payload) => {
    const dir = path.join(app.getPath("userData"), "compare");
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, "crop.png"),
      Buffer.from(payload.cropBase64, "base64"),
    );
    cancelled = false;
    const runId = Date.now();
    const models = payload.models.slice(0, 4);
    const results: { model: string; path: string | null }[] = [];
    for (let i = 0; i < models.length; i++) {
      if (cancelled) break;
      getMainWindow()?.webContents.send(ELECTRON_COMMANDS.COMPARE_PROGRESS, {
        index: i,
        total: models.length,
        model: models[i],
      });
      const outFile = path.join(dir, `result-${runId}-${i}.png`);
      const ok = await runModel(dir, models[i], outFile, payload);
      results.push({ model: models[i], path: ok ? outFile : null });
    }
    current = null;
    return { cancelled, results };
  });

  ipcMain.on(ELECTRON_COMMANDS.COMPARE_CANCEL, () => {
    cancelled = true;
    current?.kill();
  });
}
