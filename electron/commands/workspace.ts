/** File picking and temp-file helpers for the multi-image workspace. */
import { loadSharp } from "../utils/sharp";
import { app, dialog, ipcMain, shell } from "electron";
import fs from "fs";
import path from "path";
import { ELECTRON_COMMANDS } from "../../common/electron-commands";
import { getMainWindow } from "../main-window";
import { openImage } from "../utils/bmp";
import { HEIC, readable, readHeic } from "../utils/readable";

const IMAGE = /\.(png|jpe?g|jfif|webp|avif|heic|heif|hif|bmp|tiff?)$/i;

const listFolder = (dir: string): string[] => {
  try {
    return fs
      .readdirSync(dir)
      .filter((name) => IMAGE.test(name) && !name.includes("_ultrascale_"))
      .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
      .map((name) => path.join(dir, name));
  } catch {
    return [];
  }
};

export function registerWorkspace() {
  ipcMain.handle(ELECTRON_COMMANDS.PICK_IMAGES, async () => {
    const win = getMainWindow();
    if (!win) return [];
    const result = await dialog.showOpenDialog(win, {
      title: "Choose images",
      properties: ["openFile", "multiSelections"],
      filters: [
        {
          name: "Images",
          extensions: ["png", "jpg", "jpeg", "jfif", "webp", "avif", "heic", "heif", "hif", "bmp", "tif", "tiff"],
        },
      ],
    });
    return result.canceled ? [] : result.filePaths;
  });

  ipcMain.handle(ELECTRON_COMMANDS.PICK_FOLDER_IMAGES, async () => {
    const win = getMainWindow();
    if (!win) return [];
    const result = await dialog.showOpenDialog(win, {
      title: "Choose a folder of images",
      properties: ["openDirectory"],
    });
    return result.canceled ? [] : listFolder(result.filePaths[0]);
  });

  // Dropped items may be files or folders; return the images among them.
  ipcMain.handle(ELECTRON_COMMANDS.EXPAND_PATHS, async (_e, paths: string[]) =>
    paths.flatMap((p) => {
      try {
        if (fs.statSync(p).isDirectory()) return listFolder(p);
      } catch {
        return [];
      }
      return IMAGE.test(p) ? [p] : [];
    }),
  );

  ipcMain.handle(
    ELECTRON_COMMANDS.SAVE_TEMP_IMAGE,
    async (_e, payload: { base64: string; name: string }) => {
      // Not the temp folder: results are saved beside the picture, and the
      // temp folder is emptied at every start.
      const dir = path.join(app.getPath("userData"), "pasted");
      fs.mkdirSync(dir, { recursive: true });
      const safe = payload.name.replace(/[^\w.\- ]+/g, "_").slice(-120);
      const file = path.join(dir, safe);
      fs.writeFileSync(file, Buffer.from(payload.base64, "base64"));
      return file;
    },
  );

  // Fast, lossless main-process crop via sharp (handles huge images without blocking UI).
  ipcMain.handle(
    ELECTRON_COMMANDS.CROP_IMAGE,
    async (_e, payload: { path: string; crop: { x: number; y: number; w: number; h: number }; name: string; onWhite?: boolean }) => {
      const sharp = loadSharp();
      const dir = path.join(app.getPath("userData"), "temp");
      fs.mkdirSync(dir, { recursive: true });
      const job = fs.mkdtempSync(path.join(dir, "crop-"));
      const out = path.join(job, `${path.parse(payload.name).name}_crop.png`);
      const image = openImage(sharp, await readable(payload.path, payload.onWhite)).rotate();
      const meta = await image.metadata();
      // Crop fractions refer to the image as shown, i.e. after EXIF rotation.
      const iw = meta.autoOrient?.width ?? meta.width ?? 0;
      const ih = meta.autoOrient?.height ?? meta.height ?? 0;
      if (iw < 1 || ih < 1) throw new Error("Could not read image dimensions.");
      const left = Math.min(Math.max(0, Math.round(payload.crop.x * iw)), iw - 1);
      const top = Math.min(Math.max(0, Math.round(payload.crop.y * ih)), ih - 1);
      const width = Math.min(Math.max(1, Math.round(payload.crop.w * iw)), iw - left);
      const height = Math.min(Math.max(1, Math.round(payload.crop.h * ih)), ih - top);
      await image.extract({ left, top, width, height }).keepMetadata().png({ compressionLevel: 1 }).toFile(out);
      return out;
    },
  );

  ipcMain.handle(ELECTRON_COMMANDS.PREPARE_INPUT, (_e, payload: { path: string; onWhite?: boolean }) =>
    readable(payload.path, payload.onWhite),
  );

  // Small preview for the file strip, plus the size as shown (after rotation).
  ipcMain.handle(ELECTRON_COMMANDS.THUMBNAIL, async (_e, filePath: string) => {
    try {
      if (HEIC.test(filePath)) return await readHeic(filePath);
      const image = openImage(loadSharp(), filePath);
      const meta = await image.metadata();
      const small = await image
        .rotate()
        .resize(176, 132, { fit: "cover" })
        .webp({ quality: 75 })
        .toBuffer();
      return {
        src: `data:image/webp;base64,${small.toString("base64")}`,
        width: meta.autoOrient?.width ?? meta.width ?? 0,
        height: meta.autoOrient?.height ?? meta.height ?? 0,
      };
    } catch {
      return null;
    }
  });

  // Read file size and dimensions for finished results.
  ipcMain.handle(ELECTRON_COMMANDS.FILE_INFO, async (_e, filePath: string) => {
    try {
      const stat = fs.statSync(filePath);
      const sharp = loadSharp();
      const meta = await sharp(filePath, { limitInputPixels: false }).metadata();
      return { size: stat.size, width: meta.width ?? 0, height: meta.height ?? 0 };
    } catch {
      try {
        return { size: fs.statSync(filePath).size, width: 0, height: 0 };
      } catch {
        return null;
      }
    }
  });

  ipcMain.on(ELECTRON_COMMANDS.SHOW_ITEM, (_e, file: string) =>
    shell.showItemInFolder(file),
  );
}
