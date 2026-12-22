/**
 * Keeps an item's progress bar moving honestly.
 *
 * Each image passes through steps (upscale, faces, save) that each own a slice
 * of the bar. Inside a step the bar shows the larger of:
 *  - the real progress reported by the engine or the face process, and
 *  - a time estimate based on how long this kind of step took on this PC
 *    before, which slows down as it nears the end and never reaches it.
 * The bar never moves backwards, and elapsed time is always shown, so a slow
 * step still looks alive.
 */
export type StepId = "prepare" | "upscale" | "faces" | "save";

export const STEP_LABEL: Record<StepId, string> = {
  prepare: "Preparing",
  upscale: "Upscaling",
  faces: "Restoring faces",
  save: "Saving",
};

export const faceSpeed = () => loadSpeed().faceMs;
export const loadSpeedMs = () => loadSpeed().loadMs;

type Speed = { upscaleMsPerMP: number; faceMs: number; detectMs: number; saveMsPerMP: number; loadMs: number };
/** Models differ up to tenfold in speed, so each one is learned by itself. */
type Models = { models?: Record<string, number> };
const DEFAULT_SPEED: Speed = {
  upscaleMsPerMP: 900, // per output megapixel
  faceMs: 4000, // per face
  detectMs: 1500,
  saveMsPerMP: 120,
  loadMs: 25000, // loading the face model the first time
};

const loadSpeed = (): Speed & Models => {
  try {
    return { ...DEFAULT_SPEED, ...JSON.parse(localStorage.getItem("speedStats") || "{}") };
  } catch {
    return { ...DEFAULT_SPEED };
  }
};

const save = (speed: Speed & Models) => {
  try {
    localStorage.setItem("speedStats", JSON.stringify(speed));
  } catch {}
};
const usable = (value: number) => isFinite(value) && value > 0;

/** Blend a new measurement into the stored speeds (recent runs count most). */
export function learn(key: keyof Speed, value: number) {
  if (!usable(value)) return;
  const speed = loadSpeed();
  speed[key] = speed[key] * 0.5 + value * 0.5;
  save(speed);
}
export function learnModel(model: string, msPerMP: number) {
  if (!usable(msPerMP)) return;
  const speed = loadSpeed();
  const before = speed.models?.[model];
  speed.models = { ...speed.models, [model]: before ? before * 0.5 + msPerMP * 0.5 : msPerMP };
  save(speed);
}
export const modelKnown = (model: string) => loadSpeed().models?.[model] !== undefined;

export type Plan = { id: StepId; weight: number; expectedMs: number }[];

export function makePlan(opts: { model: string; outMP: number; passes: number; faces: boolean; faceLoad?: boolean; save: boolean }): Plan {
  const speed = loadSpeed();
  const upscaleMs = Math.max(1500, opts.outMP * (speed.models?.[opts.model] ?? speed.upscaleMsPerMP) * opts.passes);
  const plan: Plan = [{ id: "upscale", weight: 0, expectedMs: upscaleMs }];
  if (opts.faces)
    plan.push({
      id: "faces",
      weight: 0,
      expectedMs: speed.detectMs + speed.faceMs * 2 + (opts.faceLoad ? speed.loadMs : 0),
    });
  if (opts.save) plan.push({ id: "save", weight: 0, expectedMs: Math.max(800, opts.outMP * speed.saveMsPerMP * 4) });
  const total = plan.reduce((sum, s) => sum + s.expectedMs, 0);
  plan.forEach((s) => (s.weight = s.expectedMs / total));
  return plan;
}

/**
 * Fraction of a step to show for a given elapsed time, without real data.
 * Reaches 70% at the expected time, then keeps creeping towards 97% more and
 * more slowly, so an overlong step still visibly moves.
 */
const creep = (elapsed: number, expected: number) => {
  const T = Math.max(expected, 1);
  if (elapsed <= T) return (0.7 * (1 - Math.exp((-2.2 * elapsed) / T))) / (1 - Math.exp(-2.2));
  return 0.7 + 0.27 * (1 - Math.exp(-(elapsed - T) / (1.5 * T)));
};

export class Tracker {
  private plan: Plan;
  private index = -1;
  private stepStart = 0;
  private real = 0; // 0..1 inside the current step
  private shown = 0; // 0..100 overall
  readonly startedAt = Date.now();
  expected: number;

  constructor(plan: Plan) {
    this.plan = plan;
    this.expected = plan.reduce((sum, s) => sum + s.expectedMs, 0);
  }

  begin(id: StepId, expectedMs?: number) {
    const i = this.plan.findIndex((s) => s.id === id);
    if (i < 0) return;
    if (expectedMs) this.plan[i].expectedMs = expectedMs;
    this.index = i;
    this.stepStart = Date.now();
    this.real = 0;
    this.remainingOverride = null;
  }

  private remainingOverride: number | null = null;

  /** For steps that know better (faces), set the time left directly. */
  setRemaining(ms: number | null) {
    this.remainingOverride = ms;
  }

  report(fraction: number) {
    this.real = Math.max(this.real, Math.min(Math.max(fraction, 0), 1));
  }

  get step(): StepId | undefined {
    return this.plan[this.index]?.id;
  }
  get stepNumber() {
    return this.index + 1;
  }
  get stepCount() {
    return this.plan.length;
  }

  /** Overall percentage, never lower than last time. */
  value(): number {
    if (this.index < 0) return this.shown;
    const before = this.plan.slice(0, this.index).reduce((sum, s) => sum + s.weight, 0);
    const step = this.plan[this.index];
    const guess = creep(Date.now() - this.stepStart, step.expectedMs);
    // with real numbers coming in, the guess may only fill the gaps between them
    const capped = this.real > 0 ? Math.min(guess, this.real + 0.12) : guess;
    const inside = Math.min(0.995, Math.max(this.real, capped));
    this.shown = Math.max(this.shown, Math.min(99.5, (before + step.weight * inside) * 100));
    return this.shown;
  }

  /** True when the current step has run well past its expected time. */
  get overrun() {
    const step = this.plan[this.index];
    return !!step && this.remainingOverride == null && this.real < 0.05 && Date.now() - this.stepStart > step.expectedMs * 1.15;
  }

  /** Remaining milliseconds, or null while there is too little to go on. */
  remaining(): number | null {
    const step = this.plan[this.index];
    if (!step || Date.now() - this.startedAt < 2000) return null;
    const stepElapsed = Date.now() - this.stepStart;
    const later = this.plan.slice(this.index + 1).reduce((sum, s) => sum + s.expectedMs, 0);
    if (this.remainingOverride != null) return Math.max(1000, this.remainingOverride + later);
    let stepLeft: number;
    if (this.real >= 0.05) stepLeft = (stepElapsed * (1 - this.real)) / this.real;
    else if (stepElapsed < step.expectedMs * 1.15) stepLeft = step.expectedMs - stepElapsed;
    else return null;
    return Math.max(1000, stepLeft + later);
  }
}

export const clock = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};
