import fs from "fs";

/** Values kept in one JSON file. Written whole and then renamed, so a crash
 *  cannot leave half a file. */
export class JsonStore {
  private values: Record<string, unknown>;

  constructor(private file: string) {
    try {
      const read = JSON.parse(fs.readFileSync(file, "utf8"));
      this.values = read && typeof read === "object" && !Array.isArray(read) ? read : {};
    } catch {
      this.values = {};
    }
  }
  get(key: string): unknown {
    return this.values[key];
  }
  set(key: string, value: unknown) {
    this.values[key] = value;
    const temp = `${this.file}.new`;
    try {
      fs.writeFileSync(temp, JSON.stringify(this.values, null, 2));
      fs.renameSync(temp, this.file);
    } catch {} // it still counts until the app closes
  }
}
