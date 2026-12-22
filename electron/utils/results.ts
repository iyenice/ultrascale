/**
 * Names the results and remembers what each one was made from. A result is
 * reused only when the same photo was upscaled with the same settings, and a
 * result of another photo is never overwritten: it gets a number instead.
 *
 * Work in progress is written as "unfinished_ultrascale_…" beside the result
 * and gets its real name at the very end, so a file with a result's name is
 * always complete.
 */
import crypto from "crypto";
import fs from "fs";
import path from "path";
import { DISK_FULL, PHOTO_GONE } from "./plain-error";

type Entry = { file: string; source: string; settings: string };
type Index = { results: Entry[]; unfinished: string[] };
const KEEP = 3000;

export type ResultRequest = {
  /** the original photo */
  source: string;
  /** "" = beside the photo */
  folder: string;
  /** added to the photo's name, e.g. "_ultrascale_4x_ultrascale-lite-4x" */
  label: string;
  ext: string;
  /** everything that changes the picture */
  settings: unknown;
  redo: boolean;
  /** size of the result, when known */
  width?: number;
  height?: number;
};
export type ResultPlan = { file: string; work: string; done: boolean; entry: Entry };

const LIMITS: Record<string, [string, number]> = {
  webp: ["WEBP", 16383],
  avif: ["AVIF", 16384],
  jpg: ["JPG", 65535],
};

export class Results {
  constructor(private indexFile: string) {}

  private read(): Index {
    try {
      const { results, unfinished } = JSON.parse(fs.readFileSync(this.indexFile, "utf8"));
      return { results: results ?? [], unfinished: unfinished ?? [] };
    } catch {
      return { results: [], unfinished: [] };
    }
  }
  private write(index: Index) {
    const temp = `${this.indexFile}.new`;
    try {
      fs.writeFileSync(temp, JSON.stringify({ ...index, results: index.results.slice(-KEEP) }));
      fs.renameSync(temp, this.indexFile);
    } catch {} // forgetting is better than not saving the picture
  }

  /** Windows does not tell upper from lower case in file names. */
  private same(a: string, b: string) {
    return process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
  }

  /** Changes when the photo is replaced or edited. */
  private identity(source: string) {
    const stat = fs.statSync(source);
    return `${source}|${stat.size}|${Math.round(stat.mtimeMs)}`;
  }

  plan(request: ResultRequest): ResultPlan {
    const { ext, width = 0, height = 0 } = request;
    const [format, limit] = LIMITS[ext] ?? ["", Infinity];
    if (Math.max(width, height) > limit)
      throw new Error(
        `The result would be ${width} × ${height}, but ${format} files can be at most ${limit} pixels on a side. Choose PNG or a smaller size.`,
      );
    // measured: the engine cannot save more than 2 GB of pixels
    if (width * height * 3 > 2 ** 31)
      throw new Error(
        `The result would have ${Math.round((width * height) / 1e6)} megapixels. The most that can be saved is ${Math.floor(2 ** 31 / 3e6)}. Choose a smaller size.`,
      );

    let source: string;
    try {
      source = this.identity(request.source);
    } catch {
      throw new Error(PHOTO_GONE);
    }
    const folder = request.folder || path.dirname(request.source);
    try {
      fs.mkdirSync(folder, { recursive: true });
    } catch {
      throw new Error(`The output folder could not be opened: ${folder}`);
    }
    const settings = JSON.stringify(request.settings);
    const index = this.read();
    const base = `${path.parse(request.source).name}${request.label}`;
    let file = "";
    let done = false;
    for (let n = 1; ; n++) {
      file = path.join(folder, `${base}${n > 1 ? ` (${n})` : ""}.${ext}`);
      if (!fs.existsSync(file)) break;
      const known = index.results.find((r) => this.same(r.file, file));
      // made by an older version: treated as this photo's result, as before
      const mine = !known ? n === 1 : this.same(known.source, source) && known.settings === settings;
      if (!mine) continue;
      done = !request.redo;
      break;
    }
    if (process.platform === "win32" && file.length >= 255)
      throw new Error(
        "The name of the result would be too long for Windows. Shorten the file name or choose another output folder.",
      );
    const work = path.join(folder, `unfinished_ultrascale_${crypto.randomBytes(4).toString("hex")}.${ext}`);
    if (!done) {
      // Found out now, not after an hour of upscaling.
      try {
        fs.writeFileSync(work, "");
      } catch (error: any) {
        throw new Error(
          error?.code === "ENOSPC" ? DISK_FULL : `Nothing can be saved in this folder: ${folder}. Choose another output folder.`,
        );
      }
      index.unfinished.push(work);
      this.write(index);
    }
    return { file, work, done, entry: { file, source, settings } };
  }

  /** Gives a finished file its real name and returns that name. */
  async finish(plan: ResultPlan): Promise<string> {
    const { dir, name, ext } = path.parse(plan.file);
    let file = plan.file;
    // virus scanners and previews can hold a new file for a moment
    for (let attempt = 1; ; attempt++) {
      try {
        fs.renameSync(plan.work, file);
        break;
      } catch (error: any) {
        if (!fs.existsSync(plan.work) || attempt > 6 || !/^(EPERM|EBUSY|EACCES)$/.test(error?.code)) throw error;
        // The old result is open in another program: save beside it.
        if (attempt === 6) for (let n = 2; fs.existsSync(file); n++) file = path.join(dir, `${name} (${n})${ext}`);
        await new Promise((r) => setTimeout(r, 150 * attempt));
      }
    }
    const index = this.read();
    index.results = index.results.filter((r) => !this.same(r.file, file));
    index.results.push({ ...plan.entry, file });
    index.unfinished = index.unfinished.filter((f) => f !== plan.work);
    this.write(index);
    return file;
  }

  /** Drops a file that will not become a result. */
  discard(work: string) {
    try {
      fs.rmSync(work, { force: true });
    } catch {
      return; // still in use: it stays listed and goes at the next start
    }
    const index = this.read();
    index.unfinished = index.unfinished.filter((f) => f !== work);
    this.write(index);
  }

  /** After a crash or power cut: remove what was left half-written. */
  cleanUp() {
    const index = this.read();
    if (index.unfinished.length === 0) return;
    for (const file of index.unfinished)
      if (path.basename(file).startsWith("unfinished_ultrascale_"))
        try {
          fs.rmSync(file, { force: true });
          fs.rmSync(`${file}.faces${path.extname(file)}`, { force: true });
        } catch {}
    this.write({ ...index, unfinished: [] });
  }
}
