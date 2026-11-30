// bun run refresh [--days 7|14|30] [--source <name>] [--timeout <s>] [--db <path>] [--prefs <path>] [--companies <path>]
//
// Runs every installed job source in turn, stores what each found, and prints
// one summary line per source. Exits 1 only when every source errored.
import { existsSync, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { loadCompanies } from "../server/companies.ts";
import { open } from "../server/db/index.ts";
import { LINKEDIN } from "../server/linkedin.ts";
import { loadPreferences } from "../server/prefs.ts";
import { DAY_OVERRIDES, refreshSource, type DaysOverride, type RunReport } from "../server/refresh.ts";
import { DEFAULT_TIMEOUT_S, discoverSources } from "../server/sources.ts";

const REPO_ROOT = join(import.meta.dir, "..", "..");

function summary(r: RunReport): string[] {
  const flag = r.needsAttention ? "  NEEDS ATTENTION" : "";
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
      companies: { type: "string", default: join(REPO_ROOT, "profile", "followed_companies.json") },
    },
  });
  const days = values.days === undefined ? undefined : (Number(values.days) as DaysOverride);
  if (days !== undefined && !DAY_OVERRIDES.includes(days)) fail(`--days must be one of ${DAY_OVERRIDES.join(", ")}`);

  const timeout = Number(values.timeout);
  if (!(timeout > 0)) fail("--timeout must be a number of seconds above 0");

  const prefs = loadPreferences(resolve(values.prefs));
  if (!prefs.ok) fail(`cannot use ${values.prefs}:\n${prefs.errors.map((e) => `  ${e}`).join("\n")}`);

  const followed = loadCompanies(resolve(values.companies));
  if (!followed.ok) fail(`cannot use ${values.companies}:\n${followed.errors.map((e) => `  ${e}`).join("\n")}`);
  const linkedinOff = !prefs.prefs.linkedin.enabled && existsSync(join(REPO_ROOT, ".agents", "skills", LINKEDIN))
    ? `${LINKEDIN} is installed but off: LinkedIn's terms and robots.txt disallow the pages it reads. To use it anyway, set "linkedin": { "enabled": true } in ${values.prefs}.`
    : null;
  if (values.source === LINKEDIN && linkedinOff) fail(linkedinOff);

  const all = discoverSources(REPO_ROOT, { linkedin: prefs.prefs.linkedin, followed: followed.companies, timeoutS: timeout });
  const sources = values.source ? all.filter((s) => s.name === values.source) : all;
  if (sources.length === 0) {
    const found = all.length ? `installed: ${all.map((s) => s.name).join(", ")}` : "none installed under .agents/skills/*/cli";
    fail([values.source ? `no source named ${values.source} (${found})` : `no job sources: ${found}`, linkedinOff].filter(Boolean).join("\n"));
  }

  const dbPath = resolve(values.db);
  mkdirSync(dirname(dbPath), { recursive: true });
  const store = open(dbPath);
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
