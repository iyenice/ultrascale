/** One picture to upscale. */
export type UpscaleJob = {
  /** the photo, or a converted copy the engine can read */
  imagePath: string;
  /** original photo to copy camera data from */
  metadataFrom: string;
  copyMetadata: boolean;
  model: string;
  /** add-on engine, null for the built-in one */
  engine: "realcugan" | "waifu2x" | null;
  /** run the model a second time on its own result */
  twice: boolean;
  scale: string;
  /** result width in pixels instead of a scale */
  customWidth: string | null;
  /** file format the engine writes */
  format: string;
  compression: string;
  gpuId: string | null;
  tileSize: number | null;
  ttaMode: boolean;
  /** clean-up strength of the add-on engines */
  noise: number;
};
