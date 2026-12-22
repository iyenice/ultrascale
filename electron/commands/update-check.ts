/** Looks for a newer UltraScale on GitHub, at most once a day. It only tells;
 *  downloading stays in the user's hands. */
import { app, ipcMain, net, shell } from "electron";
import settings from "electron-settings";
import { ELECTRON_COMMANDS } from "../../common/electron-commands";
import { isNewer } from "../../common/is-newer";

const LATEST =
  process.env.ULTRASCALE_TEST_UPDATE_URL ?? "https://api.github.com/repos/iyenice/ultrascale/releases/latest";
const PAGE = "https://github.com/iyenice/ultrascale/releases/latest";
const DAY = 24 * 3600 * 1000;

export function registerUpdateCheck() {
  ipcMain.handle(ELECTRON_COMMANDS.UPDATE_CHECK, async (): Promise<string | null> => {
    let known = (await settings.get("app-update")) as { version: string; at: number } | undefined;
    if (!known || Math.abs(Date.now() - known.at) > DAY) {
      try {
        const res = await net.fetch(LATEST, {
          headers: { Accept: "application/vnd.github+json", "User-Agent": "UltraScale" },
          signal: AbortSignal.timeout(15_000),
        });
        if (res.ok) {
          known = { version: String((await res.json()).tag_name ?? "").replace(/^v/, ""), at: Date.now() };
          await settings.set("app-update", known);
        }
      } catch {} // offline: ask again next time
    }
    return known && isNewer(known.version, app.getVersion()) ? known.version : null;
  });
  ipcMain.on(ELECTRON_COMMANDS.UPDATE_OPEN, () => shell.openExternal(PAGE));
}
