import React, { useEffect, useState } from "react";
import { useAtom, useAtomValue } from "jotai";
import { Check, FolderOpen, ImageUp, Plus, TriangleAlert, X } from "lucide-react";
import { ELECTRON_COMMANDS } from "@common/electron-commands";
import { fileUrl } from "@common/file-url";
import { activeIdAtom, queueAtom, runningAtom } from "@/atoms/queue-atom";
import CompareViewer from "@/components/main-content/compare-viewer";
import { cn } from "@/lib/utils";
import ControlPanel from "./control-panel";
import CropStage from "./crop-stage";
import {
  needsView,
  openView,
  addAndRun,
  addPaths,
  clearFinished,
  clearAll,
  removeItem,
  restoreList,
  retryFailed,
  runQueue,
  updateItem,
  wireRunner,
} from "./runner";
import { clock, STEP_LABEL } from "./progress";
import { enginesAtom } from "@/atoms/queue-atom";
import { activeTabAtom } from "@/atoms/user-settings-atom";
import { useSetAtom } from "jotai";

const formatBytes = (bytes?: number) => {
  if (!bytes) return "";
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(bytes < 10 * 1024 * 1024 ? 1 : 0)} MB`;
};

const pickImages = async () =>
  addPaths(await window.electron.invoke(ELECTRON_COMMANDS.PICK_IMAGES));
const pickFolder = async () =>
  addPaths(await window.electron.invoke(ELECTRON_COMMANDS.PICK_FOLDER_IMAGES));

const Workspace = () => {
  const queue = useAtomValue(queueAtom);
  const [activeId, setActiveId] = useAtom(activeIdAtom);
  const running = useAtomValue(runningAtom);
  const [dragging, setDragging] = useState(false);
  const [cropping, setCropping] = useState(false);
  const active = queue.find((item) => item.id === activeId) ?? null;
  const activeTab = useAtomValue(activeTabAtom);

  const setEngines = useSetAtom(enginesAtom);

  useEffect(() => {
    window.electron.invoke(ELECTRON_COMMANDS.ENGINES_GET).then(setEngines);
    restoreList()
      .catch(() => {})
      .then(() => window.electron.invoke(ELECTRON_COMMANDS.LAUNCH_PATHS))
      .then((paths: string[]) => paths?.length && addPaths(paths));
    const offOpen = window.electron.on(ELECTRON_COMMANDS.OPEN_PATHS, (_, paths: string[]) =>
      addPaths(paths),
    );
    const offWatch = window.electron.on(ELECTRON_COMMANDS.WATCH_FILE, (_, file: string) =>
      addAndRun([file]),
    );
    return () => {
      offOpen?.();
      offWatch?.();
    };
  }, []);

  // Keyboard shortcuts: Left/Right to navigate queue, Ctrl+Enter to start, Delete to remove.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) return;
      // the photos stay loaded behind other pages and dialogs
      if (activeTab !== "upscale" || document.querySelector("[role=dialog]")) return;
      if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
        if (!running && queue.length > 0) {
          e.preventDefault();
          runQueue();
        }
        return;
      }
      if (queue.length === 0) return;
      const idx = queue.findIndex((i) => i.id === activeId);
      if (e.key === "ArrowLeft" && idx > 0) {
        e.preventDefault();
        setActiveId(queue[idx - 1].id);
      } else if (e.key === "ArrowRight" && idx >= 0 && idx < queue.length - 1) {
        e.preventDefault();
        setActiveId(queue[idx + 1].id);
      } else if (e.key === "Delete" && active && active.status !== "working") {
        e.preventDefault();
        removeItem(active.id);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [queue, activeId, active, running, activeTab]);

  useEffect(() => {
    wireRunner();
    const onPaste = async (e: ClipboardEvent) => {
      const files = Array.from(e.clipboardData?.files ?? []);
      if (files.length === 0) return;
      const now = Date.now();
      const paths = await Promise.all(
        files.map(async (file, i): Promise<string[]> => {
          // files copied in Explorer are used where they are
          const real = window.electron.getPathForFile(file);
          if (real) return window.electron.invoke(ELECTRON_COMMANDS.EXPAND_PATHS, [real]);
          if (!file.type.startsWith("image/")) return [];
          const base64 = await new Promise<string>((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result).split(",")[1]);
            reader.onerror = () => reject(reader.error);
            reader.readAsDataURL(file);
          });
          const ext = file.type.split("/")[1]?.replace("jpeg", "jpg") || "png";
          const name = `pasted-${now}${i ? `-${i + 1}` : ""}.${ext}`;
          return [await window.electron.invoke(ELECTRON_COMMANDS.SAVE_TEMP_IMAGE, { base64, name })];
        }),
      );
      if (paths.flat().length > 0) addPaths(paths.flat());
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, []);

  useEffect(() => {
    setCropping(false);
    if (active) openView(active);
  }, [activeId]);

  const onDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    setDragging(false);
    const paths = Array.from(e.dataTransfer.files)
      .map((file) => window.electron.getPathForFile(file))
      .filter(Boolean);
    if (paths.length === 0) return;
    addPaths(await window.electron.invoke(ELECTRON_COMMANDS.EXPAND_PATHS, paths));
  };

  const working = active?.status === "working";
  const finished = active?.status === "done" && !!active.output;
  const linkButton = "text-sm font-medium text-base-content/70 hover:text-base-content";

  return (
    <div className="flex min-h-0 min-w-0 flex-1">
      <div
        className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 p-4"
        onDrop={onDrop}
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragging(false);
        }}
      >
        {/* PREVIEW */}
        <div
          className={cn(
            "relative min-h-0 flex-1 overflow-hidden rounded-2xl border bg-base-200 transition-colors",
            dragging ? "border-secondary" : "border-neutral/60",
          )}
        >
          {!active && (
            <div className="flex h-full flex-col items-center justify-center gap-5 p-8 text-center">
              <div className="flex h-16 w-16 items-center justify-center rounded-2xl border border-neutral/70 bg-base-100 text-accent">
                <ImageUp className="h-7 w-7" />
              </div>
              <div>
                <p className="font-display text-2xl font-bold">Drop images here</p>
                <p className="mt-2 text-sm text-base-content/55">
                  One image, several, or a whole folder. JPG, HEIC, PNG, WEBP, AVIF, BMP or TIFF. Ctrl+V
                  pastes from the clipboard.
                </p>
              </div>
              <div className="flex gap-2">
                <button
                  onClick={pickImages}
                  className="h-11 rounded-xl bg-secondary px-6 text-sm font-semibold text-secondary-content hover:opacity-90"
                >
                  Choose images
                </button>
                <button
                  onClick={pickFolder}
                  className="flex h-11 items-center gap-2 rounded-xl border border-neutral/70 bg-base-100 px-5 text-sm font-semibold hover:border-base-content/30"
                >
                  <FolderOpen className="h-4 w-4" /> Choose folder
                </button>
              </div>
            </div>
          )}

          {/* A soft backdrop from the small preview. A live blur of the full photo
              kept a processor core or the graphics card busy during the work. */}
          {active && working && active.thumb && (
            <img src={active.thumb} alt="" className="absolute inset-0 h-full w-full object-cover" />
          )}
          {active && !working && needsView(active) && !active.view && (
            <p className="absolute inset-0 flex items-center justify-center text-sm text-base-content/55">
              {active.note ?? "Opening the photo…"}
            </p>
          )}
          {active && !working && !finished && (!needsView(active) || active.view) && (
            <CropStage key={active.id} item={active} cropping={cropping} />
          )}

          {active && finished && (!needsView(active) || active.view || active.source) && (
            <CompareViewer
              key={active.preview ?? active.output}
              original={fileUrl(active.source ?? active.view ?? active.path)}
              upscaled={fileUrl(active.preview ?? active.output!)}
            />
          )}

          {active && working && (
            <div className="absolute inset-0 z-40 flex items-center justify-center bg-base-300/70">
              <div className="flex w-[380px] flex-col gap-4 rounded-2xl border border-neutral/60 bg-base-100 p-6 shadow-2xl">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="truncate font-display text-lg font-bold">
                      {STEP_LABEL[active.step ?? "upscale"]}
                      <span className="busy-dots" aria-hidden="true" />
                    </p>
                    <p className="mt-0.5 text-xs text-base-content/55">
                      {(active.stepCount ?? 1) > 1
                        ? `Step ${active.stepNumber} of ${active.stepCount}`
                        : "One step"}
                      {active.detail ? ` · ${active.detail}` : ""}
                    </p>
                  </div>
                  <p className="font-display text-2xl font-bold tabular-nums text-accent">
                    {Math.floor(active.progress)}%
                  </p>
                </div>
                <div className="relative h-2 overflow-hidden rounded-full bg-base-200">
                  <div
                    className="relative h-full overflow-hidden rounded-full bg-secondary transition-[width] duration-300 ease-out"
                    style={{ width: `${Math.max(active.progress, 2)}%` }}
                  >
                    <div className="progress-sheen absolute inset-0" />
                  </div>
                </div>
                <div className="flex items-center justify-between gap-3 text-xs tabular-nums text-base-content/55">
                  <span>{clock(active.elapsed ?? 0)} elapsed</span>
                  <span>
                    {active.overrun
                      ? "Taking longer than usual, still working"
                      : active.remaining == null
                        ? "Estimating time…"
                        : `About ${clock(active.remaining)} left`}
                  </span>
                </div>
                <p className="truncate text-xs text-base-content/45">{active.name}</p>
              </div>
            </div>
          )}

          {active?.status === "done" && active.note && (
            <div className="absolute inset-x-4 top-14 z-30 flex items-start gap-3 rounded-xl border border-neutral/60 bg-base-300/95 p-3 text-sm text-base-content/80">
              <span className="min-w-0 select-text break-words">{active.note}</span>
            </div>
          )}
          {active?.status === "failed" && (
            <div className="absolute inset-x-4 top-4 z-30 flex items-start gap-3 rounded-xl border border-error/50 bg-base-300/95 p-3 text-sm">
              <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0 text-error" />
              <span className="min-w-0 select-text break-words">
                {active.note || "This image could not be upscaled."}
              </span>
            </div>
          )}
        </div>

        {/* INFO BAR */}
        {active && (
          <div className="flex h-12 shrink-0 items-center justify-between gap-4 rounded-xl border border-neutral/60 bg-base-100 px-4">
            <span className="min-w-0 truncate text-sm text-base-content/70">
              {active.name}
              {active.width ? (
                <span className="ml-3 text-xs tabular-nums text-base-content/45">
                  {active.width} × {active.height}
                  {finished && active.outWidth
                    ? ` → ${active.outWidth} × ${active.outHeight}`
                    : ""}
                  {finished && active.outSize ? ` · ${formatBytes(active.outSize)}` : ""}
                </span>
              ) : null}
            </span>
            <div className="flex shrink-0 items-center gap-4">
              {!finished && !working && (
                <>
                  {active.crop && (
                    <button
                      className={linkButton}
                      onClick={() => updateItem(active.id, { crop: undefined })}
                    >
                      Remove crop
                    </button>
                  )}
                  <button
                    className={cn(linkButton, cropping && "text-accent hover:text-accent")}
                    onClick={() => setCropping(!cropping)}
                  >
                    {cropping ? "Done cropping" : active.crop ? "Change crop" : "Crop"}
                  </button>
                </>
              )}
              {finished && (
                <>
                  <button
                    className="text-sm font-medium text-accent hover:underline"
                    onClick={() =>
                      window.electron.send(ELECTRON_COMMANDS.SHOW_ITEM, active.output)
                    }
                  >
                    Show in folder
                  </button>
                  <button
                    className={linkButton}
                    onClick={() =>
                      updateItem(active.id, {
                        status: "waiting",
                        progress: 0,
                        output: undefined,
                        preview: undefined,
                        source: undefined,
                        outWidth: undefined,
                        outHeight: undefined,
                        outSize: undefined,
                      })
                    }
                  >
                    Back to original
                  </button>
                </>
              )}
              {!working && (
                <button className={linkButton} onClick={() => removeItem(active.id)}>
                  Remove
                </button>
              )}
            </div>
          </div>
        )}

        {/* FILE LIST */}
        {queue.length > 0 && (
          <div className="flex h-[84px] shrink-0 items-center gap-2 overflow-x-auto overflow-y-hidden rounded-xl border border-neutral/60 bg-base-100 p-2">
            {queue.map((item) => (
              <button
                key={item.id}
                title={item.note ? `${item.name}: ${item.note}` : item.name}
                aria-label={`${item.name}, ${item.status}`}
                aria-current={item.id === activeId}
                onClick={() => setActiveId(item.id)}
                className={cn(
                  "group relative h-[66px] w-[88px] shrink-0 overflow-hidden rounded-lg border-2 bg-base-200",
                  item.id === activeId ? "border-secondary" : "border-transparent",
                )}
              >
                <img
                  src={
                    item.thumb === ""
                      ? undefined
                      : (item.thumb ?? fileUrl(item.view ?? item.path))
                  }
                  alt=""
                  loading="lazy"
                  decoding="async"
                  draggable={false}
                  className="h-full w-full object-cover"
                  onLoad={(e) =>
                    !item.width &&
                    updateItem(item.id, {
                      width: e.currentTarget.naturalWidth,
                      height: e.currentTarget.naturalHeight,
                    })
                  }
                />
                {item.status === "working" && (
                  <span className="absolute inset-0 flex items-center justify-center bg-base-300/75 text-xs font-bold tabular-nums text-accent">
                    {Math.floor(item.progress)}%
                  </span>
                )}
                {item.status === "working" && (
                  <span
                    className="absolute bottom-0 left-0 h-1 overflow-hidden bg-secondary transition-[width] duration-300"
                    style={{ width: `${Math.max(item.progress, 3)}%` }}
                  >
                    <span className="progress-sheen absolute inset-0" />
                  </span>
                )}
                {item.status === "done" && (
                  <span className="absolute bottom-1 right-1 flex h-5 w-5 items-center justify-center rounded-full bg-secondary text-secondary-content">
                    <Check className="h-3 w-3" />
                  </span>
                )}
                {item.status === "failed" && (
                  <span className="absolute bottom-1 right-1 flex h-5 w-5 items-center justify-center rounded-full bg-error text-white">
                    <TriangleAlert className="h-3 w-3" />
                  </span>
                )}
                {item.status !== "working" && (
                  <span
                    role="button"
                    aria-label={`Remove ${item.name}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      removeItem(item.id);
                    }}
                    className="absolute right-1 top-1 hidden h-5 w-5 items-center justify-center rounded-full bg-base-300/90 text-base-content group-hover:flex"
                  >
                    <X className="h-3 w-3" />
                  </span>
                )}
              </button>
            ))}
            <button
              onClick={pickImages}
              disabled={running}
              aria-label="Add images"
              className="flex h-[66px] w-[66px] shrink-0 items-center justify-center rounded-lg border border-dashed border-neutral text-base-content/60 hover:text-base-content disabled:opacity-40"
            >
              <Plus className="h-5 w-5" />
            </button>
            <button
              onClick={pickFolder}
              disabled={running}
              aria-label="Add a folder"
              className="flex h-[66px] w-[66px] shrink-0 items-center justify-center rounded-lg border border-dashed border-neutral text-base-content/60 hover:text-base-content disabled:opacity-40"
            >
              <FolderOpen className="h-5 w-5" />
            </button>
            {!running && queue.length > 1 && (
              <div className="ml-1 flex shrink-0 flex-col gap-1 border-l border-neutral/60 pl-2">
                {queue.some((i) => i.status === "failed") && (
                  <button
                    onClick={retryFailed}
                    className="whitespace-nowrap rounded-md px-2 py-1 text-xs font-medium text-accent hover:bg-base-200"
                  >
                    Retry failed
                  </button>
                )}
                {queue.some((i) => i.status === "done") && (
                  <button
                    onClick={clearFinished}
                    className="whitespace-nowrap rounded-md px-2 py-1 text-xs text-base-content/60 hover:bg-base-200 hover:text-base-content"
                  >
                    Clear done
                  </button>
                )}
                <button
                  onClick={clearAll}
                  className="whitespace-nowrap rounded-md px-2 py-1 text-xs text-base-content/60 hover:bg-base-200 hover:text-base-content"
                >
                  Clear all
                </button>
              </div>
            )}
          </div>
        )}
      </div>
      <ControlPanel />
    </div>
  );
};

export default Workspace;
