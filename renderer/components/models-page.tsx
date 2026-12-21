import React, { useEffect, useState } from "react";
import { useAtom, useAtomValue, useSetAtom } from "jotai";
import { Check, Download, RefreshCw, Trash2 } from "lucide-react";
import { ELECTRON_COMMANDS } from "@common/electron-commands";
import { MODELS } from "@common/models-list";
import {
  activeTabAtom,
  customModelsPathAtom,
  selectedModelIdAtom,
} from "@/atoms/user-settings-atom";
import { customModelIdsAtom } from "@/atoms/models-list-atom";
import { ENGINE_MODELS, enginesAtom } from "@/atoms/queue-atom";
import { modelName, modelDescription } from "@common/model-text";
import { cn } from "@/lib/utils";
import { GhostButton, PrimaryButton, Toggle } from "./ui-kit";

type LibraryModel = {
  id: string;
  note: string;
  size: number;
  installed: boolean;
  updateAvailable: boolean;
};
type LibraryState = {
  dir: string;
  models: LibraryModel[];
  builtinUpdates: number;
  auto: boolean;
  error: string | null;
  lastChecked: number | null;
};
type Progress = { file: string; received: number; total: number } | null;

const mb = (bytes: number) =>
  `${(bytes / 1024 / 1024).toFixed(bytes < 10485760 ? 1 : 0)} MB`;

export const ModelThumb = ({ id, className }: { id: string; className?: string }) => (
  <div className={cn("relative flex overflow-hidden bg-base-200", className)}>
    <img
      src={`public:///model-comparison/${id}/before.webp`}
      alt=""
      draggable={false}
      className="h-full w-1/2 object-cover"
    />
    <img
      src={`public:///model-comparison/${id}/after.webp`}
      alt=""
      draggable={false}
      className="h-full w-1/2 object-cover"
    />
    <div className="absolute inset-y-0 left-1/2 w-px bg-white/60" />
  </div>
);

const ModelsPage = () => {
  const [selected, setSelected] = useAtom(selectedModelIdAtom);
  const setCustomModelsPath = useSetAtom(customModelsPathAtom);
  const setActiveTab = useSetAtom(activeTabAtom);
  const customIds = useAtomValue(customModelIdsAtom);
  const [state, setState] = useState<LibraryState | null>(null);
  const [working, setWorking] = useState<string | null>(null);
  const [progress, setProgress] = useState<Progress>(null);
  const [engines, setEngines] = useAtom(enginesAtom);
  const [engineProgress, setEngineProgress] = useState<{
    id: string;
    received: number;
    total: number;
  } | null>(null);
  const [engineBusy, setEngineBusy] = useState<string | null>(null);

  const engineAction = async (command: string, id: string) => {
    setEngineBusy(id);
    try {
      setEngines(await window.electron.invoke(command, id));
    } finally {
      setEngineBusy(null);
      setEngineProgress(null);
    }
  };

  const apply = (next: LibraryState) => {
    if (!next) return;
    setState(next);
    if (next.models?.some((m) => m.installed)) setCustomModelsPath(next.dir);
  };
  const run = async (command: string, payload?: any, label = "all") => {
    setWorking(label);
    try {
      apply(await window.electron.invoke(command, payload));
    } finally {
      setWorking(null);
      setProgress(null);
    }
  };

  useEffect(() => {
    const offLibProgress = window.electron.on(
      ELECTRON_COMMANDS.LIBRARY_PROGRESS,
      (_, data: Progress) => setProgress(data),
    );
    const offLibChanged = window.electron.on(
      ELECTRON_COMMANDS.LIBRARY_CHANGED,
      (_, data: LibraryState) => apply(data),
    );
    window.electron.invoke(ELECTRON_COMMANDS.LIBRARY_GET, false).then(apply);
    const offEngineProgress = window.electron.on(
      ELECTRON_COMMANDS.ENGINES_PROGRESS,
      (_, data) => setEngineProgress(data),
    );
    window.electron.invoke(ELECTRON_COMMANDS.ENGINES_GET).then(setEngines);
    return () => {
      offLibProgress?.();
      offLibChanged?.();
      offEngineProgress?.();
    };
  }, []);

  const library = state?.models ?? [];
  const libraryIds = new Set(library.map((m) => m.id));
  const ownModels = customIds.filter((id) => !libraryIds.has(id));
  const missing = library.filter((m) => !m.installed);
  const updates =
    library.filter((m) => m.updateAvailable).length + (state?.builtinUpdates ?? 0);
  const percent = progress
    ? Math.round((progress.received / Math.max(progress.total, 1)) * 100)
    : 0;

  const use = (id: string) => {
    setSelected(id);
    setActiveTab("upscale");
  };
  const cardClass = (active: boolean) =>
    cn(
      "flex flex-col overflow-hidden rounded-2xl border bg-base-100 text-left transition-colors",
      active ? "border-secondary" : "border-neutral/60 hover:border-base-content/30",
    );
  const SelectedBadge = () => (
    <span className="inline-flex items-center gap-1 text-xs font-semibold text-accent">
      <Check className="h-3.5 w-3.5" /> In use
    </span>
  );

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-8 px-8 py-10">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="font-display text-2xl font-bold">Models</h1>
            <p className="mt-1 text-sm text-base-content/55">
              {state
                ? updates > 0
                  ? `${updates} update${updates > 1 ? "s" : ""} available`
                  : state.error
                    ? "The online catalogue could not be reached."
                    : "All installed models are up to date."
                : "Loading the catalogue…"}
              {state?.lastChecked
                ? ` Checked ${new Date(state.lastChecked).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}.`
                : ""}
            </p>
          </div>
          <div className="flex items-center gap-3">
            <label className="flex cursor-pointer items-center gap-2 text-sm text-base-content/70">
              Update automatically
              <Toggle
                checked={state?.auto ?? true}
                onChange={(value) => run(ELECTRON_COMMANDS.LIBRARY_SET_AUTO, value)}
              />
            </label>
            <GhostButton
              disabled={!!working}
              onClick={() => run(ELECTRON_COMMANDS.LIBRARY_UPDATE_ALL)}
            >
              <RefreshCw className={cn("h-4 w-4", working === "all" && "animate-spin")} />
              Check for updates
            </GhostButton>
          </div>
        </div>

        {working && (
          <div className="rounded-2xl border border-neutral/60 bg-base-100 p-4">
            <div className="mb-2 flex justify-between text-xs text-base-content/70">
              <span className="truncate">{progress ? progress.file : "Working…"}</span>
              <span>
                {progress ? `${mb(progress.received)} of ${mb(progress.total)}` : ""}
              </span>
            </div>
            <div className="h-1.5 overflow-hidden rounded-full bg-base-200">
              <div
                className="h-full rounded-full bg-secondary transition-all"
                style={{ width: `${percent}%` }}
              />
            </div>
          </div>
        )}

        <section className="flex flex-col gap-3">
          <h2 className="font-display text-sm font-semibold text-base-content/60">
            Included
          </h2>
          <div className="grid grid-cols-[repeat(auto-fill,minmax(250px,1fr))] gap-4">
            {Object.keys(MODELS).map((id) => (
              <button key={id} className={cardClass(selected === id)} onClick={() => use(id)}>
                <ModelThumb id={id} className="h-32 w-full" />
                <div className="flex flex-1 flex-col gap-1 p-4">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-display text-sm font-semibold">
                      {modelName(id)}
                    </span>
                    {selected === id && <SelectedBadge />}
                  </div>
                  <span className="text-xs leading-relaxed text-base-content/55">
                    {modelDescription(id)}
                  </span>
                </div>
              </button>
            ))}
          </div>
        </section>

        <section className="flex flex-col gap-3">
          <div className="flex items-center justify-between">
            <h2 className="font-display text-sm font-semibold text-base-content/60">
              More to download
            </h2>
            {missing.length > 0 && (
              <PrimaryButton
                disabled={!!working}
                onClick={() => run(ELECTRON_COMMANDS.LIBRARY_DOWNLOAD_ALL)}
              >
                <Download className="h-4 w-4" />
                Get all, {mb(missing.reduce((a, m) => a + m.size, 0))}
              </PrimaryButton>
            )}
          </div>
          {state?.error && library.length > 0 && (
            <p className="rounded-2xl border border-error/50 bg-base-100 p-4 text-sm">{state.error}</p>
          )}
          {state?.error && library.length === 0 && (
            <p className="rounded-2xl border border-neutral/60 bg-base-100 p-5 text-sm text-base-content/70">
              Could not load the list. Check the internet connection and press
              Check for updates.
            </p>
          )}
          <div className="grid grid-cols-[repeat(auto-fill,minmax(250px,1fr))] gap-4">
            {library.map((m) => (
              <div key={m.id} className={cardClass(selected === m.id)}>
                <div className="flex flex-1 flex-col gap-1 p-4">
                  <div className="flex items-start justify-between gap-2">
                    <span className="min-w-0 break-words font-display text-sm font-semibold">
                      {m.id}
                    </span>
                    {selected === m.id ? (
                      <SelectedBadge />
                    ) : m.updateAvailable ? (
                      <span className="text-xs font-semibold text-warning">Update</span>
                    ) : null}
                  </div>
                  <span className="text-xs leading-relaxed text-base-content/55">
                    {m.note ? `${m.note} · ` : ""}
                    {mb(m.size)}
                  </span>
                </div>
                <div className="flex gap-2 border-t border-neutral/50 p-3">
                  {m.installed && !m.updateAvailable && (
                    <GhostButton className="flex-1" onClick={() => use(m.id)}>
                      Use
                    </GhostButton>
                  )}
                  {(!m.installed || m.updateAvailable) && (
                    <PrimaryButton
                      className="flex-1"
                      disabled={!!working}
                      onClick={() => run(ELECTRON_COMMANDS.LIBRARY_DOWNLOAD, m.id, m.id)}
                    >
                      <Download className="h-4 w-4" />
                      {working === m.id ? "Downloading…" : m.installed ? "Update" : "Download"}
                    </PrimaryButton>
                  )}
                  {m.installed && (
                    <GhostButton
                      aria-label={`Remove ${m.id}`}
                      disabled={!!working}
                      onClick={() => {
                        if (selected === m.id) setSelected("ultrascale-standard-4x");
                        run(ELECTRON_COMMANDS.LIBRARY_REMOVE, m.id, m.id);
                      }}
                    >
                      <Trash2 className="h-4 w-4" />
                    </GhostButton>
                  )}
                </div>
              </div>
            ))}
          </div>
        </section>

        <section className="flex flex-col gap-3">
          <div>
            <h2 className="font-display text-sm font-semibold text-base-content/60">
              Extra engines
            </h2>
            <p className="mt-1 text-xs text-base-content/55">
              Separate programs from their own open-source projects, downloaded from
              GitHub into the data folder when you install them.
            </p>
          </div>
          {engines?.error && (
            <p className="rounded-2xl border border-error/50 bg-base-100 p-4 text-sm">
              {engines.error}
            </p>
          )}
          <div className="grid grid-cols-[repeat(auto-fill,minmax(250px,1fr))] gap-4">
            {[
              ["realcugan", "Real-CUGAN", "Upscaler for anime, line art and logos."],
              ["waifu2x", "waifu2x", "Upscaler for drawn art with gentle clean-up."],
              ["jxl", "JPEG XL encoder", "Adds JXL as an output format."],
            ].map(([id, name, note]) => {
              const engine = engines?.engines.find((e) => e.id === id);
              const modelId = `engine:${id}`;
              const working = engineBusy === id;
              const percent =
                engineProgress?.id === id
                  ? Math.round((engineProgress.received / Math.max(engineProgress.total, 1)) * 100)
                  : 0;
              return (
                <div key={id} className={cardClass(selected === modelId)}>
                  <div className="flex flex-1 flex-col gap-1 p-4">
                    <div className="flex items-start justify-between gap-2">
                      <span className="font-display text-sm font-semibold">{name}</span>
                      {selected === modelId && <SelectedBadge />}
                    </div>
                    <span className="text-xs leading-relaxed text-base-content/55">
                      {note} {engine?.installed ? `Version ${engine.version || "installed"}.` : ""}
                    </span>
                    <span className="text-xs text-base-content/40">
                      github.com/{engine?.source}
                    </span>
                  </div>
                  <div className="flex gap-2 border-t border-neutral/50 p-3">
                    {engine?.installed && modelId in ENGINE_MODELS && (
                      <GhostButton className="flex-1" onClick={() => use(modelId)}>
                        Use
                      </GhostButton>
                    )}
                    {!engine?.installed && (
                      <PrimaryButton
                        className="flex-1"
                        disabled={!!engineBusy || engines?.supported === false}
                        onClick={() => engineAction(ELECTRON_COMMANDS.ENGINES_INSTALL, id)}
                      >
                        <Download className="h-4 w-4" />
                        {working ? `Installing ${percent}%` : "Install"}
                      </PrimaryButton>
                    )}
                    {engine?.installed && (
                      <GhostButton
                        className={modelId in ENGINE_MODELS ? "" : "flex-1"}
                        aria-label={`Remove ${name}`}
                        disabled={!!engineBusy}
                        onClick={() => {
                          if (selected === modelId) setSelected("ultrascale-standard-4x");
                          engineAction(ELECTRON_COMMANDS.ENGINES_REMOVE, id);
                        }}
                      >
                        <Trash2 className="h-4 w-4" />
                        {modelId in ENGINE_MODELS ? "" : "Remove"}
                      </GhostButton>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </section>

        {ownModels.length > 0 && (
          <section className="flex flex-col gap-3">
            <h2 className="font-display text-sm font-semibold text-base-content/60">
              Your own
            </h2>
            <div className="grid grid-cols-[repeat(auto-fill,minmax(250px,1fr))] gap-4">
              {ownModels.map((id) => (
                <button key={id} className={cardClass(selected === id)} onClick={() => use(id)}>
                  <div className="flex items-center justify-between gap-2 p-4">
                    <span className="min-w-0 break-words font-display text-sm font-semibold">
                      {id}
                    </span>
                    {selected === id && <SelectedBadge />}
                  </div>
                </button>
              ))}
            </div>
          </section>
        )}
      </div>
    </div>
  );
};

export default ModelsPage;
