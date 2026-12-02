// bun run prefs [--file <path>]
//
// Checks profile/preferences.json (or --file) the way the refresh, scoring and
// schedule read it, and prints the preferences in effect, defaults included.
// Exits 1 with every problem listed when the file does not parse. /setup runs
// it after each write.
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { loadPreferences, PREFERENCES_PATH } from "../server/prefs.ts";

const { values } = parseArgs({ options: { file: { type: "string", default: PREFERENCES_PATH } } });
const path = resolve(values.file);
const result = loadPreferences(path);
if (!result.ok) {
  console.error(`${path} has problems:\n${result.errors.map((e) => `  ${e}`).join("\n")}`);
  process.exit(1);
}
console.log(JSON.stringify(result.prefs, null, 2));
