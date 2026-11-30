// bun run score [--lang en|ar] [--runtime claude|opencode] [--model <name>] [--ids <id,id>] [--verbose] [--db <path>] [--prefs <path>]
//
// Scores the stored jobs that wait for a score (or the --ids given) with the
// AI, and prints what the run recorded. The runtime and model come from the
// flags, else the "scoring" preference, else whichever CLI is installed.
// Exits 1 when the run fails.
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { open } from "../server/db/index.ts";
import { loadPreferences } from "../server/prefs.ts";
import { describeScoring, score } from "../server/run.ts";
import { RUNTIMES, type Runtime } from "../server/scoring/runtimes.ts";
import { LANGS, type Lang } from "../server/scoring/score.ts";

const REPO_ROOT = join(import.meta.dir, "..", "..");

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      lang: { type: "string", default: "en" },
      runtime: { type: "string" },
      model: { type: "string" },
      ids: { type: "string" },
      verbose: { type: "boolean", default: false },
      db: { type: "string", default: join(REPO_ROOT, "profile", "jobs.db") },
      prefs: { type: "string", default: join(REPO_ROOT, "profile", "preferences.json") },
    },
  });
  const lang = values.lang as Lang;
  if (!LANGS.includes(lang)) fail(`--lang must be one of ${LANGS.join(", ")}`);
  if (values.runtime !== undefined && !RUNTIMES.includes(values.runtime as Runtime)) fail(`--runtime must be one of ${RUNTIMES.join(", ")}`);
  const prefs = loadPreferences(resolve(values.prefs));
  if (!prefs.ok) fail(`cannot use ${values.prefs}:\n${prefs.errors.map((e) => `  ${e}`).join("\n")}`);
  const pref = {
    runtime: (values.runtime as Runtime | undefined) ?? prefs.prefs.scoring.runtime,
    model: values.model ?? prefs.prefs.scoring.model,
  };
  const store = open(resolve(values.db));
  const onEvent = values.verbose ? (line: string) => console.error(line) : undefined;
  const { runtime, report } = await score(store, pref, { lang, ids: values.ids?.split(",").filter(Boolean), onEvent });
  store.db.close();
  for (const line of describeScoring(runtime, report)) console.log(line);
  if (report.outcome === "error") process.exit(1);
}

if (import.meta.main) await main();
