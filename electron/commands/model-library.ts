/**
 * UltraScale Model Library
 * Downloads extra models from the upscale/custom-models repository and keeps
 * both downloaded and bundled models in sync with their upstream files.
 */
import { app, ipcMain, net } from "electron";
import settings from "electron-settings";
import crypto from "crypto";
import fs from "fs";
import path from "path";
import { ELECTRON_COMMANDS } from "../../common/electron-commands";
import { getMainWindow } from "../main-window";
import {
  savedCustomModelsPath,
  setSavedCustomModelsPath,
} from "../utils/config-variables";
import { modelsPath } from "../utils/get-resource-paths";
import logit from "../utils/logit";

type RemoteFile = { name: string; sha: string; size: number; url: string };
type CacheEntry = { size: number; mtimeMs: number; sha: string };

// The two environment overrides exist only so the library can be tested
// against a local stand-in catalogue.
const SOURCES = {
  library:
    process.env.ULTRASCALE_TEST_LIBRARY_URL ??
    "https://api.github.com/repos/iyenice/ultrascale/contents/catalog/models",
  builtin:
    process.env.ULTRASCALE_TEST_BUILTIN_URL ??
    "https://api.github.com/repos/iyenice/ultrascale/contents/resources/models",
};
const DOWNLOAD_PREFIX =
  process.env.ULTRASCALE_TEST_DOWNLOAD_PREFIX ?? "https://raw.githubusercontent.com/";
const AUTO_KEY = "model-library-auto-update";
const LAST_KEY = "model-library-last-check";
const AUTO_EVERY = 6 * 3600 * 1000;
const NOTES: Record<string, string> = {
  "4x_NMKD-Siax_200k": "General purpose, good on clean or lightly compressed photos",
  "4x_NMKD-Superscale-SP_178000_G": "Clean real-world photos without artifacts",
  RealESRGAN_General_x4_v3: "Small and fast general model",
  RealESRGAN_General_WDN_x4_v3: "Small and fast general model, wider network",
  uniscale_restore: "General restoration, by Kim2091",
  "4xLSDIR": "General photos, by Phhofm",
  "4xLSDIRplusC": "General photos, handles compression, by Phhofm",
  "4xLSDIRCompactC3": "Compact and fast, by Phhofm",
  "4xNomos8kSC": "Photography, by Phhofm",
  "4xHFA2k": "Anime and illustration, by Phhofm",
  "realesr-animevideov3-x2": "Anime, native 2x",
  "realesr-animevideov3-x3": "Anime, native 3x",
  "realesr-animevideov3-x4": "Anime, native 4x",
  "unknown-2.0.1": "Sharp general model",
};

let busy = false;
let lastError: string | null = null;
let lastChecked: number | null = null;
let remote: { library: RemoteFile[]; builtin: RemoteFile[] } | null = null;

const cacheFile = () => path.join(app.getPath("userData"), "model-library-cache.json");
const defaultDir = () => path.join(app.getPath("userData"), "models");

function libraryDir(): string {
  if (savedCustomModelsPath && fs.existsSync(savedCustomModelsPath)) {
    return savedCustomModelsPath;
  }
  return defaultDir();
}

function readCache(): Record<string, CacheEntry> {
  try {
    return JSON.parse(fs.readFileSync(cacheFile(), "utf8"));
  } catch {
    return {};
  }
}
function writeCache(cache: Record<string, CacheEntry>) {
  try {
    fs.writeFileSync(cacheFile(), JSON.stringify(cache));
  } catch {}
}

/** Git blob SHA-1 of a local file: the same hash GitHub reports for it. */
function localSha(file: string, cache: Record<string, CacheEntry>): Promise<string | null> {
  return new Promise((resolve) => {
    let stat: fs.Stats;
    try {
      stat = fs.statSync(file);
    } catch {
      return resolve(null);
    }
    const hit = cache[file];
    if (hit && hit.size === stat.size && hit.mtimeMs === stat.mtimeMs) {
      return resolve(hit.sha);
    }
    const hash = crypto.createHash("sha1");
    hash.update(`blob ${stat.size}\0`);
    fs.createReadStream(file)
      .on("data", (chunk) => hash.update(chunk))
      .on("error", () => resolve(null))
      .on("end", () => {
        const sha = hash.digest("hex");
        cache[file] = { size: stat.size, mtimeMs: stat.mtimeMs, sha };
        resolve(sha);
      });
  });
}

async function fetchListing(url: string): Promise<RemoteFile[]> {
  const res = await net.fetch(url, {
    headers: {
      Accept: "application/vnd.github+json",
      "User-Agent": "UltraScale",
    },
  });
  if (res.status === 403 || res.status === 429)
    throw new Error("GitHub allows a limited number of checks per hour. Try again later.");
  if (!res.ok) throw new Error(`Catalogue request failed (${res.status})`);
  const items = (await res.json()) as any[];
  return items
    .filter(
      (i) =>
        i.type === "file" &&
        /^[\w.\-]+\.(bin|param)$/i.test(i.name) &&
        typeof i.download_url === "string" &&
        i.download_url.startsWith(DOWNLOAD_PREFIX),
    )
    .map((i) => ({ name: i.name, sha: i.sha, size: i.size, url: i.download_url }));
}

async function refreshRemote() {
  try {
    const [library, builtin] = await Promise.all([
      fetchListing(SOURCES.library),
      fetchListing(SOURCES.builtin),
    ]);
    remote = {
      library,
      builtin,
    };
    lastError = null;
    lastChecked = Date.now();
    settings.set(LAST_KEY, lastChecked).catch(() => {});
  } catch (error: any) {
    lastError = error?.message ?? String(error);
    logit("📚 Model Library: could not load catalogue: ", lastError);
  }
}

function sendProgress(payload: any) {
  getMainWindow()?.webContents.send(ELECTRON_COMMANDS.LIBRARY_PROGRESS, payload);
}

async function downloadFile(file: RemoteFile, dir: string, label: string) {
  fs.mkdirSync(dir, { recursive: true });
  const target = path.join(dir, file.name);
  const temp = `${target}.download`;
  const res = await net.fetch(file.url, { headers: { "User-Agent": "UltraScale" } });
  if (!res.ok || !res.body) throw new Error(`Download failed (${res.status}): ${file.name}`);
  const hash = crypto.createHash("sha1");
  hash.update(`blob ${file.size}\0`);
  const out = fs.createWriteStream(temp);
  let received = 0;
  let lastSent = 0;
  const reader = res.body.getReader();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      received += value.length;
      hash.update(value);
      if (!out.write(value)) await new Promise((r) => out.once("drain", r));
      if (Date.now() - lastSent > 200) {
        lastSent = Date.now();
        sendProgress({ label, file: file.name, received, total: file.size });
      }
    }
  } finally {
    await new Promise((r) => out.end(r));
  }
  if (received !== file.size || hash.digest("hex") !== file.sha) {
    fs.rmSync(temp, { force: true });
    throw new Error(`Downloaded file did not match the catalogue: ${file.name}`);
  }
  fs.renameSync(temp, target);
}

const modelId = (name: string) => name.substring(0, name.lastIndexOf("."));

function listLocalModels(dir: string): string[] {
  try {
    const ids = new Set<string>();
    for (const f of fs.readdirSync(dir)) {
      if (/\.(bin|param)$/i.test(f)) ids.add(modelId(f));
    }
    return [...ids];
  } catch {
    return [];
  }
}

function announce(dir: string) {
  const models = listLocalModels(dir);
  if (models.length === 0) return;
  setSavedCustomModelsPath(dir);
  getMainWindow()?.webContents.send(ELECTRON_COMMANDS.CUSTOM_MODEL_FILES_LIST, models);
}

async function getState() {
  if (!remote) await refreshRemote();
  const dir = libraryDir();
  const cache = readCache();
  const groups = new Map<string, RemoteFile[]>();
  for (const f of remote?.library ?? []) {
    const id = modelId(f.name);
    groups.set(id, [...(groups.get(id) ?? []), f]);
  }
  const models: any[] = [];
  for (const [id, files] of groups) {
    if (files.length < 2) continue;
    let present = 0;
    let stale = 0;
    for (const f of files) {
      const sha = await localSha(path.join(dir, f.name), cache);
      if (sha) present++;
      if (sha && sha !== f.sha) stale++;
    }
    models.push({
      id,
      note: NOTES[id] ?? "",
      size: files.reduce((a, f) => a + f.size, 0),
      installed: present === files.length,
      updateAvailable: present === files.length && stale > 0,
    });
  }
  let builtinUpdates = 0;
  for (const f of remote?.builtin ?? []) {
    const sha = await localSha(path.join(modelsPath, f.name), cache);
    if (sha && sha !== f.sha) builtinUpdates++;
  }
  writeCache(cache);
  const auto = (await settings.get(AUTO_KEY)) !== false;
  return { dir, models, builtinUpdates, auto, busy, error: lastError, lastChecked };
}

async function withLock<T>(fn: () => Promise<T>) {
  if (busy) return getState();
  busy = true;
  try {
    await fn();
    lastError = null;
  } catch (error: any) {
    lastError = error?.message ?? String(error);
    logit("📚 Model Library error: ", lastError);
  } finally {
    busy = false;
    sendProgress(null);
  }
  const state = await getState();
  announce(state.dir);
  return state;
}

async function downloadModel(id: string) {
  const files = (remote?.library ?? []).filter((f) => modelId(f.name) === id);
  if (files.length < 2) throw new Error(`Model not in catalogue: ${id}`);
  // .param first so a model never shows up with weights but no definition
  files.sort((a, b) => a.size - b.size);
  for (const f of files) await downloadFile(f, libraryDir(), id);
  logit("📚 Model Library: installed ", id);
}

/** Re-download any installed file whose upstream copy changed. Returns the count. */
async function updateInstalled(): Promise<number> {
  await refreshRemote();
  if (!remote) return 0;
  const cache = readCache();
  let updated = 0;
  const jobs: [RemoteFile[], string][] = [
    [remote.library, libraryDir()],
    [remote.builtin, modelsPath],
  ];
  for (const [files, dir] of jobs) {
    for (const f of files) {
      const sha = await localSha(path.join(dir, f.name), cache);
      if (sha && sha !== f.sha) {
        await downloadFile(f, dir, modelId(f.name));
        updated++;
      }
    }
  }
  writeCache(cache);
  if (updated > 0) logit(`📚 Model Library: updated ${updated} model file(s)`);
  return updated;
}

export function registerModelLibrary() {
  ipcMain.handle(ELECTRON_COMMANDS.LIBRARY_GET, async (_e, refresh?: boolean) => {
    if (refresh) await refreshRemote();
    else if (!remote && !busy)
      // the start-up check may have been skipped: fill the page in the background
      refreshRemote().then(async () =>
        getMainWindow()?.webContents.send(ELECTRON_COMMANDS.LIBRARY_CHANGED, await getState()),
      );
    return getState();
  });
  ipcMain.handle(ELECTRON_COMMANDS.LIBRARY_DOWNLOAD, (_e, id: string) =>
    withLock(() => downloadModel(id)),
  );
  ipcMain.handle(ELECTRON_COMMANDS.LIBRARY_DOWNLOAD_ALL, () =>
    withLock(async () => {
      const state = await getState();
      for (const m of state.models) if (!m.installed) await downloadModel(m.id);
    }),
  );
  ipcMain.handle(ELECTRON_COMMANDS.LIBRARY_REMOVE, (_e, id: string) =>
    withLock(async () => {
      const files = (remote?.library ?? []).filter((f) => modelId(f.name) === id);
      for (const f of files) fs.rmSync(path.join(libraryDir(), f.name), { force: true });
    }),
  );
  ipcMain.handle(ELECTRON_COMMANDS.LIBRARY_UPDATE_ALL, () =>
    withLock(async () => {
      await updateInstalled();
    }),
  );
  ipcMain.handle(ELECTRON_COMMANDS.LIBRARY_SET_AUTO, async (_e, value: boolean) => {
    await settings.set(AUTO_KEY, !!value);
    return getState();
  });

  // Automatic update shortly after launch, once the saved models folder is known.
  app.whenReady().then(() => {
    setTimeout(async () => {
      if ((await settings.get(AUTO_KEY)) === false) return;
      // Pick up models downloaded earlier even if no custom folder was chosen.
      if (!savedCustomModelsPath) announce(defaultDir());
      const last = Number(await settings.get(LAST_KEY)) || 0;
      if (Date.now() - last < AUTO_EVERY && Date.now() >= last) return;
      const state = await withLock(async () => {
        await updateInstalled();
      });
      getMainWindow()?.webContents.send(ELECTRON_COMMANDS.LIBRARY_CHANGED, state);
    }, 8000);
  });
}
