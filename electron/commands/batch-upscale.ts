import fs from "fs";
import { getMainWindow } from "../main-window";
import {
  removeChildProcess,
  savedCustomModelsPath,
  setChildProcesses,
  setStopped,
  stopped,
} from "../utils/config-variables";
import logit from "../utils/logit";
import { spawnEngine } from "../utils/spawn-engine";
import { getBatchArguments } from "../utils/get-arguments";
import slash from "../utils/slash";
import { modelsPath } from "../utils/get-resource-paths";
import { ELECTRON_COMMANDS } from "../../common/electron-commands";
import { BatchUpscalePayload } from "../../common/types/types";
import showNotification from "../utils/show-notification";
import { MODELS } from "../../common/models-list";
import { copyMetadata } from "../utils/copy-metadata";

const batchUpscale = async (event, payload: BatchUpscalePayload) => {
  const mainWindow = getMainWindow();
  if (!mainWindow) return;

  const tileSize = payload.tileSize;
  const compression = payload.compression;
  const ttaMode = payload.ttaMode;
  const scale = payload.scale;
  const useCustomWidth = payload.useCustomWidth;
  const customWidth = useCustomWidth ? payload.customWidth : "";
  const model = payload.model;
  const gpuId = payload.gpuId;
  const saveImageAs = payload.saveImageAs;
  // GET THE IMAGE DIRECTORY
  let inputDir = decodeURIComponent(payload.batchFolderPath);
  // GET THE OUTPUT DIRECTORY
  let outputFolderPath = decodeURIComponent(payload.outputPath);
  const outputFolderName = `upscale_${saveImageAs}_${model}_${
    useCustomWidth ? `${customWidth}px` : `${scale}x`
  }`;
  outputFolderPath += slash + outputFolderName;
  // CREATE THE OUTPUT DIRECTORY
  if (!fs.existsSync(outputFolderPath)) {
    fs.mkdirSync(outputFolderPath, { recursive: true });
  }

  const isDefaultModel = model in MODELS;

  // UPSCALE
  const upscale = spawnEngine(
    getBatchArguments({
      inputDir,
      outputDir: outputFolderPath,
      modelsPath: isDefaultModel
        ? modelsPath
        : (savedCustomModelsPath ?? modelsPath),
      model,
      gpuId,
      saveImageAs,
      scale,
      customWidth,
      compression,
      tileSize,
      ttaMode,
    }),
    logit,
  );

  setChildProcesses(upscale);

  setStopped(false);
  let failed = false;
  let encounteredError = false;

  const onData = (data: any) => {
    if (!mainWindow) return;
    const text = data.toString();
    mainWindow.webContents.send(
      ELECTRON_COMMANDS.FOLDER_UPSCALE_PROGRESS,
      text,
    );
    if (/\b(error|failed)\b/i.test(text) && !/^\s*[\d.,]+\s*%\s*$/m.test(text)) {
      logit("❌ ", text);
      encounteredError = true;
      onError(text);
    } else if (text.includes("Resizing")) {
      mainWindow.webContents.send(ELECTRON_COMMANDS.SCALING_AND_CONVERTING);
    }
  };
  const onError = (data: any) => {
    removeChildProcess(upscale);
    if (!mainWindow) return;
    mainWindow.setProgressBar(-1);
    mainWindow.webContents.send(
      ELECTRON_COMMANDS.FOLDER_UPSCALE_PROGRESS,
      data.toString(),
    );
    failed = true;
    try {
      upscale.kill();
    } catch {}
    mainWindow.webContents.send(
      ELECTRON_COMMANDS.UPSCALE_ERROR,
      `Error upscaling images! ${data}`,
    );
  };
  const onClose = async (code: number | null) => {
    removeChildProcess(upscale);
    if (!mainWindow) return;
    mainWindow.setProgressBar(-1);
    if (failed || stopped) return;
    if (code !== 0) {
      mainWindow.webContents.send(
        ELECTRON_COMMANDS.UPSCALE_ERROR,
        `Batch upscaling stopped unexpectedly (code ${code}).`,
      );
      return;
    }
    logit("💯 Done upscaling");
    if (payload.copyMetadata) {
      logit("🏷️ Copying metadata...");
      try {
        const files = fs.readdirSync(outputFolderPath);
        for (const file of files) {
          const outFile = outputFolderPath + slash + file;
          const originalFile = inputDir + slash + file;
          if (fs.existsSync(outFile) && fs.existsSync(originalFile)) {
            try {
              await copyMetadata(originalFile, outFile);
              logit("✅ Metadata copied to: ", outFile);
            } catch (error) {
              logit("❌ Error copying metadata: ", error);
              mainWindow.webContents.send(
                ELECTRON_COMMANDS.METADATA_ERROR,
                error,
              );
            }
          }
        }
      } catch (err) {
        logit("❌ Error in batch metadata copy: ", err);
      }
    }
    mainWindow.webContents.send(
      ELECTRON_COMMANDS.FOLDER_UPSCALE_DONE,
      outputFolderPath,
    );
    if (!encounteredError) {
      showNotification("UltraScale", "Images upscaled successfully!");
    } else {
      showNotification(
        "UltraScale",
        "Images were upscaled but encountered some errors!",
      );
    }
  };
  upscale.process.stderr.on("data", onData);
  upscale.process.on("error", onError);
  upscale.process.on("close", onClose);
};

export default batchUpscale;
