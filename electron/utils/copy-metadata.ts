/** Loaded on first use: it makes a cold start noticeably slower. */
let tool: typeof import("exiftool-vendored").exiftool | null = null;
const load = () => (tool ??= require("exiftool-vendored").exiftool as typeof import("exiftool-vendored").exiftool);
export const endMetadataTool = () => tool?.end();

/** Results are always upright sRGB, so the photo's own rotation and colour
 *  space tags must not be copied along. */
export async function copyMetadata(originalFile: string, outputFile: string): Promise<void> {
  const copying = load().write(outputFile, {}, {
    writeArgs: [
      "-overwrite_original_in_place",
      "-tagsFromFile",
      originalFile,
      "-all:all",
      "--Orientation",
      "--ColorSpace",
    ],
  });
  // Metadata is a nice-to-have: it must never keep the queue waiting.
  copying.catch(() => {});
  let timer: NodeJS.Timeout | undefined;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("Copying took too long.")), 20_000);
  });
  try {
    await Promise.race([copying, limit]);
  } finally {
    clearTimeout(timer);
  }
}
