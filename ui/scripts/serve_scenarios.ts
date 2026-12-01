// Serves every made-up user from scripts/scenarios.ts at once and prints where, for a person (or an agent) to open
// the same pages shots.ts shoots. Stops on Ctrl+C.
//
//   bun scripts/serve_scenarios.ts
import { serveScenarios } from "./scenarios.ts";

const servers = serveScenarios();
const breaks = Object.fromEntries((["one", "sixty", "failed", "offline"] as const).map((k) => [`refresh-${k}`, servers.refreshBreak(k).base]));
console.log(JSON.stringify({ ...servers.urls(), ...breaks }, null, 2));
process.on("SIGINT", () => void servers.stop().then(() => process.exit(0)));
await new Promise(() => {});
