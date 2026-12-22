/** Small settings of the main process, in data/settings.json. */
import { app } from "electron";
import { JsonStore } from "./json-store";

let store: JsonStore | null = null;
const open = () => (store ??= new JsonStore(`${app.getPath("userData")}/settings.json`));

export default {
  get: (key: string) => open().get(key),
  set: (key: string, value: unknown) => open().set(key, value),
};
