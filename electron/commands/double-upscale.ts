import { app } from "electron";
import fs from "fs";
import path, { parse } from "path";
import { getMainWindow } from "../main-window";
import {
  removeChildProcess,
  savedCustomModelsPath,
  setChildProcesses,
  setStopped,
  stopped,
} from "../utils/config-variables";
import slash from "../utils/slash";
import { spawnEngine } from "../utils/spawn-engine";
import {
  getDoubleUpscaleArguments,
  getDoubleUpscaleSecondPassArguments,
} from "../utils/get-arguments";
import { modelsPath } from "../utils/get-resource-paths";
import logit from "../utils/logit";
import { ELECTRON_COMMANDS } from "../../common/electron-commands";
import { DoubleUpscalePayload } from "../../common/types/types";
import { ImageFormat } from "../types/types";
import showNotification from "../utils/show-notification";
import getFilenameFromPath from "../../common/get-file-name";
import normalizePath from "../../common/normalize-path";
import getDirectoryFromPath from "../../common/get-directory-from-path";
import { MODELS } from "../../common/models-list";
import { copyMetadata } from "../utils/copy-metadata";

const doubleUpscale = async (_event: any, payload: DoubleUpscalePayload) => {
  const mainWindow = getMainWindow();
  if (!mainWindow) return;

  const tileSize = payload.tileSize;
  const compression = payload.compression;
  const ttaMode = payload.ttaMode;
  const scale = payload.scale;
  const useCustomWidth = payload.useCustomWidth;
  const customWidth = useCustomWidth ? payload.customWidth : "";
  const model = payload.model;
  const gpuId = payload.gpuId as string;
  const saveImageAs = payload.saveImageAs as ImageFormat;
  const imagePath = normalizePath(payload.imagePath);
  const inputDir = getDirectoryFromPath(imagePath);
  const outputDir = normalizePath(payload.outputPath);
  const fullfileName = getFilenameFromPath(imagePath);
  const fileName = parse(fullfileName).name;

  const isDefaultModel = model in MODELS;

  const outFile =
    outputDir +
    slash +
    fileName +
    "_ultrascale_" +
    (useCustomWidth ? `${customWidth}px_` : `${scale}x_`) +
    "twice_" + // or a normal run would later reuse this larger result
    model +
    (payload.tag ?? "") +
    "." +
    saveImageAs;

  // Use a lossless temp PNG for pass 1 so lossy formats aren't compressed twice
  // and pass 2 never overwrites its own input file.
  const tempDir = path.join(app.getPath("userData"), "temp");
  fs.mkdirSync(tempDir, { recursive: true });
  const midFile = path.join(tempDir, `double-${Date.now()}.png`);
  const cleanupMid = () => {
    try {
      fs.rmSync(midFile, { force: true });
    } catch {}
  };

  let upscale2: ReturnType<typeof spawnEngine> | null = null;
  let failed = false;
  let failed2 = false;
  let pctBuf = "";
  let taskbar = 0;

  const updateTaskbar = (text: string, offset: number) => {
    pctBuf = (pctBuf + text).slice(-200);
    const matches = Array.from(pctBuf.matchAll(/(\d{1,3}(?:[.,]\d+)?)\s*%/g));
    if (matches.length === 0) return;
    const last = matches[matches.length - 1];
    pctBuf = pctBuf.slice((last.index ?? 0) + last[0].length);
    const value = Math.min(100, parseFloat(last[1].replace(",", ".")));
    if (isFinite(value)) {
      taskbar = Math.max(taskbar, offset + value / 200);
      mainWindow.setProgressBar(Math.min(taskbar, 1));
    }
  };

  // PASS 1
  const upscale = spawnEngine(
    getDoubleUpscaleArguments({
      inputDir,
      fullfileName,
      outFile: midFile,
      modelsPath: isDefaultModel
        ? modelsPath
        : (savedCustomModelsPath ?? modelsPath),
      model,
      scale,
      customWidth: "",
      gpuId,
      saveImageAs: "png",
      tileSize,
    }),
    logit,
  );

  setChildProcesses(upscale);
  setStopped(false);

  const onError2 = (data: any) => {
    if (upscale2) removeChildProcess(upscale2);
    cleanupMid();
    mainWindow.setProgressBar(-1);
    const text = data.toString();
    mainWindow.webContents.send(ELECTRON_COMMANDS.DOUBLE_UPSCALE_PROGRESS, text);
    failed2 = true;
    mainWindow.webContents.send(
      ELECTRON_COMMANDS.UPSCALE_ERROR,
      "Error upscaling image. Error: " + text,
    );
    showNotification("UltraScale", "Failed to upscale image!");
    try {
      upscale2?.kill();
    } catch {}
  };

  const onData2 = (raw: Buffer | string) => {
    const text = raw.toString();
    logit(text);
    updateTaskbar(text, 0.5);
    mainWindow.webContents.send(ELECTRON_COMMANDS.DOUBLE_UPSCALE_PROGRESS, text);
    if (/\b(error|failed)\b/i.test(text) && !/^\s*[\d.,]+\s*%\s*$/m.test(text)) {
      failed2 = true;
      onError2(text);
    } else if (text.includes("Resizing")) {
      mainWindow.webContents.send(ELECTRON_COMMANDS.SCALING_AND_CONVERTING);
    }
  };

  const onClose2 = async (code: number | null) => {
    if (upscale2) removeChildProcess(upscale2);
    cleanupMid();
    mainWindow.setProgressBar(-1);
    if (failed2 || stopped) return;
    if (code !== 0 || !fs.existsSync(outFile)) {
      logit(`❌ Second pass exited with code ${code}`);
      mainWindow.webContents.send(
        ELECTRON_COMMANDS.UPSCALE_ERROR,
        code !== 0
          ? `The engine stopped on the second pass (code ${code}).`
          : "The second pass finished without creating an output file.",
      );
      return;
    }
    logit("💯 Done upscaling");
    if (payload.copyMetadata) {
      logit("🏷️ Copying metadata...");
      try {
        await copyMetadata(payload.metadataFrom ?? imagePath, outFile);
        logit("✅ Metadata copied to: ", outFile);
      } catch (error) {
        logit("❌ Error copying metadata: ", error);
        mainWindow.webContents.send(ELECTRON_COMMANDS.METADATA_ERROR, error);
      }
    }
    mainWindow.webContents.send(ELECTRON_COMMANDS.DOUBLE_UPSCALE_DONE, outFile);
    showNotification("UltraScale", "Image upscaled successfully!");
  };

  const onError = (data: any) => {
    removeChildProcess(upscale);
    cleanupMid();
    mainWindow.setProgressBar(-1);
    const text = data.toString();
    mainWindow.webContents.send(ELECTRON_COMMANDS.DOUBLE_UPSCALE_PROGRESS, text);
    failed = true;
    mainWindow.webContents.send(
      ELECTRON_COMMANDS.UPSCALE_ERROR,
      "Error upscaling image. Error: " + text,
    );
    showNotification("UltraScale", "Failed to upscale image!");
    try {
      upscale.kill();
    } catch {}
  };

  const onData = (raw: Buffer | string) => {
    const text = raw.toString();
    logit(text);
    updateTaskbar(text, 0);
    mainWindow.webContents.send(ELECTRON_COMMANDS.DOUBLE_UPSCALE_PROGRESS, text);
    if (/\b(error|failed)\b/i.test(text) && !/^\s*[\d.,]+\s*%\s*$/m.test(text)) {
      failed = true;
      onError(text);
    } else if (text.includes("Resizing")) {
      mainWindow.webContents.send(ELECTRON_COMMANDS.SCALING_AND_CONVERTING);
    }
  };

  const onClose = (code: number | null) => {
    removeChildProcess(upscale);
    if (failed || stopped) {
      cleanupMid();
      mainWindow.setProgressBar(-1);
      return;
    }
    if (code !== 0 || !fs.existsSync(midFile)) {
      cleanupMid();
      mainWindow.setProgressBar(-1);
      logit(`❌ First pass exited with code ${code}`);
      mainWindow.webContents.send(
        ELECTRON_COMMANDS.UPSCALE_ERROR,
        code !== 0
          ? `The engine stopped on the first pass (code ${code}).`
          : "The first pass finished without creating an intermediate file.",
      );
      return;
    }
    pctBuf = "";
    const args = getDoubleUpscaleSecondPassArguments({
      outFile,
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
    });
    // Point pass 2 input at the lossless intermediate PNG.
    args[1] = midFile;
    upscale2 = spawnEngine(args, logit);
    logit("🚀 Upscaling Second Pass");
    setChildProcesses(upscale2);
    upscale2.process.stderr.on("data", onData2);
    upscale2.process.on("error", onError2);
    upscale2.process.on("close", onClose2);
  };

  upscale.process.stderr.on("data", onData);
  upscale.process.on("error", onError);
  upscale.process.on("close", onClose);
};

export default doubleUpscale;
