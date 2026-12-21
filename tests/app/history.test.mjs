/** Bugs fixed in earlier versions. These keep them fixed. */
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { App, MODEL, fs, look, path, picture, sharp, until, wait } from "./harness.mjs";

let app;
beforeEach(() => (app = new App()));
afterEach(() => app.remove());
const photo = (...p) => path.join(app.photos, ...p);
const near = (rgb, want, by = 12) => rgb.every((v, i) => Math.abs(v - want[i]) < by);
const failures = async () => (await app.items()).filter((t) => /: /.test(t));

test("names with %, #, &, accents and words like error all work (1.0.1)", async () => {
  const names = ["100% done.png", "a%20b.png", "c#1 & d.png", "ğüşiöç İ.png", "error failed 50%.png", "it's 😀.png"];
  const files = [];
  for (const n of names) files.push(await picture(photo(n)));
  await app.start();
  await app.settings({ selectedModelId: MODEL });
  await app.open(...files);
  await app.upscale(60000);
  assert.deepEqual(await failures(), []);
  assert.equal(app.outputs().length, names.length);
  for (const n of names) assert.ok(app.outputs().includes(`${path.parse(n).name}_ultrascale_4x_${MODEL}.png`), n);
});

test("a damaged photo fails with a reason and the queue goes on (1.0.1)", async () => {
  fs.writeFileSync(photo("a-bad.jpg"), "not a picture");
  fs.writeFileSync(photo("b-empty.png"), "");
  const good = await picture(photo("c.png"));
  await app.start();
  await app.settings({ selectedModelId: MODEL });
  await app.open(photo("a-bad.jpg"), photo("b-empty.png"), good);
  await app.upscale();
  assert.equal((await failures()).length, 2);
  assert.match((await failures())[0], /damaged|could not/i);
  assert.equal(app.outputs().length, 1);
});

test("an engine crash fails one photo, not the queue (1.0.1)", async () => {
  const a = await picture(photo("a.png"));
  app.engine({ failAt: 50 });
  await app.start();
  await app.settings({ selectedModelId: MODEL });
  await app.open(a);
  await app.upscale();
  assert.match((await failures())[0], /stopped unexpectedly/);
  assert.deepEqual(fs.readdirSync(app.photos), ["a.png"], "a damaged file was left behind");
  app.engine({});
  await app.upscale();
  assert.equal(app.outputs().length, 1);
});

test("portrait phone photos come out upright (1.0.1)", async () => {
  await sharp({ create: { width: 60, height: 40, channels: 3, background: "#888888" } })
    .withMetadata({ orientation: 6 }).jpeg().toFile(photo("p.jpg"));
  await app.start();
  await app.settings({ selectedModelId: MODEL });
  await app.open(photo("p.jpg"));
  await app.upscale();
  const r = await look(photo(app.outputs()[0]));
  assert.deepEqual([r.w, r.h], [160, 240]);
});

test("Display P3 colours are kept (1.2.0)", async () => {
  await sharp({ create: { width: 40, height: 40, channels: 3, background: { r: 60, g: 200, b: 70 } } })
    .withIccProfile("p3").png().toFile(photo("p3.png"));
  const want = (await look(await (async () => {
    await sharp(photo("p3.png")).png().toFile(photo("srgb-check.png"));
    return photo("srgb-check.png");
  })())).rgb;
  await app.start();
  await app.settings({ selectedModelId: MODEL });
  await app.open(photo("p3.png"));
  await app.upscale();
  assert.ok(near((await look(photo(app.outputs()[0]))).rgb, want, 4), `got ${(await look(photo(app.outputs()[0]))).rgb}, want ${want}`);
});

test("BMP, TIFF and AVIF photos can be opened (1.7 series)", async () => {
  await picture(photo("t.tif"));
  await picture(photo("v.avif"));
  const [w, h] = [40, 30];
  const bmp = Buffer.alloc(54 + w * h * 4);
  bmp.write("BM"); bmp.writeUInt32LE(bmp.length, 2); bmp.writeUInt32LE(54, 10); bmp.writeUInt32LE(40, 14);
  bmp.writeInt32LE(w, 18); bmp.writeInt32LE(h, 22); bmp.writeUInt16LE(1, 26); bmp.writeUInt16LE(32, 28);
  for (let i = 0; i < w * h; i++) bmp.writeUInt32LE(0x00204080, 54 + i * 4);
  fs.writeFileSync(photo("b.bmp"), bmp);
  await app.start();
  await app.settings({ selectedModelId: MODEL });
  await app.open(photo("t.tif"), photo("v.avif"), photo("b.bmp"));
  await app.upscale();
  assert.deepEqual(await failures(), []);
  const b = await look(photo(`b_ultrascale_4x_${MODEL}.png`));
  assert.ok(near(b.rgb, [0x20, 0x40, 0x80], 3), `${b.rgb}`);
  assert.equal(await app.js(`[...document.querySelectorAll("button.group img")].filter(i=>i.naturalWidth>0).length`), 3);
});

test("HEIC photos can be opened (1.2.0)", { skip: !process.env.HEIC_PHOTO && "needs HEIC_PHOTO" }, async () => {
  fs.copyFileSync(process.env.HEIC_PHOTO, photo("i.heic"));
  await app.start();
  await app.settings({ selectedModelId: MODEL });
  await app.open(photo("i.heic"));
  await app.upscale(60000);
  assert.deepEqual(await failures(), []);
  assert.equal(app.outputs().length, 1);
});

test("dropping files on the window adds them (1.1.0)", async () => {
  const a = await picture(photo("a.png"));
  await app.start();
  const data = { items: [], files: [a], dragOperationsMask: 1 };
  for (const type of ["dragEnter", "dragOver", "drop"])
    await app.page.call("Input.dispatchDragEvent", { type, x: 500, y: 400, data });
  await until(async () => (await app.items()).length === 1, "the dropped photo");
});

test("Upscale again makes the picture again (1.1.0)", async () => {
  const a = await picture(photo("a.png"));
  await app.start();
  await app.settings({ selectedModelId: MODEL });
  await app.open(a);
  await app.upscale();
  await app.upscale();
  assert.equal(app.runs().length, 2);
  assert.equal(app.outputs().length, 1, "it replaces its own earlier result");
});

test("an unchanged photo with unchanged settings is not done twice", async () => {
  const a = await picture(photo("a.png"));
  await app.start();
  for (const extra of ["", "avif"]) {
    for (let i = 0; i < 2; i++) {
      await app.settings({ selectedModelId: MODEL, extraFormat: extra });
      await app.open(a);
      await app.upscale();
    }
    assert.match((await app.items()).join(), /Used existing/);
  }
  assert.equal(app.runs().length, 2);
});

test("running twice does not share a name with a normal run (1.0.1)", async () => {
  const a = await picture(photo("a.png"));
  await app.start();
  await app.settings({ selectedModelId: MODEL, scale: "2" });
  await app.open(a);
  await app.upscale();
  await app.settings({ doubleUpscale: true });
  await app.open(a);
  await app.upscale();
  const sizes = await Promise.all(app.outputs().map(async (f) => (await look(photo(f))).w));
  assert.deepEqual(sizes.sort((x, y) => x - y), [80, 160]);
  assert.deepEqual(fs.readdirSync(app.data("temp")), []);
});

test("Settings-page values reach the engine after a restart (1.2.0)", async () => {
  const a = await picture(photo("a.png"));
  await app.start();
  await app.settings({ selectedModelId: MODEL, saveImageAs: "jpg", compression: 20, tileSize: 64, ttaMode: true, gpuId: "1", sizeMode: "width", targetWidth: 100 });
  await wait(500);
  await app.stop();
  await app.start();
  await app.open(a);
  await app.upscale();
  const args = app.runs()[0].args.join(" ");
  for (const part of ["-c 20", "-t 64", "-x", "-g 1", "-w 100", "-f jpg"]) assert.ok(args.includes(part), `${part} in ${args}`);
  assert.equal((await look(photo(app.outputs()[0]))).w, 100);
});

test("a second launch does not empty the running app's temp folder (1.0.1)", async () => {
  await app.start();
  fs.mkdirSync(app.data("temp"), { recursive: true });
  fs.writeFileSync(app.data("temp/in-use.png"), "x");
  const other = app.spawn([]);
  await new Promise((r) => other.on("exit", r));
  assert.ok(fs.existsSync(app.data("temp/in-use.png")));
});

test("many photos do not push the panel off screen (1.0.1)", async () => {
  const files = [];
  for (let i = 0; i < 40; i++) files.push(await picture(photo(`m${i}.png`)));
  await app.start();
  await app.open(...files);
  const right = await app.js(`document.querySelector("aside").getBoundingClientRect().right - innerWidth`);
  assert.ok(Math.abs(right) < 1, `off by ${right}`);
});

test("camera data is copied when asked, without the rotation (1.2.0)", async () => {
  await sharp({ create: { width: 60, height: 40, channels: 3, background: "#888888" } })
    .withExif({ IFD0: { Make: "TestCam", Orientation: "6" } }).jpeg().toFile(photo("m.jpg"));
  await app.start();
  await app.settings({ selectedModelId: MODEL, saveImageAs: "jpg", copyMetadata: true });
  await app.open(photo("m.jpg"));
  await app.upscale();
  const meta = await sharp(photo(app.outputs()[0])).metadata();
  assert.ok(meta.exif?.includes("TestCam"), "no camera data");
  assert.ok(!meta.orientation || meta.orientation === 1);
});

test("a crash leaves nothing behind that looks like a result", async () => {
  const a = await picture(photo("a.png"));
  app.engine({ partial: true, ms: 20000 });
  await app.start();
  await app.settings({ selectedModelId: MODEL });
  await app.open(a);
  await app.click("^Upscale image$");
  await until(() => app.runs().length === 1, "the engine");
  await wait(400);
  app.process.kill("SIGKILL");
  process.kill(app.runs()[0].pid, "SIGKILL");
  await app.exited;
  assert.ok(!app.outputs().some((f) => f.startsWith("a_")));
  await app.start();
  await until(() => fs.readdirSync(app.photos).length === 1, "the leftover to be removed", 5000);
});

test("a frozen graphics card is given up and the processor takes over (1.4)", { skip: !process.env.FACE_MODELS && "needs FACE_MODELS" }, async () => {
  fs.copyFileSync(process.env.FACE_PHOTO, photo("g.jpg"));
  fs.mkdirSync(app.data(), { recursive: true });
  fs.symlinkSync(process.env.FACE_MODELS, app.data("face-models"));
  Object.assign(app.env, { ULTRASCALE_TEST_FACE_HANG: "1", ULTRASCALE_TEST_STEP_LIMIT_MS: "9000" });
  await app.start();
  await app.settings({ selectedModelId: MODEL, scale: "2", faceModel: "gfpgan", faceDevice: "auto" });
  await app.open(photo("g.jpg"));
  await app.upscale(120000);
  assert.deepEqual(app.outputs(), [`g_ultrascale_2x_${MODEL}_gfpgan.png`], (await app.items()).join());
});

test("results with and without faces do not share a name (1.1.0)", { skip: !process.env.FACE_MODELS && "needs FACE_MODELS" }, async () => {
  fs.copyFileSync(process.env.FACE_PHOTO, photo("g.jpg"));
  fs.mkdirSync(app.data(), { recursive: true });
  fs.symlinkSync(process.env.FACE_MODELS, app.data("face-models"));
  await app.start();
  for (const faceModel of ["off", "gfpgan"]) {
    await app.settings({ selectedModelId: MODEL, scale: "2", faceModel, faceDevice: "cpu" });
    await app.open(photo("g.jpg"));
    await app.upscale(90000);
  }
  assert.equal(app.outputs().length, 2);
});
