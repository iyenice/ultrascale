/** Starts the packaged app on a virtual screen with a stand-in engine. */
import { spawn, execFileSync, execSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { createRequire } from "node:module";

const here = import.meta.dirname;
const repo = path.resolve(here, "../..");
const require = createRequire(import.meta.url);
export const sharp = require("sharp");
const BUILD = process.env.APP_BUILD ?? path.join(repo, "dist/linux-unpacked");
export const wait = (ms) => new Promise((r) => setTimeout(r, ms));
export const MODEL = "ultrascale-lite-4x";

export async function until(check, what, ms = 15000) {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) {
    try {
      last = await check();
      if (last) return last;
    } catch (error) {
      last = error.message;
    }
    await wait(80);
  }
  throw new Error(`Timed out waiting for ${what} (last: ${JSON.stringify(last)})`);
}

const freePort = () =>
  new Promise((r) => {
    const s = net.createServer().listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => r(port));
    });
  });

async function connect(port, kind) {
  const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
  const target = kind === "page" ? list.find((t) => t.type === "page") : list[0];
  if (!target) throw new Error("no target");
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((ok, no) => ((ws.onopen = ok), (ws.onerror = no)));
  let id = 0;
  const waiting = new Map();
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    waiting.get(m.id)?.(m);
    waiting.delete(m.id);
  };
  ws.onclose = () => waiting.forEach((r) => r({ error: { message: "closed" } }));
  const call = (method, params = {}) =>
    new Promise((ok, no) => {
      setTimeout(() => no(new Error(`no answer to ${method} in 20 s`)), 20000).unref();
      waiting.set(++id, (m) => (m.error ? no(new Error(m.error.message)) : ok(m.result)));
      ws.send(JSON.stringify({ id, method, params }));
    });
  const run = async (expression, extra = {}) => {
    const r = await call("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true, ...extra });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  };
  return { call, run, close: () => ws.close() };
}

/** Local stand-in for the model catalogue on GitHub. */
export async function catalogue(files) {
  const server = http.createServer((req, res) => {
    const name = req.url.split("/").pop();
    if (req.url.startsWith("/list")) {
      const own = req.url === "/list" ? files : {};
      return res.end(
        JSON.stringify(
          Object.entries(own).map(([n, data]) => ({
            type: "file",
            name: n,
            size: data.length,
            sha: crypto.createHash("sha1").update(`blob ${data.length}\0`).update(data).digest("hex"),
            download_url: `http://127.0.0.1:${server.address().port}/file/${n}`,
          })),
        ),
      );
    }
    res.end(files[name]);
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    env: {
      ULTRASCALE_TEST_LIBRARY_URL: `${base}/list`,
      ULTRASCALE_TEST_BUILTIN_URL: `${base}/list-builtin`,
      ULTRASCALE_TEST_DOWNLOAD_PREFIX: `${base}/`,
    },
    close: () => server.close(),
  };
}

export class App {
  /** `engine`: a real engine to use in place of the stand-in. */
  constructor(engine) {
    this.root = fs.mkdtempSync(path.join(os.tmpdir(), "ultrascale-test-"));
    this.dir = path.join(this.root, "app");
    this.photos = path.join(this.root, "photos");
    fs.mkdirSync(this.photos);
    fs.mkdirSync(this.dir);
    for (const name of fs.readdirSync(BUILD))
      if (name !== "data") execFileSync("cp", ["-al", path.join(BUILD, name), this.dir]);
    const bin = path.join(this.dir, "resources/bin");
    fs.rmSync(bin, { recursive: true, force: true });
    fs.mkdirSync(bin, { recursive: true });
    fs.copyFileSync(engine ?? path.join(here, "fake-engine.js"), path.join(bin, "ultrascale-bin"));
    fs.chmodSync(path.join(bin, "ultrascale-bin"), 0o755);
    this.control = path.join(this.root, "engine.json");
    this.engine({});
    this.env = {
      // nothing in these tests may reach the internet
      ULTRASCALE_TEST_LIBRARY_URL: "http://127.0.0.1:9/none",
      ULTRASCALE_TEST_BUILTIN_URL: "http://127.0.0.1:9/none",
      ULTRASCALE_TEST_RELEASES_URL: "http://127.0.0.1:9/none",
      ULTRASCALE_TEST_UPDATE_URL: "http://127.0.0.1:9/none",
      ULTRASCALE_TEST_FACE_URL: "http://127.0.0.1:9/none",
    };
  }
  data(...p) {
    return path.join(this.dir, "data", ...p);
  }
  engine(plan) {
    fs.writeFileSync(this.control, JSON.stringify(plan));
  }
  runs(event = "start") {
    try {
      return fs
        .readFileSync(`${this.control}.log`, "utf8")
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l))
        // Settings asks the engine for its graphics cards; that is no upscale
        .filter((l) => l.event === event && !l.args?.[1].includes("cards-in-"));
    } catch {
      return [];
    }
  }
  spawn(args) {
    return spawn(path.join(this.dir, "ultrascale"), ["--no-sandbox", "--disable-gpu", ...args], {
      env: {
        ...process.env,
        LC_ALL: "C.UTF-8",
        LANG: "C.UTF-8",
        // software Vulkan, for the real engine on a PC without a graphics card
        VK_DRIVER_FILES: path.join(this.dir, "vk_swiftshader_icd.json"),
        LD_LIBRARY_PATH: this.dir,
        FAKE_ENGINE: this.control,
        FAKE_SHARP: require.resolve("sharp"),
        ...this.env,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
  }
  async start(files = [], { ready = true } = {}) {
    const [page, inspect] = [await freePort(), await freePort()];
    this.output = "";
    this.process = this.spawn([`--remote-debugging-port=${page}`, `--inspect=${inspect}`, ...files]);
    this.exited = new Promise((r) => this.process.on("exit", (code, signal) => r({ code, signal })));
    for (const s of ["stdout", "stderr"]) this.process[s].on("data", (d) => (this.output += d));
    this.main = await until(() => connect(inspect), "the main process");
    this.page = await until(() => connect(page, "page"), "the window");
    if (ready) await until(() => this.js(`!!document.querySelector("aside")`), "the first screen");
    return this;
  }
  js(expression) {
    return this.page.run(expression);
  }
  /** Runs in the main process, with electron's modules at hand. */
  mainJs(body) {
    return this.main.run(
      `(async()=>{const electron=process.mainModule.require("electron");const window=electron.BrowserWindow.getAllWindows()[0];${body}})()`,
    );
  }
  async settings(values) {
    await this.js(
      `(()=>{for(const [k,v] of Object.entries(${JSON.stringify(values)}))localStorage.setItem(k,JSON.stringify(v))})()`,
    );
    await this.js(`window.__old=true;location.reload()`);
    await until(() => this.js(`!window.__old && !!document.querySelector("aside")`), "the reload");
    await wait(300);
  }
  async open(...files) {
    const before = (await this.items()).length;
    await this.mainJs(`window.webContents.send("App: Open Paths", ${JSON.stringify(files)})`);
    await until(async () => (await this.items()).length >= before + files.length, "the files to appear");
  }
  /** File strip entries: name plus any message. */
  items() {
    return this.js(`[...document.querySelectorAll("button.group")].map(b=>b.title)`);
  }
  text() {
    return this.js(`document.body.innerText`);
  }
  click(label, index = 0) {
    return this.js(
      `(()=>{const b=[...document.querySelectorAll("button")].filter(b=>new RegExp(${JSON.stringify(label)}).test(b.textContent.trim()||b.getAttribute("aria-label")))[${index}];if(!b)throw new Error("no button ${label.replace(/["\\]/g, "")}");b.click()})()`,
    );
  }
  running() {
    return this.js(`[...document.querySelectorAll("aside button")].some(b=>/^Stop/.test(b.textContent.trim()))`);
  }
  async upscale(ms = 30000) {
    await this.click("^Upscale (image|again|\\d+ images)");
    // a slow machine needs a moment to show that it has begun; very short runs are never seen
    await until(() => this.running(), "the start", 1500).catch(() => {});
    await until(async () => !(await this.running()), "the queue to finish", ms);
    await wait(150);
  }
  /** Drags out a crop on the shown picture, as fractions of the picture area. */
  async crop(x0, y0, x1, y1) {
    await this.click("^(Crop|Change crop)$");
    const r = await until(
      () =>
        this.js(
          `(()=>{const r=document.querySelector(".cursor-crosshair")?.getBoundingClientRect();return r&&{x:r.x,y:r.y,w:r.width,h:r.height}})()`,
        ),
      "crop mode",
    );
    const at = (type, x, y) =>
      this.page.call("Input.dispatchMouseEvent", {
        type, x: r.x + r.w * x, y: r.y + r.h * y, button: "left", buttons: 1, clickCount: 1,
      });
    await at("mousePressed", x0, y0);
    await at("mouseMoved", (x0 + x1) / 2, (y0 + y1) / 2);
    await at("mouseMoved", x1, y1);
    await at("mouseReleased", x1, y1);
    await wait(150);
    await this.click("^Done cropping$");
  }
  outputs(dir = this.photos) {
    return fs.readdirSync(dir).filter((f) => f.includes("_ultrascale_")).sort();
  }
  async stop() {
    // a blocked main process must not block the tests as well
    if (this.process && this.process.exitCode === null && this.process.signalCode === null) {
      await this.mainJs(`setTimeout(()=>electron.app.quit(),200)`).catch(() => {});
      this.main.close(); // node waits for its debugger to leave before it ends
      const gone = await Promise.race([this.exited, wait(4000)]);
      if (!gone) {
        this.process.kill("SIGKILL");
        await this.exited;
      }
    }
    this.main?.close();
    this.page?.close();
  }
  async remove() {
    await this.stop();
    // helper processes can still be writing for a moment
    fs.rmSync(this.root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
}

export async function picture(file, { w = 40, h = 30, color = "#808080", format } = {}) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const image = sharp({ create: { width: w, height: h, channels: 3, background: color } });
  await (format ? image.toFormat(format) : image).toFile(file);
  return file;
}
export async function look(file) {
  const { data, info } = await sharp(file).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const at = (Math.floor(info.height / 2) * info.width + Math.floor(info.width / 2)) * 3;
  return { w: info.width, h: info.height, rgb: [...data.subarray(at, at + 3)] };
}
export const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return !/^State:\s+Z/m.test(fs.readFileSync(`/proc/${pid}/status`, "utf8"));
  } catch {
    return false;
  }
};
export { path, fs, execSync };
