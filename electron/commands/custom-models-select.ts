import { dialog } from "electron";
import path from "path";
import { ELECTRON_COMMANDS } from "../../common/electron-commands";
import { send } from "../main-window";
import { savedCustomModelsPath, setSavedCustomModelsPath } from "../utils/config-variables";
import { listModels } from "../utils/list-models";
import logit from "../utils/logit";

const refuse = (message: string) => {
  dialog.showMessageBoxSync({ type: "error", title: "Invalid Folder", message, buttons: ["OK"] });
  return null;
};

const customModelsSelect = async () => {
  const { canceled, filePaths } = await dialog.showOpenDialog({
    properties: ["openDirectory"],
    title: "Choose your models folder",
    defaultPath: savedCustomModelsPath,
  });
  if (canceled) return null;
  const folder = filePaths[0];
  // The folder in use stays in use unless the new one is good.
  if (path.basename(folder) !== "models")
    return refuse("Please make sure that the folder name is 'models' and nothing else.");
  const models = listModels(folder);
  if (models.length === 0)
    return refuse("This folder has no models. Each model needs a '.param' and a '.bin' file.");
  setSavedCustomModelsPath(folder);
  send(ELECTRON_COMMANDS.CUSTOM_MODEL_FILES_LIST, models);
  logit("📁 Models folder: ", folder);
  return folder;
};

export default customModelsSelect;
