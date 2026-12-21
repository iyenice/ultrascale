import { ImageFormat } from "@/lib/valid-formats";
import { ModelId } from "@common/models-list";
import { atom } from "jotai";
import { stored } from "./stored";

export const customModelsPathAtom = stored<string | null>(
  "customModelsPath",
  null,
);

export const selectedModelIdAtom = stored<ModelId | string>(
  "selectedModelId",
  "ultrascale-standard-4x",
);
export const doubleUpscaleAtom = stored("doubleUpscale", false);
export const gpuIdAtom = stored("gpuId", "");
export const saveImageAsAtom = stored<ImageFormat>(
  "saveImageAs",
  "png",
);

export const scaleAtom = stored<string>("scale", "4");

export const batchModeAtom = atom<boolean>(false);

export type AppTab = "upscale" | "batch" | "models" | "settings";
export const activeTabAtom = atom<AppTab>("upscale");

/**
 * The path to the last folder the user saved an image to.
 * Reset to "" if rememberOutputFolder is false.
 */
export const savedOutputPathAtom = stored<string | null>(
  "savedOutputPath",
  null,
);

export const progressAtom = atom<string>("");

export const rememberOutputFolderAtom = stored<boolean>(
  "rememberOutputFolder",
  false,
);

export const dontShowCloudModalAtom = stored<boolean>(
  "dontShowCloudModal",
  false,
);

export const noImageProcessingAtom = stored<boolean>(
  "noImageProcessing",
  false,
);

export const compressionAtom = stored<number>("compression", 0);

export const overwriteAtom = stored("overwrite", false);

export const turnOffNotificationsAtom = stored(
  "turnOffNotifications",
  false,
);

export const ttaModeAtom = stored("ttaMode", false);

export const viewTypeAtom = stored<"slider" | "lens">(
  "viewType",
  "slider",
);

export const lensSizeAtom = stored<number>("lensSize", 100);

export const customWidthAtom = stored<number>("customWidth", 0);

export const useCustomWidthAtom = stored<boolean>(
  "useCustomWidth",
  false,
);

export const tileSizeAtom = stored<number | null>("tileSize", null);

// CLIENT SIDE ONLY
export const showSidebarAtom = stored("showSidebar", true);


export const enableContributionAtom = stored(
  "enableContribution",
  true,
);

export const userStatsAtom = stored("userStats", {
  totalUpscales: 0,
  doubleUpscales: 0,
  batchUpscales: 0,
  imageUpscales: 0,
  averageUpscaleTime: 0,
  lastUpscaleDuration: 0,
  lastUsedAt: 0,
});

export const copyMetadataAtom = stored<boolean>(
  "copyMetadata",
  false,
);
