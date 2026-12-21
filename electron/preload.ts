import { ipcRenderer, contextBridge, webUtils } from "electron";
import {
  getAppVersion,
  getDeviceSpecs,
  getPlatform,
} from "./utils/get-device-specs";

// 'ipcRenderer' will be available in index.js with the method 'window.electron'
contextBridge.exposeInMainWorld("electron", {
  send: (command: string, payload: any) => ipcRenderer.send(command, payload),
  on: (command: string, func: (...args: any) => any) => {
    const listener = (event: Electron.IpcRendererEvent, args: any) => {
      func(event, args);
    };
    ipcRenderer.on(command, listener);
    return () => ipcRenderer.removeListener(command, listener);
  },
  invoke: (command: string, payload: any) =>
    ipcRenderer.invoke(command, payload),
  // File.path no longer exists in Electron 32+
  getPathForFile: (file: File) => webUtils.getPathForFile(file),
  platform: getPlatform(),
  getSystemInfo: async () => await getDeviceSpecs(),
  getAppVersion: async () => await getAppVersion(),
});
