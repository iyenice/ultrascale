import fs from "fs";
import { modelsPath } from "../utils/get-resource-paths";
import { ELECTRON_COMMANDS } from "../../common/electron-commands";
import {
  removeChildProcess,
  savedCustomModelsPath,
  setChildProcesses,
  setStopped,
  stopped,
} from "../utils/config-variables";
import { getSingleImageArguments } from "../utils/get-arguments";
import logit from "../utils/logit";
import slash from "../utils/slash";
import { spawnEngine } from "../utils/spawn-engine";
import { parse } from "path";
import { getMainWindow } from "../main-window";
import { ImageUpscalePayload } from "../../common/types/types";
import { ImageFormat } from "../types/types";
import showNotification from "../utils/show-notification";
import getFilenameFromPath from "../../common/get-file-name";
import normalizePath from "../../common/normalize-path";
import getDirectoryFromPath from "../../common/get-directory-from-path";
import { MODELS } from "../../common/models-list";
import { getPlatform } from "../utils/get-device-specs";
import { copyMetadata } from "../utils/copy-metadata";

const imageUpscale = async (event, payload: ImageUpscalePayload) => {
  const mainWindow = getMainWindow();

  if (!mainWindow) {
    logit("No main window found");
    return;
  }

  // GET VARIABLES
  const tileSize = payload.tileSize;
  const compression = payload.compression;
  const ttaMode = payload.ttaMode;
  const scale = payload.scale;
  const useCustomWidth = payload.useCustomWidth;
  const customWidth = useCustomWidth ? payload.customWidth : "";
  const model = payload.model as string;
  const gpuId = payload.gpuId as string;
  const saveImageAs = payload.saveImageAs as ImageFormat;
  const overwrite = payload.overwrite as boolean;
  const imagePath = normalizePath(payload.imagePath);
  let inputDir = getDirectoryFromPath(imagePath);
  let outputDir = normalizePath(payload.outputPath);
  const fileNameWithExt = getFilenameFromPath(imagePath);
  const fileName = parse(fileNameWithExt).name;

  const outFile =
    outputDir +
    slash +
    fileName +
    "_ultrascale_" +
    (useCustomWidth ? `${customWidth}px_` : `${scale}x_`) +
    model +
    (payload.tag ?? "") +
    "." +
    saveImageAs;

  const isDefaultModel = model in MODELS;

  // Check if filename is too long
  if (outFile.length >= 255) {
    if (getPlatform() === "win") {
      logit("Filename too long for Windows.");
      mainWindow.webContents.send(
        ELECTRON_COMMANDS.UPSCALE_ERROR,
        "The filename exceeds the maximum path length allowed by Windows. Please shorten the filename or choose a different save location.",
      );
      return;
    } else {
      mainWindow.webContents.send(
        ELECTRON_COMMANDS.UPSCALE_WARNING,
        "The output filename exceeds 255 characters, which is over the max path length allowed by Windows, though your OS supports it. Please consider shortening the filename next time.",
      );
    }
  }

  // UPSCALE
  if (fs.existsSync(outFile) && !overwrite) {
    // If already upscaled, skip engine & tell renderer not to re-run face restoration
    logit("✅ Already upscaled at: ", outFile);
    mainWindow.webContents.send(ELECTRON_COMMANDS.UPSCALE_SKIPPED, outFile);
    mainWindow.webContents.send(ELECTRON_COMMANDS.UPSCALE_DONE, outFile);
  } else {
    logit(
      "✅ Upscale settings: ",
      JSON.stringify({
        model,
        gpuId,
        saveImageAs,
        inputDir,
        fileNameWithExt,
        outputDir,
        outFile,
        fileName,
        scale,
        compression,
        customWidth,
        useCustomWidth,
        tileSize,
      }),
    );
    const upscale = spawnEngine(
      getSingleImageArguments({
        inputDir,
        fileNameWithExt,
        outFile,
        modelsPath: isDefaultModel
          ? modelsPath
          : (savedCustomModelsPath ?? modelsPath),
        model,
        scale,
        gpuId,
        saveImageAs,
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
    let pctBuf = "";
    let taskbar = 0;

    const onData = (raw: Buffer | string) => {
      const text = raw.toString();
      logit(text);
      pctBuf = (pctBuf + text).slice(-200);
      const matches = Array.from(pctBuf.matchAll(/(\d{1,3}(?:[.,]\d+)?)\s*%/g));
      if (matches.length > 0) {
        const last = matches[matches.length - 1];
        pctBuf = pctBuf.slice((last.index ?? 0) + last[0].length);
        const value = Math.min(100, parseFloat(last[1].replace(",", ".")));
        if (isFinite(value)) {
          taskbar = Math.max(taskbar, value / 100);
          mainWindow.setProgressBar(Math.min(taskbar, 1));
        }
      }
      mainWindow.webContents.send(ELECTRON_COMMANDS.UPSCALE_PROGRESS, text);
      if (/\b(error|failed)\b/i.test(text) && !/^\s*[\d.,]+\s*%\s*$/m.test(text)) {
        failed = true;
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
        ELECTRON_COMMANDS.UPSCALE_ERROR,
        data.toString(),
      );
      failed = true;
      try {
        upscale.kill();
      } catch {}
    };
    const onClose = async (code: number | null) => {
      removeChildProcess(upscale);
      mainWindow.setProgressBar(-1);
      if (failed || stopped) return;
      if (code !== 0 || !fs.existsSync(outFile)) {
        logit(`❌ Engine exited with code ${code}`);
        mainWindow.webContents.send(
          ELECTRON_COMMANDS.UPSCALE_ERROR,
          code !== 0
            ? `The engine stopped unexpectedly (code ${code}).`
            : "The engine finished without creating an output file.",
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
          mainWindow.webContents.send(
            ELECTRON_COMMANDS.METADATA_ERROR,
            error,
          );
        }
      }
      mainWindow.webContents.send(ELECTRON_COMMANDS.UPSCALE_DONE, outFile);
      showNotification("UltraScale", "Image upscaled successfully!");
    };

    upscale.process.stderr.on("data", onData);
    upscale.process.on("error", onError);
    upscale.process.on("close", onClose);
  }
};

export default imageUpscale;
