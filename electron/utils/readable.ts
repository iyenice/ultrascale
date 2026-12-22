/**
 * The upscaling engine reads PNG, JPG and WEBP, and ignores both the rotation
 * tag and the colour profile. This gives it a file it reads correctly: other
 * formats, rotated photos and photos in another colour space (iPhones use
 * Display P3) become an upright sRGB PNG in the temp folder.
 */
import { loadSharp } from "./sharp";
import { app, utilityProcess, UtilityProcess } from "electron";
import fs from "fs";
import path from "path";
import { openImage } from "./bmp";
import logit from "./logit";

export const HEIC = /\.(heic|heif|hif)$/i;
const NATIVE = /\.(png|jpe?g|jfif|webp)$/i;

let worker: UtilityProcess | null = null;
let nextId = 1;
let idle: NodeJS.Timeout | null = null;
const waiting = new Map<number, { resolve: (value: any) => void; reject: (e: Error) => void }>();

function letGo() {
  if (waiting.size > 0) return;
  const old = worker;
  worker = null; // a photo that comes in now gets a new one
  old?.kill();
}

/** Writes `output`; without it, returns a small preview and the size. */
export function readHeic(input: string, output?: string) {
  return new Promise<any>((resolve, reject) => {
    if (idle) clearTimeout(idle);
    if (!worker) {
      const started = utilityProcess.fork(path.join(__dirname, "..", "heic-worker.js"), [], {
        serviceName: "UltraScale HEIC reader",
      });
      worker = started;
      started.on("message", (message: any) => {
        const job = waiting.get(message.id);
        waiting.delete(message.id);
        if (message.ok) job?.resolve(message.value);
        else job?.reject(new Error(message.error));
        // the decoder keeps its memory, so let it go when there is no more work
        if (waiting.size === 0) idle = setTimeout(letGo, 20_000);
      });
      started.on("exit", (code) => {
        if (worker !== started) return; // let go on purpose, or already replaced
        logit("The HEIC reader ended unexpectedly, code ", code);
        worker = null;
        waiting.forEach((job) => job.reject(new Error("The HEIC reader stopped.")));
        waiting.clear();
      });
    }
    const id = nextId++;
    waiting.set(id, { resolve, reject });
    worker.postMessage({ id, input, output });
  });
}

/** sRGB profiles name themselves, as plain or two-byte text. */
const isSrgb = (icc: Buffer) =>
  icc.includes("sRGB", 0, "latin1") || icc.includes(Buffer.from("\0s\0R\0G\0B", "latin1"));

async function make(file: string, onWhite: boolean): Promise<string> {
  const sharp = loadSharp();
  if (NATIVE.test(file)) {
    const meta = await sharp(file, { limitInputPixels: false })
      .metadata()
      .catch(() => null);
    const upright = !meta?.orientation || meta.orientation === 1;
    const plainColour =
      !meta || (/^(srgb|b-w|rgb16|grey16)$/.test(meta.space ?? "srgb") && (!meta.icc || isSrgb(meta.icc)));
    if (upright && plainColour && !(onWhite && meta?.hasAlpha)) return file;
  }
  const temp = path.join(app.getPath("userData"), "temp");
  fs.mkdirSync(temp, { recursive: true });
  // own folder per file, so the result keeps the original name
  const out = path.join(fs.mkdtempSync(path.join(temp, "input-")), `${path.parse(file).name}.png`);
  const started = Date.now();
  if (HEIC.test(file)) await readHeic(file, out);
  else {
    let image = openImage(sharp, file).rotate();
    if (onWhite) image = image.flatten({ background: "#ffffff" });
    await image.png({ compressionLevel: 0 }).toFile(out); // drops the profile after converting to sRGB
  }
  logit(`🖼 Prepared ${path.basename(file)} in ${Date.now() - started} ms`);
  return out;
}

const made = new Map<string, Promise<string>>();

/** Converted copies are large, so only the latest few stay on disk. */
const KEEP = 8;
function dropOldest() {
  for (const [key, job] of made) {
    if (made.size <= KEEP) return;
    made.delete(key);
    job
      .then((copy) => {
        if (key.split("|")[0] !== copy) fs.rmSync(path.dirname(copy), { recursive: true, force: true });
      })
      .catch(() => {});
  }
}

/**
 * Path of a file the engine reads correctly; made once per version of a file.
 * `onWhite` is for JPG results: without a background, a transparent picture
 * would show the colour that happens to be stored underneath.
 */
export async function readable(file: string, onWhite = false): Promise<string> {
  const stat = fs.statSync(file);
  const key = `${file}|${stat.size}|${stat.mtimeMs}|${onWhite ? "white" : ""}`;
  const known = await made.get(key)?.catch(() => null);
  if (known && fs.existsSync(known)) {
    const job = made.get(key)!;
    made.delete(key); // most recently used goes last
    made.set(key, job);
    return known;
  }
  const job = make(file, onWhite);
  made.set(key, job);
  job.then(dropOldest, () => made.delete(key));
  return job;
}
