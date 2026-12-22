/**
 * Opens the finished app and checks that its window works: every page, a photo
 * and a HEIC from this PC and, on Windows, the same photo through a network path. It needs
 * no graphics card, because nothing is upscaled. APP_EXE picks another build.
 */
import { spawn } from "node:child_process";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
const sharp = createRequire(import.meta.url)("sharp");

const windows = process.platform === "win32";
const exe = path.resolve(process.env.APP_EXE ?? "dist/win-unpacked/UltraScale.exe");
const folder = fs.mkdtempSync(path.join(os.tmpdir(), "ultrascale window ğ#-"));
const local = path.join(folder, "a photo 100% #1.jpg");
await sharp({ create: { width: 320, height: 200, channels: 3, background: "#2a8" } }).jpeg().toFile(local);
// an iPhone-style photo: it goes through its own reader process
const heic = path.join(folder, "phone.heic");
fs.copyFileSync(path.join(import.meta.dirname, "app/p3-by-number.heic"), heic);
const photos = [local, heic];
if (windows) {
  // C:\x is also \\localhost\C$\x, which is what a NAS looks like to the app
  const network = `\\\\localhost\\${local[0]}$${local.slice(2)}`;
  assert.ok(fs.existsSync(network), `cannot reach ${network}`);
  photos.push(network);
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (check, what, ms = 60000) => {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) {
    try {
      if ((last = await check())) return last;
    } catch (error) {
      last = error.message;
    }
    await wait(200);
  }
  throw new Error(`Timed out waiting for ${what} (${JSON.stringify(last)})`);
};

const port = 9333;
const app = spawn(exe, [`--remote-debugging-port=${port}`, ...(windows ? [] : ["--no-sandbox", "--disable-gpu"]), ...photos], {
  env: { ...process.env, LC_ALL: "C.UTF-8" },
});
let output = "";
for (const s of [app.stdout, app.stderr]) s.on("data", (d) => (output += d));
try {
  const page = await until(
    async () => (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === "page"),
    "the window",
  );
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((ok, no) => ((ws.onopen = ok), (ws.onerror = no)));
  let id = 0;
  const js = (expression) =>
    new Promise((ok, no) => {
      const mine = ++id;
      const hear = (e) => {
        const m = JSON.parse(e.data);
        if (m.id !== mine) return;
        ws.removeEventListener("message", hear);
        if (m.result?.exceptionDetails) no(new Error(m.result.exceptionDetails.exception?.description));
        else ok(m.result?.result?.value);
      };
      ws.addEventListener("message", hear);
      ws.send(JSON.stringify({ id: mine, method: "Runtime.evaluate", params: { expression, awaitPromise: true, returnByValue: true } }));
    });
  const click = (text) => js(`[...document.querySelectorAll("button")].find(b=>b.textContent.trim()===${JSON.stringify(text)}).click()`);

  await until(() => js(`!!document.querySelector("aside")`), "the first page");
  await until(() => js(`document.querySelectorAll("button.group").length===${photos.length}`), "the photos");
  for (let i = 0; i < photos.length; i++) {
    await js(`document.querySelectorAll("button.group")[${i}].click()`);
    await until(() => js(`document.querySelector("img.object-contain")?.naturalWidth===${photos[i] === heic ? 640 : 320}`), `the preview of ${photos[i]}`, 20000);
    console.log("shown:", photos[i]);
  }
  // what the engine gets from the HEIC: stored as Display P3 100,199,90, about 46,203,73 in sRGB
  const ready = await js(`window.electron.invoke("Workspace: Prepare Input", { path: ${JSON.stringify(heic)} })`);
  const { data } = await sharp(ready).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const colour = [...data.subarray(3 * 1000, 3 * 1000 + 3)];
  assert.ok([46, 203, 73].every((v, i) => Math.abs(v - colour[i]) < 6), `HEIC colours: ${colour}`);
  console.log("HEIC colours:", colour.join());
  await until(() => js(`[...document.querySelectorAll("button.group img")].every(i=>i.src.startsWith("data:"))`), "the small pictures");
  await click("Models");
  await until(() => js(`[...document.querySelectorAll("img")].filter(i=>/model-comparison/.test(i.src)&&i.naturalWidth>0).length>=14`), "the model pictures");
  await click("Settings");
  await until(() => js(`/Processing/.test(document.body.innerText)`), "Settings");
  assert.ok(await js(`document.fonts.check("16px Inter") && [...document.fonts].some(f=>f.status==="loaded")`), "fonts");
  const lists = await js(`(async()=>JSON.stringify({menu:await window.electron.invoke("Windows: Get Right Click Entry"),cards:await window.electron.invoke("System: Get GPUs"),version:await window.electron.invoke("App: Get Version")}))()`);
  console.log("this PC:", lists);
  if (windows) {
    // the Explorer entry: on, seen, and off again
    const set = (on) => js(`window.electron.invoke("Windows: Set Right Click Entry", ${on})`);
    assert.deepEqual(await set(true), { supported: true, enabled: true, stale: false });
    assert.equal((await set(false)).enabled, false);
    console.log("Explorer entry: added and removed");
  }
  assert.doesNotMatch(output, /Uncaught|JavaScript error/);
  js("window.close()").catch(() => {});
  await Promise.race([new Promise((r) => app.on("exit", r)), wait(10000).then(() => assert.fail("the app did not close"))]);
  console.log("The window works.");
} catch (error) {
  console.error(output.slice(-3000));
  throw error;
} finally {
  app.kill();
  await wait(1000);
  fs.rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
}
process.exit(0);
