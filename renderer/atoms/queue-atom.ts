import { atom } from "jotai";
import { atomWithStorage } from "jotai/utils";
import { ImageFormat } from "@/lib/valid-formats";

export type Crop = { x: number; y: number; w: number; h: number }; // 0..1 of the image

export type QueueItem = {
  id: string;
  path: string;
  name: string;
  dir: string;
  width?: number;
  height?: number;
  status: "waiting" | "working" | "done" | "failed";
  progress: number;
  /** set while the face pass runs */
  stage?: "faces";
  step?: "prepare" | "upscale" | "faces" | "save";
  stepNumber?: number;
  stepCount?: number;
  elapsed?: number;
  remaining?: number | null;
  overrun?: boolean;
  detail?: string;
  note?: string;
  output?: string;
  outWidth?: number;
  outHeight?: number;
  outSize?: number;
  /** small preview for the strip; "" while it is being made, undefined if it failed */
  thumb?: string;
  /** PNG copy of a BMP, AVIF or TIFF original, for display and the engine */
  view?: string;
  /** file shown in the viewer when the saved file cannot be displayed */
  preview?: string;
  /** file actually sent to the engine when a crop was applied */
  source?: string;
  crop?: Crop;
};

export const queueAtom = atom<QueueItem[]>([]);
export const activeIdAtom = atom<string>("");
export const runningAtom = atom(false);

export type SizeMode = "scale" | "width" | "print";
export const sizeModeAtom = atomWithStorage<SizeMode>("sizeMode", "scale");
/** The width typed under Size > Width, remembered between starts. */
export const targetWidthAtom = atomWithStorage("targetWidth", 3840, undefined, {
  getOnInit: true,
});
export const printSizeAtom = atomWithStorage("printSize", { cm: 30, dpi: 300 });

export type Preset = {
  name: string;
  model: string;
  scale: string;
  sizeMode: SizeMode;
  customWidth: number;
  print: { cm: number; dpi: number };
  format: ImageFormat;
  compression: number;
  twice: boolean;
  extraFormat?: ExtraFormat;
};
export const presetsAtom = atomWithStorage<Preset[]>("presets", []);

/** Output formats the built-in engine cannot write itself. */
export type ExtraFormat = "" | "avif" | "jxl";
export const extraFormatAtom = atomWithStorage<ExtraFormat>("extraFormat", "");
/** Denoise strength for the drawn-art engines: -1 off, 1 light, 3 strong. */
export const noiseAtom = atomWithStorage<number>("engineNoise", -1);

export type EngineState = {
  tempDir: string;
  busy: string | null;
  error: string | null;
  supported: boolean;
  engines: { id: string; installed: boolean; version: string | null; source: string }[];
};
export const enginesAtom = atom<EngineState | null>(null as EngineState | null);

export const ENGINE_MODELS: Record<string, { name: string; note: string }> = {
  "engine:realcugan": { name: "Real-CUGAN", note: "Anime, line art and logos." },
  "engine:waifu2x": { name: "waifu2x", note: "Drawn art, with gentle clean-up." },
};

export type FaceModel = "off" | "gfpgan" | "codeformer";
export const faceModelAtom = atomWithStorage<FaceModel>("faceModel", "off");
export const faceStrengthAtom = atomWithStorage("faceStrength", 80);
export const faceFidelityAtom = atomWithStorage("faceFidelity", 0.6);
export const faceDetailedAtom = atomWithStorage("faceDetailed", false);
export type FaceDevice = "auto" | "gpu" | "cpu";
export const faceDeviceAtom = atomWithStorage<FaceDevice>("faceDevice", "auto");
/** -1 = auto-pick discrete GPU on Windows */
export const faceGpuIdAtom = atomWithStorage<number>("faceGpuId", -1);
