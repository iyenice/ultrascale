/**
 * Optional extra engines. Each one is a small program published by its own
 * project on GitHub; UltraScale downloads it on request into data/engines
 * and runs it the same way as the built-in engine.
 */
import { app, ipcMain, net } from "electron";
import AdmZip from "adm-zip";
import { spawn } from "child_process";
import fs from "fs";
import path from "path";
import { ELECTRON_COMMANDS } from "../../common/electron-commands";
import { getMainWindow } from "../main-window";
import {
  removeChildProcess,
  setChildProcesses,
  setStopped,
  stopped,
} from "../utils/config-variables";
import logit from "../utils/logit";

type EngineId = "realcugan" | "waifu2x" | "jxl";
type EngineDef = {
  id: EngineId;
  repo: string;
  exe: string;
  asset: RegExp;
};

const WIN = process.platform === "win32";
const ENGINES: Record<EngineId, EngineDef> = {
  realcugan: {
    id: "realcugan",
    repo: "nihui/realcugan-ncnn-vulkan",
    exe: WIN ? "realcugan-ncnn-vulkan.exe" : "realcugan-ncnn-vulkan",
    asset: WIN ? /windows.*\.zip$/i : /ubuntu.*\.zip$/i,
  },
  waifu2x: {
    id: "waifu2x",
    repo: "nihui/waifu2x-ncnn-vulkan",
    exe: WIN ? "waifu2x-ncnn-vulkan.exe" : "waifu2x-ncnn-vulkan",
    asset: WIN ? /windows.*\.zip$/i : /ubuntu.*\.zip$/i,
  },
  jxl: {
    id: "jxl",
    repo: "libjxl/libjxl",
    exe: WIN ? "cjxl.exe" : "cjxl",
    asset: WIN ? /x64-windows-static\.zip$/i : /x64-linux-static\.(zip|tar\.gz)$/i,
  },
};

// Test hooks: point the release lookup and downloads at a local stand-in.
const API = process.env.ULTRASCALE_TEST_RELEASES_URL ?? "https://api.github.com/repos";
const DOWNLOAD_PREFIX =
  process.env.ULTRASCALE_TEST_DOWNLOAD_PREFIX ?? "https://github.com/";

let busy: EngineId | null = null;
let lastError: string | null = null;

const root = () => path.join(app.getPath("userData"), "engines");
const dirOf = (id: EngineId) => path.join(root(), id);
const infoFile = (id: EngineId) => path.join(dirOf(id), "engine.json");

function readInfo(id: EngineId): { tag: string; exe: string } | null {
  try {
    const info = JSON.parse(fs.readFileSync(infoFile(id), "utf8"));
    const exe = path.join(dirOf(id), info.exe);
    return fs.existsSync(exe) ? { tag: info.tag, exe } : null;
  } catch {
    return null;
  }
}

function findFile(dir: string, name: string): string | null {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const hit = findFile(full, name);
      if (hit) return hit;
    } else if (entry.name.toLowerCase() === name.toLowerCase()) {
      return full;
    }
  }
  return null;
}

const tempDir = () => path.join(app.getPath("userData"), "temp");

const getState = () => ({
  tempDir: tempDir(),
  busy,
  error: lastError,
  supported: WIN || !!process.env.ULTRASCALE_TEST_RELEASES_URL,
  engines: (Object.keys(ENGINES) as EngineId[]).map((id) => {
    const info = readInfo(id);
    return { id, installed: !!info, version: info?.tag ?? null, source: ENGINES[id].repo };
  }),
});

const progress = (payload: any) =>
  getMainWindow()?.webContents.send(ELECTRON_COMMANDS.ENGINES_PROGRESS, payload);

async function install(id: EngineId) {
  const def = ENGINES[id];
  const res = await net.fetch(`${API}/${def.repo}/releases/latest`, {
    headers: { Accept: "application/vnd.github+json", "User-Agent": "UltraScale" },
  });
  if (res.status === 403 || res.status === 429)
    throw new Error("GitHub allows a limited number of checks per hour. Try again later.");
  if (!res.ok) throw new Error(`Could not read the release list (${res.status})`);
  const release = (await res.json()) as any;
  const asset = (release.assets ?? []).find(
    (a: any) =>
      def.asset.test(a.name) &&
      typeof a.browser_download_url === "string" &&
      a.browser_download_url.startsWith(DOWNLOAD_PREFIX),
  );
  if (!asset) throw new Error("This release has no Windows download.");
  if (!/\.zip$/i.test(asset.name)) throw new Error("Unexpected download type.");

  fs.mkdirSync(root(), { recursive: true });
  const zipFile = path.join(root(), `${id}.zip`);
  const download = await net.fetch(asset.browser_download_url, {
    headers: { "User-Agent": "UltraScale" },
  });
  if (!download.ok || !download.body) throw new Error(`Download failed (${download.status})`);
  const out = fs.createWriteStream(zipFile);
  const reader = download.body.getReader();
  let received = 0;
  let sent = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      received += value.length;
      if (!out.write(value)) await new Promise((r) => out.once("drain", r));
      if (Date.now() - sent > 200) {
        sent = Date.now();
        progress({ id, received, total: asset.size });
      }
    }
  } finally {
    await new Promise((r) => out.end(r));
  }
  if (asset.size && received !== asset.size) {
    fs.rmSync(zipFile, { force: true });
    throw new Error("The download was incomplete.");
  }

  const target = dirOf(id);
  fs.rmSync(target, { recursive: true, force: true });
  fs.mkdirSync(target, { recursive: true });
  new AdmZip(zipFile).extractAllTo(target, true);
  fs.rmSync(zipFile, { force: true });
  const exe = findFile(target, def.exe);
  if (!exe) {
    fs.rmSync(target, { recursive: true, force: true });
    throw new Error(`The download did not contain ${def.exe}.`);
  }
  if (!WIN) fs.chmodSync(exe, 0o755);
  fs.writeFileSync(
    infoFile(id),
    JSON.stringify({ tag: release.tag_name ?? "", exe: path.relative(target, exe) }),
  );
  logit(`🧩 Engine installed: ${id} ${release.tag_name ?? ""}`);
}

/** Largest scale the engine can do in one pass that is >= the wanted one. */
const engineScale = (id: EngineId, wanted: number) =>
  id === "waifu2x" ? (wanted <= 2 ? 2 : 4) : Math.min(Math.max(wanted, 2), 4);

type UpscalePayload = {
  engine: EngineId;
  imagePath: string;
  outputPath: string;
  scale: string;
  saveImageAs: string;
  noise: number;
  gpuId: string | null;
  tileSize: number | null;
  ttaMode: boolean;
  useCustomWidth: boolean;
  customWidth: string | null;
  compression: string;
  tag?: string;
};

async function upscaleWithEngine(payload: UpscalePayload) {
  const window = getMainWindow();
  if (!window) return;
  const fail = (message: string) =>
    window.webContents.send(ELECTRON_COMMANDS.UPSCALE_ERROR, message);
  const info = readInfo(payload.engine);
  if (!info) return fail("This engine is not installed. Install it on the Models page.");

  const wanted = parseInt(payload.scale) || 4;
  const pass = engineScale(payload.engine, wanted);
  // Real-CUGAN only ships -1, 0 and 3 denoise levels for 3x and 4x.
  const noise =
    payload.engine === "realcugan" && pass >= 3 && payload.noise === 1
      ? 0
      : payload.noise;
  const base = path.parse(payload.imagePath).name;
  const label = payload.useCustomWidth ? `${payload.customWidth}px` : `${wanted}x`;
  const final = path.join(
    payload.outputPath,
    `${base}_ultrascale_${label}_${payload.engine}${payload.tag ?? ""}.${payload.saveImageAs}`,
  );
  const tempDir = path.join(app.getPath("userData"), "temp");
  fs.mkdirSync(tempDir, { recursive: true });
  const raw = path.join(tempDir, `engine-${Date.now()}.png`);
  const cleanupRaw = () => {
    try {
      fs.rmSync(raw, { force: true });
    } catch {}
  };

  const args = ["-i", payload.imagePath, "-o", raw, "-s", String(pass), "-n", String(noise), "-f", "png"];
  if (payload.gpuId) args.push("-g", payload.gpuId);
  if (payload.tileSize) args.push("-t", String(payload.tileSize));
  if (payload.ttaMode) args.push("-x");
  logit("📢 Engine command: ", [info.exe, ...args].join(" "));

  setStopped(false);
  const child = spawn(info.exe, args, { cwd: path.dirname(info.exe) });
  const entry = { process: child, kill: () => child.kill() };
  setChildProcesses(entry);
  let errorText = "";
  let lineBuf = "";
  child.stderr.on("data", (data) => {
    const text = data.toString();
    window.webContents.send(ELECTRON_COMMANDS.UPSCALE_PROGRESS, text);
    lineBuf += text;
    const lines = lineBuf.split(/\r?\n|\r/);
    lineBuf = lines.pop() ?? "";
    for (const line of lines) {
      const trimmed = line.trim();
      if (trimmed && !/^[\d.,]+\s*%$/.test(trimmed)) {
        errorText = (errorText + "\n" + trimmed).slice(-400);
      }
    }
  });
  child.on("error", (error) => {
    removeChildProcess(entry);
    cleanupRaw();
    fail(String(error));
  });
  child.on("close", async (code) => {
    removeChildProcess(entry);
    if (stopped) {
      cleanupRaw();
      return;
    }
    const tail = lineBuf.trim();
    if (tail && !/^[\d.,]+\s*%$/.test(tail)) errorText = (errorText + "\n" + tail).slice(-400);
    if (code !== 0 || !fs.existsSync(raw)) {
      cleanupRaw();
      return fail(errorText.trim() || `The engine stopped with code ${code}.`);
    }
    try {
      const sharp = require("sharp");
      let image = sharp(raw, { limitInputPixels: false }).keepMetadata();
      const meta = await image.metadata();
      const width = payload.useCustomWidth
        ? parseInt(payload.customWidth ?? "0")
        : Math.round((meta.width / pass) * wanted);
      if (width > 0 && width !== meta.width) image = image.resize({ width });
      await writeAs(image, final, payload.saveImageAs, parseInt(payload.compression) || 0);
      cleanupRaw();
      window.webContents.send(ELECTRON_COMMANDS.UPSCALE_DONE, final);
    } catch (error: any) {
      cleanupRaw();
      fail(`Could not save the result: ${error?.message ?? error}`);
    }
  });
}

const quality = (compression: number, fallback: number) =>
  compression > 0 ? Math.max(1, 100 - compression) : fallback;

async function writeAs(image: any, file: string, format: string, compression: number) {
  if (format === "jpg") return image.jpeg({ quality: quality(compression, 95) }).toFile(file);
  if (format === "webp") return image.webp({ quality: quality(compression, 95) }).toFile(file);
  if (format === "avif") return image.avif({ quality: quality(compression, 80) }).toFile(file);
  return image.png().toFile(file);
}

/** Turn a finished PNG into AVIF or JPEG XL in the wanted folder. */
async function convertOutput(payload: {
  input: string;
  outputDir: string;
  format: "avif" | "jxl";
  compression: number;
}) {
  const name = path.parse(payload.input).name;
  const target = path.join(payload.outputDir, `${name}.${payload.format}`);
  if (payload.format === "avif") {
    const sharp = require("sharp");
    await sharp(payload.input, { limitInputPixels: false })
      .keepMetadata()
      .avif({ quality: quality(payload.compression, 80) })
      .toFile(target);
    return target;
  }
  const info = readInfo("jxl");
  if (!info) throw new Error("The JPEG XL encoder is not installed. Install it on the Models page.");
  await new Promise<void>((resolve, reject) => {
    const child = spawn(
      info.exe,
      [payload.input, target, "-q", String(quality(payload.compression, 90))],
      { cwd: path.dirname(info.exe) },
    );
    let text = "";
    child.stderr.on("data", (d) => (text = (text + d.toString()).slice(-300)));
    child.on("error", reject);
    child.on("close", (code) =>
      code === 0 && fs.existsSync(target)
        ? resolve()
        : reject(new Error(text.trim() || `cjxl stopped with code ${code}`)),
    );
  });
  return target;
}

export function registerEngines() {
  // index.ts empties the temp folder at startup, and only in the first instance.
  // Emptying it here would also run in a second launch (Explorer right-click)
  // and delete files the running app is using.
  app.whenReady().then(() => fs.mkdirSync(tempDir(), { recursive: true }));
  ipcMain.handle(ELECTRON_COMMANDS.ENGINES_GET, () => getState());
  ipcMain.handle(ELECTRON_COMMANDS.ENGINES_INSTALL, async (_e, id: EngineId) => {
    if (busy || !ENGINES[id]) return getState();
    busy = id;
    lastError = null;
    try {
      await install(id);
    } catch (error: any) {
      lastError = error?.message ?? String(error);
      logit("🧩 Engine install failed: ", lastError);
    }
    busy = null;
    progress(null);
    return getState();
  });
  ipcMain.handle(ELECTRON_COMMANDS.ENGINES_REMOVE, (_e, id: EngineId) => {
    if (ENGINES[id] && !busy) fs.rmSync(dirOf(id), { recursive: true, force: true });
    return getState();
  });
  ipcMain.on(ELECTRON_COMMANDS.ENGINE_UPSCALE, (_e, payload: UpscalePayload) => {
    upscaleWithEngine(payload);
  });
  ipcMain.handle(ELECTRON_COMMANDS.CONVERT_OUTPUT, async (_e, payload) => {
    try {
      return { path: await convertOutput(payload) };
    } catch (error: any) {
      return { error: error?.message ?? String(error) };
    }
  });
}
