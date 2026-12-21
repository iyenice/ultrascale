/**
 * Face restoration worker. Runs in its own process (Electron utilityProcess)
 * so the heavy pixel work never blocks the app window. Receives one job at a
 * time and reports each step back, so the interface can show real progress.
 */
import fs from "fs";
import path from "path";

const port = (process as any).parentPort;
let modelDir = "";
const MODEL_FILES: Record<string, string> = {
  detector: "yoloface_8n.onnx",
  gfpgan: "gfpgan_1.4.onnx",
  codeformer: "codeformer.onnx",
};
type ModelId = "detector" | "gfpgan" | "codeformer";
const modelPath = (id: ModelId) => path.join(modelDir, MODEL_FILES[id]);
const logit = (...parts: any[]) => port.postMessage({ type: "log", text: parts.join("") });
const step = (data: any) => port.postMessage({ type: "step", ...data });

// FFHQ five-point template (eyes, nose tip, mouth corners), 0..1
const TEMPLATE = [
  [0.37691676, 0.46864664],
  [0.62285697, 0.46912813],
  [0.50123859, 0.61331904],
  [0.39308822, 0.725411],
  [0.61150205, 0.72490465],
];
const CROP = 512;
const DET = 640;

// ---------- inference ----------

type Device = "auto" | "gpu" | "cpu";
let device: Device = "auto";
let dmlDeviceId = -1; // -1 = let DirectML choose default adapter
const sessions = new Map<ModelId, Promise<any>>();
const sessionKey = new Map<ModelId, string>();
const providerOf = new Map<ModelId, string>();
const PROVIDER_NAME: Record<string, string> = { dml: "graphics card", cpu: "processor" };

/** Load a model once; the first load can take a while, so it is announced. */
function session(id: ModelId) {
  const key = `${device}:${dmlDeviceId}`;
  if (sessions.has(id) && sessionKey.get(id) !== key) {
    sessions.delete(id);
    providerOf.delete(id);
  }
  if (!sessions.has(id)) {
    const ort = require("onnxruntime-node");
    const open = async () => {
      const file = modelPath(id);
      const started = Date.now();
      step({ phase: "load", model: id });
      const useGpu = process.platform === "win32" && device !== "cpu";
      if (useGpu) {
        const dmlEp: any =
          dmlDeviceId >= 0 ? { name: "dml", deviceId: dmlDeviceId } : "dml";
        try {
          const created = await ort.InferenceSession.create(file, {
            executionProviders: [dmlEp],
          });
          providerOf.set(id, "dml");
          logit(
            `🙂 Loaded ${MODEL_FILES[id]} on the graphics card${
              dmlDeviceId >= 0 ? ` (adapter ${dmlDeviceId})` : ""
            } in ${Date.now() - started} ms`,
          );
          return created;
        } catch (error: any) {
          if (device === "gpu")
            throw new Error(
              `The graphics card could not load the face model: ${error?.message ?? error}`,
            );
          logit(
            `🙂 Graphics card unavailable for ${MODEL_FILES[id]} (${error?.message ?? error}), using the processor`,
          );
        }
      }
      const created = await ort.InferenceSession.create(file, {
        executionProviders: ["cpu"],
        // Otherwise the second run asks for all its memory as one block. With
        // CodeFormer that is more than this process may get, and it crashes.
        enableMemPattern: false,
      });
      providerOf.set(id, "cpu");
      logit(`🙂 Loaded ${MODEL_FILES[id]} on the processor in ${Date.now() - started} ms`);
      return created;
    };
    const created = open();
    created.catch(() => {
      sessions.delete(id);
      sessionKey.delete(id);
    });
    sessionKey.set(id, key);
    sessions.set(id, created);
  }
  return sessions.get(id)!;
}

/** The graphics card failed while working; the processor may still do it. */
class CardError extends Error {}
async function infer(id: ModelId, net: any, feeds: any) {
  try {
    return await net.run(feeds);
  } catch (error: any) {
    if (providerOf.get(id) === "dml") throw new CardError(error?.message ?? String(error));
    throw error;
  }
}

type Face = { box: number[]; points: number[][]; score: number };

function nms(found: Face[]): Face[] {
  found.sort((a, b) => b.score - a.score);
  const keep: Face[] = [];
  const area = (b: number[]) => Math.max(0, b[2] - b[0]) * Math.max(0, b[3] - b[1]);
  for (const face of found) {
    const faceArea = area(face.box);
    const clash = keep.some((k) => {
      const ix = Math.max(0, Math.min(k.box[2], face.box[2]) - Math.max(k.box[0], face.box[0]));
      const iy = Math.max(0, Math.min(k.box[3], face.box[3]) - Math.max(k.box[1], face.box[1]));
      const inter = ix * iy;
      const denom = area(k.box) + faceArea - inter;
      return denom > 0 && inter / denom > 0.4;
    });
    if (!clash) keep.push(face);
  }
  return keep;
}

type Pixels = () => any; // a fresh sharp pipeline over the picture, RGB

async function detectRegion(
  pixels: Pixels,
  rx: number,
  ry: number,
  rw: number,
  rh: number,
): Promise<Face[]> {
  const ort = require("onnxruntime-node");
  const s = Math.min(DET / rw, DET / rh);
  const w = Math.max(1, Math.round(rw * s));
  const h = Math.max(1, Math.round(rh * s));
  const { data } = await pixels()
    .extract({ left: rx, top: ry, width: rw, height: rh })
    .resize(w, h, { kernel: "lanczos3" })
    .raw()
    .toBuffer({ resolveWithObject: true });
  // BGR, (v - 127.5) / 128, padded bottom-right
  const plane = DET * DET;
  const input = new Float32Array(3 * plane).fill(-127.5 / 128);
  const inv = 1 / 128;
  for (let y = 0; y < h; y++) {
    const rowIn = y * w * 3;
    const rowOut = y * DET;
    for (let x = 0; x < w; x++) {
      const i = rowIn + x * 3;
      const o = rowOut + x;
      input[o] = (data[i + 2] - 127.5) * inv;
      input[plane + o] = (data[i + 1] - 127.5) * inv;
      input[2 * plane + o] = (data[i] - 127.5) * inv;
    }
  }
  const net = await session("detector");
  const result = await infer("detector", net, {
    [net.inputNames[0]]: new ort.Tensor("float32", input, [1, 3, DET, DET]),
  });
  const out = result[net.outputNames[0]].data as Float32Array;
  const n = out.length / 20;
  const found: Face[] = [];
  for (let i = 0; i < n; i++) {
    const score = out[4 * n + i];
    if (score < 0.5) continue;
    const cx = out[i] / s + rx;
    const cy = out[n + i] / s + ry;
    const bw = out[2 * n + i] / s;
    const bh = out[3 * n + i] / s;
    const points: number[][] = [];
    for (let k = 0; k < 5; k++) {
      points.push([out[(5 + k * 3) * n + i] / s + rx, out[(6 + k * 3) * n + i] / s + ry]);
    }
    found.push({ box: [cx - bw / 2, cy - bh / 2, cx + bw / 2, cy + bh / 2], points, score });
  }
  return found;
}

async function detect(
  pixels: Pixels,
  W: number,
  H: number,
  detailed: boolean,
): Promise<Face[]> {
  const all: Face[] = await detectRegion(pixels, 0, 0, W, H);
  if (detailed && Math.max(W, H) >= 1400) {
    // 2x2 overlapping tiles (~58% each) so small faces in group photos are caught.
    const tw = Math.min(W, Math.round(W * 0.58));
    const th = Math.min(H, Math.round(H * 0.58));
    const xs = tw < W ? [0, W - tw] : [0];
    const ys = th < H ? [0, H - th] : [0];
    for (const ty of ys) {
      for (const tx of xs) {
        const tileFaces = await detectRegion(pixels, tx, ty, tw, th);
        all.push(...tileFaces);
      }
    }
  }
  return nms(all);
}

/** Least-squares similarity transform: crop = [a -b; b a]·p + t */
function similarity(src: number[][], dst: number[][]) {
  const n = src.length;
  let sx = 0, sy = 0, dx = 0, dy = 0;
  for (let i = 0; i < n; i++) {
    sx += src[i][0]; sy += src[i][1]; dx += dst[i][0]; dy += dst[i][1];
  }
  sx /= n; sy /= n; dx /= n; dy /= n;
  let num1 = 0, num2 = 0, den = 0;
  for (let i = 0; i < n; i++) {
    const px = src[i][0] - sx, py = src[i][1] - sy;
    const qx = dst[i][0] - dx, qy = dst[i][1] - dy;
    num1 += px * qx + py * qy;
    num2 += px * qy - py * qx;
    den += px * px + py * py;
  }
  const a = num1 / den;
  const b = num2 / den;
  return { a, b, tx: dx - (a * sx - b * sy), ty: dy - (b * sx + a * sy) };
}

function sample(img: Uint8Array | Float32Array, w: number, h: number, ch: number, x: number, y: number, out: number[]) {
  x = Math.min(Math.max(x, 0), w - 1);
  y = Math.min(Math.max(y, 0), h - 1);
  const x0 = Math.floor(x), y0 = Math.floor(y);
  const x1 = Math.min(x0 + 1, w - 1), y1 = Math.min(y0 + 1, h - 1);
  const fx = x - x0, fy = y - y0;
  for (let c = 0; c < ch; c++) {
    const p00 = img[(y0 * w + x0) * ch + c], p10 = img[(y0 * w + x1) * ch + c];
    const p01 = img[(y1 * w + x0) * ch + c], p11 = img[(y1 * w + x1) * ch + c];
    out[c] = (p00 * (1 - fx) + p10 * fx) * (1 - fy) + (p01 * (1 - fx) + p11 * fx) * fy;
  }
}

/** Soft-edged box mask, computed via separable 1D profile (~1000x faster). */
const MASK = (() => {
  const blurAmount = Math.floor(CROP * 0.5 * 0.3);
  const border = Math.max(Math.floor(blurAmount / 2), 1);
  const sigma = blurAmount * 0.25;
  const radius = Math.ceil(sigma * 3);
  const kernel = new Float64Array(radius * 2 + 1);
  let total = 0;
  for (let i = -radius; i <= radius; i++) {
    const v = Math.exp(-(i * i) / (2 * sigma * sigma));
    kernel[i + radius] = v;
    total += v;
  }
  for (let i = 0; i < kernel.length; i++) kernel[i] /= total;
  const rect = new Float64Array(CROP);
  for (let i = border; i < CROP - border; i++) rect[i] = 1;
  const profile = new Float32Array(CROP);
  for (let i = 0; i < CROP; i++) {
    let v = 0;
    for (let k = -radius; k <= radius; k++) {
      const j = i + k < 0 ? 0 : i + k >= CROP ? CROP - 1 : i + k;
      v += rect[j] * kernel[k + radius];
    }
    profile[i] = v;
  }
  const mask = new Float32Array(CROP * CROP);
  for (let y = 0; y < CROP; y++) {
    const py = profile[y];
    const row = y * CROP;
    for (let x = 0; x < CROP; x++) mask[row + x] = py * profile[x];
  }
  return mask;
})();

type Payload = {
  file: string;
  model: "gfpgan" | "codeformer";
  strength: number; // 0..100
  fidelity?: number; // 0..1 for CodeFormer
  detailed?: boolean; // tiled face detection for large group photos
  compression: number; // 0..100, higher = smaller file
};

async function renameWithRetry(src: string, dest: string) {
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      fs.renameSync(src, dest);
      return;
    } catch (err: any) {
      if ((err?.code === "EPERM" || err?.code === "EBUSY") && attempt < 4) {
        await new Promise((r) => setTimeout(r, 120 * (attempt + 1)));
        continue;
      }
      throw err;
    }
  }
}

async function restore(payload: Payload) {
  const ort = require("onnxruntime-node");
  const sharp = require("sharp");
  const { file } = payload;
  const meta = await sharp(file, { limitInputPixels: false }).metadata();
  const W = meta.width!;
  const H = meta.height!;
  await session("detector");
  step({ phase: "detect" });
  // Decoding a large picture costs far more than one face on a graphics card,
  // so it is decoded once and kept. Above ~130 megapixels it would need too
  // much memory and each part is read from the file instead.
  const rgb = (source: any) => source.removeAlpha().toColourspace("srgb");
  let decoded: Buffer | null =
    W * H * 3 <= 400_000_000
      ? await rgb(sharp(file, { limitInputPixels: false })).raw().toBuffer()
      : null;
  if (decoded && decoded.length !== W * H * 3) decoded = null;
  const pixels: Pixels = () =>
    decoded
      ? sharp(decoded, { raw: { width: W, height: H, channels: 3 }, limitInputPixels: false })
      : rgb(sharp(file, { limitInputPixels: false }));
  // test hook only: simulate a graphics driver that never returns
  if (process.env.ULTRASCALE_TEST_FACE_HANG === "1" && device !== "cpu") await new Promise(() => {});
  // ... that ends the process, or that returns an error
  if (process.env.ULTRASCALE_TEST_FACE_CRASH === "1" && device !== "cpu") process.exit(5);
  if (process.env.ULTRASCALE_TEST_FACE_ERROR === "1" && device !== "cpu") throw new CardError("device removed");
  let mark = Date.now();
  const faces = (await detect(pixels, W, H, !!payload.detailed))
    .filter((f) => f.box[2] - f.box[0] >= 24)
    .slice(0, 24);
  if (faces.length === 0) return { faces: 0 };

  logit(`🙂 Found ${faces.length} face(s)${payload.detailed ? " (detailed scan)" : ""} in ${Date.now() - mark} ms`);
  const net = await session(payload.model);
  const template = TEMPLATE.map(([x, y]) => [x * CROP, y * CROP]);
  const blend = Math.min(Math.max(payload.strength, 0), 100) / 100;
  const fidelity = Math.min(Math.max(payload.fidelity ?? 0.6, 0), 1);
  const patches: any[] = [];
  const hasWeight = net.inputNames.includes("weight");
  const px: number[] = [0, 0, 0];

  for (let index = 0; index < faces.length; index++) {
    const face = faces[index];
    step({ phase: "face", index, total: faces.length });
    if (index > 0) logit(`🙂 Face ${index} took ${Date.now() - mark} ms`);
    mark = Date.now();
    const { a, b, tx, ty } = similarity(face.points, template);
    const det = a * a + b * b;
    if (!isFinite(det) || det < 1e-8) continue;
    // inverse: p = [a b; -b a]/det · (c - t)
    const invDet = 1 / det;
    const toSrc = (u: number, v: number) => [
      (a * (u - tx) + b * (v - ty)) * invDet,
      (-b * (u - tx) + a * (v - ty)) * invDet,
    ];
    const corners = [toSrc(0, 0), toSrc(CROP, 0), toSrc(0, CROP), toSrc(CROP, CROP)];
    const left = Math.max(0, Math.floor(Math.min(...corners.map((c) => c[0]))) - 2);
    const top = Math.max(0, Math.floor(Math.min(...corners.map((c) => c[1]))) - 2);
    const right = Math.min(W, Math.ceil(Math.max(...corners.map((c) => c[0]))) + 2);
    const bottom = Math.min(H, Math.ceil(Math.max(...corners.map((c) => c[1]))) + 2);
    const rw = right - left;
    const rh = bottom - top;
    if (rw < 8 || rh < 8) continue;

    // Read the region; shrink it first when the face is much larger than the crop.
    const zoom = Math.sqrt(det); // crop pixels per source pixel
    const shrink = Math.min(1, zoom * 1.5);
    const sw = Math.max(1, Math.round(rw * shrink));
    const sh = Math.max(1, Math.round(rh * shrink));
    let pipeline = pixels().extract({ left, top, width: rw, height: rh });
    if (shrink < 1) pipeline = pipeline.resize(sw, sh, { kernel: "lanczos3" });
    const region = (await pipeline.raw().toBuffer()) as Buffer;
    const kx = sw / rw;
    const ky = sh / rh;

    // Align to the 512×512 template; RGB, scaled to -1..1
    const plane = CROP * CROP;
    const input = new Float32Array(3 * plane);
    const inv127 = 1 / 127.5;
    for (let v = 0; v < CROP; v++) {
      const vc = v + 0.5 - ty;
      const row = v * CROP;
      for (let u = 0; u < CROP; u++) {
        const uc = u + 0.5 - tx;
        const sx = (a * uc + b * vc) * invDet;
        const sy = (-b * uc + a * vc) * invDet;
        sample(region, sw, sh, 3, (sx - left) * kx - 0.5, (sy - top) * ky - 0.5, px);
        const o = row + u;
        input[o] = px[0] * inv127 - 1;
        input[plane + o] = px[1] * inv127 - 1;
        input[2 * plane + o] = px[2] * inv127 - 1;
      }
    }
    const feeds: any = {
      [net.inputNames[0]]: new ort.Tensor("float32", input, [1, 3, CROP, CROP]),
    };
    if (hasWeight) {
      feeds.weight = new ort.Tensor("float64", Float64Array.from([fidelity]), []);
    }
    const result = await infer(payload.model, net, feeds);
    const out = result[net.outputNames[0]].data as Float32Array;
    const restored = new Uint8Array(plane * 3);
    for (let o = 0; o < plane; o++) {
      const o3 = o * 3;
      let r = out[o]; r = r < -1 ? -1 : r > 1 ? 1 : r;
      let g = out[plane + o]; g = g < -1 ? -1 : g > 1 ? 1 : g;
      let bl = out[2 * plane + o]; bl = bl < -1 ? -1 : bl > 1 ? 1 : bl;
      restored[o3] = ((r + 1) * 127.5 + 0.5) | 0;
      restored[o3 + 1] = ((g + 1) * 127.5 + 0.5) | 0;
      restored[o3 + 2] = ((bl + 1) * 127.5 + 0.5) | 0;
    }

    // Warp back into the full-resolution region with the soft mask (inlined bilinear).
    const patch = Buffer.alloc(rw * rh * 4);
    const maxC = CROP - 1;
    for (let y = 0; y < rh; y++) {
      const gy = top + y + 0.5;
      const baseU = a * (left + 0.5) - b * gy + tx - 0.5;
      const baseV = b * (left + 0.5) + a * gy + ty - 0.5;
      const rowOff = y * rw * 4;
      for (let x = 0; x < rw; x++) {
        const u = baseU + a * x;
        const v = baseV + b * x;
        if (u < -0.5 || v < -0.5 || u > CROP - 0.5 || v > CROP - 0.5) continue;
        const cx = u < 0 ? 0 : u > maxC ? maxC : u;
        const cy = v < 0 ? 0 : v > maxC ? maxC : v;
        const x0 = cx | 0;
        const y0 = cy | 0;
        const x1 = x0 < maxC ? x0 + 1 : maxC;
        const y1 = y0 < maxC ? y0 + 1 : maxC;
        const fx = cx - x0;
        const fy = cy - y0;
        const fx1 = 1 - fx;
        const fy1 = 1 - fy;
        const w00 = fx1 * fy1;
        const w10 = fx * fy1;
        const w01 = fx1 * fy;
        const w11 = fx * fy;
        const i00 = y0 * CROP + x0;
        const i10 = y0 * CROP + x1;
        const i01 = y1 * CROP + x0;
        const i11 = y1 * CROP + x1;
        const alpha =
          (MASK[i00] * w00 + MASK[i10] * w10 + MASK[i01] * w01 + MASK[i11] * w11) * blend;
        if (alpha <= 0.002) continue;
        const r00 = i00 * 3;
        const r10 = i10 * 3;
        const r01 = i01 * 3;
        const r11 = i11 * 3;
        const i = rowOff + x * 4;
        patch[i] =
          (restored[r00] * w00 + restored[r10] * w10 + restored[r01] * w01 + restored[r11] * w11 + 0.5) | 0;
        patch[i + 1] =
          (restored[r00 + 1] * w00 + restored[r10 + 1] * w10 + restored[r01 + 1] * w01 + restored[r11 + 1] * w11 + 0.5) | 0;
        patch[i + 2] =
          (restored[r00 + 2] * w00 + restored[r10 + 2] * w10 + restored[r01 + 2] * w01 + restored[r11 + 2] * w11 + 0.5) | 0;
        patch[i + 3] = (alpha * 255 + 0.5) | 0;
      }
    }
    patches.push({ input: patch, raw: { width: rw, height: rh, channels: 4 }, left, top });
  }
  decoded = null;
  if (patches.length === 0) return { faces: 0 };

  if (faces.length) logit(`🙂 Face ${faces.length} took ${Date.now() - mark} ms`);
  step({ phase: "save" });
  const ext = path.extname(file).toLowerCase();
  const quality = payload.compression > 0 ? Math.min(100, Math.max(1, 100 - payload.compression)) : 95;
  let image = sharp(file, { limitInputPixels: false }).composite(patches).keepMetadata();
  if (ext === ".png") image = image.png({ compressionLevel: 6 });
  else if (ext === ".jpg" || ext === ".jpeg") image = image.jpeg({ quality, mozjpeg: true });
  else if (ext === ".webp") image = image.webp({ quality });
  else if (ext === ".avif") image = image.avif({ quality: Math.round(quality * 0.8) });
  const temp = `${file}.faces${ext}`;
  try {
    await image.toFile(temp);
    await renameWithRetry(temp, file);
  } catch (err) {
    try {
      fs.rmSync(temp, { force: true });
    } catch {}
    throw err;
  }
  return { faces: patches.length };
}


port.on("message", async (event: any) => {
  const message = event.data;
  modelDir = message.modelDir;
  device = message.device ?? "auto";
  dmlDeviceId = typeof message.deviceId === "number" ? message.deviceId : -1;
  if (message.type === "warm") {
    const started = Date.now();
    try {
      await session("detector");
      await session(message.model);
      port.postMessage({
        type: "warmed",
        model: message.model,
        provider: PROVIDER_NAME[providerOf.get(message.model) ?? "cpu"],
        ms: Date.now() - started,
      });
    } catch (error: any) {
      port.postMessage({ type: "warm-error", model: message.model, message: error?.message ?? String(error) });
    }
    return;
  }
  try {
    const result = await restore(message.payload);
    port.postMessage({
      type: "done",
      faces: result.faces,
      provider: PROVIDER_NAME[providerOf.get(message.payload.model) ?? "cpu"],
    });
  } catch (error: any) {
    port.postMessage({ type: "error", card: error instanceof CardError, message: error?.message ?? String(error) });
  }
});
