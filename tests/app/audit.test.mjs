/** Defects found in the December 2026 audit. All failed on 1.2.0 except "a file dropped beside", a suspicion that proved wrong. */
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { App, MODEL, alive, catalogue, fs, look, path, picture, until, wait } from "./harness.mjs";

let app;
beforeEach(() => (app = new App()));
afterEach(() => app.remove());
const photo = (...p) => path.join(app.photos, ...p);
const near = (rgb, want) => rgb.every((v, i) => Math.abs(v - want[i]) < 12);

test("two photos that differ only in extension both get their own result", async () => {
  const a = await picture(photo("IMG_1.jpg"), { color: "#ff0000" });
  const b = await picture(photo("IMG_1.png"), { color: "#0000ff" });
  await app.start();
  await app.settings({ selectedModelId: MODEL });
  await app.open(a, b);
  await app.upscale();
  const shown = await Promise.all(app.outputs().map((f) => look(photo(f))));
  assert.equal(shown.length, 2, `results: ${app.outputs()}`);
  assert.ok(shown.some((s) => near(s.rgb, [255, 0, 0])) && shown.some((s) => near(s.rgb, [0, 0, 255])));
});

test("photos with the same name from two folders do not share a result in one output folder", async () => {
  const a = await picture(photo("100", "IMG_1.jpg"), { color: "#ff0000" });
  const b = await picture(photo("101", "IMG_1.jpg"), { color: "#0000ff" });
  const out = photo("out");
  fs.mkdirSync(out);
  await app.start();
  await app.settings({ selectedModelId: MODEL, savedOutputPath: out, overwrite: true });
  await app.open(a, b);
  await app.upscale();
  const shown = await Promise.all(app.outputs(out).map((f) => look(path.join(out, f))));
  assert.equal(shown.length, 2, `results: ${app.outputs(out)}`);
  assert.ok(shown.some((s) => near(s.rgb, [255, 0, 0])), "the first photo's result was overwritten");
});

test("a different crop of the same photo gives a new result", async () => {
  const a = await picture(photo("a.png"), { w: 200, h: 200 });
  await app.start();
  await app.settings({ selectedModelId: MODEL });
  await app.open(a);
  await wait(500);
  await app.crop(0.4, 0.4, 0.5, 0.5);
  await app.upscale();
  await app.click("^Back to original$");
  await wait(300);
  await app.crop(0.35, 0.2, 0.6, 0.8);
  await app.upscale();
  assert.equal(app.runs().length, 2, "the second crop never reached the engine");
  assert.equal(app.outputs().length, 2);
});

test("changed settings give a new result instead of the old file", async () => {
  const a = await picture(photo("a.png"));
  await app.start();
  await app.settings({ selectedModelId: MODEL, saveImageAs: "jpg", compression: 0 });
  await app.open(a);
  await app.upscale();
  await app.settings({ compression: 90 });
  await app.open(a);
  await app.upscale();
  assert.equal(app.runs().length, 2, "the new compression never reached the engine");
});

test("the result of a pasted image is still there after a restart", async () => {
  await app.start();
  await app.settings({ selectedModelId: MODEL });
  await app.js(`(async()=>{
    const c=document.createElement("canvas");c.width=40;c.height=30;
    const blob=await new Promise(r=>c.toBlob(r,"image/png"));
    const dt=new DataTransfer();dt.items.add(new File([blob],"image.png",{type:"image/png"}));
    window.dispatchEvent(new ClipboardEvent("paste",{clipboardData:dt}));
  })()`);
  await until(async () => (await app.items()).length === 1, "the pasted image");
  await app.upscale();
  const { args } = app.runs()[0];
  const found = () =>
    fs.readdirSync(app.data(), { recursive: true }).filter((f) => String(f).includes("_ultrascale_"));
  assert.equal(found().length, 1, `engine wrote to ${args[3]}`);
  await app.stop();
  await app.start();
  await wait(500);
  assert.equal(found().length, 1, "the result was deleted at the next start");
});

test("a half-written file left by Stop is never taken for a finished result", async () => {
  const a = await picture(photo("a.png"));
  app.engine({ partial: true, ms: 5000 });
  await app.start();
  await app.settings({ selectedModelId: MODEL });
  await app.open(a);
  await app.click("^Upscale image$");
  await until(() => app.runs().length === 1, "the engine");
  await wait(500);
  await app.click("^Stop$");
  await until(async () => !(await app.running()), "Stop");
  await wait(500);
  assert.deepEqual(app.outputs(), [], "Stop left a damaged file behind");
  app.engine({});
  await app.upscale();
  assert.equal(app.outputs().length, 1);
  assert.equal((await look(photo(app.outputs()[0]))).w, 160);
});

test("starting again right after Stop is not failed by the old run", async () => {
  const a = await picture(photo("a.png"));
  app.engine({ ms: 6000, ignoreTerm: 1500 });
  await app.start();
  await app.settings({ selectedModelId: MODEL });
  await app.open(a);
  await app.click("^Upscale image$");
  await until(() => app.runs().length === 1, "the engine");
  await wait(300);
  await app.click("^Stop$");
  app.engine({ ms: 3000 });
  await until(async () => !(await app.running()), "Stop");
  await app.upscale();
  assert.doesNotMatch(await app.text(), /stopped unexpectedly/i);
  assert.equal(app.outputs().length, 1);
});

test("Stop while a photo is being prepared does not start the engine", async () => {
  const a = await picture(photo("a.png"));
  await app.start();
  await app.settings({ selectedModelId: MODEL });
  await app.open(a);
  // a large photo from a slow drive
  await app.mainJs(`electron.ipcMain.removeHandler("Workspace: Prepare Input");
    electron.ipcMain.handle("Workspace: Prepare Input", (_e, { path }) => new Promise((r) => setTimeout(() => r(path), 1500)))`);
  await app.click("^Upscale image$");
  await wait(300);
  await app.click("^Stop$");
  await until(async () => !(await app.running()), "Stop", 40000);
  await wait(500);
  assert.equal(app.runs().length, 0);
});

test("a watched photo that arrives during a manual run is upscaled afterwards", async () => {
  const a = await picture(photo("a.png"));
  const b = await picture(photo("b.png"));
  app.engine({ ms: 1500 });
  await app.start();
  await app.settings({ selectedModelId: MODEL });
  await app.open(a);
  await app.click("^Upscale image$");
  await until(() => app.runs().length === 1, "the engine");
  await app.mainJs(`window.webContents.send("Watch Folder: New File", ${JSON.stringify(b)})`);
  await until(() => app.outputs().length === 2, "both results", 10000);
});

test("removing the only downloaded model does not break the next start", async () => {
  const files = { "Extra_x4.param": Buffer.from("7767517"), "Extra_x4.bin": Buffer.alloc(500, 1) };
  const site = await catalogue(files);
  Object.assign(app.env, site.env);
  try {
    await app.start();
    await app.click("^Models$");
    await until(async () => /Extra_x4/.test(await app.text()), "the catalogue");
    await app.click("^Download$");
    await until(async () => /Use/.test(await app.js(`document.body.innerText`)) && fs.existsSync(app.data("models/Extra_x4.bin")), "the download");
    await wait(500);
    await app.click("^Remove Extra_x4$");
    await until(() => !fs.existsSync(app.data("models/Extra_x4.bin")), "the removal");
    await wait(500);
    await app.stop();
    await app.start([], { ready: false });
    await until(() => app.js(`!!document.querySelector("aside")`), "the first screen after a restart", 8000);
    await wait(1000);
    await app.click("^Models$");
    await wait(300);
    assert.match(await app.text(), /Included/, "the window went blank");
  } finally {
    site.close();
  }
});

test("removing the model in use switches back to an included one", async () => {
  const files = { "Extra_x4.param": Buffer.from("7767517"), "Extra_x4.bin": Buffer.alloc(500, 1) };
  const site = await catalogue(files);
  Object.assign(app.env, site.env);
  try {
    const a = await picture(photo("a.png"));
    await app.start();
    await app.click("^Models$");
    await until(async () => /Extra_x4/.test(await app.text()), "the catalogue");
    await app.click("^Download$");
    await until(() => fs.existsSync(app.data("models/Extra_x4.bin")), "the download");
    await until(() => app.click("^Use$").then(() => true), "Use");
    await app.click("^Models$");
    await until(() => app.click("^Remove Extra_x4$").then(() => true), "Remove");
    await until(() => !fs.existsSync(app.data("models/Extra_x4.bin")), "the removal");
    await wait(300);
    await app.click("^Upscale$");
    await app.open(a);
    await app.upscale();
    assert.equal(app.outputs().length, 1, (await app.items()).join());
  } finally {
    site.close();
  }
});

test("downloaded models still work after the app folder is moved", async () => {
  const a = await picture(photo("a.png"));
  await app.start();
  fs.mkdirSync(app.data("models"), { recursive: true });
  fs.writeFileSync(app.data("models/Extra_x4.param"), "x");
  fs.writeFileSync(app.data("models/Extra_x4.bin"), "x");
  await app.settings({ selectedModelId: "Extra_x4", customModelsPath: app.data("models") });
  await app.stop();
  const moved = path.join(app.root, "moved");
  fs.renameSync(app.dir, moved);
  app.dir = moved;
  await app.start();
  await app.open(a);
  await app.upscale();
  assert.equal(app.outputs().length, 1, (await app.items()).join());
  await app.click("Extra_x4");
  await wait(300);
  assert.match(await app.text(), /Extra_x4[\s\S]*Downloaded model[\s\S]*Extra_x4/, "missing from the model list");
});

test("switching notifications off works straight away", async () => {
  const a = await picture(photo("a.png"));
  await app.start();
  await app.mainJs(
    `globalThis.shown=[];const show=electron.Notification.prototype.show;electron.Notification.prototype.show=function(){globalThis.shown.push(this.title)}`,
  );
  await app.settings({ selectedModelId: MODEL });
  await app.click("^Settings$");
  await app.js(
    `[...document.querySelectorAll("div")].filter(d=>/^Notify when finished/.test(d.innerText)&&d.querySelector("input,button")).pop().querySelector("input,button").click()`,
  );
  await wait(300);
  await app.click("^Upscale$");
  await app.open(a);
  await app.upscale();
  assert.equal(app.outputs().length, 1);
  assert.deepEqual(await app.mainJs(`return globalThis.shown`), []);
});

test("five photos opened from Explorer at once all arrive", async () => {
  const files = [];
  for (let i = 1; i <= 5; i++) files.push(await picture(photo(`p${i}.png`)));
  // Explorer starts the program once per selected file
  const first = app.start([files[0]]);
  const others = [];
  for (const file of files.slice(1)) {
    await wait(120);
    others.push(app.spawn([file]));
  }
  await first;
  await wait(2500);
  others.forEach((p) => p.kill("SIGKILL"));
  assert.equal((await app.items()).length, 5, (await app.items()).join());
});

test("closing the window during an upscale ends the engine and raises no error", async () => {
  const a = await picture(photo("a.png"));
  app.engine({ ms: 15000, quiet: true });
  await app.start();
  await app.settings({ selectedModelId: MODEL });
  await app.open(a);
  await app.click("^Upscale image$");
  await until(() => app.runs().length === 1, "the engine");
  await wait(300);
  app.mainJs(`setTimeout(()=>window.close(),20)`).catch(() => {});
  await Promise.race([app.exited, wait(6000)]);
  await wait(700);
  const { pid } = app.runs()[0];
  const left = alive(pid);
  if (left) process.kill(pid, "SIGKILL");
  assert.doesNotMatch(app.output, /Uncaught|destroyed/i);
  assert.equal(left, false, "the engine kept running without a window");
});

const topFolder = (() => {
  try {
    fs.accessSync("/", fs.constants.W_OK);
    return true;
  } catch {
    return false;
  }
})();
test("a photo in the top folder of a drive is saved beside it", { skip: !topFolder && "may not write to /" }, async () => {
  const name = `ultrascale-root-${process.pid}.png`;
  await picture(`/${name}`);
  try {
    await app.start();
    await app.settings({ selectedModelId: MODEL });
    await app.open(`/${name}`);
    await app.upscale();
    const target = app.runs()[0]?.args[3];
    assert.equal(path.dirname(path.resolve("/somewhere", target)), "/", `written to ${target}`);
  } finally {
    for (const f of fs.readdirSync("/")) if (f.startsWith("ultrascale-root-")) fs.rmSync(`/${f}`);
  }
});

test("an output folder that cannot be reached is reported in plain words", async () => {
  const a = await picture(photo("a.png"));
  fs.writeFileSync(photo("file"), "");
  await app.start();
  await app.settings({ selectedModelId: MODEL, savedOutputPath: photo("file/gone"), extraFormat: "avif" });
  await app.open(a);
  await app.upscale();
  assert.match((await app.items()).join(), /output folder could not be opened/i);
});

test("a result too wide for its format is refused before the work, not after it", async () => {
  const a = await picture(photo("a.png"), { w: 4200, h: 20 });
  await app.start();
  await app.settings({ selectedModelId: MODEL, saveImageAs: "webp" });
  await app.open(a);
  await until(async () => /4200/.test(await app.text()), "the size");
  await app.upscale();
  assert.match((await app.items()).join(), /at most 16383 pixels/);
  assert.equal(app.runs().length, 0);
});

test("a deleted watch folder does not bring the app down", async () => {
  const folder = photo("watched");
  fs.mkdirSync(folder);
  fs.mkdirSync(app.data(), { recursive: true });
  fs.writeFileSync(app.data("settings.json"), JSON.stringify({ "watch-folder": folder }));
  await app.start();
  await app.mainJs(`
    const fs = process.mainModule.require("fs"), real = fs.watch;
    fs.watch = function (...a) { return (globalThis.watcher = real.apply(this, a)); };`);
  await app.js(`window.electron.invoke("Watch Folder: Set", true)`);
  // what Windows reports when the folder is deleted or its drive unplugged
  await app.mainJs(`globalThis.watcher.emit("error", new Error("EPERM"))`);
  await wait(500);
  assert.ok(await app.js("1"));
  assert.doesNotMatch(app.output, /Uncaught/);
});

test("a download that goes silent gives up", async () => {
  const http = await import("node:http");
  const server = http.createServer((req, res) => {
    const base = `http://127.0.0.1:${server.address().port}`;
    if (req.url === "/none") return res.end("[]");
    if (req.url === "/list")
      return res.end(JSON.stringify(["bin", "param"].map((e) => ({
        type: "file", name: `Extra_x4.${e}`, sha: "x", size: 100, download_url: `${base}/f.${e}` }))));
    res.writeHead(200, { "content-length": 100 });
    res.write("some"); // and nothing more
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  Object.assign(app.env, {
    ULTRASCALE_TEST_LIBRARY_URL: `${base}/list`, ULTRASCALE_TEST_BUILTIN_URL: `${base}/none`,
    ULTRASCALE_TEST_DOWNLOAD_PREFIX: base, ULTRASCALE_TEST_STALL_MS: "1000",
  });
  try {
    await app.start();
    await app.click("^Models$");
    await until(async () => /Extra_x4/.test(await app.text()), "the catalogue");
    await app.click("^Download$");
    await until(async () => /stopped responding/.test(await app.text()), "the download to give up", 8000);
    assert.equal(fs.existsSync(app.data("models/Extra_x4.param.download")), false);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test("a download that cannot be written fails with a message", async () => {
  const site = await catalogue({ "Extra_x4.param": Buffer.from("7767517"), "Extra_x4.bin": Buffer.alloc(500, 1) });
  Object.assign(app.env, site.env);
  try {
    await app.start();
    // stands in for a full or write-protected disk
    fs.mkdirSync(app.data("models/Extra_x4.param.download"), { recursive: true });
    await app.click("^Models$");
    await until(async () => /Extra_x4/.test(await app.text()), "the catalogue");
    await app.click("^Download$");
    await until(async () => !/Downloading/.test(await app.text()), "the download to give up", 6000);
    assert.doesNotMatch(app.output, /Uncaught/i);
    assert.match(await app.text(), /could not|EISDIR|failed/i);
  } finally {
    site.close();
  }
});

test("running twice is visible whenever it is on", async () => {
  await app.start();
  await app.settings({ selectedModelId: MODEL, doubleUpscale: true, sizeMode: "width" });
  assert.match(await app.text(), /Run the model twice/);
});

test("AVIF results do not leave their full-size PNG in the temp folder", async () => {
  const a = await picture(photo("a.png"));
  await app.start();
  await app.settings({ selectedModelId: MODEL, extraFormat: "avif" });
  await app.open(a);
  await app.upscale();
  assert.equal(app.outputs().length, 1);
  assert.deepEqual(fs.readdirSync(app.data("temp")), []);
});

const FACES = process.env.FACE_MODELS; // folder with the real face models
test("closing the window during face restoration leaves no unrestored file under the face name", { skip: !FACES && "needs FACE_MODELS" }, async () => {
  const a = photo("group.jpg");
  fs.copyFileSync(process.env.FACE_PHOTO, a);
  fs.mkdirSync(app.data(), { recursive: true });
  fs.symlinkSync(FACES, app.data("face-models"));
  await app.start();
  await app.settings({ selectedModelId: MODEL, faceModel: "gfpgan", faceDevice: "cpu" });
  await app.open(a);
  await app.click("^Upscale image$");
  await until(async () => /Face \d+ of/.test(await app.text()), "the first face", 90000);
  app.process.kill("SIGKILL"); // a crash, a power cut or Task Manager
  await app.exited;
  assert.deepEqual(app.outputs().filter((f) => /_gfpgan\.png$/.test(f)), []);
});

test("a file dropped beside the drop area does not replace the app", async () => {
  const a = await picture(photo("a.png"));
  await app.start();
  const data = { items: [], files: [a], dragOperationsMask: 1 };
  for (const [type, x, y] of [["dragEnter", 1200, 400], ["dragOver", 1200, 400], ["drop", 1200, 400]])
    await app.page.call("Input.dispatchDragEvent", { type, x, y, data });
  await wait(1500);
  assert.match(await app.js("location.href"), /index\.html/);
  assert.ok(await app.js(`!!document.querySelector("aside")`));
});

test("Stop during the search for faces' graphics card is not ignored", async () => {
  // FACE_CANCEL arriving before the face job exists must still cancel it
  await app.start();
  fs.mkdirSync(app.data("face-models"), { recursive: true });
  for (const [f, size] of [["yoloface_8n.onnx", 12659761], ["gfpgan_1.4.onnx", 340299087]]) {
    fs.writeFileSync(app.data("face-models", f), "");
    fs.truncateSync(app.data("face-models", f), size);
  }
  const file = await picture(photo("a_gfpgan.png"));
  await app.mainJs(`electron.app.getGPUInfo = () => new Promise((r) => setTimeout(() => r({}), 1500))`);
  const result = app.js(`window.electron.invoke("Faces: Restore",{file:${JSON.stringify(file)},work:${JSON.stringify(file)},tag:"_gfpgan",model:"gfpgan",strength:80,device:"auto"})`);
  await app.js(`window.electron.send("Faces: Cancel",null)`);
  assert.match((await result).error, /stopped/i);
});

test("keys pressed on another page or in a dialog do not touch the photos behind it", async () => {
  const a = await picture(photo("a.png"));
  await app.start();
  await app.settings({ selectedModelId: MODEL });
  await app.open(a);
  const press = (key, init = {}) =>
    app.js(`document.body.dispatchEvent(new KeyboardEvent("keydown",{key:${JSON.stringify(key)},bubbles:true,...${JSON.stringify(init)}}))`);
  await app.click("^Settings$");
  await press("Delete");
  await press("Enter", { ctrlKey: true });
  await wait(400);
  assert.equal((await app.items()).length, 1, "Delete on the Settings page removed the photo");
  assert.equal(app.runs().length, 0, "Ctrl+Enter on the Settings page started a run");
  await app.click("^Upscale$");
  await app.click("Much faster"); // the model picker
  await press("Delete");
  await wait(200);
  assert.equal((await app.items()).length, 1, "Delete in the model picker removed the photo");
  await press("Escape");
  await wait(200);
  await press("Delete");
  await wait(200);
  assert.equal((await app.items()).length, 0, "Delete no longer works where it should");
});

test("models in the app's own folder are listed right after the start", async () => {
  fs.mkdirSync(app.data("models"), { recursive: true });
  for (const e of ["param", "bin"]) fs.writeFileSync(app.data(`models/Extra_x4.${e}`), "x");
  await app.start();
  await wait(1000);
  await app.click("Best all-round");
  await until(async () => /Extra_x4/.test(await app.text()), "the model", 2000);
});

for (const [what, hook] of [["crashes", "ULTRASCALE_TEST_FACE_CRASH"], ["returns an error", "ULTRASCALE_TEST_FACE_ERROR"]])
  test(`face restoration moves to the processor when the graphics card ${what}`, { skip: !FACES && "needs FACE_MODELS" }, async () => {
    fs.copyFileSync(process.env.FACE_PHOTO, photo("g.jpg"));
    fs.mkdirSync(app.data(), { recursive: true });
    fs.symlinkSync(FACES, app.data("face-models"));
    app.env[hook] = "1";
    await app.start();
    await app.settings({ selectedModelId: MODEL, scale: "2", faceModel: "gfpgan", faceDevice: "auto" });
    await app.open(photo("g.jpg"));
    await app.upscale(90000);
    assert.deepEqual(app.outputs(), [`g_ultrascale_2x_${MODEL}_gfpgan.png`], (await app.items()).join());
  });

test("CodeFormer restores more than one face", { skip: !FACES && "needs FACE_MODELS" }, async () => {
  fs.copyFileSync(process.env.FACE_PHOTO, photo("g.jpg"));
  fs.mkdirSync(app.data(), { recursive: true });
  fs.symlinkSync(FACES, app.data("face-models"));
  await app.start();
  await app.settings({ selectedModelId: MODEL, scale: "2", faceModel: "codeformer", faceDevice: "cpu" });
  await app.open(photo("g.jpg"));
  await app.upscale(120000);
  assert.deepEqual(app.outputs(), [`g_ultrascale_2x_${MODEL}_codeformer.png`], (await app.items()).join());
});
