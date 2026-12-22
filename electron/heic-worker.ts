/**
 * Turns an iPhone HEIC/HEIF photo into an upright sRGB PNG. Runs in its own
 * process because decoding takes a second or two and would freeze the window.
 */
import { loadSharp } from "./utils/sharp";
import fs from "fs";
import zlib from "zlib";

const port = (process as any).parentPort;

/** The embedded colour profile (Display P3 on iPhones), if there is one. */
export function heicProfile(file: Buffer): Buffer | null {
  const at = file.indexOf("colrprof", 0, "latin1");
  if (at < 4) return null;
  const size = file.readUInt32BE(at - 4); // box size, including its 12-byte head
  if (size <= 12 || at - 4 + size > file.length) return null;
  return file.subarray(at + 8, at - 4 + size);
}

/**
 * Some cameras only name their colour space by number. 12 is Display P3; with
 * the usual sRGB curve it is the same as the profile iPhones embed.
 */
export function namesDisplayP3(file: Buffer): boolean {
  const at = file.indexOf("colrnclx", 0, "latin1");
  if (at < 0 || at + 12 > file.length) return false;
  const [primaries, curve] = [file.readUInt16BE(at + 8), file.readUInt16BE(at + 10)];
  return primaries === 12 && [1, 2, 6, 13].includes(curve);
}
let p3: Buffer | null = null;
async function displayP3(sharp: any): Promise<Buffer> {
  if (!p3) {
    const dot = sharp({ create: { width: 1, height: 1, channels: 3, background: "#000" } });
    p3 = (await sharp(await dot.withIccProfile("p3").png().toBuffer()).metadata()).icc as Buffer;
  }
  return p3;
}

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(data: Buffer) {
  let c = 0xffffffff;
  for (const byte of data) c = crcTable[(c ^ byte) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** Put a colour profile into a PNG, right after its header. */
function tagPng(png: Buffer, profile: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from("iCCPphoto\0\0", "latin1"), zlib.deflateSync(profile)]);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(body.length - 4);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  const head = 8 + 25; // signature + IHDR
  return Buffer.concat([png.subarray(0, head), length, body, crc, png.subarray(head)]);
}

async function open(input: string, preview: boolean) {
  const sharp = loadSharp();
  const libheif = require("libheif-js/wasm-bundle");
  const file = fs.readFileSync(input);
  const images: any[] = new libheif.HeifDecoder().decode(file);
  if (!images?.length) throw new Error("This HEIC file could not be read.");
  const image = images.find((i) => i.is_primary?.()) ?? images[0];
  const width = image.get_width();
  const height = image.get_height();
  // libheif already applies the rotation stored in the file
  const pixels = await new Promise<Buffer>((resolve, reject) =>
    image.display(
      { data: new Uint8ClampedArray(width * height * 4), width, height },
      (shown: any) =>
        shown
          ? resolve(Buffer.from(shown.data.buffer, shown.data.byteOffset, shown.data.length))
          : reject(new Error("This HEIC file could not be decoded.")),
    ),
  );
  images.forEach((i) => i.free?.());
  let source = sharp(pixels, { raw: { width, height, channels: 4 }, limitInputPixels: false });
  source = source.removeAlpha();
  // shrink first: the colour step then has almost nothing to do
  if (preview) source = source.resize(176, 132, { fit: "cover" });
  const profile = heicProfile(file) ?? (namesDisplayP3(file) ? await displayP3(sharp) : null);
  if (profile) {
    const png = await source.png({ compressionLevel: 0 }).toBuffer();
    source = sharp(tagPng(png, profile), { limitInputPixels: false });
  }
  // without keepIccProfile, sharp converts from the embedded profile to sRGB
  return { source, width, height };
}

// One at a time, since a photo needs a lot of memory while it is decoded.
// Photos someone is waiting for go ahead of strip previews.
const jobs: any[] = [];
let busy = false;
port.on("message", async (event: any) => {
  jobs.push(event);
  if (busy) return;
  busy = true;
  while (jobs.length > 0) {
    const urgent = jobs.findIndex((job) => job.data.output);
    await handle(jobs.splice(Math.max(urgent, 0), 1)[0]);
  }
  busy = false;
});

async function handle(event: any) {
  const { id, input, output } = event.data;
  try {
    const { source, width, height } = await open(input, !output);
    if (output) {
      await source.png({ compressionLevel: 0 }).toFile(output);
      port.postMessage({ id, ok: true });
    } else {
      const small = await source.webp({ quality: 75 }).toBuffer();
      const src = `data:image/webp;base64,${small.toString("base64")}`;
      port.postMessage({ id, ok: true, value: { src, width, height } });
    }
  } catch (error: any) {
    port.postMessage({ id, ok: false, error: error?.message ?? String(error) });
  }
}
