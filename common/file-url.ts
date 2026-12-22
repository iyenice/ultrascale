/**
 * Address the window uses to show a file. Each part is encoded by itself, so
 * names may hold %, # and ?. A network path (\\\\nas\\photos) needs its server
 * name in the place of a host: file://nas/photos.
 */
export function fileUrl(file: string): string {
  const path = file.replace(/\\/g, "/").split("/").map(encodeURIComponent).join("/");
  if (/^\/\/[^/]/.test(path)) return `file:${path}`;
  return `file:///${path.replace(/^\//, "").replace(/^([a-z])%3A/i, "$1:")}`;
}
