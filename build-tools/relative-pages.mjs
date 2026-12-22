/**
 * Next writes addresses such as "/_next/…", which on disk would mean the top
 * folder of the drive. This makes them relative to the page, so the window can
 * load the interface as plain files.
 */
import fs from "node:fs";
import path from "node:path";

const root = "renderer/out";
for (const name of fs.readdirSync(root, { recursive: true }).map(String)) {
  if (!/\.(html|css|js)$/.test(name)) continue;
  const file = path.join(root, name);
  const text = fs.readFileSync(file, "utf8");
  const next = name.endsWith(".css")
    ? text.replaceAll("url(/_next/static/", "url(../")
    : text.replaceAll('"/_next/', '"./_next/');
  if (next !== text) fs.writeFileSync(file, next);
}
const page = fs.readFileSync(path.join(root, "index.html"), "utf8");
if (/(src|href)="\/_next/.test(page) || !page.includes('"./_next/')) throw new Error("The page still has absolute addresses.");
