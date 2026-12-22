import { app, BrowserWindow, shell } from "electron";
import { getPlatform } from "./utils/get-device-specs";
import { join } from "path";
import electronIsDev from "electron-is-dev";
import { format } from "url";
import log from "electron-log";
import { stopJobs } from "./utils/jobs";

let mainWindow: BrowserWindow | undefined;

const createMainWindow = () => {
  console.log("📂 DIRNAME", __dirname);
  console.log("🚃 App Path: ", app.getAppPath());

  mainWindow = new BrowserWindow({
    icon: join(__dirname, "build", "icon.png"),
    width: 1300,
    height: 940,
    minHeight: 640,
    minWidth: 1000,
    show: false,
    backgroundColor: "#0B0F14",
    webPreferences: {
      sandbox: false, // the preload script reads the processor name
      preload: join(__dirname, "preload.js"),
    },
    titleBarStyle: getPlatform() === "mac" ? "hiddenInset" : "hidden",
    titleBarOverlay:
      getPlatform() === "mac"
        ? undefined
        : { color: "#0B0F14", symbolColor: "#E6EDF3", height: 52 },
  });

  const url = electronIsDev
    ? "http://localhost:8000"
    : format({
        pathname: join(__dirname, "../../renderer/out/index.html"),
        protocol: "file:",
        slashes: true,
      });

  mainWindow.loadURL(url);

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:/.test(url)) shell.openExternal(url);
    return { action: "deny" };
  });

  mainWindow.once("ready-to-show", () => {
    if (!mainWindow) return;
    mainWindow.show();
  });

  // The window only ever shows the app itself.
  mainWindow.webContents.on("will-navigate", (event, target) => {
    if (target.split("#")[0] !== url) event.preventDefault();
  });
  // A crashed window comes back by itself instead of staying empty. Engines
  // that were running for it are ended.
  let crashedAt = 0;
  mainWindow.webContents.on("render-process-gone", (_event, { reason }) => {
    log.error("The window crashed: ", reason);
    stopJobs();
    if (reason === "clean-exit" || Date.now() - crashedAt < 10_000) return;
    crashedAt = Date.now();
    mainWindow?.webContents.reload();
  });
  // Work that is still ending must not talk to a window that is gone.
  mainWindow.on("closed", () => (mainWindow = undefined));

  mainWindow.setMenuBarVisibility(false);
};

const getMainWindow = () => {
  return mainWindow;
};

/** Sends to the window, if there still is one. */
const send = (channel: string, data?: any) => {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, data);
};

export { createMainWindow, getMainWindow, send };
