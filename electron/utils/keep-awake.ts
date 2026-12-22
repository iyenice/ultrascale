import { powerSaveBlocker } from "electron";

let running = 0;
let blocker = -1;

/** Windows must not put the PC to sleep in the middle of the work. The screen may still turn off. */
export async function keepAwake<T>(work: () => Promise<T>): Promise<T> {
  if (running++ === 0) blocker = powerSaveBlocker.start("prevent-app-suspension");
  try {
    return await work();
  } finally {
    if (--running === 0) powerSaveBlocker.stop(blocker);
  }
}
