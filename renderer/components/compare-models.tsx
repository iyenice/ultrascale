import React, { useEffect, useMemo, useRef, useState } from "react";
import { useAtom, useAtomValue } from "jotai";
import { Check, X } from "lucide-react";
import { ELECTRON_COMMANDS } from "@common/electron-commands";
import { MODELS } from "@common/models-list";
import { sanitizePath } from "@common/sanitize-path";
import {
  gpuIdAtom,
  selectedModelIdAtom,
  tileSizeAtom,
  ttaModeAtom,
} from "@/atoms/user-settings-atom";
import { customModelIdsAtom } from "@/atoms/models-list-atom";
import { modelName, modelDescription } from "@common/model-text";
import { cn } from "@/lib/utils";
import { GhostButton, PrimaryButton } from "./ui-kit";

const CROP = 256;
type Result = { model: string; path: string | null };

const CompareModels = ({
  imagePath,
  onClose,
}: {
  imagePath: string;
  onClose: () => void;
}) => {
  const [selected, setSelected] = useAtom(selectedModelIdAtom);
  const customIds = useAtomValue(customModelIdsAtom);
  const gpuId = useAtomValue(gpuIdAtom);
  const tileSize = useAtomValue(tileSizeAtom);
  const ttaMode = useAtomValue(ttaModeAtom);

  const allModels = useMemo(
    () => [...Object.keys(MODELS), ...customIds],
    [customIds],
  );
  const name = (id: string) =>
    id in MODELS ? modelName(id) : id;

  const [picked, setPicked] = useState<string[]>(() => {
    const first = [selected, ...Object.keys(MODELS).filter((m) => m !== selected)].filter(
      (m) => !m.startsWith("engine:"),
    );
    return first.slice(0, 4);
  });
  const [center, setCenter] = useState({ x: 0.5, y: 0.5 });
  const [natural, setNatural] = useState({ w: 0, h: 0 });
  const [stage, setStage] = useState<"setup" | "running" | "results">("setup");
  const [progress, setProgress] = useState({ index: 0, total: 0, model: "" });
  const [results, setResults] = useState<Result[]>([]);
  const [cropUrl, setCropUrl] = useState("");
  const stageRef = useRef(stage);
  stageRef.current = stage;
  const imgRef = useRef<HTMLImageElement>(null);
  const src = "file:///" + sanitizePath(imagePath);

  const close = () => {
    if (stageRef.current === "running") {
      window.electron.send(ELECTRON_COMMANDS.COMPARE_CANCEL, null);
    }
    onClose();
  };

  useEffect(() => {
    const offProgress = window.electron.on(ELECTRON_COMMANDS.COMPARE_PROGRESS, (_, data) =>
      setProgress(data),
    );
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close();
    window.addEventListener("keydown", onKey);
    return () => {
      offProgress?.();
      window.removeEventListener("keydown", onKey);
    };
  }, []);

  const size = Math.min(CROP, natural.w || CROP, natural.h || CROP);
  const box = natural.w
    ? {
        left: Math.min(Math.max(center.x * natural.w - size / 2, 0), natural.w - size),
        top: Math.min(Math.max(center.y * natural.h - size / 2, 0), natural.h - size),
      }
    : { left: 0, top: 0 };

  const toggle = (id: string) =>
    setPicked((prev) =>
      prev.includes(id)
        ? prev.filter((m) => m !== id)
        : prev.length < 4
          ? [...prev, id]
          : prev,
    );

  const run = async () => {
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    canvas
      .getContext("2d")!
      .drawImage(imgRef.current!, box.left, box.top, size, size, 0, 0, size, size);
    const dataUrl = canvas.toDataURL("image/png");
    setCropUrl(dataUrl);
    setStage("running");
    setProgress({ index: 0, total: picked.length, model: picked[0] });
    const answer = await window.electron.invoke(ELECTRON_COMMANDS.COMPARE_MODELS, {
      cropBase64: dataUrl.split(",")[1],
      models: picked,
      gpuId: gpuId.length === 0 ? null : gpuId,
      tileSize,
      ttaMode,
    });
    if (answer?.cancelled) return;
    setResults(answer?.results ?? []);
    setStage("results");
  };

  return (
    <div
      className="fixed inset-0 z-[80] flex items-center justify-center bg-black/70 p-8 backdrop-blur-sm"
      onClick={close}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Compare models"
        className="flex max-h-full w-full max-w-5xl flex-col rounded-2xl border border-neutral/60 bg-base-300 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-6 py-4">
          <div>
            <h2 className="font-display text-lg font-bold">Compare models</h2>
            <p className="text-xs text-base-content/55">
              {stage === "results"
                ? "The same detail through each model, at 4×. Pick the one you like."
                : "Click the photo to choose the detail to test, then pick up to four models."}
            </p>
          </div>
          <button
            aria-label="Close"
            onClick={close}
            className="flex h-9 w-9 items-center justify-center rounded-lg text-base-content/60 hover:bg-base-100 hover:text-base-content"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {stage === "setup" && (
          <div className="flex min-h-0 gap-5 px-6 pb-6">
            <div className="flex min-w-0 flex-1 items-center justify-center rounded-xl bg-base-200 p-3">
              <div className="relative inline-block">
                <img
                  ref={imgRef}
                  src={src}
                  alt=""
                  draggable={false}
                  className="block max-h-[60vh] max-w-full cursor-crosshair rounded-lg"
                  onLoad={(e) =>
                    setNatural({
                      w: e.currentTarget.naturalWidth,
                      h: e.currentTarget.naturalHeight,
                    })
                  }
                  onClick={(e) => {
                    const r = e.currentTarget.getBoundingClientRect();
                    setCenter({
                      x: (e.clientX - r.left) / r.width,
                      y: (e.clientY - r.top) / r.height,
                    });
                  }}
                />
                {natural.w > 0 && (
                  <div
                    className="pointer-events-none absolute rounded-sm border-2 border-secondary shadow-[0_0_0_9999px_rgba(0,0,0,0.45)]"
                    style={{
                      left: `${(box.left / natural.w) * 100}%`,
                      top: `${(box.top / natural.h) * 100}%`,
                      width: `${(size / natural.w) * 100}%`,
                      height: `${(size / natural.h) * 100}%`,
                    }}
                  />
                )}
              </div>
            </div>
            <div className="flex w-64 shrink-0 flex-col gap-2">
              <div className="flex min-h-0 flex-1 flex-col gap-1.5 overflow-y-auto pr-1">
                {allModels.map((id) => {
                  const on = picked.includes(id);
                  return (
                    <button
                      key={id}
                      onClick={() => toggle(id)}
                      className={cn(
                        "flex min-h-[40px] items-center justify-between gap-2 rounded-lg border px-3 text-left text-sm transition-colors",
                        on
                          ? "border-secondary bg-secondary/10 text-base-content"
                          : "border-neutral/70 bg-base-100 text-base-content/70 hover:text-base-content",
                      )}
                    >
                      <span className="min-w-0 truncate">{name(id)}</span>
                      {on && <Check className="h-4 w-4 shrink-0 text-accent" />}
                    </button>
                  );
                })}
              </div>
              <PrimaryButton
                className="h-11"
                disabled={picked.length < 2 || !natural.w}
                onClick={run}
              >
                Compare {picked.length} models
              </PrimaryButton>
            </div>
          </div>
        )}

        {stage === "running" && (
          <div className="flex flex-col items-center gap-4 px-6 pb-10 pt-6">
            <p className="font-display text-lg font-bold">
              {name(progress.model)}, {progress.index + 1} of {progress.total}
            </p>
            <div className="h-1.5 w-80 overflow-hidden rounded-full bg-base-200">
              <div
                className="h-full rounded-full bg-secondary transition-all"
                style={{
                  width: `${((progress.index + 0.5) / Math.max(progress.total, 1)) * 100}%`,
                }}
              />
            </div>
            <GhostButton onClick={close}>Cancel</GhostButton>
          </div>
        )}

        {stage === "results" && (
          <div className="min-h-0 overflow-y-auto px-6 pb-6">
            <div className="grid grid-cols-[repeat(auto-fit,minmax(220px,1fr))] gap-3">
              <figure className="flex flex-col overflow-hidden rounded-xl border border-neutral/60 bg-base-100">
                <img src={cropUrl} alt="" className="aspect-square w-full object-cover" />
                <figcaption className="flex h-14 items-center px-3 text-sm font-semibold">
                  Original
                </figcaption>
              </figure>
              {results.map((r) => (
                <figure
                  key={r.model}
                  className={cn(
                    "flex flex-col overflow-hidden rounded-xl border bg-base-100",
                    selected === r.model ? "border-secondary" : "border-neutral/60",
                  )}
                >
                  {r.path ? (
                    <img
                      src={`file:///${sanitizePath(r.path)}`}
                      alt=""
                      className="aspect-square w-full object-cover"
                    />
                  ) : (
                    <div className="flex aspect-square w-full items-center justify-center p-4 text-center text-xs text-base-content/55">
                      This model could not process the sample.
                    </div>
                  )}
                  <figcaption className="flex h-14 items-center justify-between gap-2 px-3">
                    <span className="min-w-0 truncate text-sm font-semibold">
                      {name(r.model)}
                    </span>
                    {r.path && (
                      <PrimaryButton
                        onClick={() => {
                          setSelected(r.model);
                          onClose();
                        }}
                      >
                        Use
                      </PrimaryButton>
                    )}
                  </figcaption>
                </figure>
              ))}
            </div>
            <GhostButton className="mt-4" onClick={() => setStage("setup")}>
              Try another detail
            </GhostButton>
          </div>
        )}
      </div>
    </div>
  );
};

export default CompareModels;
