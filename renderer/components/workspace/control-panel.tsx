import React, { useEffect, useState } from "react";
import FaceControl from "./face-control";
import { useAtom, useAtomValue } from "jotai";
import { ELECTRON_COMMANDS } from "@common/electron-commands";
import {
  activeIdAtom,
  ENGINE_MODELS,
  enginesAtom,
  extraFormatAtom,
  noiseAtom,
  Preset,
  presetsAtom,
  printSizeAtom,
  targetWidthAtom,
  queueAtom,
  runningAtom,
  stoppingAtom,
  SizeMode,
  sizeModeAtom,
} from "@/atoms/queue-atom";
import {
  compressionAtom,
  customWidthAtom,
  doubleUpscaleAtom,
  savedOutputPathAtom,
  saveImageAsAtom,
  scaleAtom,
  selectedModelIdAtom,
  useCustomWidthAtom,
} from "@/atoms/user-settings-atom";
import { ImageFormat } from "@/lib/valid-formats";
import ModelPicker from "@/components/model-picker";
import CompareModels from "@/components/compare-models";
import { fieldClass, Segmented, Toggle } from "@/components/ui-kit";
import { estimate, runQueue, stopQueue, updateItem } from "./runner";
import { faceModelAtom } from "@/atoms/queue-atom";
import { ttaModeAtom } from "@/atoms/user-settings-atom";

const label = "text-xs font-semibold tracking-[0.08em] text-base-content/60";

const inWords = (ms: number) => {
  const s = Math.max(1, Math.round(ms / 1000));
  if (s < 90) return `${s} s`;
  const m = Math.round(s / 60);
  return m < 90 ? `${m} min` : `${(m / 60).toFixed(1)} hours`;
};

const ControlPanel = () => {
  const queue = useAtomValue(queueAtom);
  const activeId = useAtomValue(activeIdAtom);
  const running = useAtomValue(runningAtom);
  const stopping = useAtomValue(stoppingAtom);
  const [model, setModel] = useAtom(selectedModelIdAtom);
  const [scale, setScale] = useAtom(scaleAtom);
  const [twice, setTwice] = useAtom(doubleUpscaleAtom);
  const [sizeMode, setSizeMode] = useAtom(sizeModeAtom);
  const [print, setPrint] = useAtom(printSizeAtom);
  const [customWidth, setCustomWidth] = useAtom(customWidthAtom);
  const [, setUseCustomWidth] = useAtom(useCustomWidthAtom);
  const [format, setFormat] = useAtom(saveImageAsAtom);
  const [compression, setCompression] = useAtom(compressionAtom);
  const [outputPath, setOutputPath] = useAtom(savedOutputPathAtom);
  const [presets, setPresets] = useAtom(presetsAtom);
  const [extra, setExtra] = useAtom(extraFormatAtom);
  const [noise, setNoise] = useAtom(noiseAtom);
  const engines = useAtomValue(enginesAtom);
  const isEngine = model in ENGINE_MODELS;
  const jxlReady = !!engines?.engines.find((e) => e.id === "jxl")?.installed;
  const [presetName, setPresetName] = useState("");
  const [naming, setNaming] = useState<string | null>(null);
  const [comparing, setComparing] = useState(false);
  const [widthDraft, setWidthDraft] = useAtom(targetWidthAtom);

  const active = queue.find((item) => item.id === activeId) ?? null;
  const todo = queue.filter((item) => item.status !== "done");
  const done = queue.length - todo.length;
  const printWidth = Math.max(1, Math.round((print.cm / 2.54) * print.dpi));

  // Keep the engine's width setting in step with the chosen size mode.
  const effectiveWidth = sizeMode === "print" ? printWidth : widthDraft;
  useEffect(() => {
    setUseCustomWidth(sizeMode !== "scale");
    if (sizeMode !== "scale") setCustomWidth(effectiveWidth);
  }, [sizeMode, effectiveWidth]);

  // Size readout for the selected image.
  const baseW = active?.width ? Math.round(active.width * (active.crop?.w ?? 1)) : 0;
  const baseH = active?.height ? Math.round(active.height * (active.crop?.h ?? 1)) : 0;
  const factor = parseInt(scale) * (twice && !isEngine ? parseInt(scale) : 1);
  const outW = sizeMode === "scale" ? baseW * factor : effectiveWidth;
  const outH =
    sizeMode === "scale" ? baseH * factor : baseW ? Math.round((baseH * effectiveWidth) / baseW) : 0;

  const applyPreset = (name: string) => {
    setPresetName(name);
    const preset = presets.find((p) => p.name === name);
    if (!preset) return;
    setModel(preset.model);
    setScale(preset.scale);
    setTwice(preset.twice);
    setFormat(preset.format);
    setCompression(preset.compression);
    setPrint(preset.print);
    setExtra(preset.extraFormat ?? "");
    setWidthDraft(preset.customWidth || widthDraft);
    setSizeMode(preset.sizeMode);
  };
  const savePreset = () => {
    const name = (naming ?? "").trim();
    if (!name) return;
    const preset: Preset = {
      name,
      model,
      scale,
      twice,
      format,
      compression,
      print,
      customWidth: widthDraft,
      sizeMode,
      extraFormat: extra,
    };
    setPresets([...presets.filter((p) => p.name !== name), preset]);
    setPresetName(name);
    setNaming(null);
  };

  // read here so that a change of these also refreshes the estimate
  useAtomValue(faceModelAtom);
  useAtomValue(ttaModeAtom);
  const expected = running ? null : estimate(todo);

  const start = () => {
    if (todo.length > 0) return runQueue();
    if (active) {
      updateItem(active.id, {
        status: "waiting",
        progress: 0,
        output: undefined,
        preview: undefined,
        source: undefined,
        outWidth: undefined,
        outHeight: undefined,
        outSize: undefined,
      });
      runQueue([active.id], true);
    }
  };

  const segment = (on: boolean) =>
    `h-10 rounded-lg border text-sm transition-colors ${
      on
        ? "border-secondary bg-secondary/10 font-semibold text-accent"
        : "border-neutral/70 bg-base-100 text-base-content/60 hover:text-base-content"
    }`;

  return (
    <aside className="flex h-full min-h-0 w-[320px] shrink-0 flex-col border-l border-neutral/60 bg-base-300">
      <div className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto overflow-x-hidden p-5">
        {/* PRESET */}
        <div className="flex flex-col gap-2">
          <span className={label}>PRESET</span>
          {naming === null ? (
            <div className="flex gap-1.5">
              <select
                value={presetName}
                onChange={(e) => applyPreset(e.target.value)}
                className={`${fieldClass} h-10 min-w-0 flex-1`}
              >
                <option value="">No preset</option>
                {presets.map((p) => (
                  <option key={p.name} value={p.name}>
                    {p.name}
                  </option>
                ))}
              </select>
              <button className={`${segment(false)} px-3`} onClick={() => setNaming(presetName)}>
                Save
              </button>
              {presetName && (
                <button
                  aria-label="Delete preset"
                  className={`${segment(false)} px-3`}
                  onClick={() => {
                    setPresets(presets.filter((p) => p.name !== presetName));
                    setPresetName("");
                  }}
                >
                  Delete
                </button>
              )}
            </div>
          ) : (
            <div className="flex gap-1.5">
              <input
                autoFocus
                placeholder="Preset name"
                value={naming}
                onChange={(e) => setNaming(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") savePreset();
                  if (e.key === "Escape") setNaming(null);
                }}
                className={`${fieldClass} h-10 min-w-0 flex-1`}
              />
              <button className={`${segment(true)} px-3`} onClick={savePreset}>
                Save
              </button>
              <button className={`${segment(false)} px-3`} onClick={() => setNaming(null)}>
                Cancel
              </button>
            </div>
          )}
        </div>

        {/* MODEL */}
        <div className="flex flex-col gap-2">
          <span className={label}>MODEL</span>
          <ModelPicker />
          <button
            disabled={!active}
            className="self-start text-xs text-accent hover:underline disabled:text-base-content/40 disabled:no-underline"
            onClick={() => setComparing(true)}
          >
            Compare models on this image
          </button>
          {comparing && active && (
            <CompareModels imagePath={active.view ?? active.path} onClose={() => setComparing(false)} />
          )}
        </div>

        {/* SIZE */}
        <div className="flex flex-col gap-2">
          <span className={label}>SIZE</span>
          <Segmented<SizeMode>
            value={sizeMode}
            onChange={setSizeMode}
            className="flex"
            options={[
              { value: "scale", label: "Scale" },
              { value: "width", label: "Width" },
              { value: "print", label: "Print" },
            ]}
          />
          {sizeMode === "scale" && (
            <div className="grid grid-cols-3 gap-1.5">
              {["2", "3", "4"].map((value) => (
                <button
                  key={value}
                  className={segment(scale === value)}
                  onClick={() => setScale(value)}
                >
                  {value}×
                </button>
              ))}
            </div>
          )}
          {sizeMode === "width" && (
            <label className="flex items-center justify-between gap-3 text-sm text-base-content/60">
              Width in pixels
              <input
                type="number"
                min={16}
                value={widthDraft}
                onChange={(e) => setWidthDraft(Math.max(1, parseInt(e.target.value) || 0))}
                className={`${fieldClass} h-10 w-28`}
              />
            </label>
          )}
          {sizeMode === "print" && (
            <div className="flex flex-col gap-2 text-sm text-base-content/60">
              <label className="flex items-center justify-between gap-3">
                Print width, cm
                <input
                  type="number"
                  min={1}
                  step={0.5}
                  value={print.cm}
                  onChange={(e) => setPrint({ ...print, cm: parseFloat(e.target.value) || 1 })}
                  className={`${fieldClass} h-10 w-28`}
                />
              </label>
              <label className="flex items-center justify-between gap-3">
                Resolution, DPI
                <input
                  type="number"
                  min={72}
                  step={1}
                  value={print.dpi}
                  onChange={(e) => setPrint({ ...print, dpi: parseInt(e.target.value) || 72 })}
                  className={`${fieldClass} h-10 w-28`}
                />
              </label>
            </div>
          )}
          {!isEngine && (
            <label className="flex cursor-pointer items-center justify-between gap-2 py-1 text-sm">
              <span className="text-base-content/60">Run the model twice</span>
              <Toggle checked={twice} onChange={setTwice} />
            </label>
          )}
          <p className="text-xs tabular-nums text-base-content/55">
            {baseW
              ? `${baseW} × ${baseH} → ${outW} × ${outH}`
              : sizeMode === "scale"
                ? "Choose an image to see the result size."
                : `${customWidth} px wide, height follows the image.`}
          </p>
        </div>

        {/* DENOISE (drawn-art engines) */}
        {isEngine && (
          <div className="flex flex-col gap-2">
            <span className={label}>CLEAN-UP</span>
            <Segmented<string>
              value={String(noise)}
              onChange={(value) => setNoise(parseInt(value))}
              className="flex"
              options={[
                { value: "-1", label: "Off" },
                { value: "1", label: "Light" },
                { value: "3", label: "Strong" },
              ]}
            />
          </div>
        )}

        {/* FACES */}
        <FaceControl />

        {/* OUTPUT */}
        <div className="flex flex-col gap-2">
          <span className={label}>OUTPUT</span>
          <div className="grid grid-cols-5 gap-1.5">
            {(["png", "jpg", "webp"] as ImageFormat[]).map((value) => (
              <button
                key={value}
                className={segment(!extra && format === value)}
                onClick={() => {
                  setExtra("");
                  setFormat(value);
                }}
              >
                {value.toUpperCase()}
              </button>
            ))}
            <button className={segment(extra === "avif")} onClick={() => setExtra("avif")}>
              AVIF
            </button>
            <button
              disabled={!jxlReady}
              title={jxlReady ? "" : "Install the JPEG XL encoder on the Models page first"}
              className={`${segment(extra === "jxl")} disabled:opacity-40`}
              onClick={() => setExtra("jxl")}
            >
              JXL
            </button>
          </div>
          <div className="flex min-h-[44px] items-center justify-between gap-3 border-b border-neutral/60 text-sm">
            <button
              className="flex min-w-0 flex-1 items-center justify-between gap-3 py-2 text-left"
              onClick={async () => {
                const path = await window.electron.invoke(ELECTRON_COMMANDS.SELECT_FOLDER);
                if (path) setOutputPath(path);
              }}
            >
              <span className="shrink-0 text-base-content/60">Folder</span>
              <span className="min-w-0 truncate" title={outputPath}>
                {outputPath || "Same as each image"}
              </span>
            </button>
            {outputPath && (
              <button
                className="shrink-0 text-xs text-accent hover:underline"
                onClick={() => setOutputPath("")}
              >
                Reset
              </button>
            )}
          </div>
        </div>
      </div>

      {/* START */}
      <div className="flex shrink-0 flex-col gap-2 border-t border-neutral/60 p-5">
        {queue.length > 1 && (
          <p className="text-xs text-base-content/55">
            {done} of {queue.length} finished
            {queue.some((item) => item.status === "failed") ? ", some failed" : ""}
          </p>
        )}
        {expected !== null && (
          <p className="text-xs tabular-nums text-base-content/55">About {inWords(expected)} on this PC</p>
        )}
        {running ? (
          <button
            className="h-14 rounded-xl border border-neutral/70 font-display text-base font-bold text-base-content hover:border-base-content/30"
            disabled={stopping}
            onClick={stopQueue}
          >
            {stopping ? "Stopping…" : "Stop"}
          </button>
        ) : (
          <button
            disabled={queue.length === 0}
            className="h-14 rounded-xl bg-secondary font-display text-base font-bold text-secondary-content transition-opacity hover:opacity-90 disabled:opacity-40"
            onClick={start}
          >
            {todo.length > 1
              ? `Upscale ${todo.length} images`
              : todo.length === 0 && queue.length > 0
                ? "Upscale again"
                : "Upscale image"}
          </button>
        )}
      </div>
    </aside>
  );
};

export default ControlPanel;
