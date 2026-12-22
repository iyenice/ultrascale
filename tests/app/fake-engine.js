#!/usr/bin/env node
// Stand-in for the upscaling engine, so app tests are fast and can misbehave
// on purpose. It takes the real engine's arguments, prints progress the same
// way and really writes a picture of the right size. FAKE_ENGINE names a JSON
// file read at every start:
//   ms         how long a run takes          failAt    exit 1 at this percentage
//   partial    write half a file first       ignoreTerm  stay alive this long after a kill
//   quiet      no progress text, so a closed pipe cannot end it (as on Windows)
const fs = require("fs");
const path = require("path");
const plan = JSON.parse(fs.readFileSync(process.env.FAKE_ENGINE, "utf8"));
const sharp = require(process.env.FAKE_SHARP);
const arg = (name) => {
  const at = process.argv.indexOf(name);
  return at < 0 ? undefined : process.argv[at + 1];
};
const note = (data) =>
  fs.appendFileSync(process.env.FAKE_ENGINE + ".log", JSON.stringify({ pid: process.pid, at: Date.now(), ...data }) + "\n");
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

process.on("SIGTERM", () => {
  note({ event: "term" });
  setTimeout(() => process.exit(143), plan.ignoreTerm ?? 0);
});

(async () => {
  note({ event: "start", args: process.argv.slice(2) });
  // like the real one: every card it can use, in its own order
  (plan.cards ?? ["Test Card"]).forEach((name, i) => {
    console.error(`[${i} ${name}]  queueC=0[1]  queueG=0[1]  queueT=0[1]`);
    console.error(`[${i} ${name}]  bugsbn1=0  bugbilz=0  bugcopc=0  bugihfa=0`);
  });
  const input = arg("-i");
  const output = arg("-o");
  if (!fs.existsSync(`${arg("-m")}/${arg("-n")}.param`)) {
    console.error(`fopen ${arg("-m")}/${arg("-n")}.param failed`);
    process.exit(1);
  }
  let image;
  try {
    image = await sharp(input).metadata();
  } catch {
    // measured: the real engine says this and still ends with code 0
    console.error(`🚨 Error: Couldn't read the image '${input}'!`);
    process.exit(0);
  }
  fs.mkdirSync(path.dirname(output), { recursive: true }); // as the real one does
  if (plan.partial) fs.writeFileSync(output, Buffer.alloc(2000, 7));
  const steps = 10;
  for (let i = 0; i <= steps; i++) {
    if (!plan.quiet) process.stderr.write(`${(i * 100) / steps}.00%\n`);
    if (plan.failAt !== undefined && i * 10 >= plan.failAt) process.exit(1);
    await wait((plan.ms ?? 100) / steps);
  }
  const scale = Number(arg("-s") ?? (/x2|2x/i.test(arg("-n")) ? 2 : /x3|3x/i.test(arg("-n")) ? 3 : 4));
  const width = arg("-w") ? Number(arg("-w")) : image.width * scale;
  // like the real engine: pixels only, no rotation tag and no colour profile
  const { data, info } = await sharp(input).keepIccProfile().raw().toBuffer({ resolveWithObject: true });
  const raw = { width: info.width, height: info.height, channels: info.channels };
  await sharp(data, { raw }).resize(width, null, { kernel: "nearest" }).toFormat(arg("-f") ?? "png").toFile(output);
  // a full disk: half a file, and still "success"
  if (plan.cut) fs.truncateSync(output, Math.floor(fs.statSync(output).size / 2));
  note({ event: "end" });
  process.exit(0);
})();
