import path from "path";

/** Paths reach the main process as plain file paths. They must not be
 *  URL-decoded: names such as "100% done.png" or "a%20b.png" are valid. */
export default function normalizePath(filePath: string): string {
  return path.normalize(filePath);
}
