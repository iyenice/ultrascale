import "./portable";
import prepareNext from "electron-next";
import log from "electron-log";
import { app, ipcMain, Notification, protocol } from "electron";
import fs from "fs";
import { exiftool } from "exiftool-vendored";
import { ELECTRON_COMMANDS } from "../common/electron-commands";
import { getBasicGpuInfo, getDetectedGpus } from "./utils/gpus";
import logit from "./utils/logit";
import selectFolder from "./commands/select-folder";
import getModelsList from "./commands/get-models-list";
import customModelsSelect from "./commands/custom-models-select";
import { createMainWindow, getMainWindow } from "./main-window";
import { execPath, modelsPath } from "./utils/get-resource-paths";
import { registerUpscale } from "./commands/upscale";
import { registerModelLibrary } from "./commands/model-library";
import { registerCompareModels } from "./commands/compare-models";
import { registerWorkspace } from "./commands/workspace";
import { registerFaceRestore } from "./commands/face-restore";
import { registerEngines } from "./commands/engines";
import { imageArgs, openPaths, registerIntegration } from "./commands/integration";
import { registerUpdateCheck } from "./commands/update-check";
import { stopJobs } from "./utils/jobs";
import path from "path";

// INITIALIZATION
log.initialize({ preload: true });

// One window only: exit before creating a window or touching portable data if
// another instance is already running (e.g. launched via Explorer right-click).
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on("second-instance", (_event, argv) => {
    openPaths(imageArgs(argv));
    const window = getMainWindow();
    if (window?.isMinimized()) window.restore();
    window?.focus();
  });
}

app.on("before-quit", () => {
  stopJobs();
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

  log.info("🆙 UltraScale version:", app.getVersion());
  log.info("🚀 ENGINE PATH: ", execPath);
  log.info("🚀 MODELS PATH: ", modelsPath);
});

// Quit the app once all windows are closed
app.on("window-all-closed", () => {
  app.quit();
});

// Windows 11: never use the auto-hiding overlay scrollbars (they pop in and out
// as the mouse moves); the app draws its own slim scrollbars.
app.commandLine.appendSwitch("disable-features", "FluentOverlayScrollbar,OverlayScrollbar");

ipcMain.handle(ELECTRON_COMMANDS.SELECT_FOLDER, selectFolder);

ipcMain.on(ELECTRON_COMMANDS.GET_MODELS_LIST, getModelsList);

ipcMain.handle(
  ELECTRON_COMMANDS.SELECT_CUSTOM_MODEL_FOLDER,
  customModelsSelect,
);

ipcMain.on(ELECTRON_COMMANDS.NOTIFY, (_event, body: string) => {
  // the start folder can be anywhere, e.g. when opened from Explorer
  const icon = path.join(path.dirname(process.execPath), "resources", "128x128.png");
  new Notification({ title: "UltraScale", body, icon }).show();
});

if (gotLock) registerUpscale();
registerModelLibrary();
registerCompareModels();
registerWorkspace();
registerFaceRestore();
registerEngines();
registerIntegration();
registerUpdateCheck();

// The "complete" query starts a slow hardware probe that can make the screen
// flicker on Windows, so only the basic one is used, once per run.
ipcMain.handle(ELECTRON_COMMANDS.GET_GPU_INFO, async () => {
  try {
    return await getBasicGpuInfo();
  } catch (error) {
    console.error("Failed to get GPU info:", error);
    return null;
  }
});

ipcMain.handle(ELECTRON_COMMANDS.GET_GPUS, () => getDetectedGpus());

ipcMain.handle(ELECTRON_COMMANDS.GET_VERSION, () => app.getVersion());
