/**
 * UltraScale is portable: settings, downloaded models, logs and browser data
 * live in a "data" folder beside the executable instead of AppData.
 * This module must be the first import of the main process.
 */
import { app } from "electron";
import { dirname, join } from "path";
import fs from "fs";

if (app.isPackaged) {
  const dataDir = join(dirname(process.execPath), "data");
  try {
    fs.mkdirSync(dataDir, { recursive: true });
    app.setPath("userData", dataDir);
    app.setPath("sessionData", join(dataDir, "session"));
    app.setPath("logs", join(dataDir, "logs"));
    app.setPath("crashDumps", join(dataDir, "crashes"));
  } catch (error) {
    console.error("Could not use the portable data folder:", error);
  }
}
