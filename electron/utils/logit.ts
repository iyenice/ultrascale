import log from "electron-log";
import { getMainWindow } from "../main-window";
import { ELECTRON_COMMANDS } from "../../common/electron-commands";

const logit = (...args: any) => {
  const mainWindow = getMainWindow();
  if (!mainWindow) return;
  // The engine prints a percentage per tile, thousands on a large image.
  if (args.length === 1 && /^[\s\d.,%]*$/.test(String(args[0]))) return;
  log.log(...args);
  mainWindow.webContents.send(ELECTRON_COMMANDS.LOG, args.join(" "));
};

export default logit;
