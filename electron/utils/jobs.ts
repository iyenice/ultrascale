/**
 * Runs the engines as child programs. Every run keeps its own state, so a run
 * that was stopped can never report into the next one, and all of them are
 * ended when the app closes.
 */
import { spawn } from "child_process";

type Outcome = { code: number | null; text: string; stopped: boolean; failed: boolean };
type Job = { group: string; stop: () => void };
const jobs = new Set<Job>();

/** Ends the running programs of one group, or all of them. */
export function stopJobs(group?: string) {
  jobs.forEach((job) => (!group || job.group === group) && job.stop());
}

const isProgress = (line: string) => /^[\d.,]+\s*%$/.test(line);

/**
 * Resolves when the program has ended; `text` is what it printed besides
 * progress. The built-in engine reports most failures as text and still exits
 * with code 0, so a line matching `failOn` ends the run and marks it failed.
 */
export function runProgram(
  exe: string,
  args: string[],
  options: { group: string; cwd?: string; onText?: (text: string) => void; failOn?: RegExp },
): Promise<Outcome> {
  return new Promise((resolve, reject) => {
    const child = spawn(exe, args, { cwd: options.cwd, windowsHide: true });
    let lines: string[] = [];
    let rest = "";
    let stopped = false;
    let failed = false;
    const check = (line: string) => {
      if (failed || isProgress(line) || !options.failOn?.test(line)) return;
      failed = true;
      child.kill();
    };
    const settle = (code: number | null) => {
      jobs.delete(job);
      check(rest.trim());
      const text = [...lines, rest.trim()].filter((l) => l && !isProgress(l)).join("\n");
      resolve({ code, text, stopped, failed });
    };
    const job: Job = {
      group: options.group,
      stop: () => {
        if (stopped) return;
        stopped = true;
        child.kill();
        // a program stuck in a graphics driver must not keep the window waiting
        setTimeout(() => settle(null), 3000);
      },
    };
    jobs.add(job);
    child.stdout.resume();
    child.stderr.on("data", (data) => {
      const text = data.toString();
      const parts = (rest + text).split(/\r?\n|\r/);
      rest = parts.pop() ?? "";
      const fresh = parts.map((l: string) => l.trim()).filter((l: string) => l && !isProgress(l));
      lines = [...lines, ...fresh].slice(-40);
      fresh.forEach(check);
      if (!stopped) options.onText?.(text);
    });
    child.on("error", (error) => {
      jobs.delete(job);
      reject(error);
    });
    child.on("close", settle);
  });
}
