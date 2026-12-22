/**
 * Runs the file list through the engine one image at a time and keeps each
 * item's status and progress up to date.
 */
import { ELECTRON_COMMANDS } from "@common/electron-commands";
import { appStore } from "@/atoms/store";
import { logAtom } from "@/atoms/log-atom";
import { UpscaleJob } from "@common/types/types";
import { faceSpeed, learn, learnModel, loadSpeedMs, makePlan, modelKnown, StepId, Tracker } from "./progress";
import {
  faceDetailedAtom,
  faceDeviceAtom,
  faceFidelityAtom,
  faceGpuIdAtom,
  faceModelAtom,
  faceStrengthAtom,
  activeIdAtom,
  extraFormatAtom,
  noiseAtom,
  QueueItem,
  queueAtom,
  runningAtom,
  stoppingAtom,
} from "@/atoms/queue-atom";
import {
  compressionAtom,
  copyMetadataAtom,
  customWidthAtom,
  doubleUpscaleAtom,
  gpuIdAtom,
  overwriteAtom,
  savedOutputPathAtom,
  saveImageAsAtom,
  scaleAtom,
  selectedModelIdAtom,
  tileSizeAtom,
  ttaModeAtom,
  turnOffNotificationsAtom,
  useCustomWidthAtom,
  userStatsAtom,
} from "@/atoms/user-settings-atom";

type Plan = { file: string; work: string; done: boolean; error?: string };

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
const invoke = (command: string, payload?: any) => window.electron.invoke(command, payload);

/** Ends work on an item; `stopped` puts it back in line. */
class Ended extends Error {
  constructor(readonly stopped: boolean, note = "") {
    super(note);
  }
}
const goOn = () => {
  if (stopRequested) throw new Ended(true);
};

export function wireRunner() {
  if (wired || typeof window === "undefined") return;
  wired = true;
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
  window.electron.on(ELECTRON_COMMANDS.UPSCALE_PROGRESS, (_: any, fraction: number) => {
    if (tracker?.step === "upscale") tracker.report(fraction);
  });
}

/** Crops via sharp in the main process so huge images never freeze the UI. */
async function cropToFile(item: QueueItem, onWhite = false): Promise<string> {
  return window.electron.invoke(ELECTRON_COMMANDS.CROP_IMAGE, {
    path: item.path,
    crop: item.crop!,
    name: item.name,
    onWhite,
  });
}
const prepare = (item: QueueItem, onWhite: boolean): Promise<string> =>
  item.crop
    ? cropToFile(item, onWhite)
    : invoke(ELECTRON_COMMANDS.PREPARE_INPUT, { path: item.path, onWhite });
/** JPG knows no transparency, so what is see-through becomes white. */
const needsWhite = () => (get(extraFormatAtom) || get(saveImageAsAtom)) === "jpg";

/** Makes one result, or finds the one made earlier. Throws `Ended` when it cannot. */
async function runOne(item: QueueItem, redo: boolean, next?: QueueItem): Promise<void> {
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
  let source = "";
  const model = get(selectedModelIdAtom);
  const engine = model.startsWith("engine:") ? model.slice(7) : null;
  const extra = get(extraFormatAtom);
  const twice = !engine && get(doubleUpscaleAtom);
  const gpuId = get(gpuIdAtom);
  const customWidth = get(useCustomWidthAtom) && get(customWidthAtom) > 0 ? get(customWidthAtom) : 0;
  const scale = get(scaleAtom);
  const factor = parseInt(scale) || 4;
  const compression = get(compressionAtom);
  const tile = get(tileSizeAtom) ? Math.max(32, get(tileSizeAtom)!) : null; // the engine's smallest
  const started = Date.now();
  const faceModel = get(faceModelAtom);
  const face = {
    model: faceModel,
    strength: get(faceStrengthAtom),
    fidelity: faceModel === "codeformer" ? get(faceFidelityAtom) : undefined,
    detailed: get(faceDetailedAtom),
  };
  const known = !!item.width && !!item.height;
  const baseW = Math.max(1, (item.width || 1000) * (item.crop?.w ?? 1));
  const baseH = Math.max(1, (item.height || 1000) * (item.crop?.h ?? 1));
  const outW = customWidth || baseW * factor * (twice ? factor : 1);
  const outH = (outW * baseH) / baseW;
  const outMP = Math.max(0.05, (outW * outH) / 1e6);
  const passes = (twice ? 2 : 1) * (get(ttaModeAtom) ? 8 : 1);

  // AVIF and JPEG XL are made from a PNG that is first written to the temp
  // folder (the drawn-art engines can write AVIF directly). So are JPG and
  // WEBP with faces: otherwise they would lose quality twice.
  const wanted = extra || get(saveImageAsAtom);
  const viaTemp =
    extra === "jxl" || (extra === "avif" && !engine) || (faceModel !== "off" && wanted !== "png");
  const format = viaTemp ? "png" : wanted;
  const plan = async (withFaces: boolean, again = redo || get(overwriteAtom)): Promise<Plan> => {
    const made: Plan = await invoke(ELECTRON_COMMANDS.PLAN_RESULT, {
      source: item.path,
      folder: get(savedOutputPathAtom) || "",
      label:
        (item.crop ? "_crop" : "") +
        "_ultrascale_" +
        (customWidth ? `${customWidth}px_` : `${scale}x_`) +
        (twice ? "twice_" : "") +
        (engine ?? model) +
        (withFaces ? `_${faceModel}` : ""),
      ext: wanted,
      settings: {
        model,
        size: customWidth || scale,
        twice,
        crop: item.crop,
        tta: get(ttaModeAtom),
        tile,
        noise: engine ? get(noiseAtom) : undefined,
        quality: wanted !== "png" ? compression : undefined,
        metadata: get(copyMetadataAtom),
        face: withFaces ? face : undefined,
      },
      redo: again,
      width: known ? Math.round(outW) : 0,
      height: known ? Math.round(outH) : 0,
    });
    if (made.error) throw new Ended(false, made.error);
    return made;
  };

  const cleared = { stage: undefined, step: undefined, detail: undefined, remaining: null };
  const succeed = async (output: string, more: Partial<QueueItem>) => {
    const info = await invoke(ELECTRON_COMMANDS.FILE_INFO, output).catch(() => null);
    patch(item.id, {
      status: "done",
      progress: 100,
      ...cleared,
      output,
      outWidth: info?.width || undefined,
      outHeight: info?.height || undefined,
      outSize: info?.size || undefined,
      source: (item.crop && source) || undefined,
      ...more,
    });
  };

  let result = await plan(faceModel !== "off");
  if (result.done) {
    // only a cropped photo needs its part again, to show it beside the result
    if (item.crop) source = await cropToFile(item).catch(() => "");
    return succeed(result.file, {
      note: "Used existing output file (turn on Redo existing results to reprocess).",
    });
  }
  try {
    source = await prepare(item, needsWhite());
    goOn();
  } catch (error) {
    await invoke(ELECTRON_COMMANDS.DISCARD_RESULT, result.work);
    throw error instanceof Ended ? error : new Ended(false, "Could not read the image.");
  }
  // While this one is upscaled, the processor is free to get the next one ready.
  if (next && !next.crop) prepare(next, needsWhite()).catch(() => {});
  let faceLoad = false;
  if (faceModel !== "off") {
    const state = await invoke(ELECTRON_COMMANDS.FACE_GET_STATE);
    faceLoad = !(state?.status === "ready" && state?.model === faceModel);
  }
  tracker = new Tracker(
    makePlan({ model, outMP, passes, faces: faceModel !== "off", faceLoad, save: viaTemp }),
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
  let picture = result.work; // file the upscaled picture is in, until it gets its name
  try {
    if (viaTemp) picture = await invoke(ELECTRON_COMMANDS.TEMP_FILE, "png");
    goOn();
    const upscaleStarted = Date.now();
    const job: UpscaleJob = {
      imagePath: source,
      metadataFrom: item.path,
      copyMetadata: get(copyMetadataAtom),
      model,
      engine: engine as UpscaleJob["engine"],
      twice,
      scale,
      customWidth: customWidth ? String(customWidth) : null,
      format,
      compression: String(compression),
      gpuId: gpuId || null,
      tileSize: tile,
      ttaMode: get(ttaModeAtom),
      noise: get(noiseAtom),
    };
    const made = await invoke(ELECTRON_COMMANDS.UPSCALE, { job, work: picture });
    goOn();
    if (!made.ok) throw new Ended(false, made.error || "The engine stopped with an error.");
    learn("upscaleMsPerMP", (Date.now() - upscaleStarted) / (outMP * passes));
    learnModel(model, (Date.now() - upscaleStarted) / (outMP * passes));

    let note: string | undefined;
    if (faceModel !== "off") {
      local.begin("faces");
      const facesStarted = Date.now();
      const restored = await invoke(ELECTRON_COMMANDS.FACE_RESTORE, {
        file: picture,
        ...face,
        temporary: viaTemp,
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
      } else if (restored?.ok) {
        note = "No faces were found to restore.";
      } else {
        // The upscaled picture is kept, but not under the name of a restored one.
        note = `Upscaled, but faces were not restored: ${restored?.error ?? "unknown error"}`;
        if (viaTemp) goOn();
        const plain = await plan(false, true);
        await invoke(ELECTRON_COMMANDS.DISCARD_RESULT, plain.work);
        result = { ...plain, work: result.work };
      }
    }

    let preview: string | undefined;
    if (viaTemp) {
      goOn();
      local.begin("save");
      const saveStarted = Date.now();
      const saved = await invoke(ELECTRON_COMMANDS.CONVERT_OUTPUT, {
        input: picture,
        work: result.work,
        format: wanted,
        compression,
      });
      goOn();
      if (!saved.ok) throw new Ended(false, saved.error || "Could not convert the result.");
      learn("saveMsPerMP", (Date.now() - saveStarted) / (outMP * 4));
      if (extra === "jxl") preview = picture;
    }
    const named = await invoke(ELECTRON_COMMANDS.FINISH_RESULT, result);
    if (!named.ok) throw new Ended(false, named.error);
    goOn();
    await succeed(named.file, { note, preview });
    const took = Date.now() - started;
    appStore.set(userStatsAtom, (prev) => ({
      ...prev,
      totalUpscales: prev.totalUpscales + 1,
      imageUpscales: prev.imageUpscales + 1,
      lastUsedAt: started,
      lastUpscaleDuration: took,
      averageUpscaleTime:
        (prev.averageUpscaleTime * prev.totalUpscales + took) / (prev.totalUpscales + 1),
    }));
  } catch (error) {
    await invoke(ELECTRON_COMMANDS.DISCARD_RESULT, result.work);
    if (viaTemp && picture !== result.work) await invoke(ELECTRON_COMMANDS.DISCARD_RESULT, picture);
    throw error;
  } finally {
    clearInterval(ticker);
    if (tracker === local) tracker = null;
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
  let done = 0;
  let failed = 0;
  for (const id of wanted) {
    if (stopRequested) break;
    const item = get(queueAtom).find((entry) => entry.id === id);
    if (!item) continue;
    if (many) appStore.set(activeIdAtom, id);
    try {
      const later = wanted[wanted.indexOf(id) + 1];
      await runOne(item, redo, get(queueAtom).find((entry) => entry.id === later));
      done++;
    } catch (error: any) {
      tracker = null;
      const stopped = error instanceof Ended && error.stopped;
      const note = String(error?.message ?? error).slice(0, 240);
      patch(id, {
        status: stopped ? "waiting" : "failed",
        progress: 0,
        stage: undefined,
        step: undefined,
        detail: undefined,
        remaining: null,
        note: stopped ? undefined : note,
      });
      if (stopped) break;
      failed++;
      appStore.set(logAtom, (log: string[]) => [...log.slice(-499), `Failed: ${item.name}: ${note}`]);
    }
  }
  appStore.set(runningAtom, false);
  appStore.set(stoppingAtom, false);
  if (!stopRequested && done + failed > 0 && !get(turnOffNotificationsAtom)) {
    const count = (n: number) => `${n} image${n === 1 ? "" : "s"}`;
    window.electron.send(
      ELECTRON_COMMANDS.NOTIFY,
      failed === 0 ? `${count(done)} upscaled.` : `${count(done)} upscaled, ${count(failed)} failed.`,
    );
  }
  // photos from the watch folder that came in meanwhile; Stop means stop
  if (stopRequested) autoIds.length = 0;
  else drainAuto();
}

export function stopQueue() {
  stopRequested = true;
  appStore.set(stoppingAtom, true);
  window.electron.send(ELECTRON_COMMANDS.FACE_CANCEL, null);
  window.electron.send(ELECTRON_COMMANDS.STOP, null);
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
    .invoke(ELECTRON_COMMANDS.PREPARE_INPUT, { path: item.path })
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
  runQueue(autoIds.splice(0));
}

/** Milliseconds the given photos should take, or null while that is unknown. */
export function estimate(items: QueueItem[]): number | null {
  const model = get(selectedModelIdAtom);
  if (items.length === 0 || !modelKnown(model) || items.some((i) => !i.width || !i.height)) return null;
  const twice = !model.startsWith("engine:") && get(doubleUpscaleAtom);
  const factor = parseInt(get(scaleAtom)) || 4;
  const fixed = get(useCustomWidthAtom) ? get(customWidthAtom) : 0;
  const faces = get(faceModelAtom) !== "off";
  const wanted = get(extraFormatAtom) || get(saveImageAsAtom);
  return items.reduce((sum, item) => {
    const w = item.width! * (item.crop?.w ?? 1);
    const h = item.height! * (item.crop?.h ?? 1);
    const outW = fixed || w * factor * (twice ? factor : 1);
    const steps = makePlan({
      model,
      outMP: (outW * outW * h) / w / 1e6,
      passes: (twice ? 2 : 1) * (get(ttaModeAtom) ? 8 : 1),
      faces,
      save: wanted !== "png" && (faces || wanted === "avif" || wanted === "jxl"),
    });
    return sum + steps.reduce((ms, step) => ms + step.expectedMs, 0);
  }, 0);
}

export function clearAll() {
  appStore.set(queueAtom, []);
  appStore.set(activeIdAtom, "");
}

/** Photos that were not finished are kept, so closing the app loses no list. */
const LIST = "unfinishedPhotos";
type Kept = { path: string; crop?: QueueItem["crop"] };
export async function restoreList() {
  let kept: Kept[] = [];
  try {
    kept = JSON.parse(localStorage.getItem(LIST) ?? "[]");
  } catch {}
  // Should one of them crash the window, the next start must not open it again.
  localStorage.removeItem(LIST);
  if (kept.length > 0) {
    const there: string[] = await invoke(ELECTRON_COMMANDS.EXPAND_PATHS, kept.map((k) => k.path));
    addPaths(there);
    get(queueAtom).forEach((item) => {
      const crop = kept.find((k) => k.path === item.path)?.crop;
      if (crop) patch(item.id, { crop });
    });
  }
  let last = "";
  let settled = false;
  const save = () => {
    if (!settled) return;
    // this runs on every progress step, so only real changes are written
    const now = JSON.stringify(
      get(queueAtom).filter((i) => i.status !== "done").map(({ path, crop }): Kept => ({ path, crop })),
    );
    if (now !== last) localStorage.setItem(LIST, (last = now));
  };
  const begin = () => {
    settled = true;
    save();
  };
  appStore.sub(queueAtom, save);
  setTimeout(begin, 3000);
  window.addEventListener("beforeunload", begin);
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
