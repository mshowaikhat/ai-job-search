// A made-up user in a temp folder, for tests and shots.ts: the real profile is never read or written. Its sources and
// discovery are fakes, so nothing reaches the network.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { deflateSync } from "node:zlib";
import { pictureName } from "../server/pictures.ts";
import type { ChannelCheck } from "../server/telegram.ts";
import { parseClaudeHelp, parseOpencodeModels } from "./models.ts";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApi, type ApiDeps, type CompanySuggestion } from "../server/api.ts";
import { createApp } from "../server/app.ts";
import {
  addProposals, finishRun, LINKEDIN_OFF, PICTURE_ONLY, finishScoreRun, recordLook, markDoorDone, markRulesSeen, markSeen, open, putStatus, saveScores, saveTitleVerdicts, scoringQueue, setCareersPage, setCompanySource, setHeldBack,
  settingsHash, skip, startRun, startScoreRun, updateRule, upsertJob, type Hold, type JobInput, type NewScore, type SkipReason, type Store,
} from "../server/db/index.ts";
import { matches, type RuleMatch, type RuleState } from "../server/less.ts";
import type { ScoringChoice } from "../server/scoring/runtimes.ts";
import { tallyOf, type BatchCall, type BatchRunner, type Lang, type YearsAsked } from "../server/scoring/score.ts";
import type { Method } from "../server/discover/ats.ts";
import type { Doubt, Web } from "../server/discover/careers_check.ts";
import { sourceName } from "../server/discover/company.ts";
import type { DescribeDeps } from "../server/discover/careers_follow.ts";
import { READING_SCHEMA, type Fit, type Source as FitSource } from "../server/discover/describe.ts";
import { visibleText } from "../server/fetch/detect.ts";
import type { Door } from "../server/discover/doors.ts";
import type { Discovery, TrailStep } from "../server/discover/discover.ts";
import type { ReadHow } from "../server/fetch/read.ts";
import { skipInterest, skipSuggestion } from "../server/skipped.ts";
import { saveSuggestions } from "../server/suggestions.ts";
import { loadPreferences } from "../server/prefs.ts";
import type { Source } from "../server/refresh.ts";
import type { EmploymentType } from "../server/choices.ts";
import { markerPath, type SetupMarker } from "../server/setup_marker.ts";
import { workspace, type Workspace } from "../server/workspace.ts";
import { csvSafe } from "../server/tracker.ts";
import { TRACKER_HEADER } from "./tracker_write.ts";

export const FIXTURE_COMPANY = { name: "Example Co", careers_url: "https://jobs.example.com/careers" };

export const fixtureJob = (n: number): JobInput => ({
  source: "company:Example Co",
  url: `https://jobs.example.com/careers/${n}`,
  company: "Example Co",
  title: `Data Analyst ${n}`,
  location: "Riyadh, Saudi Arabia",
});

export type FixtureOptions = {
  // Jobs stored as new.
  jobs?: number;
  // Hours since the last finished run; none when absent.
  ranHoursAgo?: number;
  followed?: unknown[];
  // What Suggest companies returns; three made-up companies when absent.
  suggestions?: FixtureSuggestion[];
  // A server that never answers /api (the UI's loading state) or answers it with a failure (its error state).
  api?: "hang" | "fail";
  // Only these API paths (a prefix each, as "/api/inbox") answer with a failure; the rest of the app works.
  failRoutes?: string[];
  // "needed" leaves out the finished-setup marker (profile/setup.json), so the app shows only its "Set up first" panel.
  // Absent, setup is finished, as it is for every user past the first run.
  setup?: "needed";
  // The folder of the built page to serve; the app's own dist when absent.
  dist?: string;
  // Each named company's reads, oldest first, a day apart, the last one `ranHoursAgo` (default 1) hours ago: a number
  // is a read that listed that many jobs, "error" one that failed. Given, it replaces the one Example Co run.
  // A read may also say how it got its list: `{ fetched, how }`.
  // `removed` is a read that saved that many jobs more and then removed them as outside the places.
  history?: Record<string, (number | "error" | { error: string } | { fetched: number; how: ReadHow } | { fetched: number; removed: number })[]>;
  // The files were made by an older version of the app, so this one may have something to check again (recheck.ts).
  // Absent, this version made them, as for a new user.
  updated?: boolean;
  // How discovery found each named company, and the pages it opened on the way (none when absent): a company with no
  // job list and a page that turned the app away reads as blocked.
  found?: Record<string, Method>;
  // The companies the last full check held back (server/rotation.ts), and why; that check began just now.
  held?: Record<string, Hold>;
  // The careers finder's verdict on each named company's careers page when it was not sure of it (careers_follow.ts):
  // a held page keeps `waiting` new jobs of its own out of the Inbox.
  pages?: Record<string, { state: "unsure" | "held"; waiting?: number; doubt?: Doubt }>;
  trails?: Record<string, TrailStep[]>;
  // The doors discovery found on each named company's site (doors.ts); `done` marks a register-interest task done, and
  // `skipped` skips it (skipped.ts).
  doors?: Record<string, (Door & { done?: boolean; skipped?: boolean })[]>;
  // Suggested companies the made-up user skipped, by name (skipped.ts).
  skippedSuggestions?: string[];
  // LinkedIn switched on in the preferences; off when absent.
  linkedin?: boolean;
  // A search for companies to follow that finished this many hours ago and found `suggestions`; never run when absent.
  suggestedHoursAgo?: number;
  // A search for companies that never answers (a search under way) or fails.
  suggester?: "hang" | "fail";
  // Discovery that never answers (a follow under way), finds no careers page for any name, finds none for a name but
  // a company site that links only to LinkedIn, or meets a web search that turns the careers finder away.
  discoverer?: "hang" | "lost" | "onlyLinkedin" | "refused";
  // Inbox jobs, each with what the made-up user has seen of it and its score.
  inbox?: FixtureJob[];
  // What the made-up AI reported for the run that scored the Inbox jobs, in dollars; nothing reported when absent.
  costUsd?: number;
  // The AI the user chose for scoring; none chosen when absent.
  scoring?: ScoringChoice;
  // A scorer that is reading the first two queued jobs, with the rest queued, and never finishes: a scoring run in progress
  // (asked to stop, it keeps stopping). "stops" is the same run that ends once asked to stop, the two it read saved.
  // "signedOut" is a run whose AI program ends at once, saying it is not signed in; a check hears it before its sources.
  // Given a table of scores by job title, a scorer that reads each queued job in the table in turn (`delayMs` each) and
  // scores it as the table says: the walkthrough's check that finds jobs and then scores them.
  scorer?: "hang" | "stops" | "signedOut" | ScriptedScores;
  // Another program at work on the same jobs (server/elsewhere.ts): its check half way, or its scoring.
  elsewhere?: "checking" | "scoring";
  // The AI that decides on job titles never answers: a check held at that step.
  titleJudge?: "hang";
  // Settings saves that never answer, or fail (the Settings screen's saving and save-failed states).
  save?: "hang" | "fail";
  // The check for updates: one that never answers, one that cannot reach the releases page, one that finds a newer version
  // (with or without local changes to tracked files), one that finds this copy is the newest. Absent is a copy that no
  // release is known for.
  update?: "hang" | "fail" | "newer" | "newerClean" | "current";
  // A newer release of the app is out, so the bar says so (update_notice.ts); "told" is one the toast already said, which
  // Settings and the dot on it still show. Absent is a copy with nothing newer.
  notice?: boolean | "told";
  // The language the user scored in: scoring writes the summary, reasons and gaps in it, as a real run does.
  lang?: Lang;
  // Rows of job_search_tracker.csv, dated relative to today so a 30-day-quiet row stays quiet; none when absent.
  tracker?: FixtureApplication[];
  // Jobs the made-up user passed on, and the "Less of this" rules made from them.
  skips?: FixtureSkip[];
  rules?: FixtureRule[];
  // A proposer that never answers (proposing in progress) or answers with something that is not rules.
  proposer?: "hang" | "fail";
  // LinkedIn searches a full check leaves out, as if each ran within the last hour (run.ts RECENT_MS); none when absent.
  leftOut?: number;
  // What a description typed to follow finds: FIXTURE_FITS on FIXTURE_SOURCE, a search the web turns away, or an AI that
  // never answers. Absent, every text is looked up as one company's name.
  describer?: "choices" | "refused" | "hang";
  // What Translate gets: a made-up translation per language (never a model), or an AI that never answers or fails.
  translator?: Partial<Record<Lang, string>> | "hang" | "fail";
  // Scheduled checks paused until this many days from today; not paused when absent.
  pausedForDays?: number;
  // More of profile/preferences.json, as /setup writes it (roles, experience, workModes, linkedin and so on), merged
  // over the made-up user's schedule and scoring choice.
  prefs?: Record<string, unknown>;
  // What the made-up AI said of these titles under the saved preferences, as a check's title step stores it.
  titleVerdicts?: Record<string, "keep" | "drop">;
  // What Task Scheduler says of the scheduled task; installed, running next at FIXTURE_NEXT_RUN, when absent.
  task?: "absent" | "failing";
  // An AI tool that is not on this computer; both are, when absent.
  missing?: "claude" | "opencode";
};

// A job the user skipped, with why (and `note`, the reason typed in their own words). `reviewed` skips were already
// turned into proposals; the rest count toward the nudge.
export type FixtureSkip = { title: string; company: string; location: string; reasons: [SkipReason, ...SkipReason[]]; note?: string; reviewed?: boolean };
// A rule in the language the user reads. Its source line is every fixture skip its match covers, as a real proposal's is.
export type FixtureRule = { phrase: Said; match: RuleMatch; state: RuleState; enabled?: boolean };

// Words scoring writes, in each language a run can ask for.
export type Said = Record<Lang, string>;
// `years` is the fewest years of experience the AI read the posting as asking for.
// `move`: the AI called the job's place a move.
export type FixtureScore = { score: number; reasons: Said[]; gaps: Said[]; summary: Said; years?: YearsAsked; move?: true };
// A score's reasons as the scorer stores them: English, with the Arabic beside them.
const bothLangs = (reasons: readonly Said[], gaps: readonly Said[]) => ({
  reasons: reasons.map((r) => r.en), gaps: gaps.map((g) => g.en), ar: { reasons: reasons.map((r) => r.ar), gaps: gaps.map((g) => g.ar) },
});
// `holds`: the run goes on, with nothing more scored, once every job in the table is.
export type ScriptedScores = { delayMs: number; scores: Record<string, FixtureScore>; holds?: true };

// One Inbox job. `foundDaysAgo` 0 is a job the latest check found; `postedDaysAgo` null is a posting with no date.
// `salary` is the pay as a source reads it: the posting's own words and, when it states them, the numbers.
export type FixtureJob = {
  title: string;
  company: string;
  location?: string;
  remote?: boolean;
  salary?: { text: string; min: number; max?: number; currency: string; period: "month" | "year" };
  postedDaysAgo: number | null;
  foundDaysAgo: number;
  seen?: boolean;
  // Saved to the Tracker this many days ago, so it has left the Inbox; still in the Inbox when absent.
  savedDaysAgo?: number;
  employmentType?: EmploymentType;
  score?: FixtureScore;
  description?: string;
  // The closing date its source states, this many days ahead (negative for one that has passed).
  closesInDays?: number;
  // Found on LinkedIn, not on the company's own careers page.
  linkedin?: boolean;
  // Found in a Telegram channel, with the post's picture saved (a made-up flyer), or a post that is only a picture, or
  // a post whose apply link is on LinkedIn while LinkedIn is off.
  telegram?: "picture" | "pictureOnly" | "linkedinOff";
};

// A made-up flyer, drawn here so no real picture is shipped: a pale card with a band and a few bars of "text".
export function fixtureFlyer(width = 800, height = 500): Uint8Array {
  const rows: number[] = [];
  for (let y = 0; y < height; y++) {
    rows.push(0);
    for (let x = 0; x < width; x++) {
      const band = y < height * 0.22;
      const bar = !band && x > width * 0.08 && [0.34, 0.44, 0.54, 0.7, 0.78].some((at, i) => y > height * at && y < height * at + 14 && x < width * (0.9 - i * 0.12));
      const [r, g, b] = band ? [38, 70, 83] : bar ? [120, 128, 132] : [244, 241, 234];
      rows.push(r, g, b);
    }
  }
  const crc = (bytes: Uint8Array) => {
    let c = ~0;
    for (const byte of bytes) {
      c ^= byte;
      for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
    return ~c >>> 0;
  };
  const chunk = (type: string, data: Uint8Array) => {
    const out = Buffer.alloc(12 + data.length);
    out.writeUInt32BE(data.length, 0);
    out.write(type, 4, "ascii");
    out.set(data, 8);
    out.writeUInt32BE(crc(out.subarray(4, 8 + data.length)), 8 + data.length);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", head), chunk("IDAT", deflateSync(Buffer.from(rows))), chunk("IEND", Buffer.alloc(0))]);
}

const DAY_MS = 86_400_000;

// Stores the jobs and returns their ids, in order.
function addInbox(store: Store, jobs: readonly FixtureJob[], lang: Lang, costUsd: number | undefined, pictures: string): string[] {
  const ago = (days: number, hours = 0) => new Date(Date.now() - days * DAY_MS - hours * 3_600_000).toISOString();
  const scored: NewScore[] = [];
  const ids = jobs.map((j, n) => {
    const post = `https://t.me/SampleGradJobs/${2000 + n}`;
    const { id } = upsertJob(store, {
      source: j.telegram ? "telegram-search" : j.linkedin ? "linkedin-search" : sourceName(j.company),
      url: j.telegram === "pictureOnly" ? post : j.linkedin || j.telegram === "linkedinOff" ? `https://www.linkedin.com/jobs/view/${3_800_000_000 + n + 1}` : `https://jobs.example.com/postings/${n + 1}`,
      ...(j.telegram && { picture: { url: `https://cdn1.telesco.pe/file/sample${n}.png`, width: 800, height: 500 } }),
      ...(j.telegram === "pictureOnly" && { missing: { state: "empty" as const, error: PICTURE_ONLY } }),
      ...(j.telegram === "linkedinOff" && { missing: { state: "blocked" as const, error: LINKEDIN_OFF } }),
      company: j.company,
      title: j.title,
      location: j.location ?? null,
      remote: j.remote ?? null,
      // A source gives a posting date as a day (YYYY-MM-DD), never a time.
      postedAt: j.postedDaysAgo === null ? null : ago(j.postedDaysAgo).slice(0, 10),
      salaryText: j.salary?.text ?? null,
      salaryMin: j.salary?.min ?? null,
      salaryMax: j.salary?.max ?? null,
      salaryCurrency: j.salary?.currency ?? null,
      salaryPeriod: j.salary?.period ?? null,
      employmentType: j.employmentType ?? null,
      description: j.description ?? null,
      closesOn: j.closesInDays === undefined ? null : new Date(Date.now() + j.closesInDays * DAY_MS).toISOString().slice(0, 10),
    });
    if (j.telegram) {
      mkdirSync(pictures, { recursive: true });
      const file = pictureName(id, "png");
      writeFileSync(join(pictures, file), fixtureFlyer());
      store.db.query("UPDATE job_pictures SET file = ?, type = 'image/png' WHERE job_id = ?").run(file, id);
    }
    // Found in the latest check: after its source's last run started. Earlier: days before it.
    store.db.query("UPDATE jobs SET first_seen = ?, last_seen = ? WHERE id = ?").run(ago(j.foundDaysAgo, j.foundDaysAgo ? 0 : 1), ago(0, 1), id);
    if (j.seen) markSeen(store, id);
    if (j.savedDaysAgo !== undefined) {
      putStatus(store, id, "saved");
      store.db.query("UPDATE job_status SET updated_at = ? WHERE job_id = ?").run(ago(j.savedDaysAgo), id);
    }
    if (j.score) {
      const { score, reasons, gaps, summary, years, move } = j.score;
      scored.push({ jobId: id, aiScore: score, ...bothLangs(reasons, gaps), summary: summary[lang], lang, guard: "clean", years,
        ...(move && { verdicts: { location: "FAIL" as const, language: "PASS" as const, languageNote: null, deadline: null } }) });
    }
    return id;
  });
  if (scored.length) {
    const run = startScoreRun(store, { runtime: "claude", model: "fixture", effort: null, lang, jobs: scored.length });
    saveScores(store, run, scored);
    const usage = costUsd === undefined ? null : { model: "fixture", costUsd, tokensIn: null, tokensOut: null };
    finishScoreRun(store, run, { outcome: "ok", scored: scored.length, durationMs: 1, usage });
  }
  return ids;
}

function addRules(store: Store, skips: readonly FixtureSkip[], rules: readonly FixtureRule[], lang: Lang) {
  const skipped = skips.map((j, n) => {
    const { id } = upsertJob(store, { source: sourceName(j.company), url: `https://jobs.example.com/passed/${n + 1}`, company: j.company, title: j.title, location: j.location });
    skip(store, id, j.reasons, j.note);
    return { ...j, id };
  });
  for (const r of rules) {
    const sources = skipped.filter((j) => matches(r.match, j));
    const reasons = [...new Set(sources.flatMap((j) => j.reasons))].sort();
    const [rule] = addProposals(store, [{ phrase: r.phrase[lang], match: r.match, reasons, jobIds: sources.map((j) => j.id) }], []);
    const state = r.state === "proposed" ? {} : { state: r.state };
    updateRule(store, rule!.id, { ...state, enabled: r.enabled ?? true });
  }
  addProposals(store, [], skipped.filter((j) => j.reviewed).map((j) => j.id));
  // The made-up user has seen the suggestions they were given; what the app learns while a shot runs is new.
  markRulesSeen(store);
}

// One tracker row. `daysAgo` is its date column; `noteDaysAgo` adds a dated note that many days back; `deadlineIn` sets
// its deadline that many days ahead (negative for a passed one); `interviewIn` notes an interview that many days ahead.
export type FixtureApplication = { company: string; role: string; status: string; daysAgo: number; noteDaysAgo?: number; deadlineIn?: number; interviewIn?: number };

const isoDaysFrom = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);

export function trackerCsv(rows: FixtureApplication[]): string {
  const lines = rows.map((r) => {
    const values: Record<string, string> = {
      date: isoDaysFrom(-r.daysAgo),
      company: r.company,
      role: r.role,
      status: r.status,
      notes: [
        r.noteDaysAgo === undefined ? null : `${isoDaysFrom(-r.noteDaysAgo)} recruiter replied`,
        r.interviewIn === undefined ? null : `${isoDaysFrom(-1)} interview on ${isoDaysFrom(r.interviewIn)}`,
      ].filter(Boolean).join("; "),
      deadline: r.deadlineIn === undefined ? "" : isoDaysFrom(r.deadlineIn),
    };
    return TRACKER_HEADER.map((h) => csvSafe(values[h] ?? "")).join(",");
  });
  return [TRACKER_HEADER.join(","), ...lines].join("\n") + "\n";
}

const HOUR_MS = 3_600_000;

function backdate(store: Store, id: number, hoursAgo: number) {
  const at = new Date(Date.now() - hoursAgo * HOUR_MS).toISOString();
  store.db.query("UPDATE source_runs SET started_at = ?, finished_at = ? WHERE id = ?").run(at, at, id);
}

// Runs of a program that is still going: the one that started this server stands in for it.
function workingElsewhere(store: Store, at: "checking" | "scoring") {
  if (at === "checking") {
    startRun(store, "linkedin-search");
    for (const [n, company] of ["Example Co", "Sample Health", "Sample Retail Group"].entries()) {
      const id = startRun(store, sourceName(company));
      if (n < 2) finishRun(store, id, { outcome: "ok", fetched: 0, new: 0, merged: 0, hidden: 0 });
    }
  } else startScoreRun(store, { runtime: "claude", model: "fixture", effort: null, lang: "en", jobs: 5 });
  for (const table of ["source_runs", "score_runs"]) store.db.query(`UPDATE ${table} SET pid = ? WHERE finished_at IS NULL OR started_at > ?`).run(process.ppid, new Date(Date.now() - 60_000).toISOString());
}

export function fixtureWorkspace({
  jobs = 0, ranHoursAgo, followed = [FIXTURE_COMPANY], history, found = {}, held = {}, pages = {}, trails = {}, doors = {}, skippedSuggestions = [], linkedin, suggestions = FIXTURE_SUGGESTIONS, suggestedHoursAgo, inbox = [], costUsd, scoring,
  lang = "en", tracker, skips = [], rules = [], pausedForDays, setup, updated, prefs: more = {}, titleVerdicts = {}, elsewhere,
}: FixtureOptions = {}): { ws: Workspace; cleanup(): void } {
  const repo = mkdtempSync(join(tmpdir(), "ksa-fixture-"));
  const ws = workspace(repo);
  mkdirSync(join(repo, "profile"), { recursive: true });
  if (tracker) writeFileSync(join(repo, "job_search_tracker.csv"), trackerCsv(tracker));
  if (setup !== "needed") {
    const marker: SetupMarker = { version: 1, answered: [], language: lang, completedAt: new Date().toISOString() };
    writeFileSync(markerPath(ws), JSON.stringify(marker, null, 2) + "\n");
  }
  writeFileSync(ws.companies, JSON.stringify(followed, null, 2) + "\n");
  const pausedUntil = pausedForDays === undefined ? {} : { pausedUntil: isoDaysFrom(pausedForDays) };
  const prefs = {
    schedule: { cadence: "weekdays", time: "18:00", notify: true, ...pausedUntil },
    ...(scoring ? { scoring } : {}),
    ...(linkedin ? { linkedin: { enabled: true } } : {}),
    ...more,
  };
  writeFileSync(ws.prefs, JSON.stringify(prefs, null, 2) + "\n");
  if (suggestedHoursAgo !== undefined) {
    const at = new Date(Date.now() - suggestedHoursAgo * HOUR_MS).toISOString();
    saveSuggestions(ws.suggestions, { foundAt: at, suggestions: suggestions.map((s) => ({ ...s, checkedAt: at })) });
  }
  for (const name of skippedSuggestions) skipSuggestion(ws.skipped, { name, careersUrl: suggestions.find((s) => s.name === name)?.careersUrl ?? null }, true);
  for (const d of Object.values(doors).flat()) if (d.skipped) skipInterest(ws.skipped, d.url, true);
  const store = open(ws.db, repo);
  // One transaction for the whole fill: the file is written once, not once per row.
  store.db.transaction(() => {
    for (let n = 1; n <= jobs; n++) upsertJob(store, fixtureJob(n));
    if (history) {
      for (const [company, reads] of Object.entries(history)) {
        reads.forEach((read, i) => {
          const id = startRun(store, sourceName(company));
          if (read === "error" || (typeof read === "object" && "error" in read)) finishRun(store, id, { outcome: "error", error: read === "error" ? "timed out after 120s" : read.error });
          else {
            const { fetched, how, removed = 0 } = typeof read === "object" ? (read as { fetched: number; how?: ReadHow; removed?: number }) : { fetched: read, how: undefined };
            finishRun(store, id, { outcome: "ok", fetched, new: removed, merged: fetched - removed, hidden: 0, ...(how && { how }) });
          }
          backdate(store, id, (ranHoursAgo ?? 1) + (reads.length - 1 - i) * 24);
        });
      }
    } else if (ranHoursAgo !== undefined) {
      const id = startRun(store, "company:Example Co");
      finishRun(store, id, { outcome: "ok", fetched: jobs, new: jobs, merged: 0, hidden: 0 });
      backdate(store, id, ranHoursAgo);
    }
    for (const [company, method] of Object.entries(found)) {
      const url = (followed as { name?: string; careers_url: string }[]).find((c) => c.name === company)!.careers_url;
      setCompanySource(store, company, { startUrl: url, method, trail: trails[company] ?? [], doors: doors[company] ?? [] });
      for (const d of doors[company] ?? []) if (d.done) markDoorDone(store, company, d.url, true);
    }
    for (const [company, { state, waiting = 0, doubt }] of Object.entries(pages)) {
      const url = (followed as { name?: string; careers_url: string }[]).find((c) => c.name === company)!.careers_url;
      setCareersPage(store, company, {
        url, state, origin: "ai", by: "ai", tie: state === "unsure" ? "same site" : null, confirm: null, why: [], doubt: doubt ?? (state === "held" ? { kind: "untied", site: null } : null),
      });
      for (let n = 1; n <= waiting; n++) upsertJob(store, { source: sourceName(company), url: `${url.replace(/\/$/, "")}/job/${1000 + n}`, title: `Analyst ${n}`, company });
    }
    addInbox(store, inbox, lang, costUsd, ws.pictures);
    const saved = loadPreferences(ws.prefs);
    if (saved.ok) saveTitleVerdicts(store, settingsHash(saved.prefs), Object.entries(titleVerdicts));
    addRules(store, skips, rules, lang);
    // The last look, which found the jobs of `foundDaysAgo` 0 (addInbox).
    if (ranHoursAgo !== undefined) {
      recordLook(store, new Date(Date.now() - Math.max(ranHoursAgo, 1.1) * HOUR_MS).toISOString());
      store.db.query("UPDATE last_look SET ended_at = ?").run(new Date(Date.now() - 0.9 * HOUR_MS).toISOString());
    }
    if (elsewhere) workingElsewhere(store, elsewhere);
  })();
  if (updated) {
    // As the file of a version before the notice: the next open is the update.
    store.db.query("UPDATE job_scores SET scored_at = ?").run(new Date(Date.now() - DAY_MS).toISOString());
    store.db.exec("DROP TABLE rechecks");
  }
  setHeldBack(store, Object.entries(held).map(([company, why]) => ({ source: sourceName(company), why })), new Date().toISOString());
  store.db.close();
  return { ws, cleanup: () => rmSync(repo, { recursive: true, force: true }) };
}

const slug = (name: string) => name.toLowerCase().replace(/\s+/g, "-");

// Discovery that finds a Greenhouse board for any name and a job list at any link.
// The made-up page a search for "fintech companies" finds, and what a made-up AI names from it: one company already
// followed, which the script leaves out, and three that are not.
export const FIXTURE_SOURCE: FitSource = { url: "https://fintech-association.example/members", title: "Members | Example Fintech Association" };
export const FIXTURE_FITS: readonly Omit<Fit, "source">[] = [
  { name: "Riyadh Digital Payments", why: "Runs card and wallet payments for shops across the Kingdom." },
  { name: "Sample Pay", why: "A buy now, pay later app licensed by the Saudi Central Bank." },
  { name: "Example Lending", why: "Lends to small businesses online from its office in Riyadh." },
  { name: "Gulf Example Wallet", why: "A digital wallet for paying bills and sending money at home." },
];

// A description looked up with no site and no model: the search finds FIXTURE_SOURCE, or is turned away, and the AI
// names FIXTURE_FITS from it. `ask` stands in for the AI program, for a fixture whose AI never answers.
export function fixtureDescribe(search: "results" | "refused" = "results", ask?: BatchRunner): DescribeDeps {
  const page = `<h1>Our members</h1><ul>${FIXTURE_FITS.map((f) => `<li>${f.name}. ${f.why}</li>`).join("")}</ul>`;
  const answer = (call: BatchCall) =>
    call.schema === READING_SCHEMA
      ? { kind: "many", searches: ["fintech companies in Saudi Arabia"] }
      : { companies: FIXTURE_FITS.map((f) => ({ name: f.name, page: 1, fits: true, reason: f.why })) };
  return {
    web: () => ({
      search: async () => (search === "refused" ? { kind: "refused", why: "http 202 bot challenge" } : { kind: "results", urls: [FIXTURE_SOURCE] }),
      read: async (url) => ({ kind: "read", url, final: url, title: FIXTURE_SOURCE.title, text: visibleText(page), fetches: 1 }),
    }),
    runner: () => ask ?? (async (call) => ({ answer: answer(call), usage: { model: null, costUsd: null, tokensIn: null, tokensOut: null } })),
    installed: () => true,
  };
}

export const fakeDiscover: ApiDeps["discover"] = async (start): Promise<Discovery> =>
  "url" in start
    ? { method: { kind: "list", url: start.url, vendor: null }, trail: [{ url: start.url, depth: 0, result: "ok", jobLinks: 3 }] }
    : {
        method: { kind: "reader", vendor: "greenhouse", board: slug(start.name), url: `https://job-boards.greenhouse.io/${slug(start.name)}` },
        trail: [{ url: `${start.name} careers`, depth: 0, result: "search", note: "1 results" }],
      };

// Scores the queued jobs the table knows, one after another, as a real run does, each as the table says, up to the run's
// limit (a check's per-check limit) when it has one.
function scriptedScorer({ delayMs, scores, holds }: ScriptedScores, hangs: Set<() => void>): ApiDeps["score"] {
  return async (store, _choice, { lang, onJob, limit }) => {
    const queue = scoringQueue(store).filter((j) => scores[j.title]).slice(0, limit);
    const run = startScoreRun(store, { runtime: "claude", model: "fixture", effort: null, lang, jobs: queue.length });
    for (const job of queue) onJob?.(job.id, "queued");
    for (const job of queue) {
      onJob?.(job.id, "scoring");
      await Bun.sleep(delayMs);
      const { score, reasons, gaps, summary } = scores[job.title]!;
      saveScores(store, run, [{ jobId: job.id, aiScore: score, ...bothLangs(reasons, gaps), summary: summary[lang], lang, guard: "clean" }]);
      onJob?.(job.id, "scored");
    }
    if (holds) await new Promise<void>((resolve) => hangs.add(resolve));
    finishScoreRun(store, run, { outcome: "ok", scored: queue.length, durationMs: 1, usage: null });
    return { runtime: "claude", report: { outcome: "done", ...tallyOf({ scored: queue.length }) } };
  };
}

// The built UI and the API over a fixture workspace, on a free port.
export function serveFixture(options: FixtureOptions = {}, sources?: (ws: Workspace) => Source[]) {
  const fixture = fixtureWorkspace(options);
  const deps = fakeDeps(sources, options.suggestions);
  const hangs = new Set<() => void>();
  if (options.scorer === "hang" || options.scorer === "stops") {
    const stops = options.scorer === "stops";
    deps.score = (store, _choice, { onJob, stopped }) =>
      new Promise((resolve) => {
        const queue = scoringQueue(store);
        queue.forEach((job, i) => onJob?.(job.id, i < 2 ? "scoring" : "queued"));
        const end = () => resolve({ runtime: null, report: { outcome: "stopped", problem: "failed", error: "stopped", ...tallyOf() } });
        hangs.add(end);
        if (!stops) return;
        const timer = setInterval(() => {
          if (!stopped?.()) return;
          clearInterval(timer);
          hangs.delete(end);
          // The batch in flight is saved as scored in the run; the fixture's DB keeps them unscored.
          queue.slice(0, 2).forEach((job) => onJob?.(job.id, "scored"));
          resolve({ runtime: null, report: { outcome: "cancelled", ...tallyOf({ scored: 2, batches: 1, remaining: queue.length - 2 }) } });
        }, 50);
        hangs.add(() => clearInterval(timer));
      });
  } else if (options.scorer === "signedOut") {
    deps.signIn = async () => "out";
    deps.score = async (store, _choice, { onJob }) => {
      const queue = scoringQueue(store);
      for (const job of queue) onJob?.(job.id, "queued");
      return {
        runtime: "claude",
        report: { outcome: "stopped", problem: "failed", error: "claude exited with code 1\nInvalid API key \u00b7 Please run /login", ...tallyOf({ remaining: queue.length }) },
      };
    };
  } else if (options.scorer) deps.score = scriptedScorer(options.scorer, hangs);
  if (options.titleJudge) deps.judgeTitles = () => new Promise((_, reject) => hangs.add(() => reject(new Error("stopped"))));
  if (options.proposer === "hang") deps.propose = () => new Promise((resolve) => hangs.add(() => resolve([])));
  // Ended by a failure, so a search stopped with its server writes nothing into the folder being removed.
  if (options.suggester === "hang") deps.suggest = () => new Promise((_, reject) => hangs.add(() => reject(new Error("stopped"))));
  else if (options.suggester === "fail") deps.suggest = async () => Promise.reject(new Error("getaddrinfo ENOTFOUND www.example.com"));
  if (options.discoverer === "hang") deps.discover = () => new Promise((resolve) => hangs.add(() => resolve({ method: { kind: "none" }, trail: [] })));
  else if (options.discoverer === "lost") deps.discover = async (start, browser) => ("url" in start ? fakeDiscover(start, browser) : { method: { kind: "none" }, trail: [] });
  else if (options.discoverer === "refused") {
    deps.discover = async (start, browser) => ("url" in start ? fakeDiscover(start, browser) : { method: { kind: "none" }, trail: [] });
    deps.careers = { web: refusedWeb, runner: () => async () => Promise.reject(new Error("no model in fixtures")), installed: () => false };
  } else if (options.discoverer === "onlyLinkedin") {
    deps.discover = async (start, browser) =>
      "url" in start ? fakeDiscover(start, browser) : { method: { kind: "none" }, trail: [], linkedin: "https://www.linkedin.com/company/gulf-example-foods" };
  }
  const translator = options.translator;
  if (translator === "hang") deps.translate = () => new Promise((_, reject) => hangs.add(() => reject(new Error("stopped"))));
  else if (translator === "fail") deps.translate = async () => Promise.reject(new Error("the AI stopped before it answered: fixture"));
  else if (translator) {
    deps.translate = async ({ to }) => {
      const text = translator[to];
      if (!text) throw new Error(`no ${to} translation in this fixture`);
      return text;
    };
  }
  if (options.describer === "choices" || options.describer === "refused") deps.describe = fixtureDescribe(options.describer === "choices" ? "results" : "refused");
  else if (options.describer === "hang") deps.describe = fixtureDescribe("results", () => new Promise((_, reject) => hangs.add(() => reject(new Error("stopped")))));
  if (options.proposer === "fail") deps.propose = async () => Promise.reject(new Error("the answer is not JSON: fixture"));
  if (options.task === "absent") deps.taskState = async () => ({ installed: false, nextRun: null, otherCopies: [] });
  if (options.task === "failing") deps.reschedule = async () => Promise.reject(new Error("Register-ScheduledTask: Access is denied."));
  if (options.missing) deps.installed = () => ({ claude: options.missing !== "claude", opencode: options.missing !== "opencode" });
  const leftOut = options.leftOut;
  if (leftOut) {
    const plan = deps.plan;
    deps.plan = (ws, only, since) => ({ ...plan(ws, only), leftOut: only || since !== undefined ? 0 : leftOut });
  }
  const api = createApi(fixture.ws, deps);
  const app = createApp({ api: api.routes, distDir: options.dist });
  const hung = new Set<() => void>();
  // The day's look already found nothing, so the app opens quiet and only "Check for updates" finds what `update` says.
  if (options.update) writeFileSync(fixture.ws.updateNotice, JSON.stringify({ checkedAt: new Date().toISOString(), latest: null, told: null }));
  if (options.update === "hang") deps.updates = { ...NEWER_OUT, latest: () => new Promise((resolve) => hangs.add(() => resolve(null))) };
  else if (options.update === "fail") deps.updates = { ...NEWER_OUT, latest: async () => null };
  else if (options.update === "newer" || options.update === "newerClean") deps.updates = { ...NEWER_OUT, localChanges: async () => options.update === "newer" };
  else if (options.update === "current") deps.updates = { ...NEWER_OUT, current: async () => NEWER_RELEASE.tag };
  if (options.notice) deps.updates = NEWER_OUT;
  if (options.notice === "told") writeFileSync(fixture.ws.updateNotice, JSON.stringify({ checkedAt: new Date().toISOString(), latest: NEWER_RELEASE, told: NEWER_RELEASE.tag }));
  const fetch = (req: Request) => {
    const url = new URL(req.url);
    if (options.save && req.method === "PUT" && url.pathname === "/api/settings") {
      if (options.save === "fail") return new Response(JSON.stringify({ error: "disk full", code: "bad_request" }), { status: 500, headers: { "Content-Type": "application/json" } });
      return new Promise<Response>((resolve) => hung.add(() => resolve(new Response(null, { status: 503 }))));
    }
    if (options.failRoutes?.some((route) => url.pathname === route || url.pathname.startsWith(`${route}/`))) {
      return new Response(JSON.stringify({ error: "unavailable", code: "bad_files" }), { status: 503, headers: { "Content-Type": "application/json" } });
    }
    if (!options.api || !url.pathname.startsWith("/api/")) return app.fetch(req);
    if (options.api === "fail") return new Response("unavailable", { status: 503 });
    return new Promise<Response>((resolve) => hung.add(() => resolve(new Response(null, { status: 503 }))));
  };
  const server = Bun.serve({ port: 0, idleTimeout: 0, fetch });
  return {
    ws: fixture.ws,
    base: server.url.origin,
    stop() {
      for (const end of [...hung, ...hangs]) end();
      server.stop(true);
      api.close();
      fixture.cleanup();
    },
  };
}

export type FixtureSuggestion = Omit<CompanySuggestion, "checkedAt">;
export const FIXTURE_SUGGESTIONS: FixtureSuggestion[] = [
  { name: "Sample Bank", careersUrl: "https://careers.example.org", open: 4, matches: 2, sector: "banking", city: "riyadh" },
  { name: "مثال القابضة", careersUrl: "https://jobs.example.net", open: 12, matches: 5, sector: "telecom", city: "jeddah" },
  { name: "Example Logistics", careersUrl: null, open: 3, matches: 1 },
  { name: "Sample Pay", careersUrl: "https://careers.example.com", open: 6, matches: 3, sector: "fintech", city: "riyadh" },
];

// The made-up schedule's next run, as Task Scheduler would give it for the made-up preferences (weekdays, Sunday to
// Thursday, at 18:00): the next such day and time after now, fixed once per process. Settings shows it above the
// schedule's own time, so the two must agree (release review: "today 11:21 pm" over a 6:00 PM schedule).
export const FIXTURE_NEXT_RUN = (() => {
  const at = new Date();
  at.setHours(18, 0, 0, 0);
  while (at.getTime() <= Date.now() || at.getDay() === 5 || at.getDay() === 6) at.setDate(at.getDate() + 1);
  return at.toISOString();
})();

const MODEL_FIXTURES = join(import.meta.dir, "..", "test", "fixtures", "models");
export const FIXTURE_MODELS = {
  claude: parseClaudeHelp(readFileSync(join(MODEL_FIXTURES, "claude-help.txt"), "utf8")),
  opencode: parseOpencodeModels(readFileSync(join(MODEL_FIXTURES, "opencode-models-verbose.txt"), "utf8")),
};
// A newer release than this copy has, seven changes ahead of it, with no local changes.
const NEWER_RELEASE = { tag: "saudi-v1.2.0", title: "AI Job Search, Saudi edition 1.2" };
const NEWER_OUT: ApiDeps["updates"] = {
  latest: async () => NEWER_RELEASE,
  current: async () => "saudi-v1.1.2",
  distance: async () => ({ behind: 7, changes: ["Say why a job was set aside", "Hold student-only postings below Good"] }),
  localChanges: async () => false,
};

// The careers finder's web when the search engine turns it away: every search refused, and no page opened.
const refusedWeb = (): Web => ({
  search: async () => ({ kind: "refused", why: "http 403" }),
  page: async (url) => ({ url, final: url, host: new URL(url).host, status: "not opened in fixtures" }),
  reader: async () => null,
  vendorTotal: async () => null,
  render: async (url) => ({ url, final: url, status: "not opened in fixtures", links: [], buttons: [], network: [] }),
  json: async () => null,
});

export function fixtureChannelCheck(channel: string): ChannelCheck {
  const none = { title: null, posts: 0, recent: 0, jobs: 0, applyLink: 0, withCompany: 0, withRole: 0, kindOnly: 0, pictureOnly: 0, dropped: {}, samples: [] };
  if (/group/i.test(channel)) return { channel, status: "not_public", error: `${channel} has no public preview page (it may be a group or private)`, ...none };
  const quiet = /quiet/i.test(channel);
  return {
    ...none, channel, status: "ok", error: null, title: "Sample Graduate Jobs", posts: 60, recent: 22, jobs: quiet ? 4 : 52, applyLink: quiet ? 1 : 49,
    withCompany: quiet ? 0 : 50, withRole: quiet ? 0 : 38, kindOnly: quiet ? 4 : 14, pictureOnly: 0, dropped: quiet ? { empty: 50, ping: 6 } : { ping: 4, repeat: 4 },
    samples: [{ title: "Data Analyst - Graduate Program", company: quiet ? null : "Example Energy Co", host: "jobs.example.com" }],
  };
}

export function fakeDeps(sources: (ws: Workspace) => Source[] = () => [], suggestions = FIXTURE_SUGGESTIONS): ApiDeps {
  return {
    plan(ws, only) {
      const prefs = loadPreferences(ws.prefs);
      if (!prefs.ok) throw new Error(prefs.errors.join("\n"));
      return { store: open(ws.db, ws.repo), prefs: prefs.prefs, sources: sources(ws).filter((s) => !only || [only].flat().includes(s.name)), leftOut: 0, held: [] };
    },
    discover: fakeDiscover,
    // Never a site or a model: a follow runs the fake discovery alone.
    careers: null,
    suggest: async () => suggestions.map((s) => ({ ...s, checkedAt: new Date().toISOString() })),
    // An installed task that runs in five hours, on one clock for every server, so each language names the same minute.
    taskState: async () => ({ installed: true, nextRun: FIXTURE_NEXT_RUN, otherCopies: [] }),
    // Never a paid runtime: every waiting job is reported unscored.
    score: async () => ({ runtime: null, report: { outcome: "stopped", problem: "failed", error: "no scoring in fixtures", ...tallyOf() } }),
    // Never a model: no skip pattern is found.
    propose: async () => [],
    // Never a model: no translation is made.
    translate: async () => {
      throw new Error("no translation in fixtures");
    },
    // Never a site or a model: every text is looked up as one company's name.
    describe: null,
    // Never a model: every door the rules left open stays out.
    judgeDoors: async () => ({}),
    // Never a model: no title gets a verdict, so the word lists answer.
    judgeTitles: async ({ titles }) => ({ verdicts: titles.map(() => null), usage: null }),
    // Never Task Scheduler.
    reschedule: async () => {},
    // Never a CLI: the lists the fixture CLIs print, Claude Code's aliases and OpenCode's models with its free ones.
    models: async (runtime) => (runtime === "claude" ? FIXTURE_MODELS.claude : FIXTURE_MODELS.opencode),
    installed: () => ({ claude: true, opencode: true }),
    signIn: async () => "unknown",
    // Never GitHub or a git folder: no release is out.
    updates: { latest: async () => null, current: async () => null, distance: async () => null, localChanges: async () => false },
    // Never a site: every posting text fetch fails, and the job keeps waiting for the next try.
    texts: () => async () => ({ kind: "failed", error: "no posting texts in fixtures" }),
    // Never Telegram: a name with "Group" in it has no public page, one with "Quiet" gives few jobs, any other reads well.
    channelCheck: () => async (channel) => fixtureChannelCheck(channel),
    // Never a site: every picture fetch fails.
    picture: async () => {
      throw new Error("no pictures in fixtures");
    },
  };
}
