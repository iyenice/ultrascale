import React, { useEffect, useRef, useState } from "react";
import { FaceDevice, faceDeviceAtom, faceGpuIdAtom } from "@/atoms/queue-atom";
import { useAtom, useAtomValue } from "jotai";
import {
  compressionAtom,
  copyMetadataAtom,
  customModelsPathAtom,
  customWidthAtom,
  gpuIdAtom,
  overwriteAtom,
  rememberOutputFolderAtom,
  savedOutputPathAtom,
  saveImageAsAtom,
  scaleAtom,
  tileSizeAtom,
  ttaModeAtom,
  turnOffNotificationsAtom,
  useCustomWidthAtom,
  userStatsAtom,
} from "@/atoms/user-settings-atom";
import { logAtom } from "@/atoms/log-atom";
import { ELECTRON_COMMANDS } from "@common/electron-commands";
import { ImageFormat } from "@/lib/valid-formats";
import useSystemInfo from "@/components/hooks/use-system-info";
import useAppVersion from "@/components/hooks/use-app-version";
import {
  Card,
  Choice,
  Field,
  fieldClass,
  GhostButton,
  Row,
  Segmented,
  Toggle,
} from "./ui-kit";

const duration = (ms: number) => {
  const s = ms / 1000;
  if (!s) return "–";
  if (s < 60) return `${s.toFixed(1)} s`;
  return `${Math.floor(s / 60)} min ${Math.round(s % 60)} s`;
};

const GPU_VENDORS: Record<number, string> = {
  0x10de: "NVIDIA",
  0x8086: "Intel",
  0x1002: "AMD",
};

type GpuEntry = { index: number; name: string; vendorId: number; vramMB?: number; discrete: boolean };

const fmtGpu = (g: GpuEntry) =>
  g.vramMB && g.vramMB >= 512 ? `${g.name} (${(g.vramMB / 1024).toFixed(1)} GB)` : g.name;

const aboutRows = (info: any, gpus: GpuEntry[]): [string, string][] => {
  const gpuText =
    gpus.length > 0
      ? gpus.map(fmtGpu).join(" · ")
      : info?.gpu
        ? info.gpu.deviceString ||
          GPU_VENDORS[info.gpu.vendorId] ||
          (info.gpu.vendorId ? `Vendor ${info.gpu.vendorId}` : "Unknown")
        : "…";
  return [
    ["Processor", info ? `${info.model}, ${info.cpuCount} threads` : "…"],
    ["Graphics", gpuText],
    ["System", info ? `${info.platform} ${info.release} (${info.arch})` : "…"],
  ];
};

const SettingsPage = () => {
  const [saveImageAs, setSaveImageAs] = useAtom(saveImageAsAtom);
  const [compression, setCompression] = useAtom(compressionAtom);
  const [remember, setRemember] = useAtom(rememberOutputFolderAtom);
  const [, setOutputPath] = useAtom(savedOutputPathAtom);
  const [overwrite, setOverwrite] = useAtom(overwriteAtom);
  const [copyMetadata, setCopyMetadata] = useAtom(copyMetadataAtom);
  const [quiet, setQuiet] = useAtom(turnOffNotificationsAtom);
  const [gpuId, setGpuId] = useAtom(gpuIdAtom);
  const [tileSize, setTileSize] = useAtom(tileSizeAtom);
  const [tta, setTta] = useAtom(ttaModeAtom);
  const [faceDevice, setFaceDevice] = useAtom(faceDeviceAtom);
  const [faceGpuId, setFaceGpuId] = useAtom(faceGpuIdAtom);
  const [useCustomWidth, setUseCustomWidth] = useAtom(useCustomWidthAtom);
  const [customWidth, setCustomWidth] = useAtom(customWidthAtom);
  const [scale, setScale] = useAtom(scaleAtom);
  const [customModelsPath, setCustomModelsPath] = useAtom(customModelsPathAtom);
  const stats = useAtomValue(userStatsAtom);
  const logData = useAtomValue(logAtom);
  const { systemInfo } = useSystemInfo();
  const version = useAppVersion();
  const [copied, setCopied] = useState(false);
  const [menu, setMenu] = useState({ supported: true, enabled: false, stale: false });
  const [watch, setWatch] = useState({ folder: "", enabled: false, missing: false });
  const [gpus, setGpus] = useState<GpuEntry[]>([]);

  /** null while the engine is being asked */
  const [cards, setCards] = useState<{ index: number; name: string }[] | null>(null);

  useEffect(() => {
    window.electron.invoke(ELECTRON_COMMANDS.GET_ENGINE_CARDS).then(setCards);
    window.electron.invoke(ELECTRON_COMMANDS.CONTEXT_MENU_GET).then(setMenu);
    window.electron.invoke(ELECTRON_COMMANDS.WATCH_GET).then(setWatch);
    window.electron
      .invoke(ELECTRON_COMMANDS.GET_GPUS)
      .then((list: GpuEntry[]) => Array.isArray(list) && setGpus(list))
      .catch(() => {});
  }, []);
  const logRef = useRef<HTMLPreElement>(null);

  useEffect(() => {
    if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight;
  }, [logData]);

  const lossy = saveImageAs !== "png";

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-8 px-8 py-10">
        <div>
          <h1 className="font-display text-2xl font-bold">Settings</h1>
          <p className="mt-1 text-sm text-base-content/55">
            Everything is saved in the data folder beside UltraScale.exe.
          </p>
        </div>

        <Card title="Output">
          <Row title="File format" description="Format of the upscaled image.">
            <Segmented<ImageFormat>
              value={saveImageAs}
              onChange={setSaveImageAs}
              options={[
                { value: "png", label: "PNG" },
                { value: "jpg", label: "JPG" },
                { value: "webp", label: "WEBP" },
              ]}
            />
          </Row>
          <Row
            title={`Compression ${lossy ? `${compression}%` : ""}`}
            description={
              lossy
                ? "Higher values give smaller files and lower quality."
                : "PNG is lossless. Switch to JPG or WEBP to compress."
            }
          >
            <Field
              type="range"
              min={0}
              max={100}
              disabled={!lossy}
              value={compression}
              onChange={(e) => setCompression(Number(e.target.value))}
              className="range range-secondary range-xs w-44"
            />
          </Row>
          <Row
            title="Redo existing results"
            description="Upscale again even when an output file with the same settings already exists."
          >
            <Toggle checked={overwrite} onChange={setOverwrite} />
          </Row>
          <Row
            title="Keep photo metadata"
            description={
              copyMetadata && saveImageAs !== "jpg"
                ? "Camera data survives best in JPG. Some of it may be lost in this format."
                : "Copy camera and date information to the upscaled file."
            }
          >
            <Toggle checked={copyMetadata} onChange={setCopyMetadata} />
          </Row>
          <Row
            title="Notify when finished"
            description="Show a Windows notification when the list is finished."
          >
            <Toggle checked={!quiet} onChange={(value) => setQuiet(!value)} />
          </Row>
        </Card>

        <Card title="Processing">
          <Row
            title="Graphics card"
            description={
              cards === null
                ? "Asking the upscaler which cards it can use…"
                : "Auto lets the upscaler choose, normally the fastest card."
            }
          >
            <Choice
              value={gpuId}
              onChange={(e) => setGpuId(e.target.value)}
              className={`${fieldClass} max-w-[260px]`}
            >
              <option value="">Auto</option>
              {(cards ?? []).map((card) => (
                <option key={card.index} value={String(card.index)}>
                  {card.name}
                </option>
              ))}
              {(cards ?? []).length > 1 && (
                <option value={cards!.map((c) => c.index).join(",")}>All cards together</option>
              )}
              {gpuId && !(cards ?? []).some((c) => String(c.index) === gpuId) &&
                gpuId !== (cards ?? []).map((c) => c.index).join(",") && (
                  <option value={gpuId}>Card {gpuId}{cards ? " (not found)" : ""}</option>
                )}
            </Choice>
          </Row>
          <Row
            title="Tile size"
            description="Smaller tiles use less video memory and take longer. 32 or more; empty means automatic."
          >
            <Field
              type="number"
              min={0}
              placeholder="Auto"
              value={tileSize ?? ""}
              onChange={(e) =>
                setTileSize(e.target.value ? parseInt(e.target.value) : null)
              }
              className={`${fieldClass} w-24`}
            />
          </Row>
          <Row
            title="Face restoration runs on"
            description={
              faceDevice === "auto"
                ? "Tries the graphics card and moves to the processor if the card fails or stops responding."
                : faceDevice === "gpu"
                  ? "Always the graphics card. Fastest, but stops with an error if the card can't do it."
                  : "Always the processor. Slower, but works on every PC."
            }
          >
            <Segmented<FaceDevice>
              value={faceDevice}
              onChange={setFaceDevice}
              options={[
                { value: "auto", label: "Auto" },
                { value: "gpu", label: "Graphics card" },
                { value: "cpu", label: "Processor" },
              ]}
            />
          </Row>
          {faceDevice !== "cpu" && gpus.length > 1 && (
            <Row
              title="Face restoration GPU"
              description="Auto prefers your dedicated graphics card (NVIDIA or AMD) over integrated graphics."
            >
              <Choice
                value={String(faceGpuId)}
                onChange={(e) => setFaceGpuId(Number(e.target.value))}
                className={`${fieldClass} max-w-[260px]`}
              >
                <option value="-1">Auto (prefer dedicated)</option>
                {gpus.map((g) => (
                  <option key={g.index} value={String(g.index)}>
                    {g.index}: {fmtGpu(g)}
                  </option>
                ))}
              </Choice>
            </Row>
          )}
          <Row
            title="Extra quality pass"
            description="Processes each image eight ways and averages them. Much slower, slightly cleaner."
          >
            <Toggle checked={tta} onChange={setTta} />
          </Row>
        </Card>

        <Card title="Windows">
          <Row
            title="Watch folder"
            description={
              watch.missing
                ? `${watch.folder} cannot be found. Connect the drive or choose another folder.`
                : watch.folder
                ? `${watch.folder}. New images there are upscaled automatically while UltraScale is open.`
                : "Pick a folder. New images dropped into it are upscaled automatically while UltraScale is open."
            }
          >
            <GhostButton
              onClick={async () =>
                setWatch(await window.electron.invoke(ELECTRON_COMMANDS.WATCH_PICK))
              }
            >
              Choose folder
            </GhostButton>
            <Toggle
              checked={watch.enabled && !!watch.folder}
              onChange={async (value) =>
                setWatch(await window.electron.invoke(ELECTRON_COMMANDS.WATCH_SET, value))
              }
            />
          </Row>
          <Row
            title="Right-click entry in Explorer"
            description={
              !menu.supported
                ? "Only available on Windows."
                : menu.stale
                  ? "The entry points at an older location of this folder. Switch it off and on again to repair it."
                  : 'Adds "Upscale with UltraScale" to image files. This writes to the Windows registry, outside the app folder; switching it off removes it again.'
            }
          >
            <Toggle
              checked={menu.enabled}
              onChange={async (value) =>
                menu.supported &&
                setMenu(await window.electron.invoke(ELECTRON_COMMANDS.CONTEXT_MENU_SET, value))
              }
            />
          </Row>
        </Card>

        <Card title="Your own models">
          <Row
            title="Models folder"
            description={
              customModelsPath ||
              'A folder named "models" holding .bin and .param files. Downloads from the Models page go here too.'
            }
          >
            <GhostButton
              onClick={async () => {
                const path = await window.electron.invoke(
                  ELECTRON_COMMANDS.SELECT_CUSTOM_MODEL_FOLDER,
                );
                if (path) {
                  setCustomModelsPath(path);
                  window.electron.send(ELECTRON_COMMANDS.GET_MODELS_LIST, path);
                }
              }}
            >
              Choose folder
            </GhostButton>
          </Row>
        </Card>

        <section className="flex flex-col gap-3">
          <h2 className="font-display text-sm font-semibold text-base-content/60">
            Activity
          </h2>
          <div className="grid grid-cols-4 gap-3">
            {[
              ["Images upscaled", String(stats.totalUpscales ?? 0)],
              ["Batches", String(stats.batchUpscales ?? 0)],
              ["Average time", duration(stats.averageUpscaleTime)],
              ["Last run", duration(stats.lastUpscaleDuration)],
            ].map(([label, value]) => (
              <div
                key={label}
                className="rounded-2xl border border-neutral/60 bg-base-100 px-5 py-4"
              >
                <p className="font-display text-2xl font-bold">{value}</p>
                <p className="mt-1 text-xs text-base-content/55">{label}</p>
              </div>
            ))}
          </div>
        </section>

        <section className="flex flex-col gap-3">
          <div className="flex items-center justify-between">
            <h2 className="font-display text-sm font-semibold text-base-content/60">
              Log
            </h2>
            <GhostButton
              onClick={() => {
                navigator.clipboard.writeText(logData.join("\n"));
                setCopied(true);
                setTimeout(() => setCopied(false), 1500);
              }}
            >
              {copied ? "Copied" : "Copy log"}
            </GhostButton>
          </div>
          <pre
            ref={logRef}
            className="h-48 select-text overflow-auto whitespace-pre-wrap break-all rounded-2xl border border-neutral/60 bg-base-200 p-4 font-mono text-xs leading-relaxed text-base-content/70"
          >
            {logData.length ? logData.join("\n") : "Nothing logged yet."}
          </pre>
        </section>

        <Card title="About">
          <Row title="UltraScale" description={`Version ${version ?? ""}`} />
          {aboutRows(systemInfo, gpus).map(([key, value]) => (
            <div
              key={key}
              className="flex h-10 items-center justify-between gap-6 px-5 text-xs"
            >
              <span className="text-base-content/55">{key}</span>
              <span className="min-w-0 truncate text-right">{value}</span>
            </div>
          ))}
          <Row
            title="Reset all settings"
            description="Clears every preference and restarts the window. Downloaded models stay."
          >
            <GhostButton
              onClick={() => {
                if (confirm("Reset all UltraScale settings?")) {
                  localStorage.clear();
                  location.reload();
                }
              }}
            >
              Reset
            </GhostButton>
          </Row>
        </Card>
      </div>
    </div>
  );
};

export default SettingsPage;
