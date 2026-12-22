/**
 * UltraScale is portable: settings, downloaded models, logs and browser data
 * live in a "data" folder beside the executable instead of AppData.
 * This module must be the first import of the main process.
 */
import { app, dialog } from "electron";
import { dirname, join } from "path";
import fs from "fs";

if (app.isPackaged) {
  const home = dirname(process.execPath);
  const dataDir = join(home, "data");
  try {
    fs.mkdirSync(dataDir, { recursive: true });
    const probe = join(dataDir, `write-test-${process.pid}`);
    fs.writeFileSync(probe, "");
    fs.rmSync(probe, { force: true });
  } catch {
    // e.g. in "Program Files", which Windows protects. Without this the
    // window would never appear, and nothing would say why.
    dialog.showErrorBox(
      "UltraScale cannot start here",
      `UltraScale keeps its settings and models beside the program, but nothing can be saved in this folder:\n\n${home}\n\nMove the whole UltraScale folder to a place of your own, such as Documents, and start it again.`,
    );
    app.exit(1);
    process.exit(1);
  }
  app.setPath("userData", dataDir);
  app.setPath("sessionData", join(dataDir, "session"));
  app.setPath("logs", join(dataDir, "logs"));
  app.setPath("crashDumps", join(dataDir, "crashes"));
}
