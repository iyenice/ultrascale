import fs from "fs";

/** Models in a folder. Each one needs its .param and its .bin file. */
export function listModels(folder: string): string[] {
  try {
    const files = fs.readdirSync(folder);
    const weights = new Set(files.filter((f) => /\.bin$/i.test(f)).map((f) => f.slice(0, -4)));
    return files
      .filter((f) => /\.param$/i.test(f))
      .map((f) => f.slice(0, -6))
      .filter((name) => weights.has(name));
  } catch {
    return [];
  }
}
