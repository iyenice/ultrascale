/**
 * The image library, loaded on first use. Its cache is off: with it, Windows
 * keeps photos open after a preview was made, and then they cannot be renamed,
 * deleted or overwritten, not even by this app.
 */
let library: any = null;

export function loadSharp(): any {
  if (!library) {
    library = require("sharp");
    library.cache(false);
  }
  return library;
}
