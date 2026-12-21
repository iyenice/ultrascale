/**
 * Face restoration: a second pass over an upscaled image.
 *
 * 1. A face detector (YOLOv8-face, 640×640) finds faces and five landmarks.
 * 2. Each face is aligned onto the standard 512×512 FFHQ template.
 * 3. GFPGAN 1.4 or CodeFormer rebuilds the face.
 * 4. The result is warped back with a soft-edged mask and blended in.
 *
 * Models come from FaceFusion's model set on Hugging Face, pinned to one
 * commit and checked against the published CRC32. They are downloaded on
 * first use into data/face-models and run with ONNX Runtime (DirectML on
 * Windows when available, otherwise CPU).
 */
import { app, ipcMain, utilityProcess } from "electron";
import fs from "fs";
import path from "path";
import { ELECTRON_COMMANDS } from "../../common/electron-commands";
import { getDetectedGpus } from "../utils/gpus";
import { send } from "../main-window";
import { download } from "../utils/download";
import logit from "../utils/logit";

const BASE =
  process.env.ULTRASCALE_TEST_FACE_URL ??
  "https://huggingface.co/facefusion/models-3.0.0/resolve/728b9659bd9691bf32cbf7f61af478d94b7ba81e";

type ModelId = "detector" | "gfpgan" | "codeformer";
const MODELS: Record<ModelId, { file: string; crc: string; size: number }> = {
  detector: { file: "yoloface_8n.onnx", crc: "f9a0382f", size: 12659761 },
  gfpgan: { file: "gfpgan_1.4.onnx", crc: "5a6c6364", size: 340299087 },
  codeformer: { file: "codeformer.onnx", crc: "1456f3ab", size: 376951650 },
};

const dir = () => path.join(app.getPath("userData"), "face-models");
const modelPath = (id: ModelId) => path.join(dir(), MODELS[id].file);
const installed = (id: ModelId) => {
  try {
    return fs.statSync(modelPath(id)).size === MODELS[id].size;
  } catch {
    return false;
  }
};

// ---------- download ----------

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();
const crcUpdate = (crc: number, chunk: Uint8Array) => {
  let c = crc ^ 0xffffffff;
  for (let i = 0; i < chunk.length; i++) c = CRC_TABLE[(c ^ chunk[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};

let installing: Promise<void> | null = null;

const progress = (payload: any) => send(ELECTRON_COMMANDS.FACE_PROGRESS, payload);

async function downloadModel(id: ModelId, done: number, total: number) {
  const def = MODELS[id];
  const target = modelPath(id);
  const temp = `${target}.download`;
  let crc = 0;
  let lastSent = 0;
  const received = await download(`${BASE}/${def.file}`, temp, (chunk, received) => {
    crc = crcUpdate(crc, chunk);
    if (Date.now() - lastSent < 250) return;
    lastSent = Date.now();
    progress({ received: done + received, total });
  });
  if (received !== def.size || crc.toString(16).padStart(8, "0") !== def.crc) {
    fs.rmSync(temp, { force: true });
    throw new Error(`${def.file} did not match its published checksum.`);
  }
  fs.renameSync(temp, target);
}

async function install(model: "gfpgan" | "codeformer") {
  const wanted: ModelId[] = (["detector", model] as ModelId[]).filter((id) => !installed(id));
  const total = wanted.reduce((sum, id) => sum + MODELS[id].size, 0);
  let done = 0;
  for (const id of wanted) {
    await downloadModel(id, done, total);
    done += MODELS[id].size;
  }
}

// ---------- worker ----------

type Device = "auto" | "gpu" | "cpu";
type WarmState = {
  model: string | null;
  status: "idle" | "loading" | "ready" | "error";
  provider?: string;
  error?: string;
};

let worker: Electron.UtilityProcess | null = null;
let cancels = 0; // counts Stop, which can come before the job has started
let job: { resolve: (r: any) => void; payload: any; device: Device; deviceId: number; cancelled?: boolean } | null = null;
let warm: WarmState = { model: null, status: "idle" };
let sessionDevice: Device | null = null; // what the running worker was started with
let sessionDeviceId: number | null = null;
let forceCpu = false; // set after the graphics card stopped responding
let lastStep = { phase: "", at: 0 };
let watchdog: NodeJS.Timeout | null = null;

async function resolveDeviceId(requested?: number): Promise<number> {
  if (typeof requested === "number" && requested >= 0) return requested;
  try {
    const gpus = await getDetectedGpus();
    const candidates = gpus.filter((g) => g.discrete);
    if (candidates.length > 0) {
      candidates.sort((a, b) => b.vramMB - a.vramMB);
      return candidates[0].index;
    }
  } catch {}
  return -1;
}

// How long one step may stay silent before the worker is considered stuck.
const STEP_LIMIT_MS: Record<string, number> = {
  start: 60_000,
  load: 240_000,
  detect: 90_000,
  face: 150_000,
  save: 180_000,
};

const setWarm = (next: WarmState) => {
  warm = next;
  send(ELECTRON_COMMANDS.FACE_STATE, warm);
};
const effective = (device: Device): Device => (forceCpu && device !== "gpu" ? "cpu" : device);

/** Tries a job once more on the processor. Returns false when that is no option. */
function fallBack(current: NonNullable<typeof job>): boolean {
  if (current.device !== "auto" || current.cancelled || forceCpu) return false;
  forceCpu = true;
  logit("🙂 Retrying face restore on the processor");
  send(ELECTRON_COMMANDS.FACE_STEP, { phase: "retry" });
  runJob(current.payload, "auto", -1).then(current.resolve);
  return true;
}

function stopWatchdog() {
  if (watchdog) clearInterval(watchdog);
  watchdog = null;
}

function startWatchdog() {
  stopWatchdog();
  lastStep = { phase: "start", at: Date.now() };
  watchdog = setInterval(() => {
    if (!job || !worker) return stopWatchdog();
    const limit =
      Number(process.env.ULTRASCALE_TEST_STEP_LIMIT_MS) ||
      (STEP_LIMIT_MS[lastStep.phase] ?? 150_000);
    if (Date.now() - lastStep.at < limit) return;
    stopWatchdog();
    logit(`🙂 Face restore stopped responding during "${lastStep.phase}" for ${Math.round(limit / 1000)} s`);
    const current = job;
    job = null;
    worker.removeAllListeners("exit");
    worker.kill();
    worker = null;
    setWarm({ model: null, status: "idle" });
    if (!fallBack(current))
      current.resolve({
        ok: false,
        error: "Face restoration stopped responding and was cancelled.",
      });
  }, 2000);
}

function getWorker(device: Device, deviceId: number) {
  if (worker && (sessionDevice !== device || sessionDeviceId !== deviceId)) {
    worker.removeAllListeners("exit");
    worker.kill();
    worker = null;
  }
  if (worker) return worker;
  sessionDevice = device;
  sessionDeviceId = deviceId;
  worker = utilityProcess.fork(path.join(__dirname, "..", "face-worker.js"), [], {
    serviceName: "UltraScale face restore",
  });
  worker.on("message", (message: any) => {
    if (message.type === "log") return logit(message.text);
    if (message.type === "step") {
      lastStep = { phase: message.phase, at: Date.now() };
      if (message.phase === "load") setWarm({ model: message.model === "detector" ? warm.model : message.model, status: "loading" });
      send(ELECTRON_COMMANDS.FACE_STEP, message);
      return;
    }
    if (message.type === "warmed") {
      setWarm({ model: message.model, status: "ready", provider: message.provider });
      return;
    }
    if (message.type === "warm-error") {
      setWarm({ model: message.model, status: "error", error: message.message });
      return;
    }
    stopWatchdog();
    const current = job;
    job = null;
    if (message.type === "done") {
      if (current) setWarm({ model: current.payload.model, status: "ready", provider: message.provider });
      current?.resolve({ ok: true, faces: message.faces, provider: message.provider });
    } else if (current && !(message.card && fallBack(current))) {
      current.resolve({ ok: false, error: message.message });
    }
  });
  worker.on("exit", () => {
    stopWatchdog();
    worker = null;
    sessionDevice = null;
    sessionDeviceId = null;
    setWarm({ model: null, status: "idle" });
    const current = job;
    job = null;
    if (!current || fallBack(current)) return;
    current.resolve({
      ok: false,
      error: current.cancelled ? "Face restoration was stopped." : "The face restoration process ended unexpectedly.",
    });
  });
  return worker;
}

function runJob(payload: any, device: Device, deviceId: number): Promise<any> {
  return new Promise((resolve) => {
    const dev = effective(device);
    job = { resolve, payload, device, deviceId };
    startWatchdog();
    getWorker(dev, dev === "cpu" ? -1 : deviceId).postMessage({
      type: "job",
      modelDir: dir(),
      device: dev,
      deviceId: dev === "cpu" ? -1 : deviceId,
      payload,
    });
  });
}

export function registerFaceRestore() {
  ipcMain.handle(ELECTRON_COMMANDS.FACE_STATUS, () => ({
    detector: installed("detector"),
    gfpgan: installed("gfpgan"),
    codeformer: installed("codeformer"),
    sizes: Object.fromEntries(Object.entries(MODELS).map(([k, v]) => [k, v.size])),
  }));

  ipcMain.handle(ELECTRON_COMMANDS.FACE_INSTALL, async (_e, model: "gfpgan" | "codeformer") => {
    try {
      while (installing) await installing;
      if (!installed("detector") || !installed(model)) {
        installing = install(model).finally(() => (installing = null));
        await installing;
      }
      return { ok: true };
    } catch (error: any) {
      logit("🙂 Face restore download failed: ", error?.message);
      return { ok: false, error: error?.message ?? String(error) };
    } finally {
      progress(null);
    }
  });

  ipcMain.handle(ELECTRON_COMMANDS.FACE_REMOVE, (_e, model: "gfpgan" | "codeformer") => {
    if (worker) {
      worker.kill();
      worker = null;
      sessionDevice = null;
      sessionDeviceId = null;
      setWarm({ model: null, status: "idle" });
    }
    fs.rmSync(modelPath(model), { force: true });
    return true;
  });

  ipcMain.handle(ELECTRON_COMMANDS.FACE_RESTORE, async (_e, payload: any) => {
    if (!installed("detector") || !installed(payload.model)) {
      return { ok: false, error: "The face models are not downloaded yet." };
    }
    if (job) return { ok: false, error: "Face restoration is already running." };
    const device: Device = payload.device ?? "auto";
    const before = cancels;
    const deviceId = await resolveDeviceId(payload.deviceId);
    if (cancels !== before) return { ok: false, error: "Face restoration was stopped." };
    const started = Date.now();
    const result: any = await runJob(payload, device, deviceId);
    if (result.ok) logit(`🙂 Face restore: ${result.faces} face(s) in ${Date.now() - started} ms`);
    else {
      logit("🙂 Face restore failed: ", result.error);
      fs.rmSync(`${payload.file}.faces${path.extname(payload.file)}`, { force: true });
    }
    return result;
  });

  // Load the chosen model in the background, so the first image doesn't wait.
  ipcMain.on(
    ELECTRON_COMMANDS.FACE_WARM,
    async (_e, data: { model: string; device: Device; deviceId?: number }) => {
      if (!data?.model || data.model === "off") return;
      if (!installed("detector") || !installed(data.model as ModelId)) return;
      const device = effective(data.device ?? "auto");
      const deviceId = device === "cpu" ? -1 : await resolveDeviceId(data.deviceId);
      if (
        warm.model === data.model &&
        warm.status !== "error" &&
        sessionDevice === device &&
        sessionDeviceId === deviceId &&
        worker
      ) {
        send(ELECTRON_COMMANDS.FACE_STATE, warm);
        return;
      }
      if (job) return;
      setWarm({ model: data.model, status: "loading" });
      getWorker(device, deviceId).postMessage({
        type: "warm",
        modelDir: dir(),
        device,
        deviceId,
        model: data.model,
      });
    },
  );

  ipcMain.handle(ELECTRON_COMMANDS.FACE_GET_STATE, () => ({ ...warm, forceCpu }));

  ipcMain.on(ELECTRON_COMMANDS.FACE_CANCEL, () => {
    cancels++;
    stopWatchdog();
    if (job) job.cancelled = true;
    if (job && worker) worker.kill();
  });

  app.on("before-quit", () => worker?.kill());
}
