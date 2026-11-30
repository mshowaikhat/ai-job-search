// bun run refresh [--days 7|14|30] [--source <name>] [--timeout <s>] [--db <path>] [--prefs <path>]
//
// Runs every installed job source in turn, stores what each found, and prints
// one summary line per source. Each company in profile/followed_companies.json
// is its own source, `company:<name>`, read the way careers discovery found;
// they replace the ats-search portal's own pass over that file. Exits 1 only
// when every source errored.
import { mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { open } from "../server/db/index.ts";
import { followedSource, loadFollowed, type CompanyDeps } from "../server/discover/company.ts";
import { discover } from "../server/discover/discover.ts";
import { climb, systemRunner } from "../server/fetch/ladder.ts";
import { loadPreferences } from "../server/prefs.ts";
import { DAY_OVERRIDES, refreshSource, type DaysOverride, type RunReport } from "../server/refresh.ts";
import { DEFAULT_TIMEOUT_S, discoverSources, runSearch } from "../server/sources.ts";

const REPO_ROOT = join(import.meta.dir, "..", "..");
const ATS_CLI = join(REPO_ROOT, ".agents", "skills", "ats-search", "cli", "src", "cli.ts");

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
  const { values } = parseArgs({
    options: {
      days: { type: "string" },
      source: { type: "string" },
      timeout: { type: "string", default: String(DEFAULT_TIMEOUT_S) },
      db: { type: "string", default: join(REPO_ROOT, "profile", "jobs.db") },
      prefs: { type: "string", default: join(REPO_ROOT, "profile", "preferences.json") },
    },
  });
  const days = values.days === undefined ? undefined : (Number(values.days) as DaysOverride);
  if (days !== undefined && !DAY_OVERRIDES.includes(days)) fail(`--days must be one of ${DAY_OVERRIDES.join(", ")}`);

  const timeout = Number(values.timeout);
  if (!(timeout > 0)) fail("--timeout must be a number of seconds above 0");

  const prefs = loadPreferences(resolve(values.prefs));
  if (!prefs.ok) fail(`cannot use ${values.prefs}:\n${prefs.errors.map((e) => `  ${e}`).join("\n")}`);

  const dbPath = resolve(values.db);
  mkdirSync(dirname(dbPath), { recursive: true });
  const store = open(dbPath);

  const deps: CompanyDeps = {
    discover: (start) => discover(start, { runner: systemRunner, maxRung: "headless", sessionPrefix: "discover" }),
    readReader: (method, window) =>
      runSearch("ats-search", ATS_CLI, ["--company", method.url, "-q", "", "--jobage", String(window.days)], REPO_ROOT, timeout),
    readList: (url) => climb(url, { maxRung: "headless", runner: systemRunner }),
  };
  const followed = loadFollowed(join(REPO_ROOT, "profile", "followed_companies.json"));
  const all = [
    ...discoverSources(REPO_ROOT, timeout).filter((s) => !(followed.length && s.name === "ats-search")),
    ...followed.map((c) => followedSource(store, c, deps)),
  ];
  const sources = values.source ? all.filter((s) => s.name === values.source) : all;
  if (sources.length === 0) {
    const found = all.length ? `installed: ${all.map((s) => s.name).join(", ")}` : "none installed under .agents/skills/*/cli";
    fail(values.source ? `no source named ${values.source} (${found})` : `no job sources: ${found}`);
  }

  let errors = 0;
  for (const source of sources) {
    const report = await refreshSource(store, source, prefs.prefs, { days });
    if (report.outcome === "error") errors++;
    for (const line of summary(report)) console.log(line);
  }
  store.db.close();
  if (errors === sources.length) process.exit(1);
}

await main();
