/** What went wrong, in words that say what to do. */
export const DISK_FULL = "The disk is full. Free some space or choose another output folder.";
export const NOT_SAVED =
  "The result could not be saved. The disk may be full, or the output folder may be protected.";

export const PHOTO_GONE = "The photo is no longer there. It may have been moved, renamed or deleted.";

export function plainError(error: any): string {
  const text: string = error?.message ?? String(error);
  if (/ENOSPC|no space left|not enough space/i.test(text)) return DISK_FULL;
  if (/couldn't write the image|write error|unable to open for write/i.test(text)) return NOT_SAVED;
  return text;
}
