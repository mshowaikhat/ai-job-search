// bun run score [--lang en|ar] [--runtime claude|opencode --model <name> [--effort <level>]] [--ids <id,id>] [--limit <n>] [--verbose] [--db <path>] [--prefs <path>]
//
// Scores the queued jobs (or the --ids given, or at most --limit of the queue) with the AI, a batch per call, and
// prints what was saved. The AI is the one the flags name, else the "scoring" preference; with neither, nothing runs.
// --verbose prints each job's state as it changes. Exits 1 when the run stopped early or no AI is chosen.
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { open } from "../server/db/index.ts";
import { loadPreferences, scoringChoice } from "../server/prefs.ts";
import { studentOf } from "../server/relevance.ts";
import { describeScoring, score } from "../server/run.ts";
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
      effort: { type: "string" },
      ids: { type: "string" },
      limit: { type: "string" },
      verbose: { type: "boolean", default: false },
      db: { type: "string", default: join(REPO_ROOT, "profile", "jobs.db") },
      prefs: { type: "string", default: join(REPO_ROOT, "profile", "preferences.json") },
    },
  });
  const lang = values.lang as Lang;
  if (!LANGS.includes(lang)) fail(`--lang must be one of ${LANGS.join(", ")}`);
  const limit = values.limit === undefined ? undefined : Number(values.limit);
  if (limit !== undefined && !(Number.isInteger(limit) && limit > 0)) fail("--limit must be a whole number above 0");
  const prefs = loadPreferences(resolve(values.prefs));
  if (!prefs.ok) fail(`cannot use ${values.prefs}:\n${prefs.errors.map((e) => `  ${e}`).join("\n")}`);
  const { runtime, model, effort } = values;
  let choice = prefs.prefs.scoring;
  if (runtime !== undefined || model !== undefined || effort !== undefined) {
    const errors: string[] = [];
    choice = scoringChoice({ runtime, model, effort }, "--", errors);
    if (!choice) fail(`--runtime and --model choose the AI together:\n${errors.map((e) => `  ${e}`).join("\n")}`);
  }
  const store = open(resolve(values.db));
  const onJob = values.verbose ? (id: string, state: string) => console.error(`${id}: ${state}`) : undefined;
  const outcome = await score(store, choice, { lang, ids: values.ids?.split(",").filter(Boolean), limit, onJob, student: studentOf(prefs.prefs) });
  store.db.close();
  for (const line of describeScoring(outcome.runtime, outcome.report)) console.log(line);
  if (outcome.report.outcome === "stopped" || outcome.report.outcome === "not_chosen") process.exit(1);
}

if (import.meta.main) await main();
