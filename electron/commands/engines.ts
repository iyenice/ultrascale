/**
 * Optional extra engines. Each one is a small program published by its own
 * project on GitHub; UltraScale downloads it on request into data/engines
 * and runs it the same way as the built-in engine.
 */
import { loadSharp } from "../utils/sharp";
import { app, ipcMain, net } from "electron";
import AdmZip from "adm-zip";
import crypto from "crypto";
import fs from "fs";
import path from "path";
import { ELECTRON_COMMANDS } from "../../common/electron-commands";
import { UpscaleJob } from "../../common/types/types";
import { send } from "../main-window";
import { download } from "../utils/download";
import { runProgram } from "../utils/jobs";
import logit from "../utils/logit";
import { NOT_SAVED, plainError } from "../utils/plain-error";
import { isWhole } from "../utils/whole-file";
import { percentReader } from "../utils/percent";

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

const progress = (payload: any) => send(ELECTRON_COMMANDS.ENGINES_PROGRESS, payload);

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

  const zipFile = path.join(root(), `${id}.zip`);
  let sent = 0;
  const hash = crypto.createHash("sha256");
  const received = await download(asset.browser_download_url, zipFile, (chunk, received) => {
    hash.update(chunk);
    if (Date.now() - sent < 200) return;
    sent = Date.now();
    progress({ id, received, total: asset.size });
  });
  const target = dirOf(id);
  try {
    if (asset.size && received !== asset.size) throw new Error("The download was incomplete.");
    // GitHub publishes a checksum for newer uploads
    if (asset.digest?.startsWith("sha256:") && asset.digest.slice(7) !== hash.digest("hex"))
      throw new Error("The download did not match its checksum.");
    fs.rmSync(target, { recursive: true, force: true });
    fs.mkdirSync(target, { recursive: true });
    new AdmZip(zipFile).extractAllTo(target, true);
  } finally {
    fs.rmSync(zipFile, { force: true });
  }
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

/** Upscales with Real-CUGAN or waifu2x into `work`. Returns false when stopped. */
export async function runAddOn(job: UpscaleJob, work: string, onPercent: (value: number) => void): Promise<boolean> {
  const id = job.engine!;
  const info = readInfo(id);
  if (!info) throw new Error("This engine is not installed. Install it on the Models page.");

  const wanted = parseInt(job.scale) || 4;
  const pass = engineScale(id, wanted);
  // Real-CUGAN only ships -1, 0 and 3 denoise levels for 3x and 4x.
  const noise = id === "realcugan" && pass >= 3 && job.noise === 1 ? 0 : job.noise;
  fs.mkdirSync(tempDir(), { recursive: true });
  const raw = path.join(tempDir(), `engine-${crypto.randomUUID()}.png`);

  const args = ["-i", job.imagePath, "-o", raw, "-s", String(pass), "-n", String(noise), "-f", "png"];
  if (job.gpuId) args.push("-g", job.gpuId);
  if (job.tileSize) args.push("-t", String(job.tileSize));
  if (job.ttaMode) args.push("-x");
  logit("📢 Engine command: ", [info.exe, ...args].join(" "));
  try {
    const percent = percentReader();
    const run = await runProgram(info.exe, args, {
      group: "upscale",
      cwd: path.dirname(info.exe),
      onText: (text) => {
        const value = percent(text);
        if (value !== null) onPercent(value);
      },
    });
    if (run.stopped) return false;
    if (run.code === 0 && fs.existsSync(raw) && !isWhole(raw)) throw new Error(NOT_SAVED);
    if (run.code !== 0 || !fs.existsSync(raw))
      throw new Error(run.text.slice(-400).trim() || `The engine stopped with code ${run.code}.`);
    let image = loadSharp()(raw, { limitInputPixels: false }).keepMetadata();
    const meta = await image.metadata();
    const width = job.customWidth ? parseInt(job.customWidth) : Math.round((meta.width / pass) * wanted);
    if (width > 0 && width !== meta.width) image = image.resize({ width });
    else if (job.format === "png") {
      // already the finished picture: packing it again would only take time
      await fs.promises.copyFile(raw, work);
      return true;
    }
    await writeAs(image, work, job.format, parseInt(job.compression) || 0);
    return true;
  } finally {
    fs.rmSync(raw, { force: true });
  }
}

const quality = (compression: number, fallback: number) =>
  compression > 0 ? Math.max(1, 100 - compression) : fallback;

async function writeAs(image: any, file: string, format: string, compression: number) {
  // Settings measured on photos. Slower ones gave the same size and a quality
  // that differs by less than anyone can see, but took up to twelve times as long.
  if (format === "jpg") return image.jpeg(jpegOptions(quality(compression, 95))).toFile(file);
  if (format === "webp") return image.webp({ quality: quality(compression, 95), effort: 1 }).toFile(file);
  if (format === "avif") return image.avif({ quality: quality(compression, 80), effort: 2 }).toFile(file);
  return image.png().toFile(file);
}

/** Best quality keeps full colour detail; for small files, the slower packing pays off. */
const jpegOptions = (q: number) =>
  q >= 90 ? { quality: q, chromaSubsampling: "4:4:4" } : { quality: q, mozjpeg: true };

/** PNG copies that show JPEG XL results in the window. Only the latest stay. */
const previews: string[] = [];

/** Turn a finished PNG into the wanted format. Returns false when stopped. */
async function convertOutput(payload: {
  input: string;
  work: string;
  format: "avif" | "jxl" | "jpg" | "webp";
  compression: number;
}) {
  if (payload.format !== "jxl") {
    const image = loadSharp()(payload.input, { limitInputPixels: false }).keepMetadata();
    await writeAs(image, payload.work, payload.format, payload.compression);
    fs.rmSync(payload.input, { force: true }); // the full-size PNG is no longer needed
    return true;
  }
  const info = readInfo("jxl");
  if (!info) throw new Error("The JPEG XL encoder is not installed. Install it on the Models page.");
  const run = await runProgram(
    info.exe,
    [payload.input, payload.work, "-q", String(quality(payload.compression, 90)), "-e", "5"],
    { group: "upscale", cwd: path.dirname(info.exe) },
  );
  if (run.stopped) return false;
  if (run.code !== 0 || !fs.existsSync(payload.work))
    throw new Error(run.text.slice(-300).trim() || `cjxl stopped with code ${run.code}`);
  previews.push(payload.input);
  while (previews.length > 8) fs.rmSync(previews.shift()!, { force: true });
  return true;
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
  ipcMain.handle(ELECTRON_COMMANDS.CONVERT_OUTPUT, async (_e, payload) => {
    try {
      return { ok: await convertOutput(payload) };
    } catch (error: any) {
      return { ok: false, error: plainError(error) };
    }
  });
}
