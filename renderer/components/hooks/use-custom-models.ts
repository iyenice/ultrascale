import { ELECTRON_COMMANDS } from "@common/electron-commands";
import { useEffect } from "react";
import useLogger from "./use-logger";

export const initCustomModels = () => {
  const logit = useLogger();

  useEffect(() => {
    try {
      const raw = localStorage.getItem("customModelsPath");
      const customModelsPath = raw ? JSON.parse(raw) : null;
      if (typeof customModelsPath === "string" && customModelsPath.length > 0) {
        window.electron.send(ELECTRON_COMMANDS.GET_MODELS_LIST, customModelsPath);
        logit("🎯 GET_MODELS_LIST: ", customModelsPath);
      }
    } catch {
      // Ignore corrupt localStorage entry
    }
  }, []);
};
