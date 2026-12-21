import { getMainWindow } from "../main-window";
import {
  childProcesses,
  clearChildProcesses,
  setStopped,
} from "../utils/config-variables";
import logit from "../utils/logit";

const stop = async () => {
  const mainWindow = getMainWindow();

  setStopped(true);
  mainWindow && mainWindow.setProgressBar(-1);
  const active = childProcesses.slice();
  clearChildProcesses();
  active.forEach((child) => {
    logit("🛑 Stopping Upscaling Process", child.process.pid);
    try {
      child.kill();
    } catch {}
  });
};

export default stop;
