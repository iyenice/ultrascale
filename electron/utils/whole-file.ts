import fs from "fs";
import path from "path";

/**
 * Is a picture written to its end? With a full disk the engine leaves half a
 * file and still reports success, so its word is not enough.
 */
export function isWhole(file: string): boolean {
  let handle: number | null = null;
  try {
    handle = fs.openSync(file, "r");
    const { size } = fs.fstatSync(handle);
    if (size < 24) return false;
    const read = (at: number, length: number) => {
      const bytes = Buffer.alloc(length);
      fs.readSync(handle!, bytes, 0, length, at);
      return bytes;
    };
    const ext = path.extname(file).toLowerCase();
    if (ext === ".png") return read(size - 12, 12).includes("IEND", 0, "latin1");
    if (ext === ".jpg") return read(size - 2, 2).readUInt16BE(0) === 0xffd9;
    if (ext === ".webp") return read(4, 4).readUInt32LE(0) + 8 <= size;
    return true;
  } catch {
    return false;
  } finally {
    if (handle !== null) fs.closeSync(handle);
  }
}
