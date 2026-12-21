import { IpcRenderer } from "electron";

export interface IElectronAPI {
  on: (command: string, func?: (...args: any[]) => any) => () => void;
  off: (command: string, func?: (...args: any[]) => any) => IpcRenderer;
  send: <T>(command: string, func?: T) => IpcRenderer;
  invoke: (command: string, func?: any) => any;
  getPathForFile: (file: File) => string;
  platform: "mac" | "win" | "linux";
  getSystemInfo: () => Promise<{
    platform: string | undefined;
    release: string;
    arch: string | undefined;
    model: string;
    cpuCount: number;
    gpu: Record<string, any> | null;
    gpus: Record<string, any>[];
  }>;
  getAppVersion: () => Promise<string>;
}

declare global {
  interface Window {
    electron: IElectronAPI;
  }
}
