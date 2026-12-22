import { ipcRenderer, contextBridge, webUtils } from "electron";
import { ELECTRON_COMMANDS } from "../common/electron-commands";
import {
  getAppVersion,
  getDeviceSpecs,
  getPlatform,
} from "./utils/get-device-specs";

// 'ipcRenderer' will be available in index.js with the method 'window.electron'
const known = new Set<string>(Object.values(ELECTRON_COMMANDS));
const allowed = (command: string) => {
  if (!known.has(command)) throw new Error(`Unknown command: ${command}`);
  return command;
};

contextBridge.exposeInMainWorld("electron", {
  send: (command: string, payload: any) => ipcRenderer.send(allowed(command), payload),
  on: (command: string, func: (...args: any) => any) => {
    const listener = (event: Electron.IpcRendererEvent, args: any) => {
      func(event, args);
    };
    ipcRenderer.on(allowed(command), listener);
    return () => ipcRenderer.removeListener(command, listener);
  },
  invoke: (command: string, payload: any) =>
    ipcRenderer.invoke(allowed(command), payload),
  // File.path no longer exists in Electron 32+
  getPathForFile: (file: File) => webUtils.getPathForFile(file),
  platform: getPlatform(),
  getSystemInfo: async () => await getDeviceSpecs(),
  getAppVersion: async () => await getAppVersion(),
});
