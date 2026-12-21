/**
 * Windows integration: files handed to the app at launch, the optional
 * Explorer right-click entry, and the watch folder.
 */
import { app, dialog, ipcMain } from "electron";
import settings from "electron-settings";
import { execFile } from "child_process";
import fs from "fs";
import path from "path";
import { ELECTRON_COMMANDS } from "../../common/electron-commands";
import { getMainWindow } from "../main-window";
import logit from "../utils/logit";

const IMAGE = /\.(png|jpe?g|jfif|webp|avif|heic|heif|hif|bmp|tiff?)$/i;
const EXTENSIONS = [".png", ".jpg", ".jpeg", ".jfif", ".webp", ".avif", ".heic", ".heif", ".hif", ".bmp", ".tif", ".tiff"];
const KEY = (ext: string) =>
  `HKCU\\Software\\Classes\\SystemFileAssociations\\${ext}\\shell\\UltraScale`;

export const imageArgs = (argv: string[]) =>
  argv.slice(1).filter((arg) => {
    try {
      return IMAGE.test(arg) && fs.statSync(arg).isFile();
    } catch {
      return false;
    }
  });

const reg = (args: string[]) =>
  new Promise<{ ok: boolean; out: string }>((resolve) =>
    execFile("reg.exe", args, { windowsHide: true }, (error, stdout) =>
      resolve({ ok: !error, out: String(stdout) }),
    ),
  );

async function contextMenuState() {
  if (process.platform !== "win32") return { supported: false, enabled: false, stale: false };
  const result = await reg(["query", `${KEY(".png")}\\command`, "/ve"]);
  const enabled = result.ok;
  // A portable folder can be moved; then the entry points at the old place.
  const stale = enabled && !result.out.toLowerCase().includes(process.execPath.toLowerCase());
  return { supported: true, enabled, stale };
}

async function setContextMenu(enabled: boolean) {
  if (process.platform !== "win32") return contextMenuState();
  for (const ext of EXTENSIONS) {
    if (enabled) {
      await reg(["add", KEY(ext), "/ve", "/d", "Upscale with UltraScale", "/f"]);
      await reg(["add", KEY(ext), "/v", "Icon", "/d", process.execPath, "/f"]);
      await reg([
        "add",
        `${KEY(ext)}\\command`,
        "/ve",
        "/d",
        `"${process.execPath}" "%1"`,
        "/f",
      ]);
    } else {
      await reg(["delete", KEY(ext), "/f"]);
    }
  }
  logit(`🖱 Right-click entry ${enabled ? "added" : "removed"}`);
  return contextMenuState();
}

// WATCH FOLDER
let watcher: fs.FSWatcher | null = null;
const seen = new Map<string, NodeJS.Timeout>();

const watchState = async () => ({
  folder: ((await settings.get("watch-folder")) as string) || "",
  enabled: (await settings.get("watch-enabled")) === true,
});

function announceWhenStable(file: string) {
  // Wait until the file stops growing, so half-copied images are not picked up.
  let lastSize = -1;
  const check = () => {
    let size = -1;
    try {
      size = fs.statSync(file).size;
    } catch {
      seen.delete(file);
      return;
    }
    if (size > 0 && size === lastSize) {
      seen.delete(file);
      getMainWindow()?.webContents.send(ELECTRON_COMMANDS.WATCH_FILE, file);
      logit("👀 Watch folder: ", file);
      return;
    }
    lastSize = size;
    seen.set(file, setTimeout(check, 1000));
  };
  seen.set(file, setTimeout(check, 1000));
}

async function applyWatch() {
  watcher?.close();
  watcher = null;
  seen.forEach((timer) => clearTimeout(timer));
  seen.clear();
  const { folder, enabled } = await watchState();
  if (!enabled || !folder || !fs.existsSync(folder)) return;
  try {
    watcher = fs.watch(folder, (_event, name) => {
      if (!name || !IMAGE.test(name) || name.includes("_ultrascale_")) return;
      const file = path.join(folder, name.toString());
      if (seen.has(file)) return;
      announceWhenStable(file);
    });
  } catch (error) {
    logit("👀 Could not watch the folder: ", String(error));
  }
}

export function registerIntegration() {
  ipcMain.handle(ELECTRON_COMMANDS.LAUNCH_PATHS, () => imageArgs(process.argv));
  ipcMain.handle(ELECTRON_COMMANDS.CONTEXT_MENU_GET, () => contextMenuState());
  ipcMain.handle(ELECTRON_COMMANDS.CONTEXT_MENU_SET, (_e, enabled: boolean) =>
    setContextMenu(!!enabled),
  );

  ipcMain.handle(ELECTRON_COMMANDS.WATCH_GET, () => watchState());
  ipcMain.handle(ELECTRON_COMMANDS.WATCH_PICK, async () => {
    const win = getMainWindow();
    if (!win) return watchState();
    const result = await dialog.showOpenDialog(win, {
      title: "Choose a folder to watch",
      properties: ["openDirectory"],
    });
    if (!result.canceled) await settings.set("watch-folder", result.filePaths[0]);
    await applyWatch();
    return watchState();
  });
  ipcMain.handle(ELECTRON_COMMANDS.WATCH_SET, async (_e, enabled: boolean) => {
    await settings.set("watch-enabled", !!enabled);
    await applyWatch();
    return watchState();
  });
  app.whenReady().then(() => setTimeout(applyWatch, 3000));
  app.on("before-quit", () => {
    watcher?.close();
    watcher = null;
    seen.forEach((timer) => clearTimeout(timer));
    seen.clear();
  });
}
