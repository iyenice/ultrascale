/**
 * Runs the file list through the engine one image at a time and keeps each
 * item's status and progress up to date.
 */
import { ELECTRON_COMMANDS } from "@common/electron-commands";
import { appStore } from "@/atoms/store";
import { logAtom } from "@/atoms/log-atom";
import { faceSpeed, learn, loadSpeedMs, makePlan, StepId, Tracker } from "./progress";
import {
  faceDetailedAtom,
  faceDeviceAtom,
  faceFidelityAtom,
  faceGpuIdAtom,
  faceModelAtom,
  faceStrengthAtom,
  activeIdAtom,
  enginesAtom,
  extraFormatAtom,
  noiseAtom,
  QueueItem,
  queueAtom,
  runningAtom,
} from "@/atoms/queue-atom";
import {
  compressionAtom,
  copyMetadataAtom,
  customWidthAtom,
  doubleUpscaleAtom,
  gpuIdAtom,
  noImageProcessingAtom,
  overwriteAtom,
  savedOutputPathAtom,
  saveImageAsAtom,
  scaleAtom,
  selectedModelIdAtom,
  tileSizeAtom,
  ttaModeAtom,
  useCustomWidthAtom,
  userStatsAtom,
} from "@/atoms/user-settings-atom";

type Outcome = { ok: boolean; output?: string; note?: string; skipped?: boolean };

let pending: { id: string; resolve: (o: Outcome) => void; twice: boolean } | null = null;
let skippedNext = false;
let pass = 0;
let lastValue = 0;
let buffer = "";
let tracker: Tracker | null = null;
let faceTotal = 0;
let faceIndex = 0;
let faceAt = 0;
let faceDurations: number[] = [];
let facePhase = "";
let loadAt = 0;
let stopRequested = false;
let wired = false;

const get = appStore.get;
const patch = (id: string, change: Partial<QueueItem>) =>
  appStore.set(queueAtom, (queue) =>
    queue.map((item) => (item.id === id ? { ...item, ...change } : item)),
  );
const finish = (outcome: Outcome) => {
  const current = pending;
  pending = null;
  current?.resolve(outcome);
};

export function wireRunner() {
  if (wired || typeof window === "undefined") return;
  wired = true;
  // The engines print "12.34%" per tile, but the text can arrive in any
  // chunking, with or without line breaks. Joining the chunks and taking the
  // last complete number works for all of them.
  const onProgress = (_: any, data: string) => {
    if (!pending) return;
    buffer = (buffer + String(data)).slice(-200);
    const matches = Array.from(buffer.matchAll(/(\d{1,3}(?:[.,]\d+)?)\s*%/g));
    if (matches.length === 0) return;
    const last = matches[matches.length - 1];
    buffer = buffer.slice((last.index ?? 0) + last[0].length);
    const value = Math.min(100, parseFloat(last[1].replace(",", ".")));
    if (!isFinite(value)) return;
    if (pending.twice && pass === 0 && lastValue > 60 && value < 20) {
      pass = 1;
      lastValue = 0;
    }
    lastValue = Math.max(lastValue, value);
    tracker?.report(pending.twice ? (pass * 100 + lastValue) / 200 : lastValue / 100);
  };
  window.electron.on(ELECTRON_COMMANDS.FACE_STEP, (_: any, data: any) => {
    if (!tracker || tracker.step !== "faces") return;
    if (data.phase === "load" && data.model !== "detector") {
      facePhase = "load";
      loadAt = Date.now();
    }
    if (data.phase === "retry") {
      facePhase = "retry";
      faceTotal = 0;
      faceIndex = 0;
      faceAt = 0;
      faceDurations = [];
    }
    if (data.phase === "detect") {
      if (facePhase === "load" && loadAt) learn("loadMs", Date.now() - loadAt);
      facePhase = "detect";
    }
    if (data.phase === "face") {
      if (facePhase === "load" && loadAt) learn("loadMs", Date.now() - loadAt);
      facePhase = "face";
      if (data.index > 0 && faceAt) faceDurations.push(Date.now() - faceAt);
      faceTotal = data.total;
      faceIndex = data.index;
      faceAt = Date.now();
    }
    if (data.phase === "save") {
      facePhase = "save";
      if (faceAt) faceDurations.push(Date.now() - faceAt);
      faceIndex = faceTotal;
      faceAt = 0;
      tracker.report(0.95);
    }
  });
  window.electron.on(ELECTRON_COMMANDS.UPSCALE_PROGRESS, onProgress);
  window.electron.on(ELECTRON_COMMANDS.DOUBLE_UPSCALE_PROGRESS, onProgress);
  window.electron.on(ELECTRON_COMMANDS.UPSCALE_SKIPPED, () => {
    skippedNext = true;
  });
  window.electron.on(ELECTRON_COMMANDS.UPSCALE_DONE, (_, output: string) => {
    const skipped = skippedNext;
    skippedNext = false;
    finish({ ok: true, output, skipped });
  });
  window.electron.on(ELECTRON_COMMANDS.DOUBLE_UPSCALE_DONE, (_, output: string) => {
    skippedNext = false;
    finish({ ok: true, output });
  });
  window.electron.on(ELECTRON_COMMANDS.UPSCALE_ERROR, (_, data: string) => {
    skippedNext = false;
    const text = String(data).trim();
    finish({
      ok: false,
      note: /couldn't read the image/i.test(text)
        ? "This file is damaged or is not an image."
        : text.slice(0, 240),
    });
  });
}

/** Crops via sharp in the main process so huge images never freeze the UI. */
async function cropToFile(item: QueueItem): Promise<string> {
  return window.electron.invoke(ELECTRON_COMMANDS.CROP_IMAGE, {
    path: item.path,
    crop: item.crop!,
    name: item.name,
  });
}

async function runOne(item: QueueItem, redo: boolean): Promise<void> {
  patch(item.id, {
    status: "working",
    step: "prepare",
    progress: 0,
    note: undefined,
    output: undefined,
    preview: undefined,
    source: undefined,
    outWidth: undefined,
    outHeight: undefined,
    outSize: undefined,
  });
  let source = item.path;
  try {
    if (item.crop) {
      source = await cropToFile(item);
    } else {
      source = await window.electron.invoke(ELECTRON_COMMANDS.PREPARE_INPUT, item.path);
    }
  } catch {
    patch(item.id, { status: "failed", step: undefined, note: "Could not read the image." });
    return;
  }
  const model = get(selectedModelIdAtom);
  const engine = model.startsWith("engine:") ? model.slice(7) : null;
  const extra = get(extraFormatAtom);
  const twice = !engine && get(doubleUpscaleAtom);
  const gpuId = get(gpuIdAtom);
  const customWidth = get(customWidthAtom);
  const started = Date.now();
  const folder = get(savedOutputPathAtom) || item.dir;
  const tempDir = get(enginesAtom)?.tempDir;
  // AVIF and JPEG XL are made from a PNG that is first written to the temp
  // folder (the drawn-art engines can write AVIF directly).
  const faceModel = get(faceModelAtom);
  const viaTemp = !!tempDir && (extra === "jxl" || (extra === "avif" && !engine));
  const payload = {
    imagePath: source,
    outputPath: viaTemp ? tempDir : folder,
    model,
    gpuId: gpuId.length === 0 ? null : gpuId,
    saveImageAs: extra ? (viaTemp ? "png" : extra) : get(saveImageAsAtom),
    scale: get(scaleAtom),
    overwrite: viaTemp || redo ? true : get(overwriteAtom),
    // part of the file name, so results with and without faces do not clash
    tag: faceModel === "off" ? "" : `_${faceModel}`,
    noImageProcessing: get(noImageProcessingAtom),
    compression: get(compressionAtom).toString(),
    customWidth: customWidth > 0 ? customWidth.toString() : null,
    useCustomWidth: get(useCustomWidthAtom),
    tileSize: get(tileSizeAtom),
    ttaMode: get(ttaModeAtom),
    copyMetadata: get(copyMetadataAtom),
    metadataFrom: item.path, // the engine may be given a converted copy
    engine,
    noise: get(noiseAtom),
  };
  pass = 0;
  lastValue = 0;
  buffer = "";
  const baseW = Math.max(1, (item.width ?? 1000) * (item.crop?.w ?? 1));
  const baseH = Math.max(1, (item.height ?? 1000) * (item.crop?.h ?? 1));
  const factor = parseInt(get(scaleAtom)) || 4;
  const outW = payload.useCustomWidth && customWidth > 0 ? customWidth : baseW * factor * (twice ? factor : 1);
  const outMP = Math.max(0.05, (outW * (baseH / baseW) * outW) / 1e6);
  const passes = (twice ? 2 : 1) * (get(ttaModeAtom) ? 8 : 1);
  let faceLoad = false;
  if (faceModel !== "off") {
    const state = await window.electron.invoke(ELECTRON_COMMANDS.FACE_GET_STATE);
    faceLoad = !(state?.status === "ready" && state?.model === faceModel);
  }
  tracker = new Tracker(
    makePlan({ outMP, passes, faces: faceModel !== "off", faceLoad, save: viaTemp }),
  );
  faceTotal = 0;
  faceIndex = 0;
  faceAt = 0;
  faceDurations = [];
  facePhase = "";
  loadAt = 0;
  const local = tracker!;
  local.begin("upscale");
  const tick = () => {
    if (tracker !== local) return clearInterval(ticker);
    const step = local.step as StepId | undefined;
    if (step === "faces" && facePhase === "load" && loadAt) {
      const left = Math.max(0, loadSpeedMs() - (Date.now() - loadAt));
      local.setRemaining(left + faceSpeed() * 2 + 1500);
    }
    if (step === "faces" && faceTotal > 0 && faceAt) {
      const each = faceDurations.length
        ? faceDurations.reduce((a, b) => a + b, 0) / faceDurations.length
        : faceSpeed();
      const inFace = Date.now() - faceAt;
      // within one face: 90% by its expected time, then creep towards 98%
      const part =
        inFace <= each
          ? 0.9 * (inFace / each)
          : 0.9 + 0.08 * (1 - Math.exp(-(inFace - each) / each));
      local.report(0.08 + (0.85 * (faceIndex + part)) / faceTotal);
      local.setRemaining(Math.max(0, each - inFace) + each * (faceTotal - faceIndex - 1) + 800);
    }
    patch(item.id, {
      progress: local.value(),
      stage: step === "faces" ? "faces" : undefined,
      step,
      stepNumber: local.stepNumber,
      stepCount: local.stepCount,
      elapsed: Date.now() - local.startedAt,
      remaining: local.remaining(),
      overrun: local.overrun,
      detail:
        step !== "faces"
          ? undefined
          : facePhase === "retry"
            ? "Graphics card stopped responding, retrying on the processor"
            : facePhase === "load"
              ? "Loading the face model, slower the first time"
              : facePhase === "detect"
                ? "Finding faces"
                : facePhase === "save"
                  ? "Saving"
                  : faceTotal > 0
                    ? `Face ${Math.min(faceIndex + 1, faceTotal)} of ${faceTotal}`
                    : "Starting",
    });
  };
  const ticker = setInterval(tick, 250);
  tick();
  const upscaleStarted = Date.now();
  let outcome = await new Promise<Outcome>((resolve) => {
    pending = { id: item.id, resolve, twice };
    window.electron.send(
      engine
        ? ELECTRON_COMMANDS.ENGINE_UPSCALE
        : twice
          ? ELECTRON_COMMANDS.DOUBLE_UPSCALE
          : ELECTRON_COMMANDS.UPSCALE,
      payload,
    );
  });
  if (outcome.ok && !outcome.skipped && !stopRequested) {
    learn("upscaleMsPerMP", (Date.now() - upscaleStarted) / (outMP * passes));
  }
  let faceNote: string | undefined;
  if (outcome.skipped) {
    faceNote = "Used existing output file (turn on Redo existing results to reprocess).";
  }
  if (outcome.ok && !outcome.skipped && faceModel !== "off" && !stopRequested && outcome.output) {
    local.begin("faces");
    const facesStarted = Date.now();
    const restored = await window.electron.invoke(ELECTRON_COMMANDS.FACE_RESTORE, {
      file: outcome.output,
      tag: payload.tag,
      model: faceModel,
      strength: get(faceStrengthAtom),
      fidelity: get(faceFidelityAtom),
      detailed: get(faceDetailedAtom),
      compression: get(compressionAtom),
      device: get(faceDeviceAtom),
      deviceId: get(faceGpuIdAtom),
    });
    if (restored?.ok && restored.faces > 0) {
      learn(
        "faceMs",
        faceDurations.length
          ? faceDurations.reduce((a, b) => a + b, 0) / faceDurations.length
          : (Date.now() - facesStarted) / restored.faces,
      );
    }
    if (restored?.file) outcome = { ...outcome, output: restored.file };
    if (!restored?.ok) {
      faceNote = `Upscaled, but faces were not restored: ${restored?.error ?? "unknown error"}`;
    } else if (restored.faces === 0) {
      faceNote = "No faces were found to restore.";
    }
  }
  let preview: string | undefined;
  if (outcome.ok && !outcome.skipped && viaTemp && !stopRequested) {
    local.begin("save");
    const saveStarted = Date.now();
    const converted = await window.electron.invoke(ELECTRON_COMMANDS.CONVERT_OUTPUT, {
      input: outcome.output,
      outputDir: folder,
      format: extra,
      compression: get(compressionAtom),
    });
    learn("saveMsPerMP", (Date.now() - saveStarted) / (outMP * 4));
    if (converted?.path) {
      preview = extra === "jxl" ? outcome.output : undefined;
      outcome = { ok: true, output: converted.path };
    } else {
      outcome = { ok: false, note: converted?.error || "Could not convert the result." };
    }
  }
  clearInterval(ticker);
  if (tracker === local) tracker = null;
  const cleared = { stage: undefined, step: undefined, detail: undefined, remaining: null };
  if (stopRequested) {
    patch(item.id, { status: "waiting", progress: 0, ...cleared });
    return;
  }
  if (outcome.ok) {
    const info = outcome.output
      ? await window.electron.invoke(ELECTRON_COMMANDS.FILE_INFO, outcome.output).catch(() => null)
      : null;
    patch(item.id, {
      status: "done",
      progress: 100,
      ...cleared,
      note: faceNote,
      output: outcome.output,
      outWidth: info?.width || undefined,
      outHeight: info?.height || undefined,
      outSize: info?.size || undefined,
      preview,
      source: item.crop ? source : undefined,
    });
    const took = Date.now() - started;
    appStore.set(userStatsAtom, (prev) => ({
      ...prev,
      totalUpscales: prev.totalUpscales + 1,
      imageUpscales: prev.imageUpscales + 1,
      lastUsedAt: started,
      lastUpscaleDuration: took,
      averageUpscaleTime:
        (prev.averageUpscaleTime * prev.totalUpscales + took) /
        (prev.totalUpscales + 1),
    }));
  } else {
    patch(item.id, { ...cleared, status: "failed", note: outcome.note || "The engine stopped with an error." });
    appStore.set(logAtom, (log: string[]) => [...log, `Failed: ${item.name}: ${outcome.note ?? ""}`]);
  }
}

/** Upscale the given items (default: everything not finished yet). */
export async function runQueue(ids?: string[], redo = false) {
  if (get(runningAtom)) return;
  wireRunner();
  stopRequested = false;
  appStore.set(runningAtom, true);
  const wanted =
    ids ??
    get(queueAtom)
      .filter((item) => item.status !== "done")
      .map((item) => item.id);
  const many = wanted.length > 1;
  for (const id of wanted) {
    if (stopRequested) break;
    const item = get(queueAtom).find((entry) => entry.id === id);
    if (!item) continue;
    if (many) appStore.set(activeIdAtom, id);
    try {
      await runOne(item, redo);
    } catch (error: any) {
      pending = null;
      tracker = null;
      patch(id, {
        status: "failed",
        progress: 0,
        stage: undefined,
        step: undefined,
        detail: undefined,
        remaining: null,
        note: String(error?.message ?? error).slice(0, 240),
      });
    }
  }
  appStore.set(runningAtom, false);
}

export function stopQueue() {
  stopRequested = true;
  window.electron.send(ELECTRON_COMMANDS.FACE_CANCEL, null);
  window.electron.send(ELECTRON_COMMANDS.STOP, null);
  finish({ ok: false });
}

export function addPaths(paths: string[]): string[] {
  const known = new Set(get(queueAtom).map((item) => item.path));
  const fresh: QueueItem[] = paths
    .filter((p) => !known.has(p))
    .map((p) => {
      const parts = p.split(/[\\/]/);
      const name = parts.pop() as string;
      return {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        path: p,
        name,
        dir: p.slice(0, p.length - name.length - 1),
        status: "waiting",
        progress: 0,
        thumb: "",
      };
    });
  if (fresh.length === 0) {
    const existing = get(queueAtom).find((item) => item.path === paths[0]);
    if (existing) appStore.set(activeIdAtom, existing.id);
    return [];
  }
  appStore.set(queueAtom, (queue) => [...queue, ...fresh]);
  appStore.set(activeIdAtom, fresh[0].id);
  makeThumbs(fresh);
  return fresh.map((item) => item.id);
}

/** Formats the window cannot show; they get a PNG copy while they are open. */
export const needsView = (item: QueueItem) => /\.(tiff?|bmp|avif|heic|heif|hif)$/i.test(item.path);
export async function openView(item: QueueItem) {
  if (!needsView(item)) return;
  const view = await window.electron
    .invoke(ELECTRON_COMMANDS.PREPARE_INPUT, item.path)
    .catch(() => undefined);
  if (!view) patch(item.id, { view, note: "This photo could not be opened." });
  else if (view !== item.view) patch(item.id, { view });
}

/** Strip previews, a few at a time so a folder of large photos stays light. */
const thumbQueue: QueueItem[] = [];
let thumbJobs = 0;
function makeThumbs(items: QueueItem[]) {
  thumbQueue.push(...items);
  while (thumbJobs < 3 && thumbQueue.length > 0) {
    const item = thumbQueue.shift()!;
    thumbJobs++;
    window.electron
      .invoke(ELECTRON_COMMANDS.THUMBNAIL, item.path)
      .catch(() => null)
      .then((made: { src: string; width: number; height: number } | null) => {
        patch(
          item.id,
          made ? { thumb: made.src, width: made.width, height: made.height } : { thumb: undefined },
        );
        thumbJobs--;
        makeThumbs([]);
      });
  }
}

/** Add files and upscale them straight away (used by the watch folder). */
const autoIds: string[] = [];
export function addAndRun(paths: string[]) {
  autoIds.push(...addPaths(paths));
  drainAuto();
}
function drainAuto() {
  if (get(runningAtom) || autoIds.length === 0) return;
  runQueue(autoIds.splice(0)).then(drainAuto);
}

export function removeItem(id: string) {
  const queue = get(queueAtom);
  const index = queue.findIndex((item) => item.id === id);
  const next = queue.filter((item) => item.id !== id);
  appStore.set(queueAtom, next);
  if (get(activeIdAtom) === id) {
    appStore.set(activeIdAtom, next[Math.min(index, next.length - 1)]?.id ?? "");
  }
}

export function clearFinished() {
  const next = get(queueAtom).filter((item) => item.status !== "done");
  appStore.set(queueAtom, next);
  const active = get(activeIdAtom);
  if (!next.some((i) => i.id === active)) {
    appStore.set(activeIdAtom, next[0]?.id ?? "");
  }
}

export function retryFailed() {
  const failedIds = get(queueAtom)
    .filter((item) => item.status === "failed")
    .map((item) => item.id);
  if (failedIds.length > 0) runQueue(failedIds);
}

export const updateItem = patch;
