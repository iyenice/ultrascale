import { app } from "electron";
import path from "path";
import { ELECTRON_COMMANDS } from "../../common/electron-commands";
import { send } from "../main-window";
import { setSavedCustomModelsPath } from "../utils/config-variables";
import { listModels } from "../utils/list-models";
import logit from "../utils/logit";

/** Loads the remembered models folder. The app is portable, so that folder may
 *  have moved along with it; then its own models folder is used. */
const getModelsList = (_event: any, remembered: string) => {
  const own = path.join(app.getPath("userData"), "models");
  const folder = listModels(remembered).length > 0 ? remembered : own;
  const models = listModels(folder);
  setSavedCustomModelsPath(folder);
  logit("📁 Models folder: ", folder, `, ${models.length} model(s)`);
  send(ELECTRON_COMMANDS.CUSTOM_MODEL_FILES_LIST, models);
};

export default getModelsList;
