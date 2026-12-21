/**
 * The same app with the real engine, because the stand-in can be wrong about it.
 * REAL_ENGINE names a Linux build of the engine; FACE_MODELS and FACE_PHOTO add
 * face restoration, ADD_ONS a data/engines folder with the optional engines.
 */
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { App, MODEL, fs, look, path, picture, sharp, until, wait } from "./harness.mjs";

const { REAL_ENGINE, FACE_MODELS, FACE_PHOTO, ADD_ONS } = process.env;
const skip = !REAL_ENGINE && "needs REAL_ENGINE";
let app;
beforeEach(() => (app = REAL_ENGINE ? new App(REAL_ENGINE) : null));
afterEach(() => app?.remove());
const photo = (...p) => path.join(app.photos, ...p);
const failures = async () => (await app.items()).filter((t) => /: /.test(t));

test("real engine: formats, sizes, a missing folder and a damaged photo", { skip }, async () => {
  const a = await picture(photo("a.png"), { color: "#c03020" });
  await app.start();
  for (const [settings, w] of [
    [{ saveImageAs: "png", scale: "4" }, 160],
    [{ saveImageAs: "jpg", scale: "2", compression: 10 }, 80],
    [{ saveImageAs: "webp", scale: "3" }, 120],
    [{ saveImageAs: "png", sizeMode: "width", targetWidth: 101 }, 101],
    [{ sizeMode: "scale", scale: "2", doubleUpscale: true, savedOutputPath: photo("new", "folder") }, 160],
    [{ doubleUpscale: false, scale: "4", extraFormat: "avif" }, 160],
  ]) {
    await app.settings({ selectedModelId: MODEL, ...settings });
    const dir = settings.savedOutputPath ?? (settings.extraFormat ? photo("new", "folder") : app.photos);
    const before = fs.existsSync(dir) ? app.outputs(dir) : [];
    await app.open(a);
    await app.upscale(60000);
    assert.deepEqual(await failures(), [], JSON.stringify(settings));
    const [made] = app.outputs(dir).filter((f) => !before.includes(f));
    const r = await look(path.join(dir, made));
    assert.equal(r.w, w, made);
    assert.ok(Math.abs(r.rgb[0] - 0xc0) < 14 && Math.abs(r.rgb[2] - 0x20) < 14, `${made} ${r.rgb}`);
  }
  fs.writeFileSync(photo("bad.jpg"), "no picture");
  await app.open(photo("bad.jpg"));
  await app.upscale();
  assert.match((await failures())[0], /damaged or is not an image/);
});

test("real engine: Stop, then start again", { skip }, async () => {
  const a = await picture(photo("a.png"), { w: 220, h: 200 });
  await app.start();
  await app.settings({ selectedModelId: MODEL });
  await app.open(a);
  await app.click("^Upscale image$");
  await wait(700);
  await app.click("^Stop$");
  await until(async () => !(await app.running()), "Stop", 5000);
  assert.deepEqual(fs.readdirSync(app.photos), ["a.png"]);
  await app.upscale(120000);
  assert.deepEqual(await failures(), []);
  assert.equal((await look(photo(app.outputs()[0]))).w, 880);
});

test("real engine: comparing models", { skip }, async () => {
  const a = await picture(photo("a.png"), { w: 64, h: 64 });
  await app.start();
  await app.settings({ selectedModelId: MODEL });
  await app.open(a);
  await app.click("^Compare models on this image$");
  await until(() => app.js(`[...document.querySelectorAll("button")].some(b=>/^Compare \\d/.test(b.textContent)&&!b.disabled)`), "the dialog");
  await app.click("^Compare \\d models$");
  await until(async () => /Try another detail/.test(await app.text()), "the results", 400000);
  assert.doesNotMatch(await app.text(), /could not process/);
});

test("real engine and face models: GFPGAN and CodeFormer", { skip: skip || (!FACE_MODELS && "needs FACE_MODELS") }, async () => {
  fs.copyFileSync(FACE_PHOTO, photo("g.jpg"));
  fs.mkdirSync(app.data(), { recursive: true });
  fs.symlinkSync(FACE_MODELS, app.data("face-models"));
  await app.start();
  for (const faceModel of ["gfpgan", "codeformer"]) {
    await app.settings({ selectedModelId: MODEL, scale: "2", faceModel, faceDevice: "cpu" });
    await app.open(photo("g.jpg"));
    await app.upscale(400000);
    assert.deepEqual(await failures(), []);
    assert.ok(app.outputs().some((f) => f.endsWith(`_${faceModel}.png`)), app.outputs().join());
  }
  const [c, g] = await Promise.all(app.outputs().map((f) => sharp(photo(f)).stats()));
  assert.notDeepEqual(c.channels, g.channels);
});

test("add-on engines and JPEG XL", { skip: skip || (!ADD_ONS && "needs ADD_ONS") }, async () => {
  const a = await picture(photo("a.png"), { w: 64, h: 48, color: "#3060c0" });
  fs.mkdirSync(app.data(), { recursive: true });
  fs.cpSync(ADD_ONS, app.data("engines"), { recursive: true });
  await app.start();
  const has = (id) => fs.existsSync(app.data("engines", id, "engine.json"));
  for (const id of ["realcugan", "waifu2x"].filter(has)) {
    await app.settings({ selectedModelId: `engine:${id}`, extraFormat: "" });
    await app.open(a);
    await app.upscale(120000);
    assert.deepEqual(await failures(), [], id);
  }
  if (has("jxl")) {
    await app.settings({ selectedModelId: MODEL, extraFormat: "jxl" });
    await app.open(a);
    await app.upscale(60000);
    assert.deepEqual(await failures(), []);
    const [f] = app.outputs().filter((f) => f.endsWith(".jxl"));
    assert.ok(fs.statSync(photo(f)).size > 50);
  }
  assert.ok(app.outputs().length >= 1);
});
