import getModelScale from "../../common/check-model-scale";

export type EngineRun = {
  input: string;
  output: string;
  modelsPath: string;
  model: string;
  scale: string;
  format: string;
  gpuId?: string | null;
  customWidth?: string | null;
  tileSize?: number | null;
  compression?: string;
  ttaMode?: boolean;
};

/** Command line for the built-in engine. */
export function engineArguments(run: EngineRun): string[] {
  const args = ["-i", run.input, "-o", run.output];
  if (!run.customWidth && getModelScale(run.model) !== run.scale) args.push("-s", run.scale);
  args.push("-m", run.modelsPath, "-n", run.model);
  if (run.gpuId) args.push("-g", run.gpuId);
  args.push("-f", run.format);
  if (run.customWidth) args.push("-w", run.customWidth);
  args.push("-c", run.compression ?? "0");
  if (run.tileSize) args.push("-t", String(run.tileSize));
  if (run.ttaMode) args.push("-x");
  return args;
}
