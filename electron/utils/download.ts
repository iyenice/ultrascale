import { net } from "electron";
import fs from "fs";
import path from "path";
import { Readable, Transform } from "stream";
import { pipeline } from "stream/promises";

const STALLED = Number(process.env.ULTRASCALE_TEST_STALL_MS) || 60_000;

/** Downloads to a file. A full disk, a lost connection or one that goes silent
 *  ends in an error and leaves no partial file behind. */
export async function download(url: string, file: string, onChunk: (chunk: Buffer, received: number) => void) {
  const abort = new AbortController();
  let timer = setTimeout(() => abort.abort(), STALLED);
  let received = 0;
  try {
    const res = await net.fetch(url, { headers: { "User-Agent": "UltraScale" }, signal: abort.signal });
    if (!res.ok || !res.body) throw new Error(`Download failed (${res.status}): ${path.basename(url)}`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    await pipeline(
      Readable.fromWeb(res.body as any),
      new Transform({
        transform(chunk, _encoding, next) {
          clearTimeout(timer);
          timer = setTimeout(() => abort.abort(), STALLED);
          received += chunk.length;
          onChunk(chunk, received);
          next(null, chunk);
        },
      }),
      fs.createWriteStream(file),
      { signal: abort.signal },
    );
    return received;
  } catch (error: any) {
    try {
      fs.rmSync(file, { force: true });
    } catch {}
    if (abort.signal.aborted) throw new Error("The download stopped responding. Try again.");
    if (error?.code === "ENOSPC") throw new Error("The disk is full.");
    if (error?.syscall) throw new Error(`The file could not be written: ${file} (${error.code})`);
    throw error;
  } finally {
    clearTimeout(timer);
  }
}
