import { ELECTRON_COMMANDS } from "@common/electron-commands";
import { useEffect } from "react";

export const initCustomModels = () => {
  useEffect(() => {
    try {
      const raw = localStorage.getItem("customModelsPath");
      const saved = raw ? JSON.parse(raw) : null;
      // without a chosen folder, the app's own models folder is listed
      window.electron.send(ELECTRON_COMMANDS.GET_MODELS_LIST, typeof saved === "string" ? saved : "");
    } catch {
      window.electron.send(ELECTRON_COMMANDS.GET_MODELS_LIST, "");
    }
  }, []);
};
