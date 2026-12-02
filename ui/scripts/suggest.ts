// bun scripts/suggest.ts [--roles "a,b"] [--seed <file>] [--exclude-followed] [--root <dir>] [--db <file>] [--top <n>] [--timeout <s>]
//
// Prints the companies worth following, best first, one evidence line each.
// Candidates come from three places:
// - every seed company's board, read with the installed ats-search CLI;
// - every company with a job in the jobs DB, from any source;
// - when LinkedIn is on in preferences, every company in LinkedIn's results
//   for the Saudi locations searched.
// A company known from the seed or follow list shows its board; any other
// shows none. `--root` is the repo whose .agents/skills and profile/ are used.
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { loadPreferences } from "../server/prefs.ts";
import { findSuggestions, RunError } from "../server/run.ts";
import { DEFAULT_TIMEOUT_S } from "../server/sources.ts";
import { MAX_AGE_DAYS } from "../server/suggest.ts";
import { workspace } from "../server/workspace.ts";

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

async function main(): Promise<void> {
  const defaults = workspace();
  const { values } = parseArgs({
    options: {
      roles: { type: "string", default: "" },
      seed: { type: "string", default: defaults.seed },
      "exclude-followed": { type: "boolean", default: false },
      root: { type: "string", default: defaults.repo },
      db: { type: "string" },
      top: { type: "string", default: "20" },
      timeout: { type: "string", default: String(DEFAULT_TIMEOUT_S) },
    },
  });
  const ws = workspace(resolve(values.root));
  ws.seed = resolve(values.seed);
  if (values.db) ws.db = resolve(values.db);
  const timeout = Number(values.timeout);
  if (!(timeout > 0)) fail("--timeout must be a number of seconds above 0");
  const top = Number(values.top);
  if (!(Number.isInteger(top) && top > 0)) fail("--top must be a whole number above 0");
  const prefs = loadPreferences(ws.prefs);
  if (!prefs.ok) fail(`cannot use preferences:\n${prefs.errors.map((e) => `  ${e}`).join("\n")}`);

  const roles = values.roles.split(",").map((r) => r.trim()).filter(Boolean);
  let run;
  try {
    run = await findSuggestions(ws, prefs.prefs, { roles, excludeFollowed: values["exclude-followed"], timeoutS: timeout, warn: console.error });
  } catch (err) {
    if (err instanceof RunError) fail(err.message);
    throw err;
  }
  const { suggestions, notSuggested, candidates } = run;
  for (const s of suggestions.slice(0, top)) console.log(`${s.evidence}\n  ${s.careersUrl ?? "no job board known yet"}`);
  if (suggestions.length > top) console.log(`${suggestions.length - top} more companies qualify; --top ${suggestions.length} lists them all.`);
  const { workModes } = prefs.prefs;
  const where = workModes.length === 0 || workModes.includes("remote") ? "Saudi Arabia or remote" : "Saudi Arabia";
  if (notSuggested.length) console.log(`Not suggested, no open posting in ${where} from the last ${MAX_AGE_DAYS} days: ${notSuggested.join(", ")}`);
  if (candidates === 0) fail("No company to judge: every board read failed and neither the jobs DB nor LinkedIn had any.");
}

await main();
