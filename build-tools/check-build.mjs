/**
 * Stops the Windows build when a needed file is missing. Built on another
 * system, npm leaves out the Windows parts without saying so, and the app
 * would only fail later, on the user's PC.
 */
import fs from "node:fs";
import path from "node:path";

const root = process.argv[2] ?? "dist/win-unpacked";
const all = fs.readdirSync(root, { recursive: true }).map((f) => String(f).replaceAll("\\", "/"));
const needed = {
  "the app": /^UltraScale\.exe$/,
  "the upscaling engine": /^resources\/bin\/ultrascale-bin\.exe$/,
  "its runtime": /^resources\/bin\/vcomp140\.dll$/,
  "the image library": /sharp-win32-x64\/.*\.node$/,
  "its codecs": /sharp-win32-x64\/.*libvips.*\.dll$/,
  "face restoration": /onnxruntime-node\/bin\/.*win32\/x64\/onnxruntime\.dll$/,
  "its graphics card support": /onnxruntime-node\/bin\/.*win32\/x64\/DirectML\.dll$/,
  "camera data copying": /exiftool-vendored\.exe\/bin\/.*\.exe$/,
  "the license": /^LICENSE\.txt$/,
  "the notices": /^NOTICE\.txt$/,
};
const missing = Object.entries(needed).filter(([, name]) => !all.some((f) => name.test(f))).map(([what]) => what);
for (const id of ["standard", "lite"])
  for (const ext of ["param", "bin"])
    if (!all.includes(`resources/models/ultrascale-${id}-4x.${ext}`)) missing.push(`model ${id}.${ext}`);
if (missing.length > 0) {
  console.error(`The build is not complete. Missing: ${missing.join(", ")}`);
  process.exit(1);
}
console.log(`Build complete, ${all.length} files checked.`);
