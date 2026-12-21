/**
 * Minimal BMP reader (sharp and nativeImage cannot read BMP).
 * Handles uncompressed 1/4/8-bit palette, 16/24/32-bit, and BITFIELDS 16/32.
 * Returns RGBA pixels for sharp's raw input.
 */
import fs from "fs";

export function readBmp(file: string) {
  const b = fs.readFileSync(file);
  if (b.toString("ascii", 0, 2) !== "BM") throw new Error("Not a BMP file.");
  const offset = b.readUInt32LE(10);
  const header = b.readUInt32LE(14);
  const width = b.readInt32LE(18);
  const rawH = b.readInt32LE(22);
  const height = Math.abs(rawH);
  const topDown = rawH < 0;
  const bpp = b.readUInt16LE(28);
  const compression = header >= 40 ? b.readUInt32LE(30) : 0;
  if (width < 1 || height < 1) throw new Error("Invalid BMP size.");
  if (compression !== 0 && compression !== 3 && compression !== 6)
    throw new Error("Compressed BMP files are not supported.");

  let masks = bpp === 16 ? [0x7c00, 0x03e0, 0x001f, 0] : [0x00ff0000, 0x0000ff00, 0x000000ff, 0];
  if (compression === 3 || compression === 6) {
    const at = header >= 52 ? 14 + 40 : 14 + header;
    masks = [b.readUInt32LE(at), b.readUInt32LE(at + 4), b.readUInt32LE(at + 8),
      header >= 56 || compression === 6 ? b.readUInt32LE(at + 12) : 0];
  }
  const useAlpha = bpp === 32 && masks[3] !== 0;
  const channel = (v: number, mask: number) => {
    if (!mask) return 255;
    let shift = 0;
    while (!((mask >>> shift) & 1)) shift++;
    const max = mask >>> shift;
    return Math.round((((v & mask) >>> shift) * 255) / max);
  };

  const colors = header >= 40 ? b.readUInt32LE(46) : 0;
  const palette: number[][] = [];
  if (bpp <= 8) {
    const count = colors || 1 << bpp;
    const entry = header === 12 ? 3 : 4;
    for (let i = 0; i < count; i++) {
      const p = 14 + header + i * entry;
      palette.push([b[p + 2], b[p + 1], b[p]]);
    }
  }

  const stride = Math.floor((bpp * width + 31) / 32) * 4;
  const out = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) {
    const row = offset + (topDown ? y : height - 1 - y) * stride;
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4;
      let r = 0, g = 0, bl = 0, a = 255;
      if (bpp <= 8) {
        const bit = x * bpp;
        const idx = (b[row + (bit >> 3)] >> (8 - bpp - (bit & 7))) & ((1 << bpp) - 1);
        [r, g, bl] = palette[idx] ?? [0, 0, 0];
      } else if (bpp === 24) {
        const p = row + x * 3;
        bl = b[p]; g = b[p + 1]; r = b[p + 2];
      } else if (bpp === 16 || bpp === 32) {
        const v = bpp === 16 ? b.readUInt16LE(row + x * 2) : b.readUInt32LE(row + x * 4);
        r = channel(v, masks[0]); g = channel(v, masks[1]); bl = channel(v, masks[2]);
        if (useAlpha) a = channel(v, masks[3]);
      } else throw new Error(`${bpp}-bit BMP files are not supported.`);
      out[o] = r; out[o + 1] = g; out[o + 2] = bl; out[o + 3] = a;
    }
  }
  return { data: out, width, height };
}

/** A sharp instance for any supported input, BMP included. */
export function openImage(sharp: any, file: string) {
  if (/\.bmp$/i.test(file)) {
    const { data, width, height } = readBmp(file);
    return sharp(data, { raw: { width, height, channels: 4 }, limitInputPixels: false });
  }
  return sharp(file, { limitInputPixels: false });
}
