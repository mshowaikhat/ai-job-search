// bun run refresh [--days 7|14|30] [--source <name>] [--timeout <s>] [--root <dir>] [--db <path>] [--prefs <path>] [--companies <path>] [--notify]
//
// Runs every installed job source in turn, stores what each found, and prints
// one summary line per source. Each company in the follow list (--companies,
// profile/followed_companies.json by default) is its own source,
// `company:<name>`, read the way careers discovery found, through its robots
// override when it has one; they replace the ats-search portal's own pass over
// that file. Exits 1 only when every source errored.
//
// --root is the folder whose profile/ and .agents/skills/ are used (the repo
// by default). --notify is the scheduled run: it raises one Windows
// notification when new jobs passed the filters, per the schedule in the
// preferences, and appends its output to <root>/profile/schedule.log.
import { appendFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { loadCompanies } from "../server/companies.ts";
import { open } from "../server/db/index.ts";
import { followedSource, type CompanyDeps } from "../server/discover/company.ts";
import { discover } from "../server/discover/discover.ts";
import { climb, systemRunner } from "../server/fetch/ladder.ts";
import { LINKEDIN } from "../server/linkedin.ts";
import { findUi, newPassed, notifyRun, windowsToast } from "../server/notify.ts";
import { loadPreferences } from "../server/prefs.ts";
import { DAY_OVERRIDES, refreshSource, type DaysOverride, type RunReport } from "../server/refresh.ts";
import { DEFAULT_TIMEOUT_S, discoverSources, runSearch } from "../server/sources.ts";

const REPO_ROOT = join(import.meta.dir, "..", "..");

function summary(r: RunReport): string[] {
  const flag = (r.rediscovered ? "  FOUND AGAIN" : "") + (r.needsAttention ? "  NEEDS ATTENTION" : "");
  if (r.outcome === "error") return [`${r.source}: error: ${r.error}${flag}`];
  const pairs = r.likelyPairs ? `, ${r.likelyPairs} likely duplicate${r.likelyPairs === 1 ? "" : "s"}` : "";
  return [
    `${r.source}: ${r.fetched} fetched, ${r.new} new, ${r.merged} merged, ${r.hidden} hidden${pairs} (last ${r.window.days} days)${flag}`,
    ...r.warnings.map((w) => `  ! ${w}`),
  ];
}

// Set on a scheduled run, so a run that stops early still leaves a trace.
let logFile: string | null = null;

function fail(message: string): never {
  console.error(message);
  if (logFile) appendFileSync(logFile, `${message}\n`);
  process.exit(1);
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      days: { type: "string" },
      source: { type: "string" },
      timeout: { type: "string", default: String(DEFAULT_TIMEOUT_S) },
      root: { type: "string", default: REPO_ROOT },
      db: { type: "string" },
      prefs: { type: "string" },
      companies: { type: "string" },
      notify: { type: "boolean", default: false },
    },
  });
  const root = resolve(values.root);
  const profile = (name: string) => join(root, "profile", name);
  values.db ??= profile("jobs.db");
  values.prefs ??= profile("preferences.json");
  values.companies ??= profile("followed_companies.json");
  const startedAt = new Date().toISOString();
  if (values.notify) {
    mkdirSync(join(root, "profile"), { recursive: true });
    logFile = profile("schedule.log");
    appendFileSync(logFile, `--- scheduled refresh ${startedAt}\n`);
  }
  const days = values.days === undefined ? undefined : (Number(values.days) as DaysOverride);
  if (days !== undefined && !DAY_OVERRIDES.includes(days)) fail(`--days must be one of ${DAY_OVERRIDES.join(", ")}`);

  const timeout = Number(values.timeout);
  if (!(timeout > 0)) fail("--timeout must be a number of seconds above 0");

  const prefs = loadPreferences(resolve(values.prefs));
  if (!prefs.ok) fail(`cannot use ${values.prefs}:\n${prefs.errors.map((e) => `  ${e}`).join("\n")}`);

  const loaded = loadCompanies(resolve(values.companies), "followed");
  if (!loaded.ok) fail(`cannot use ${values.companies}:\n${loaded.errors.map((e) => `  ${e}`).join("\n")}`);
  const followed = loaded.companies;
  const linkedinOff = !prefs.prefs.linkedin.enabled && existsSync(join(root, ".agents", "skills", LINKEDIN))
    ? `${LINKEDIN} is installed but off: LinkedIn's terms and robots.txt disallow the pages it reads. To use it anyway, set "linkedin": { "enabled": true } in ${values.prefs}.`
    : null;
  if (values.source === LINKEDIN && linkedinOff) fail(linkedinOff);

  const dbPath = resolve(values.db);
  mkdirSync(dirname(dbPath), { recursive: true });
  const store = open(dbPath, root);

  const atsCli = join(root, ".agents", "skills", "ats-search", "cli", "src", "cli.ts");
  const ladder = { runner: systemRunner, maxRung: "headless" } as const;
  const deps: CompanyDeps = {
    discover: (start, robotsOverride) => discover(start, { ...ladder, sessionPrefix: "discover", robotsOverride: robotsOverride ?? undefined }),
    readReader: (method, window) =>
      runSearch("ats-search", atsCli, ["--company", method.url, "-q", "", "--jobage", String(window.days)], root, timeout),
    readList: (url, robotsOverride) => climb(url, { ...ladder, robotsOverride: robotsOverride ?? undefined }),
  };
  const all = [
    ...discoverSources(root, { linkedin: prefs.prefs.linkedin, followed, timeoutS: timeout })
      .filter((s) => !(followed.length && s.name === "ats-search")),
    ...followed.map((c) => followedSource(store, c, deps)),
  ];
  const sources = values.source ? all.filter((s) => s.name === values.source) : all;
  if (sources.length === 0) {
    const found = all.length ? `installed: ${all.map((s) => s.name).join(", ")}` : "none installed under .agents/skills/*/cli";
    fail([values.source ? `no source named ${values.source} (${found})` : `no job sources: ${found}`, linkedinOff].filter(Boolean).join("\n"));
  }

  const reports: RunReport[] = [];
  const log = (line: string) => {
    console.log(line);
    if (logFile) appendFileSync(logFile, `${line}\n`);
  };
  for (const source of sources) {
    const report = await refreshSource(store, source, prefs.prefs, { days });
    reports.push(report);
    for (const line of summary(report)) log(line);
  }
  store.db.close();
  if (values.notify) log(await notifyRun(newPassed(reports), prefs.prefs.schedule, startedAt, { findUi, send: windowsToast() }));
  if (reports.every((r) => r.outcome === "error")) process.exit(1);
}

await main();
