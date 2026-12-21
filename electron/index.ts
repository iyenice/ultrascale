import "./portable";
import prepareNext from "electron-next";
import log from "electron-log";
import { app, ipcMain, protocol } from "electron";
import fs from "fs";
import { exiftool } from "exiftool-vendored";
import { ELECTRON_COMMANDS } from "../common/electron-commands";
import { getBasicGpuInfo, getDetectedGpus } from "./utils/gpus";
import logit from "./utils/logit";
import openFolder from "./commands/open-folder";
import stop from "./commands/stop";
import selectFolder from "./commands/select-folder";
import selectFile from "./commands/select-file";
import getModelsList from "./commands/get-models-list";
import customModelsSelect from "./commands/custom-models-select";
import imageUpscale from "./commands/image-upscale";
import { createMainWindow, getMainWindow } from "./main-window";
import { execPath, modelsPath } from "./utils/get-resource-paths";
import batchUpscale from "./commands/batch-upscale";
import { registerModelLibrary } from "./commands/model-library";
import { registerCompareModels } from "./commands/compare-models";
import { registerWorkspace } from "./commands/workspace";
import { registerFaceRestore } from "./commands/face-restore";
import { registerEngines } from "./commands/engines";
import { imageArgs, registerIntegration } from "./commands/integration";
import doubleUpscale from "./commands/double-upscale";
import { FEATURE_FLAGS } from "../common/feature-flags";
import settings from "electron-settings";
import pasteImage from "./commands/paste-image";
import path from "path";

// An unexpected error must fail the image, never leave the queue waiting.
const guarded =
  <T>(run: (event: any, payload: T) => Promise<unknown>) =>
  async (event: any, payload: T) => {
    try {
      await run(event, payload);
    } catch (error: any) {
      logit("❌ Upscale could not start: ", error?.stack ?? String(error));
      getMainWindow()?.setProgressBar(-1);
      getMainWindow()?.webContents.send(
        ELECTRON_COMMANDS.UPSCALE_ERROR,
        `Could not start: ${error?.message ?? error}`,
      );
    }
  };

// INITIALIZATION
log.initialize({ preload: true });

// One window only: exit before creating a window or touching portable data if
// another instance is already running (e.g. launched via Explorer right-click).
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on("second-instance", (_event, argv) => {
    const window = getMainWindow();
    if (!window) return;
    if (window.isMinimized()) window.restore();
    window.focus();
    const paths = imageArgs(argv);
    if (paths.length) window.webContents.send(ELECTRON_COMMANDS.OPEN_PATHS, paths);
  });
}

app.on("before-quit", () => {
  exiftool.end().catch(() => {});
});

app.on("ready", async () => {
  if (!gotLock) return;
  try {
    for (const name of ["compare", "temp"]) {
      fs.rmSync(path.join(app.getPath("userData"), name), { recursive: true, force: true });
    }
  } catch {}
  await prepareNext("./renderer");

  app.whenReady().then(() => {
    protocol.registerFileProtocol("file", (request, callback) => {
      const pathname = decodeURI(request.url.replace("file:///", ""));
      callback(pathname);
    });
    protocol.registerFileProtocol("public", (request, callback) => {
      const filePath = decodeURI(request.url.replace("public:///", ""));
      const asarPath = path.join(
        app.getAppPath(),
        "renderer",
        process.env.NODE_ENV === "development" ? "public" : "out",
        filePath,
      );
      callback(asarPath);
    });
    logit("🚃 App Path: ", app.getAppPath());
  });

  createMainWindow();

  log.info(
    "🆙 UltraScale version:",
    app.getVersion(),
    FEATURE_FLAGS.APP_STORE_BUILD ? "MAC-APP-STORE" : "FOSS",
  );
  log.info("🚀 ENGINE PATH: ", execPath);
  log.info("🚀 MODELS PATH: ", modelsPath);

  let closeAccess;
  const folderBookmarks = await settings.get("folder-bookmarks");
  if (FEATURE_FLAGS.APP_STORE_BUILD && folderBookmarks) {
    logit("🚨 Folder Bookmarks: ", folderBookmarks);
    try {
      closeAccess = app.startAccessingSecurityScopedResource(
        folderBookmarks as string,
      );
    } catch (error) {
      logit("📁 Folder Bookmarks Error: ", error);
    }
  }
});

// Quit the app once all windows are closed
app.on("window-all-closed", () => {
  app.quit();
});

// Windows 11: never use the auto-hiding overlay scrollbars (they pop in and out
// as the mouse moves); the app draws its own slim scrollbars.
app.commandLine.appendSwitch("disable-features", "FluentOverlayScrollbar,OverlayScrollbar");

// ! ENABLE THIS FOR MACOS APP STORE BUILD
if (FEATURE_FLAGS.APP_STORE_BUILD) {
  logit("🚀 APP STORE BUILD ENABLED");
  app.commandLine.appendSwitch("in-process-gpu");
}

ipcMain.on(ELECTRON_COMMANDS.STOP, stop);

ipcMain.on(ELECTRON_COMMANDS.OPEN_FOLDER, openFolder);

ipcMain.handle(ELECTRON_COMMANDS.SELECT_FOLDER, selectFolder);

ipcMain.handle(ELECTRON_COMMANDS.SELECT_FILE, selectFile);

ipcMain.on(ELECTRON_COMMANDS.GET_MODELS_LIST, getModelsList);

ipcMain.handle(
  ELECTRON_COMMANDS.SELECT_CUSTOM_MODEL_FOLDER,
  customModelsSelect,
);

ipcMain.on(ELECTRON_COMMANDS.UPSCALE, guarded(imageUpscale));

ipcMain.on(ELECTRON_COMMANDS.FOLDER_UPSCALE, guarded(batchUpscale));

ipcMain.on(ELECTRON_COMMANDS.DOUBLE_UPSCALE, guarded(doubleUpscale));

ipcMain.on(ELECTRON_COMMANDS.PASTE_IMAGE, pasteImage);

registerModelLibrary();
registerCompareModels();
registerWorkspace();
registerFaceRestore();
registerEngines();
registerIntegration();

// The "complete" query starts a slow hardware probe that can make the screen
// flicker on Windows, so only the basic one is used, once per run.
ipcMain.handle("get-gpu-info", async () => {
  try {
    return await getBasicGpuInfo();
  } catch (error) {
    console.error("Failed to get GPU info:", error);
    return null;
  }
});

ipcMain.handle(ELECTRON_COMMANDS.GET_GPUS, () => getDetectedGpus());

ipcMain.handle("get-app-version", () => {
  return `${app.getVersion()} ${
    FEATURE_FLAGS.APP_STORE_BUILD ? "MAC-APP-STORE" : "FOSS"
  }`;
});

if (!FEATURE_FLAGS.APP_STORE_BUILD) {
}
