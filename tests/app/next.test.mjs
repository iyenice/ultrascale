/** Found or added after 1.3.0. */
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { App, MODEL, catalogue, fs, look, path, picture, sharp, until, wait } from "./harness.mjs";

let app;
beforeEach(() => (app = new App()));
afterEach(() => app.remove());
const photo = (...p) => path.join(app.photos, ...p);

test("the graphics cards offered are the engine's own, in its order", async () => {
  app.engine({ cards: ["NVIDIA RTX A2000", "Intel UHD Graphics"] }); // Windows lists Intel first
  await app.start();
  await app.click("^Settings$");
  const option = () =>
    app.js(`[...document.querySelectorAll("option")].map(o=>o.value+"|"+o.textContent).filter(t=>/NVIDIA|Intel/.test(t))`);
  await until(async () => (await option()).length >= 2, "the cards");
  assert.deepEqual((await option()).slice(0, 2), ["0|NVIDIA RTX A2000", "1|Intel UHD Graphics"]);
});

test("a picture the engine cannot save is refused before the work", async () => {
  const a = await picture(photo("a.png"), { w: 3000, h: 3000 });
  await app.start();
  await app.settings({ selectedModelId: MODEL, doubleUpscale: true });
  await app.open(a);
  await until(async () => /3000 ×/.test(await app.text()), "the size");
  await app.upscale();
  assert.match((await app.items()).join(), /megapixels/);
  assert.equal(app.runs().length, 0);
});

test("all pasted pictures are taken, not only the first", async () => {
  await app.start();
  await app.js(`(async()=>{
    const dt=new DataTransfer();
    for(const n of ["one","two","three"]){const c=document.createElement("canvas");c.width=40;c.height=30;
      dt.items.add(new File([await new Promise(r=>c.toBlob(r,"image/png"))],n+".png",{type:"image/png"}))}
    window.dispatchEvent(new ClipboardEvent("paste",{clipboardData:dt}))})()`);
  await wait(1200);
  assert.equal((await app.items()).length, 3);
});

test("the automatic update leaves files in the user's own models folder alone", async () => {
  const site = await catalogue({ "Extra_x4.param": Buffer.from("new"), "Extra_x4.bin": Buffer.alloc(500, 1) });
  Object.assign(app.env, site.env);
  const own = path.join(app.root, "models");
  fs.mkdirSync(own);
  for (const e of ["param", "bin"]) fs.writeFileSync(path.join(own, `Extra_x4.${e}`), "my own work");
  try {
    await app.start();
    await app.settings({ customModelsPath: own });
    await wait(10000); // the check runs 8 s after the start
    assert.equal(fs.readFileSync(path.join(own, "Extra_x4.param"), "utf8"), "my own work");
  } finally {
    site.close();
  }
});

test("photos that were not finished are back after closing the app", async () => {
  const files = [];
  for (const n of ["a", "b", "c", "gone"]) files.push(await picture(photo(`${n}.png`)));
  await app.start();
  await app.settings({ selectedModelId: MODEL });
  await app.open(files[0]);
  await app.upscale();
  await app.open(...files.slice(1));
  await wait(500);
  await app.stop();
  fs.rmSync(files[3]);
  await app.start();
  await wait(800);
  assert.deepEqual((await app.items()).sort(), ["b.png", "c.png"]);
  await app.click("^Clear all$");
  await wait(200);
  assert.equal((await app.items()).length, 0);
});

test("a crashed window comes back, without the photo that crashed it", async () => {
  const a = await picture(photo("a.png"));
  await app.start();
  await app.open(a);
  await wait(3500);
  await app.stop();
  await app.start();
  await until(async () => (await app.items()).length === 1, "the photo to be back", 3000);
  await app.mainJs(`window.webContents.forcefullyCrashRenderer()`);
  await wait(2500);
  const state = await app.mainJs(`return window.webContents.executeJavaScript(
    "JSON.stringify([!!document.querySelector('aside'), document.querySelectorAll('button.group').length])")`);
  assert.equal(state, "[true,0]");
});

test("models can be compared on a detail of the photo", async () => {
  const a = await picture(photo("a.png"), { w: 300, h: 300, color: "#c03020" });
  await app.start();
  await app.open(a);
  await app.click("^Compare models on this image$");
  const ready = () =>
    app.js(`[...document.querySelectorAll("button")].some(b=>/^Compare 4 models/.test(b.textContent)&&!b.disabled)`);
  await until(ready, "the dialog");
  await app.click("^Compare 4 models$");
  await until(async () => /Try another detail/.test(await app.text()), "the results");
  assert.equal(await app.js(`[...document.querySelectorAll("figure img")].filter(i=>i.naturalWidth===1024).length`), 4);
  assert.equal(await app.js(`document.querySelector("figure img").naturalWidth`), 256, "the original beside them");
});

const FACES = process.env.FACE_MODELS;
test("restored faces are saved to JPG once, not twice", { skip: !FACES && "needs FACE_MODELS" }, async () => {
  fs.copyFileSync(process.env.FACE_PHOTO, photo("g.jpg"));
  fs.mkdirSync(app.data(), { recursive: true });
  fs.symlinkSync(FACES, app.data("face-models"));
  await app.start();
  const got = {};
  for (const saveImageAs of ["png", "jpg"]) {
    await app.settings({ selectedModelId: MODEL, scale: "2", saveImageAs, compression: 30, faceModel: "gfpgan", faceDevice: "cpu" });
    await app.open(photo("g.jpg"));
    await app.upscale(90000);
    got[saveImageAs] = photo(app.outputs().find((f) => f.endsWith(saveImageAs)));
  }
  // the best a JPG of this quality can be, made from the lossless result
  await sharp(got.png).jpeg({ quality: 70, mozjpeg: true }).toFile(photo("best.jpg"));
  const raw = (f) => sharp(f).removeAlpha().raw().toBuffer();
  const [exact, once, app1] = await Promise.all([got.png, photo("best.jpg"), got.jpg].map(raw));
  const error = (x) => exact.reduce((sum, v, i) => sum + (v - x[i]) ** 2, 0) / exact.length;
  assert.ok(error(app1) <= error(once) * 1.02, `error ${error(app1).toFixed(3)}, possible ${error(once).toFixed(3)}`);
});

test("a new version is announced, an old one is not", async () => {
  const http = await import("node:http");
  let tag = "v99.0.0";
  const server = http.createServer((_q, r) => r.end(JSON.stringify({ tag_name: tag, html_url: "https://github.com/iyenice/ultrascale/releases/tag/" + tag })));
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  app.env.ULTRASCALE_TEST_UPDATE_URL = `http://127.0.0.1:${server.address().port}/`;
  try {
    await app.start();
    await until(async () => /Version 99\.0\.0 is available/.test(await app.text()), "the notice", 8000);
    await app.stop();
    tag = "v1.0.0";
    fs.rmSync(app.data("settings.json"), { force: true });
    await app.start();
    await wait(4000);
    assert.doesNotMatch(await app.text(), /is available/);
  } finally {
    server.close();
  }
});

test("the expected time is shown once this model's speed is known", async () => {
  const a = await picture(photo("a.png"), { w: 800, h: 600 });
  const b = await picture(photo("b.png"), { w: 800, h: 600 });
  app.engine({ ms: 2500 });
  await app.start();
  await app.settings({ selectedModelId: MODEL });
  await app.open(a);
  assert.doesNotMatch(await app.text(), /About .* on this PC/);
  await app.upscale();
  await app.open(b);
  await until(async () => /About \d+ s on this PC/.test(await app.text()), "the estimate");
});

test("switches and the photo list have names for screen readers", async () => {
  await app.start();
  await app.click("^Settings$");
  const bare = await app.js(`[...document.querySelectorAll("input,select")].filter(e=>e.offsetParent).filter(e=>!e.labels?.length&&!e.getAttribute("aria-label")&&!document.getElementById(e.getAttribute("aria-labelledby"))?.textContent).length`);
  assert.equal(bare, 0, `${bare} fields without a name`);
});

test("the window cannot reach commands or files it has no business with", async () => {
  await app.start();
  const prefs = await app.mainJs(`return window.webContents.getLastWebPreferences()`);
  assert.equal(prefs.nodeIntegration, false);
  assert.equal(prefs.webSecurity, true);
  assert.equal(prefs.contextIsolation, true);
  await assert.rejects(app.js(`window.electron.invoke("some other command")`), /unknown command/i);
});

test("a transparent picture gets a white background in a JPG, not its hidden colour", async () => {
  // see-through, but the pixels underneath are green
  const clear = { create: { width: 40, height: 30, channels: 4, background: { r: 0, g: 255, b: 0, alpha: 0 } } };
  await sharp(clear).png().toFile(photo("logo.png"));
  await sharp(clear).webp({ lossless: true, exact: true }).toFile(photo("logo-w.webp"));
  await app.start();
  for (const saveImageAs of ["jpg", "png"]) {
    await app.settings({ selectedModelId: MODEL, saveImageAs });
    await app.open(photo("logo.png"), photo("logo-w.webp"));
    await app.upscale();
  }
  for (const f of app.outputs().filter((f) => f.endsWith(".jpg")))
    assert.ok((await look(photo(f))).rgb.every((v) => v > 250), `${f}: ${(await look(photo(f))).rgb}`);
  const png = await sharp(photo(app.outputs().find((f) => f.startsWith("logo_") && f.endsWith(".png")))).stats();
  assert.equal(png.channels[3].max, 0, "a PNG stays transparent");
});

test("the next photo is prepared while the one before is upscaled", async () => {
  const files = [];
  for (const n of ["a", "b", "c"]) files.push(await picture(photo(`${n}.tif`)));
  app.engine({ ms: 1500 });
  await app.start();
  await app.settings({ selectedModelId: MODEL });
  await app.open(...files);
  await app.mainJs(`globalThis.asked=[];const real=electron.ipcMain._invokeHandlers.get("Workspace: Prepare Input");
    electron.ipcMain.removeHandler("Workspace: Prepare Input");
    electron.ipcMain.handle("Workspace: Prepare Input",(e,...a)=>{globalThis.asked.push({file:a[0].path,at:Date.now()});return real(e,...a)})`);
  await app.upscale();
  const asked = await app.mainJs(`return globalThis.asked`);
  const second = asked.find((x) => x.file.endsWith("b.tif"));
  assert.ok(second.at < app.runs("end")[0].at, "b was prepared only after a had finished");
  assert.equal(app.outputs().length, 3);
});

test("half a picture from a full disk is not called done", async () => {
  const a = await picture(photo("a.png"), { w: 200, h: 200 });
  app.engine({ cut: true });
  await app.start();
  for (const saveImageAs of ["png", "jpg", "webp"]) {
    await app.settings({ selectedModelId: MODEL, saveImageAs });
    if ((await app.items()).length === 0) await app.open(a);
    await app.upscale();
    assert.match((await app.items()).join(), /could not be saved/, saveImageAs);
    assert.deepEqual(app.outputs(), [], saveImageAs);
  }
});

test("a folder that takes no files is found out before the work", async () => {
  const a = await picture(photo("a.png"));
  await app.start();
  await app.settings({ selectedModelId: MODEL, savedOutputPath: "/proc/self" });
  await app.open(a);
  await app.upscale();
  assert.match((await app.items()).join(), /Nothing can be saved in this folder/);
  assert.equal(app.runs().length, 0);
});

test("a photo that is gone is said to be gone, and its folder is not made again", async () => {
  const a = await picture(photo("trip", "a.png"));
  const b = await picture(photo("b.png"));
  await app.start();
  await app.settings({ selectedModelId: MODEL });
  await app.open(a, b);
  await wait(500);
  fs.rmSync(photo("trip"), { recursive: true });
  await app.upscale();
  assert.match((await app.items()).join(), /no longer there/);
  assert.equal(fs.existsSync(photo("trip")), false);
  assert.equal(app.outputs().length, 1);
});

test("a protected app folder is explained instead of nothing happening", async () => {
  fs.writeFileSync(app.data(), "in the way"); // so the data folder cannot be made
  const p = app.spawn([]);
  let said = "";
  for (const s of [p.stdout, p.stderr]) s.on("data", (d) => (said += d));
  const code = await Promise.race([new Promise((r) => p.on("exit", r)), wait(8000)]);
  p.kill("SIGKILL");
  assert.equal(code, 1);
  assert.match(said, /cannot start here|nothing can be saved in this folder/i);
});

// On GitHub's Linux machine the reader process crashes (sharp warns that it can
// clash with Electron on Linux). The app ships for Windows, where
// tests/window.mjs makes the same check with the finished app.
const clash = process.env.GITHUB_ACTIONS && process.platform === "linux" && "sharp clashes with Electron here; checked on Windows";
test("a HEIC that names Display P3 only by number keeps its colours", { skip: clash }, async () => {
  // stored as 100,199,90 in Display P3, which is about 46,203,73 in sRGB
  fs.copyFileSync(path.join(import.meta.dirname, "p3-by-number.heic"), photo("c.heic"));
  await app.start();
  await app.settings({ selectedModelId: MODEL });
  await app.open(photo("c.heic"));
  await app.upscale(60000);
  assert.equal(app.outputs().length, 1, `${await app.items()}\n${app.output.slice(-1500)}`);
  const { rgb } = await look(photo(app.outputs()[0]));
  assert.ok([46, 203, 73].every((v, i) => Math.abs(v - rgb[i]) < 6), `${rgb}`);
});

test("a comparison that cannot start says why", async () => {
  const a = await picture(photo("a.png"), { w: 300, h: 300 });
  await app.start();
  await app.open(a);
  await app.click("^Compare models on this image$");
  await until(
    () => app.js(`[...document.querySelectorAll("button")].some(b=>/^Compare 4 models/.test(b.textContent)&&!b.disabled)`),
    "the dialog",
  );
  fs.rmSync(a);
  await app.click("^Compare 4 models$");
  await until(async () => /could not be read/.test(await app.text()), "the reason", 5000);
});
