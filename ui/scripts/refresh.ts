// bun run refresh [--days 7|14|30] [--source <name>] [--timeout <s>] [--db <path>] [--prefs <path>] [--companies <path>]
//
// Runs every installed job source in turn, stores what each found, and prints
// one summary line per source. Each company in the follow list (--companies,
// profile/followed_companies.json by default) is its own source,
// `company:<name>`, read the way careers discovery found, through its robots
// override when it has one; they replace the ats-search portal's own pass over
// that file. Exits 1 only when every source errored.
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { DAY_OVERRIDES, refreshSource, type DaysOverride, type RunReport } from "../server/refresh.ts";
import { planRefresh, RunError, type Planned } from "../server/run.ts";
import { DEFAULT_TIMEOUT_S } from "../server/sources.ts";
import { workspace } from "../server/workspace.ts";

function summary(r: RunReport): string[] {
  const flag = (r.rediscovered ? "  FOUND AGAIN" : "") + (r.needsAttention ? "  NEEDS ATTENTION" : "");
  if (r.outcome === "error") return [`${r.source}: error: ${r.error}${flag}`];
  const pairs = r.likelyPairs ? `, ${r.likelyPairs} likely duplicate${r.likelyPairs === 1 ? "" : "s"}` : "";
  return [
    `${r.source}: ${r.fetched} fetched, ${r.new} new, ${r.merged} merged, ${r.hidden} hidden${pairs} (last ${r.window.days} days)${flag}`,
    ...r.warnings.map((w) => `  ! ${w}`),
  ];
}

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

async function main(): Promise<void> {
  const ws = workspace();
  const { values } = parseArgs({
    options: {
      days: { type: "string" },
      source: { type: "string" },
      timeout: { type: "string", default: String(DEFAULT_TIMEOUT_S) },
      db: { type: "string", default: ws.db },
      prefs: { type: "string", default: ws.prefs },
      companies: { type: "string", default: ws.companies },
    },
  });
  const days = values.days === undefined ? undefined : (Number(values.days) as DaysOverride);
  if (days !== undefined && !DAY_OVERRIDES.includes(days)) fail(`--days must be one of ${DAY_OVERRIDES.join(", ")}`);
  const timeout = Number(values.timeout);
  if (!(timeout > 0)) fail("--timeout must be a number of seconds above 0");

  let plan: Planned;
  try {
    plan = planRefresh({ ...ws, db: resolve(values.db), prefs: resolve(values.prefs), companies: resolve(values.companies) }, { only: values.source, timeoutS: timeout });
  } catch (err) {
    if (err instanceof RunError) fail(err.message);
    throw err;
  }
  const { store, prefs, sources } = plan;
  let errors = 0;
  for (const source of sources) {
    const report = await refreshSource(store, source, prefs, { days });
    if (report.outcome === "error") errors++;
    for (const line of summary(report)) console.log(line);
  }
  store.db.close();
  if (errors === sources.length) process.exit(1);
}

await main();
