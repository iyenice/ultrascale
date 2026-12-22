/** Rules that need no window. Run `npm run build` first. */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const out = "../../export/electron/utils";
const { Results } = require(`${out}/results.js`);
const { percentReader } = require(`${out}/percent.js`);
const { engineArguments } = require(`${out}/get-arguments.js`);
const { runProgram, stopJobs } = require(`${out}/jobs.js`);
const { listModels } = require(`${out}/list-models.js`);
const getModelScale = require("../../export/common/check-model-scale.js").default;

const place = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ultrascale-unit-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const photo = path.join(dir, "a.png");
  fs.writeFileSync(photo, "photo");
  const results = new Results(path.join(dir, "results.json"));
  const ask = (more = {}) =>
    results.plan({ source: photo, folder: "", label: "_ultrascale_4x_m", ext: "png", settings: { q: 1 }, redo: false, ...more });
  const make = async (more, text = "result") => {
    const plan = ask(more);
    if (!plan.done) fs.writeFileSync(plan.work, text);
    return plan.done ? plan.file : results.finish(plan);
  };
  return { dir, photo, results, ask, make, names: () => fs.readdirSync(dir).filter((f) => /_ultrascale_/.test(f)).sort() };
};

test("results: the same work is reused, other settings get a number", async (t) => {
  const { ask, make, names } = place(t);
  await make();
  assert.equal(ask().done, true);
  await make({ settings: { q: 2 } });
  assert.deepEqual(names(), ["a_ultrascale_4x_m (2).png", "a_ultrascale_4x_m.png"]);
  assert.equal(path.basename(ask({ settings: { q: 2 } }).file), "a_ultrascale_4x_m (2).png");
  assert.equal(ask({ settings: { q: 2 } }).done, true);
});

test("results: redo replaces its own result, never another photo's", async (t) => {
  const { dir, make, names } = place(t);
  const other = path.join(dir, "sub", "a.png");
  fs.mkdirSync(path.dirname(other));
  fs.writeFileSync(other, "other photo");
  await make({}, "first");
  await make({ redo: true }, "again");
  assert.equal(names().length, 1);
  await make({ source: other, folder: dir, redo: true }, "other");
  assert.equal(fs.readFileSync(path.join(dir, "a_ultrascale_4x_m.png"), "utf8"), "again");
  assert.equal(names().length, 2);
});

test("results: an edited photo is done again", async (t) => {
  const { photo, ask, make } = place(t);
  await make();
  fs.writeFileSync(photo, "edited photo");
  assert.equal(ask().done, false);
});

test("results: files made by older versions are still recognised", async (t) => {
  const { dir, ask } = place(t);
  fs.writeFileSync(path.join(dir, "a_ultrascale_4x_m.png"), "made by 1.2.0");
  assert.equal(ask().done, true);
});

test("results: a locked old result does not cost the new one", async (t) => {
  const { dir, results, ask, make } = place(t);
  await make({}, "old");
  const plan = ask({ redo: true });
  fs.writeFileSync(plan.work, "new");
  const real = fs.renameSync;
  fs.renameSync = (from, to) => {
    if (to === plan.file) throw Object.assign(new Error("locked"), { code: "EPERM" });
    return real(from, to);
  };
  try {
    const saved = await results.finish(plan);
    assert.equal(fs.readFileSync(saved, "utf8"), "new");
    assert.notEqual(saved, plan.file);
  } finally {
    fs.renameSync = real;
  }
  assert.equal(fs.readFileSync(path.join(dir, "a_ultrascale_4x_m.png"), "utf8"), "old");
});

test("results: only its own unfinished files are cleaned up", (t) => {
  const { dir, photo, results, ask } = place(t);
  const { work } = ask();
  fs.writeFileSync(work, "half");
  const index = path.join(dir, "results.json");
  const data = JSON.parse(fs.readFileSync(index, "utf8"));
  data.unfinished.push(photo); // a damaged or edited list
  fs.writeFileSync(index, JSON.stringify(data));
  results.cleanUp();
  assert.ok(!fs.existsSync(work));
  assert.ok(fs.existsSync(photo));
});

test("results: a broken list is ignored", async (t) => {
  const { dir, make, names } = place(t);
  fs.writeFileSync(path.join(dir, "results.json"), "{broken");
  await make();
  assert.equal(names().length, 1);
});

test("results: format limits", (t) => {
  const { ask } = place(t);
  assert.throws(() => ask({ ext: "webp", width: 16384, height: 10 }), /WEBP files can be at most 16383/);
  assert.throws(() => ask({ ext: "avif", width: 10, height: 16385 }), /AVIF/);
  assert.equal(ask({ ext: "webp", width: 16383, height: 10 }).done, false);
  assert.equal(ask({ ext: "png", width: 90000, height: 10 }).done, false);
});

test("progress numbers survive any chunking", () => {
  for (const chunks of [["12.50%\n25.00%\n"], ["12.", "50%25", ".00%"], ["12,50%", "\r25,00%"]]) {
    const read = percentReader();
    const seen = chunks.map(read).filter((v) => v !== null);
    assert.equal(seen.at(-1), 25);
  }
  assert.equal(percentReader()("no number"), null);
});

test("engine arguments", () => {
  const run = { input: "i", output: "o", modelsPath: "m", model: "x-4x", scale: "4", format: "png" };
  assert.deepEqual(engineArguments(run), ["-i", "i", "-o", "o", "-m", "m", "-n", "x-4x", "-f", "png", "-c", "0"]);
  assert.ok(engineArguments({ ...run, scale: "2" }).join(" ").includes("-s 2"));
  const wide = engineArguments({ ...run, scale: "2", customWidth: "900" }).join(" ");
  assert.ok(wide.includes("-w 900") && !wide.includes("-s"));
});

test("every model in the catalogue gets its right native scale", () => {
  const want = { "realesr-animevideov3-x2": "2", "realesr-animevideov3-x3": "3" };
  const ids = ["catalog/models", "resources/models"].flatMap((d) => listModels(path.join(import.meta.dirname, "../..", d)));
  assert.ok(ids.length >= 20, `${ids.length}`);
  for (const id of ids) assert.equal(getModelScale(id), want[id] ?? "4", id);
});

test("file addresses for the window", () => {
  const { fileUrl } = require("../../export/common/file-url.js");
  assert.equal(fileUrl("C:\\My Photos\\100% #1?.jpg"), "file:///C:/My%20Photos/100%25%20%231%3F.jpg");
  // a NAS: its name is the host, and not a letter of it may be lost
  assert.equal(fileUrl("\\\\NAS\\photos\\ğ.jpg"), "file://NAS/photos/%C4%9F.jpg");
  assert.equal(new URL(fileUrl("\\\\NAS\\photos\\a.jpg")).host, "nas");
  assert.equal(fileUrl("/home/a/b.png"), "file:///home/a/b.png");
});

test("window addresses open the right file on Windows", { skip: process.platform !== "win32" && "Windows only" }, () => {
  const { fileUrl } = require("../../export/common/file-url.js");
  const { fileURLToPath } = require("node:url");
  for (const file of ["C:\\My Photos\\100% #1.jpg", "\\\\nas\\photos\\a b.jpg"]) assert.equal(fileURLToPath(fileUrl(file)), file);
});

test("settings: kept, whole, and safe against a damaged file", (t) => {
  const { JsonStore } = require("../../export/electron/utils/json-store.js");
  const { dir } = place(t);
  const file = path.join(dir, "settings.json");
  fs.writeFileSync(file, '{"watch-enabled":true}'); // as older versions wrote it
  const store = new JsonStore(file);
  assert.equal(store.get("watch-enabled"), true);
  for (let i = 0; i < 20; i++) store.set(`k${i}`, i);
  const again = new JsonStore(file);
  assert.equal(again.get("k0"), 0);
  assert.equal(again.get("k19"), 19);
  assert.equal(again.get("watch-enabled"), true);
  fs.writeFileSync(file, "{half");
  assert.equal(new JsonStore(file).get("k0"), undefined);
});

test("photos are not kept open after a preview", async (t) => {
  // On Windows an open file cannot be renamed or overwritten. Elsewhere this
  // only checks that the switch behind it is set.
  const { loadSharp } = require("../../export/electron/utils/sharp.js");
  const sharp = loadSharp();
  assert.equal(sharp.cache().items.max, 0);
  const { dir } = place(t);
  for (const ext of ["jpg", "png", "webp"]) {
    const file = path.join(dir, `p.${ext}`);
    await sharp({ create: { width: 600, height: 400, channels: 3, background: "#2a8" } }).toFile(file);
    await sharp(file).metadata();
    await sharp(file).rotate().resize(176, 132).webp().toBuffer();
    fs.writeFileSync(`${file}.new`, "new");
    fs.renameSync(`${file}.new`, file);
    assert.equal(fs.readFileSync(file, "utf8"), "new");
  }
});

test("versions are compared as numbers", () => {
  const { isNewer } = require("../../export/common/is-newer.js");
  assert.equal(isNewer("1.10.0", "1.9.2"), true);
  assert.equal(isNewer("1.4.0", "1.4.0"), false);
  assert.equal(isNewer("1.1.0", "1.4.0"), false);
  assert.equal(isNewer("2.0.0-beta", "1.4.0"), false);
  assert.equal(isNewer("", "1.4.0"), false);
});

test("results: more than the engine can save is refused", (t) => {
  const { ask } = place(t);
  assert.throws(() => ask({ width: 27000, height: 27000 }), /729 megapixels/); // measured: fails
  assert.equal(ask({ width: 26000, height: 26000 }).done, false); // measured: works
});

const node = (code, options) => runProgram(process.execPath, ["-e", code], { group: "t", ...options });
test("jobs: exit code, text and failure lines", async () => {
  const ok = await node(`console.error("10.00%");console.error("hello")`);
  assert.deepEqual([ok.code, ok.text, ok.stopped, ok.failed], [0, "hello", false, false]);
  const quiet = await node(`process.stderr.write("🚨 Error: no")`, { failOn: /error/i });
  assert.deepEqual([quiet.code, quiet.failed], [0, true]);
  const long = await node(`console.error("vkAllocateMemory failed");setTimeout(()=>{},60000)`, { failOn: /failed/ });
  assert.equal(long.failed, true); // it does not go on for a minute
  await assert.rejects(runProgram("/no/such/program", [], { group: "t" }), /ENOENT/);
});

test("jobs: Stop ends only its own group and never waits for a stuck program", { skip: process.platform === "win32" }, async () => {
  const stuck = node(`process.on("SIGTERM",()=>{});console.error("up");setTimeout(()=>process.exit(),6000)`, { group: "a" });
  const other = node(`setTimeout(()=>{},700)`, { group: "b" });
  await new Promise((r) => setTimeout(r, 400));
  const at = Date.now();
  stopJobs("a");
  assert.equal((await stuck).stopped, true);
  assert.ok(Date.now() - at < 4000);
  assert.equal((await other).stopped, false);
});
