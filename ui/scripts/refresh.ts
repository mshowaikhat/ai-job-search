// bun run refresh [--days 7|14|30] [--source <name>] [--timeout <s>] [--lang en|ar] [--no-score] [--db <path>] [--prefs <path>] [--companies <path>]
//
// Runs every installed job source in turn, stores what each found, and prints
// one summary line per source. Each company in the follow list (--companies,
// profile/followed_companies.json by default) is its own source,
// `company:<name>`, read the way careers discovery found, through its robots
// override when it has one; they replace the ats-search portal's own pass over
// that file. Then the AI scores the jobs waiting for a score when fewer than
// 15 wait (summaries in --lang); with more, it prints "Score N jobs pending"
// and leaves the run to the user. Exits 1 only when every source errored.
import { existsSync, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { loadCompanies } from "../server/companies.ts";
import { open, unscoredJobs } from "../server/db/index.ts";
import { LANGS, trigger, type Lang } from "../server/scoring/score.ts";
import { describe, score } from "./score.ts";
import { followedSource, type CompanyDeps } from "../server/discover/company.ts";
import { discover } from "../server/discover/discover.ts";
import { climb, systemRunner } from "../server/fetch/ladder.ts";
import { LINKEDIN } from "../server/linkedin.ts";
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
      lang: { type: "string", default: "en" },
      "no-score": { type: "boolean", default: false },
      db: { type: "string", default: join(REPO_ROOT, "profile", "jobs.db") },
      prefs: { type: "string", default: join(REPO_ROOT, "profile", "preferences.json") },
      companies: { type: "string", default: join(REPO_ROOT, "profile", "followed_companies.json") },
    },
  });
  const days = values.days === undefined ? undefined : (Number(values.days) as DaysOverride);
  if (days !== undefined && !DAY_OVERRIDES.includes(days)) fail(`--days must be one of ${DAY_OVERRIDES.join(", ")}`);

  const lang = values.lang as Lang;
  if (!LANGS.includes(lang)) fail(`--lang must be one of ${LANGS.join(", ")}`);

  const timeout = Number(values.timeout);
  if (!(timeout > 0)) fail("--timeout must be a number of seconds above 0");

  const prefs = loadPreferences(resolve(values.prefs));
  if (!prefs.ok) fail(`cannot use ${values.prefs}:\n${prefs.errors.map((e) => `  ${e}`).join("\n")}`);

  const loaded = loadCompanies(resolve(values.companies), "followed");
  if (!loaded.ok) fail(`cannot use ${values.companies}:\n${loaded.errors.map((e) => `  ${e}`).join("\n")}`);
  const followed = loaded.companies;
  const linkedinOff = !prefs.prefs.linkedin.enabled && existsSync(join(REPO_ROOT, ".agents", "skills", LINKEDIN))
    ? `${LINKEDIN} is installed but off: LinkedIn's terms and robots.txt disallow the pages it reads. To use it anyway, set "linkedin": { "enabled": true } in ${values.prefs}.`
    : null;
  if (values.source === LINKEDIN && linkedinOff) fail(linkedinOff);

  const dbPath = resolve(values.db);
  mkdirSync(dirname(dbPath), { recursive: true });
  const store = open(dbPath);

  const ladder = { runner: systemRunner, maxRung: "headless" } as const;
  const deps: CompanyDeps = {
    discover: (start, robotsOverride) => discover(start, { ...ladder, sessionPrefix: "discover", robotsOverride: robotsOverride ?? undefined }),
    readReader: (method, window) =>
      runSearch("ats-search", ATS_CLI, ["--company", method.url, "-q", "", "--jobage", String(window.days)], REPO_ROOT, timeout),
    readList: (url, robotsOverride) => climb(url, { ...ladder, robotsOverride: robotsOverride ?? undefined }),
  };
  const all = [
    ...discoverSources(REPO_ROOT, { linkedin: prefs.prefs.linkedin, followed, timeoutS: timeout })
      .filter((s) => !(followed.length && s.name === "ats-search")),
    ...followed.map((c) => followedSource(store, c, deps)),
  ];
  const sources = values.source ? all.filter((s) => s.name === values.source) : all;
  if (sources.length === 0) {
    const found = all.length ? `installed: ${all.map((s) => s.name).join(", ")}` : "none installed under .agents/skills/*/cli";
    fail([values.source ? `no source named ${values.source} (${found})` : `no job sources: ${found}`, linkedinOff].filter(Boolean).join("\n"));
  }

  let errors = 0;
  for (const source of sources) {
    const report = await refreshSource(store, source, prefs.prefs, { days });
    if (report.outcome === "error") errors++;
    for (const line of summary(report)) console.log(line);
  }
  const next = trigger(unscoredJobs(store).length);
  if (next.kind === "button" || (next.kind === "auto" && values["no-score"])) console.log(`Score ${next.pending} jobs pending: bun run score`);
  else if (next.kind === "auto") {
    const { runtime, report } = await score(store, prefs.prefs.scoring, { lang });
    for (const line of describe(runtime, report)) console.log(line);
  }
  store.db.close();
  if (errors === sources.length) process.exit(1);
}

await main();
