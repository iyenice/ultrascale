import React, { useEffect, useState } from "react";
import { useAtom } from "jotai";
import { ELECTRON_COMMANDS } from "@common/electron-commands";
import { useAtomValue } from "jotai";
import {
  FaceModel,
  faceDetailedAtom,
  faceDeviceAtom,
  faceFidelityAtom,
  faceGpuIdAtom,
  faceModelAtom,
  faceStrengthAtom,
} from "@/atoms/queue-atom";
import { Segmented, Toggle } from "@/components/ui-kit";

type Status = {
  detector: boolean;
  gfpgan: boolean;
  codeformer: boolean;
  sizes: Record<string, number>;
};
const mb = (bytes: number) => `${Math.round(bytes / 1024 / 1024)} MB`;
const label = "text-xs font-semibold tracking-[0.08em] text-base-content/60";

const NOTES: Record<FaceModel, string> = {
  off: "Faces are left as the upscaler made them.",
  gfpgan: "Repairs smeared faces and keeps them close to the original.",
  codeformer: "Rebuilds badly damaged faces more strongly. For personal use only.",
};

const FaceControl = () => {
  const [model, setModel] = useAtom(faceModelAtom);
  const [strength, setStrength] = useAtom(faceStrengthAtom);
  const [fidelity, setFidelity] = useAtom(faceFidelityAtom);
  const [detailed, setDetailed] = useAtom(faceDetailedAtom);
  const [status, setStatus] = useState<Status | null>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<{ received: number; total: number } | null>(null);
  const [error, setError] = useState("");
  const device = useAtomValue(faceDeviceAtom);
  const deviceId = useAtomValue(faceGpuIdAtom);
  const [warm, setWarm] = useState<{
    model: string | null;
    status: string;
    provider?: string;
    error?: string;
  } | null>(null);

  const refresh = () =>
    window.electron.invoke(ELECTRON_COMMANDS.FACE_STATUS).then(setStatus);

  useEffect(() => {
    refresh();
    const offProgress = window.electron.on(ELECTRON_COMMANDS.FACE_PROGRESS, (_, data) =>
      setProgress(data),
    );
    const offState = window.electron.on(ELECTRON_COMMANDS.FACE_STATE, (_, data) =>
      setWarm(data),
    );
    window.electron.invoke(ELECTRON_COMMANDS.FACE_GET_STATE).then(setWarm);
    return () => {
      offProgress?.();
      offState?.();
    };
  }, []);

  const ready = model === "off" || (status?.detector && status?.[model]);

  // Load the chosen model in the background as soon as it can be used.
  useEffect(() => {
    if (model !== "off" && ready && status) {
      window.electron.send(ELECTRON_COMMANDS.FACE_WARM, { model, device, deviceId });
    }
  }, [model, device, deviceId, ready, status]);

  const warmLine =
    model === "off" || !ready
      ? ""
      : warm?.model === model && warm.status === "ready"
        ? `Ready, runs on the ${warm.provider}.`
        : warm?.status === "error" && warm.model === model
          ? `Could not load: ${warm.error}`
          : "Loading the face model in the background…";
  const needed =
    model === "off" || !status
      ? 0
      : (status.detector ? 0 : status.sizes.detector) + (status[model] ? 0 : status.sizes[model]);

  const download = async () => {
    setBusy(true);
    setError("");
    const result = await window.electron.invoke(ELECTRON_COMMANDS.FACE_INSTALL, model);
    if (!result?.ok) setError(result?.error ?? "The download failed.");
    setBusy(false);
    setProgress(null);
    refresh();
  };

  return (
    <div className="flex flex-col gap-2">
      <span className={label}>FACES</span>
      <Segmented<FaceModel>
        value={model}
        onChange={(value) => {
          setModel(value);
          setError("");
        }}
        className="flex"
        options={[
          { value: "off", label: "Off" },
          { value: "gfpgan", label: "GFPGAN" },
          { value: "codeformer", label: "CodeFormer" },
        ]}
      />
      <p className="text-xs leading-relaxed text-base-content/55">{NOTES[model]}</p>

      {warmLine && (
        <p
          className={`text-xs ${warm?.status === "error" && warm.model === model ? "text-error" : "text-base-content/55"}`}
        >
          {warmLine}
        </p>
      )}

      {model !== "off" && ready && (
        <div className="flex flex-col gap-2">
          <label className="flex items-center justify-between gap-3 text-sm text-base-content/60">
            <span className="shrink-0">Strength {strength}%</span>
            <input
              type="range"
              min={10}
              max={100}
              step={5}
              value={strength}
              onChange={(e) => setStrength(Number(e.target.value))}
              className="range range-secondary range-xs w-40"
            />
          </label>
          {model === "codeformer" && (
            <label
              title="Lower = stronger restoration, higher = closer to the original face"
              className="flex items-center justify-between gap-3 text-sm text-base-content/60"
            >
              <span className="shrink-0">Fidelity {Math.round(fidelity * 100)}%</span>
              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={fidelity}
                onChange={(e) => setFidelity(Number(e.target.value))}
                className="range range-secondary range-xs w-40"
              />
            </label>
          )}
          <label
            title="Scans large images in overlapping tiles to catch smaller faces in group photos"
            className="flex cursor-pointer items-center justify-between gap-2 py-0.5 text-sm text-base-content/60"
          >
            <span>Detailed face scan</span>
            <Toggle checked={detailed} onChange={setDetailed} />
          </label>
        </div>
      )}

      {model !== "off" && status && !ready && (
        <div className="flex flex-col gap-2 rounded-xl border border-neutral/70 bg-base-100 p-3">
          <p className="text-xs leading-relaxed text-base-content/70">
            The face models are not on this PC yet. They are downloaded once into
            the data folder.
          </p>
          {busy && progress ? (
            <>
              <div className="h-1.5 overflow-hidden rounded-full bg-base-200">
                <div
                  className="h-full rounded-full bg-secondary transition-all"
                  style={{ width: `${(progress.received / Math.max(progress.total, 1)) * 100}%` }}
                />
              </div>
              <p className="text-xs tabular-nums text-base-content/55">
                {mb(progress.received)} of {mb(progress.total)}
              </p>
            </>
          ) : (
            <button
              disabled={busy}
              onClick={download}
              className="h-10 rounded-lg bg-secondary text-sm font-semibold text-secondary-content hover:opacity-90 disabled:opacity-50"
            >
              {busy ? "Starting…" : `Download face models, ${mb(needed)}`}
            </button>
          )}
          {error && <p className="text-xs text-error">{error}</p>}
        </div>
      )}
    </div>
  );
};

export default FaceControl;
