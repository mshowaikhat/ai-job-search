// Serves every made-up user from scripts/scenarios.ts at once and prints where, for a person (or an agent) to open
// the same pages shots.ts shoots. Stops on Ctrl+C. Serves ui/dist; `--dist <folder>` serves another build.
//
//   bun scripts/serve_scenarios.ts
import { resolve } from "node:path";
import { LANGS } from "../server/scoring/score.ts";
import { SHOT_KINDS, serveScenarios, serveShot } from "./scenarios.ts";

const at = process.argv.indexOf("--dist");
const dist = at > 0 ? resolve(process.argv[at + 1] ?? "") : resolve(import.meta.dir, "..", "dist");
const servers = serveScenarios();
const breaks = Object.fromEntries((["one", "sixty", "failed", "offline"] as const).map((k) => [`refresh-${k}`, servers.refreshBreak(k).base]));
const shots = SHOT_KINDS.flatMap((kind) => LANGS.map((lang) => [kind, lang, serveShot(kind, lang, dist)] as const));
console.log(JSON.stringify({ ...servers.urls(), ...breaks, ...Object.fromEntries(shots.map(([kind, lang, s]) => [`shot-${kind}-${lang}`, s.base])) }, null, 2));
process.on("SIGINT", () => void Promise.all([servers.stop(), ...shots.map(([, , s]) => s.stop())]).then(() => process.exit(0)));
await new Promise(() => {});
