// bun run refresh [--days 7|14|30] [--source <name>] [--timeout <s>] [--lang en|ar] [--no-score] [--no-text] [--text-minutes <n>]
//   [--root <dir>] [--db <path>] [--prefs <path>] [--companies <path>] [--notify]
//
// After the sources, the jobs found are added to job_scraper/seen_jobs.json (tools/scrape_state.py store), so /scrape
// and /rank know them, the titles no rule decided go to the AI, and the posting texts the lists left out are fetched
// (server/enrich.ts) for up to --text-minutes (10 by default); jobs left over wait for the next check. --no-text skips it.
//
// Runs every installed job source, the followed companies three at a time with the portals beside them, stores what
// each found, and prints one summary line per source as it ends. Each company in the follow list (--companies,
// profile/followed_companies.json by default) is its own source,
// `company:<name>`, read the way careers discovery found, through its robots
// override when it has one; they replace the ats-search portal's own pass over
// that file. Then, with scoring.auto on (the default), the AI scores the
// queue, or scoring.perCheck jobs from its head when that limit is set (summaries and the notification in --lang,
// by default the language chosen in setup or Settings); the rest stay queued for `bun run score`. Last come the followed
// companies' own pages (careers and LinkedIn), which no score waits for. Exits 1 only when every source errored.
//
// --root is the folder whose profile/ and .agents/skills/ are used (the repo
// by default). --notify is the scheduled run: it raises one Windows
// notification when new jobs passed the filters, per the schedule in the
// preferences, and appends its output to <root>/profile/schedule.log. While
// the schedule is paused (Settings: pause until a day) it logs that and reads
// nothing; a check run without --notify is the user's own and always runs. Only
// the scheduled run leaves some browser-read companies for its next run
// (server/rotation.ts); the user's own reads every followed company.
import { recordLook } from "../server/db/index.ts";
import { savePictures } from "../server/pictures.ts";
import { appendFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { parseArgs } from "node:util";
import { findUi, newPassed, notifyRun, windowsToast } from "../server/notify.ts";
import { loadPreferences, pausedOn } from "../server/prefs.ts";
import { DAY_OVERRIDES, refreshAll, type DaysOverride, type RunReport } from "../server/refresh.ts";
import { enrichTexts, liveFetcher } from "../server/enrich.ts";
import { describeJudging, judgeTitles, liveTitleJudge } from "../server/titles/judge.ts";
import { scrapeEntries, shareFound } from "../server/seen.ts";
import { ladderFor, learnLinkedInPages, planRefresh, RunError, scoreAfterRefresh, type Planned } from "../server/run.ts";
import { autoScoring, LANGS, type Lang } from "../server/scoring/score.ts";
import { signIn, SIGNED_OUT_LINE } from "../server/scoring/signin.ts";
import { markerPath, readMarker } from "../server/setup_marker.ts";
import { DEFAULT_TIMEOUT_S } from "../server/sources.ts";
import { loadCompanies } from "../server/companies.ts";
import { describePass, judgeStoredPages, liveCareers } from "../server/discover/careers_follow.ts";
import { liveWeb } from "../server/discover/careers_web.ts";
import { describeFill, fillLinkedInPages } from "../server/discover/linkedin_page.ts";
import { linkedinFor } from "../server/source_choice.ts";
import { sourceName } from "../server/discover/company.ts";
import { systemRunner } from "../server/fetch/ladder.ts";
import { workspace } from "../server/workspace.ts";

function summary(r: RunReport): string[] {
  const flag = (r.rediscovered ? "  FOUND AGAIN" : "") + (r.needsAttention ? "  NEEDS ATTENTION" : "");
  if (r.outcome === "error") return [`${r.source}: error: ${r.error}${flag}`];
  const pairs =
    (r.silentMerges ? `, ${r.silentMerges} copies merged` : "") + (r.likelyPairs ? `, ${r.likelyPairs} likely duplicate${r.likelyPairs === 1 ? "" : "s"}` : "");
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
      lang: { type: "string" },
      "no-score": { type: "boolean", default: false },
      root: { type: "string" },
      db: { type: "string" },
      prefs: { type: "string" },
      companies: { type: "string" },
      notify: { type: "boolean", default: false },
      "no-text": { type: "boolean", default: false },
      "text-minutes": { type: "string", default: "10" },
    },
  });
  const base = workspace(values.root === undefined ? undefined : resolve(values.root));
  const ws = {
    ...base,
    db: resolve(values.db ?? base.db),
    prefs: resolve(values.prefs ?? base.prefs),
    companies: resolve(values.companies ?? base.companies),
  };
  const startedAt = new Date().toISOString();
  if (values.notify) {
    logFile = resolve(dirname(base.prefs), "schedule.log");
    mkdirSync(dirname(logFile), { recursive: true });
    appendFileSync(logFile, `--- scheduled refresh ${startedAt}\n`);
  }
  const days = values.days === undefined ? undefined : (Number(values.days) as DaysOverride);
  if (days !== undefined && !DAY_OVERRIDES.includes(days)) fail(`--days must be one of ${DAY_OVERRIDES.join(", ")}`);
  const lang = (values.lang ?? readMarker(markerPath(ws))?.language ?? "en") as Lang;
  if (!LANGS.includes(lang)) fail(`--lang must be one of ${LANGS.join(", ")}`);
  const timeout = Number(values.timeout);
  if (!(timeout > 0)) fail("--timeout must be a number of seconds above 0");
  if (!(Number(values["text-minutes"]) >= 0)) fail("--text-minutes must be a number of minutes, 0 or more");

  if (values.notify) {
    const read = loadPreferences(ws.prefs);
    if (read.ok && pausedOn(read.prefs.schedule, new Date())) {
      appendFileSync(logFile!, `paused until ${read.prefs.schedule.pausedUntil}; nothing checked
`);
      console.log(`paused until ${read.prefs.schedule.pausedUntil}; nothing checked`);
      return;
    }
  }

  let plan: Planned;
  try {
    // --days reads every LinkedIn search over that window, those run within the last hour too.
    plan = planRefresh(ws, { only: values.source, timeoutS: timeout, scheduled: values.notify, ...(days && { since: null }) });
  } catch (err) {
    if (err instanceof RunError) fail(err.message);
    throw err;
  }
  const { store, prefs, sources, leftOut } = plan;
  const log = (line: string) => {
    console.log(line);
    if (logFile) appendFileSync(logFile, `${line}\n`);
  };
  if (leftOut) log(`linkedin: ${leftOut} search(es) left out, each run within the last hour`);
  // Said while the sources are read, not after them; nothing waits for the answer.
  if (!values["no-score"] && prefs.scoring && autoScoring(prefs.scoring).on) {
    void signIn(prefs.scoring.runtime).then((said) => said === "out" && log(SIGNED_OUT_LINE));
  }
  const reports: RunReport[] = await refreshAll(store, sources, prefs, { days, log, onDone: (_i, report) => summary(report).forEach((line) => log(line)) });
  // A stored LinkedIn page the check's cards showed is another company's is replaced (run.ts learnLinkedInPages).
  if (plan.linkedinPages) for (const line of learnLinkedInPages(ws, plan.linkedinPages)) log(line);
  // What the check found is known to /scrape and /rank too, through upstream's own writer.
  if (reports.some((r) => r.outcome === "ok")) recordLook(store, startedAt);
  const shared = await shareFound(ws.repo, scrapeEntries(store));
  if ("added" in shared) log(`seen_jobs.json: ${shared.added} added`);
  else if (!shared.error.startsWith("no ")) log(`seen_jobs.json: not written: ${shared.error}`);
  // The titles no rule decided go to the AI first, so a title it keeps joins the posting texts.
  for (const line of describeJudging(await judgeTitles(store, prefs, liveTitleJudge()))) log(line);
  // Telegram's picture links expire within hours, so the pictures of the jobs listed are saved first.
  const pictures = await savePictures(store, ws.pictures);
  if (pictures.saved + pictures.failed + pictures.removed) log(`pictures: ${pictures.saved} saved, ${pictures.failed} failed, ${pictures.removed} removed`);
  // Everything found is stored by now; fetching the posting texts only adds to it.
  if (!values["no-text"]) {
    const deadline = Date.now() + Number(values["text-minutes"]) * 60_000;
    const r = await enrichTexts(store, liveFetcher(ws.repo, ladderFor(prefs.browser), { linkedin: prefs.linkedin.enabled }), { deadline, prefs });
    const missing = Object.entries(r.missing).filter(([, n]) => n).map(([k, n]) => `${n} ${k}`);
    log(`posting texts: ${r.fetched} of ${r.tried} fetched${missing.length ? ` (${missing.join(", ")})` : ""}${r.left ? `, ${r.left} left for the next check` : ""}`);
  }
  for (const line of await scoreAfterRefresh(store, prefs, { lang, skip: values["no-score"] })) log(line);
  if (values.notify) log(await notifyRun(newPassed(reports), prefs.schedule, startedAt, { findUi, send: windowsToast() }, lang));
  // Careers pages with no verdict are judged a few at a time (careers_follow.ts judgeStoredPages).
  const companies = loadCompanies(ws.companies, "followed");
  if (companies.ok && (!values.source || values.source.startsWith("company:"))) {
    const mine = companies.companies.filter((c) => !values.source || sourceName(c.name) === values.source);
    const pass = await judgeStoredPages(store, mine, liveCareers(() => liveWeb(systemRunner))).catch((err: unknown) => (err instanceof Error ? err.message : String(err)));
    log(`careers pages: ${typeof pass === "string" ? `not judged: ${pass}` : describePass(pass)}`);
    // A followed company with no LinkedIn page stored gets the one its own site links (linkedin_page.ts fillLinkedInPages).
    if (linkedinFor(prefs.linkedin)) {
      const fill = await fillLinkedInPages(store, ws.companies, mine, liveWeb(systemRunner)).catch((err: unknown) => (err instanceof Error ? err.message : String(err)));
      log(`linkedin pages: ${typeof fill === "string" ? `not looked for: ${fill}` : describeFill(fill)}`);
    }
  }
  store.db.close();
  if (reports.every((r) => r.outcome === "error")) process.exit(1);
}

await main();
