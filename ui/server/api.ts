// The UI's server API, mounted at /api. State is read and written through the
// existing modules only (db, companies, prefs, refresh, discovery), and every
// change to the user's files reaches open pages over one server-sent event stream.
import { mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { Hono, type Context } from "hono";
import { streamSSE } from "hono/streaming";
import { followCompany, isFollowed, loadCompanies, setCareersUrl, unfollowCompany, type ListChange } from "./companies.ts";
import {
  answerDuplicate, duplicatePairs, findPair, getJob, IllegalTransition, inboxDetailOf, inboxGroups, inboxJobs, inboxMark, lastCheck, listRules, markSeen,
  open, PairRefused, scoreAttempts, scoringQueue, setCompanySource, setInboxMark, setStatus, skip, SKIP_REASONS, syncVerdicts, textQueue, undoMerge,
  unreviewedSkips, updateRule, waitingForText, type DuplicatePair, type DuplicateResult, type InboxDetail, type InboxEntry, type InboxGroups,
  type InboxJob, type RuleChange, type SkipReason, type Store,
} from "./db/index.ts";
import type { Method } from "./discover/ats.ts";
import { sourceName } from "./discover/company.ts";
import { nextStep, type DiscoverStart, type Discovery } from "./discover/discover.ts";
import { activityOf, type Activity } from "./activity.ts";
import { companyHealth, type CompanyHealth, type ReadFrom } from "./health.ts";
import { heldBack } from "./held.ts";
import { liveProposer, NUDGE_AFTER, parseMatch, parsePhrase, STRENGTHS, type Proposer, type Rule, type Strength } from "./less.ts";
import { runPowerShell } from "./powershell.ts";
import { loadPreferences, type BrowserSettings, type Preferences } from "./prefs.ts";
import { DAY_OVERRIDES, refreshSource, type DaysOverride, type RunReport } from "./refresh.ts";
import {
  describeScoring, discoverCompany, findSuggestions, ladderFor, planRefresh, proposeRules, RunError, score, scoringProblem, type Planned,
  type ProposeOutcome,
} from "./run.ts";
import { enrichTexts, liveFetcher, type Fetcher } from "./enrich.ts";
import { isInstalled, RUNTIMES, type Runtime } from "./scoring/runtimes.ts";
import { install, nextRun, status as taskStatus, taskSpec } from "./schedule.ts";
import { alreadyCurrent, applyChange, BadChange, gitPull, parseChange, settingsView, type SettingsView, type UpdateRun } from "./settings.ts";
import { listModelsLive, type ModelOption } from "../scripts/models.ts";
import { autoScoring, LANGS, type FailReason, type JobState, type Lang, type ScoringProblem } from "./scoring/score.ts";
import type { Suggestion } from "./suggest.ts";
import { BadTracker, readApplications, TRACKER_STATUSES, type Application, type TrackerStatus } from "./tracker.ts";
import { liveTranslator, translatePosting, type TranslateOutcome, type Translator } from "./translate.ts";
import { moveTracked, MoveRefused } from "../scripts/tracker_write.ts";
import { watchWorkspace, type Changed } from "./watch.ts";
import type { Workspace } from "./workspace.ts";

export type SourceProgress = { source: string; state: "waiting" | "running" } | { source: string; state: "done"; report: RunReport };

// One refresh, as a snapshot: every event carries the whole run, so a page
// that connects mid-run needs nothing earlier. `ok` is false only when every
// source failed, or the refresh could not start.
export type RefreshRun = {
  id: number;
  startedAt: string;
  sources: SourceProgress[];
  finished: { at: string; ok: boolean; error: string | null } | null;
};

// One AI scoring run, as a snapshot like RefreshRun. `jobs` is how many it set out to score (it grows when the user
// asks for one more job mid-run), `read` how many of them are done either way, `scored` and `failed` the split, and
// `states` where each job it touched is now. `remaining` is the queue left after it: "Score N more". A run stopped by
// a limit, a timeout, a missing CLI or an unreadable answer ends as `error` with that `problem`; what it saved stays.
export type ScoringRun = {
  id: number;
  startedAt: string;
  jobs: number;
  read: number;
  scored: number;
  failed: number;
  states: Record<string, JobState>;
  remaining: number;
  finished:
    | { at: string; outcome: "ok"; scored: number }
    | { at: string; outcome: "error"; problem: ScoringProblem; error: string }
    | { at: string; outcome: "not_chosen" | "nothing" }
    | null;
};

// Where scoring stands for every Inbox job without a score: queued in order, waiting for posting text, or failed for
// good with its reason. `auto` is the user's choice for scoring after each check.
export type ScoringQueue = {
  queued: string[];
  waitingText: string[];
  failed: { id: string; reason: FailReason; detail: string | null }[];
  auto: { on: boolean; perCheck: number };
  run: ScoringRun | null;
};

export type LiveEvent =
  | { type: "changed"; what: Changed[] }
  | { type: "refresh"; run: RefreshRun }
  | { type: "scoring"; run: ScoringRun }
  | { type: "update"; run: UpdateRun };

export type { ModelOption, SettingsView, UpdateRun };
// The models a runtime offers for scoring, listed live from its CLI; `installed` is false when this computer lacks it.
export type ModelList = { installed: boolean; models: ModelOption[] };

export type Status = {
  followedCompanies: number;
  linkedin: boolean;
  // New jobs that passed the hard filters, less any a "Same job?" question holds out of the list.
  newJobs: number;
  // Of those, the ones the latest check found (or, once the user marked the Inbox seen, found since): the Inbox's "New"
  // group, which the bar's Inbox count says.
  freshJobs: number;
  // When the user last marked the Inbox seen (ISO 8601), or null before the first time.
  newSince: string | null;
  // "Less of this": skips the AI has not turned into proposals yet, whether the nudge to do it is due, and how many
  // proposed rules wait for the user's answer.
  lessOfThis: { unreviewedSkips: number; nudge: boolean; proposed: number };
  // The last check, and when a read last worked (null if none ever did).
  lastRun: { at: string; ok: boolean; okAt: string | null } | null;
  // When the installed scheduled task runs next (ISO 8601); null when it is
  // not installed.
  nextRun: string | null;
  // The running refresh, or the last one this server ran.
  refresh: RefreshRun | null;
  // Whether the user chose an AI to score jobs, how many Inbox jobs are queued for a score, how many wait for posting
  // text or failed for good, and the running scoring run or the last one this server ran.
  scoring: { chosen: boolean; waiting: number; waitingText: number; failed: number; run: ScoringRun | null };
  // The posting-text fetch after a check, running or last run; null before the first.
  texts: TextRun | null;
  activity: Activity;
};

// The enrich step after a refresh (enrich.ts), as a snapshot: `done` of `jobs` waiting jobs tried so far, `fetched` of
// them with text. It starts once the check has finished, so it never holds the check up.
export type TextRun = { startedAt: string; jobs: number; done: number; fetched: number; finished: string | null };

// A job's status as the Inbox sets it: saved, skipped with at least one reason and an optional note, or back to new.
export type StatusChange = { status: "saved" | "new" } | { status: "skipped"; reasons: [SkipReason, ...SkipReason[]]; note?: string };

export type {
  Activity, DuplicatePair, DuplicateResult, FailReason, InboxDetail, InboxEntry, InboxGroups, InboxJob, JobState, ScoringProblem, SkipReason,
  TranslateOutcome,
};

export type CompanySuggestion = Omit<Suggestion, "evidence">;

// A company on the follow list, as the Companies screen lists it: how well it is being read, and from where.
export type Followed = { name: string; careersUrl: string; health: CompanyHealth; readFrom: ReadFrom };
export type FollowedCompany = { name: string; careersUrl: string; added: boolean; found: Method["kind"] };

// `code` names an error the UI words itself; `error` is the detail for logs.
export type ApiErrorCode = "bad_files" | "not_found" | "bad_request" | "changed";
export type { Application };
export type ApiErrorBody = { error: string; code: ApiErrorCode };

export interface ApiDeps {
  // `only` names the one source to run; every source when absent.
  plan(ws: Workspace, only?: string): Planned;
  discover(start: DiscoverStart, browser: BrowserSettings): Promise<Discovery>;
  suggest(ws: Workspace, prefs: Preferences): Promise<CompanySuggestion[]>;
  // The scheduled task's next run as Windows has it, or null. `fresh` skips any cached answer.
  nextRun(fresh?: boolean): Promise<string | null>;
  // Moves the installed scheduled task to a new schedule; does nothing when no task is installed. A fake in tests,
  // which must never touch Task Scheduler.
  reschedule(ws: Workspace, schedule: Preferences["schedule"]): Promise<void>;
  // The models a scoring runtime offers, or null when it is not installed. A fake in tests, which must never start a CLI.
  models(runtime: Runtime): Promise<ModelOption[] | null>;
  // Which scoring runtimes this computer has.
  installed(): Record<Runtime, boolean>;
  // Runs `git pull` in the app's folder, passing each output line, and resolves with the exit code. A fake in tests,
  // which must never reach a git remote.
  update(repo: string, onLine: (line: string) => void): Promise<number>;
  // The AI scoring run after a refresh; a fake in tests, which must never pay for one.
  score: typeof score;
  // Proposes "Less of this" rules from skips; a fake in tests, which must never call a model.
  propose: Proposer;
  // Translates a posting for Job detail; a fake in tests, which must never call a model.
  translate: Translator;
  // Fetches one job's posting text after a refresh; a fake in tests, which must never reach a site.
  texts(ws: Workspace, prefs: Preferences): Fetcher;
}

const SUGGESTIONS_SHOWN = 20;
// How long the posting-text fetch after a check may run; jobs left over wait for the next check.
const TEXT_MINUTES = 15;
const PING_MS = 5000;
// Asking Task Scheduler takes about a second, and the page re-reads status on
// every file change during a refresh, so one answer serves a minute.
const NEXT_RUN_TTL_MS = 60_000;

function everyMinute(read: () => Promise<string | null>): (fresh?: boolean) => Promise<string | null> {
  let cached: { at: number; value: Promise<string | null> } | null = null;
  return (fresh = false) => {
    if (fresh || !cached || Date.now() - cached.at > NEXT_RUN_TTL_MS) cached = { at: Date.now(), value: read() };
    return cached.value;
  };
}

export const liveDeps: ApiDeps = {
  plan: (ws, only) => planRefresh(ws, { only }),
  discover: discoverCompany,
  suggest: async (ws, prefs) =>
    (await findSuggestions(ws, prefs, { roles: prefs.roles, excludeFollowed: true })).suggestions
      .slice(0, SUGGESTIONS_SHOWN)
      .map(({ evidence: _, ...s }) => s),
  // No Task Scheduler (not Windows, or PowerShell failed) reads as not installed.
  nextRun: everyMinute(() => nextRun(runPowerShell).catch(() => null)),
  async reschedule(ws, schedule) {
    if (process.platform !== "win32" || !(await taskStatus(runPowerShell)).installed) return;
    const uiDir = join(import.meta.dir, "..");
    const root = resolve(ws.repo) === resolve(uiDir, "..") ? undefined : ws.repo;
    await install(runPowerShell, taskSpec(schedule, { bun: process.execPath, uiDir, root }));
  },
  models: listModelsLive,
  installed: () => Object.fromEntries(RUNTIMES.map((r) => [r, isInstalled(r)])) as Record<Runtime, boolean>,
  update: gitPull,
  score,
  propose: liveProposer(),
  translate: liveTranslator(),
  texts: (ws, prefs) => liveFetcher(ws.repo, ladderFor(prefs.browser)),
};

class Refused extends Error {
  constructor(readonly code: ApiErrorCode, message: string, readonly status: 400 | 404 | 409 | 422) {
    super(message);
  }
}

const isHttpUrl = (text: string) => URL.canParse(text) && /^https?:$/.test(new URL(text).protocol);

// A JSON request body, or null when there is none or it is not JSON.
const body = (c: Context): Promise<unknown> => c.req.json().catch(() => null);
const field = (sent: unknown, key: string): string => {
  const value = typeof sent === "object" && sent !== null ? (sent as Record<string, unknown>)[key] : undefined;
  return typeof value === "string" ? value.trim() : "";
};

const langOf = (sent: unknown): Lang => {
  const lang = field(sent, "lang");
  return (LANGS as readonly string[]).includes(lang) ? (lang as Lang) : "en";
};

const MAX_NOTE = 1000;

function statusChange(sent: unknown): StatusChange {
  const status = field(sent, "status");
  if (status === "saved" || status === "new") return { status };
  if (status !== "skipped") throw new Refused("bad_request", 'send { "status": "saved" | "new" | "skipped" }', 400);
  const raw = typeof sent === "object" && sent !== null ? (sent as Record<string, unknown>).reasons : undefined;
  const reasons = Array.isArray(raw) ? raw.filter((r): r is SkipReason => (SKIP_REASONS as readonly unknown[]).includes(r)) : [];
  if (!Array.isArray(raw) || reasons.length === 0 || reasons.length !== raw.length) {
    throw new Refused("bad_request", `send "reasons": one or more of ${SKIP_REASONS.join(", ")}`, 400);
  }
  const note = field(sent, "note").slice(0, MAX_NOTE);
  return { status, reasons: reasons as [SkipReason, ...SkipReason[]], ...(note ? { note } : {}) };
}

const RULE_CHANGE_KEYS = ["phrase", "match", "state", "enabled", "strength"];

// A rule change from a request body, every field checked; unknown fields are refused.
function ruleChange(sent: unknown): RuleChange {
  const bad = (msg: string) => new Refused("bad_request", msg, 400);
  if (typeof sent !== "object" || sent === null || Array.isArray(sent)) throw bad(`send an object with any of ${RULE_CHANGE_KEYS.join(", ")}`);
  const v = sent as Record<string, unknown>;
  const unknown = Object.keys(v).filter((k) => !RULE_CHANGE_KEYS.includes(k));
  if (unknown.length || Object.keys(v).length === 0) throw bad(`send any of ${RULE_CHANGE_KEYS.join(", ")}`);
  const change: RuleChange = {};
  if ("phrase" in v) {
    const phrase = parsePhrase(v.phrase);
    if (phrase instanceof Error) throw bad(phrase.message);
    change.phrase = phrase;
  }
  if ("match" in v) {
    const match = parseMatch(v.match);
    if (match instanceof Error) throw bad(match.message);
    change.match = match;
  }
  if ("state" in v) {
    if (v.state !== "approved" && v.state !== "rejected") throw bad('state must be "approved" or "rejected"');
    change.state = v.state;
  }
  if ("enabled" in v) {
    if (typeof v.enabled !== "boolean") throw bad("enabled must be true or false");
    change.enabled = v.enabled;
  }
  if ("strength" in v) {
    if (!(STRENGTHS as readonly unknown[]).includes(v.strength)) throw bad(`strength must be one of ${STRENGTHS.join(", ")}`);
    change.strength = v.strength as Strength;
  }
  return change;
}

export function createApi(ws: Workspace, deps: ApiDeps = liveDeps) {
  const listeners = new Set<(event: LiveEvent) => void>();
  const publish = (event: LiveEvent) => {
    for (const send of listeners) send(event);
  };
  const stopWatching = watchWorkspace(ws, (what) => publish({ type: "changed", what }));

  // One connection for the server's life. Opening runs the schema, which
  // writes the file; doing it per request would wake the watcher each time.
  let store: Store | null = null;
  const db = () => {
    if (!store) {
      mkdirSync(dirname(ws.db), { recursive: true });
      store = open(ws.db, ws.repo);
    }
    return store;
  };

  // The store with every stored verdict brought in line with the preferences on disk, so a Settings change (or a hand
  // edit of preferences.json) applies to the jobs already stored. A broken file leaves the verdicts as they were.
  const judged = () => {
    const p = loadPreferences(ws.prefs);
    if (p.ok) syncVerdicts(db(), p.prefs);
    return db();
  };

  const lessOfThis = (): Status["lessOfThis"] => {
    const unreviewed = unreviewedSkips(db()).length;
    return { unreviewedSkips: unreviewed, nudge: unreviewed >= NUDGE_AFTER, proposed: listRules(db()).filter((r) => r.state === "proposed").length };
  };

  const prefs = () => {
    const p = loadPreferences(ws.prefs);
    if (!p.ok) throw new Refused("bad_files", p.errors.join("\n"), 409);
    return p.prefs;
  };
  const followed = () => {
    const c = loadCompanies(ws.companies, "followed");
    if (!c.ok) throw new Refused("bad_files", c.errors.join("\n"), 409);
    return c.companies;
  };

  let runs = 0;
  let refresh: RefreshRun | null = null;
  const update = (next: RefreshRun) => {
    refresh = next;
    publish({ type: "refresh", run: next });
  };

  let scorings = 0;
  let scoring: ScoringRun | null = null;
  const updateScoring = (next: ScoringRun) => {
    scoring = next;
    publish({ type: "scoring", run: next });
  };

  // Jobs the user asked for by id while a run goes: the run takes them first in its next batch.
  let asked: string[] = [];

  // Starts scoring with the AI the user chose, or returns the run going: `ids` alone, or the queue, at most `limit`
  // jobs of it. Summaries are written in `lang`. With no AI chosen the run ends at once as not_chosen.
  function startScoring(lang: Lang, { ids, limit }: { ids?: string[]; limit?: number } = {}): ScoringRun {
    if (scoring && !scoring.finished) {
      if (!ids) return scoring;
      const fresh = ids.filter((id) => !(id in scoring!.states) || scoring!.states[id] !== "scoring");
      asked.push(...fresh);
      updateScoring({ ...scoring, jobs: scoring.jobs + fresh.length, states: { ...scoring.states, ...Object.fromEntries(fresh.map((id) => [id, "queued" as const])) } });
      return scoring;
    }
    asked = [];
    const queued = scoringQueue(db()).length;
    const jobs = ids ? ids.length : Math.min(queued, limit ?? queued);
    const states = Object.fromEntries((ids ?? []).map((id) => [id, "queued" as const]));
    updateScoring({ id: ++scorings, startedAt: new Date().toISOString(), jobs, read: 0, scored: 0, failed: 0, states, remaining: queued, finished: null });
    const started = scoring!;
    const onJob = (id: string, state: JobState) => {
      const run = scoring!;
      const done = state === "scored" || state === "failed" || state === "waiting_text";
      updateScoring({
        ...run,
        jobs: Math.max(run.jobs, run.read + (done ? 1 : 0)),
        read: run.read + (done ? 1 : 0),
        scored: run.scored + (state === "scored" ? 1 : 0),
        failed: run.failed + (state === "failed" ? 1 : 0),
        states: { ...run.states, [id]: state },
      });
    };
    const take = () => asked.splice(0);
    void (async () => {
      const at = () => new Date().toISOString();
      let finished: NonNullable<ScoringRun["finished"]>;
      let remaining = scoring!.remaining;
      try {
        const { runtime, report } = await deps.score(db(), prefs().scoring, { lang, ids, limit, asked: take, onJob });
        for (const line of describeScoring(runtime, report)) console.log(line);
        if (report.outcome !== "not_chosen") remaining = report.remaining;
        finished =
          report.outcome === "done" ? { at: at(), outcome: "ok", scored: report.scored }
          : report.outcome === "stopped" ? { at: at(), outcome: "error", problem: report.problem, error: report.error }
          : { at: at(), outcome: report.outcome };
      } catch (err) {
        const error = err instanceof Error ? err.message : String(err);
        finished = { at: at(), outcome: "error", problem: scoringProblem(error), error };
      }
      updateScoring({ ...scoring!, remaining, finished });
    })();
    return started;
  }

  // Starts a refresh, or returns the one already running. `days` widens this one check's look-back; the next check
  // goes back to its usual window, from the last read that worked.
  function startRefresh(only?: string, lang: Lang = "en", days?: DaysOverride): RefreshRun {
    if (refresh && !refresh.finished) return refresh;
    const base = { id: ++runs, startedAt: new Date().toISOString() };
    let plan: Planned;
    try {
      plan = deps.plan(ws, only);
    } catch (err) {
      const error = err instanceof RunError ? err.message : String(err);
      update({ ...base, sources: [], finished: { at: new Date().toISOString(), ok: false, error } });
      return refresh!;
    }
    update({ ...base, sources: plan.sources.map((s) => ({ source: s.name, state: "waiting" })), finished: null });
    const started = refresh!;
    void runAll(plan, lang, days);
    return started;
  }

  async function runAll({ store: runStore, prefs: runPrefs, sources }: Planned, lang: Lang, days?: DaysOverride) {
    const progress = [...refresh!.sources];
    const set = (i: number, p: SourceProgress) => {
      progress[i] = p;
      update({ ...refresh!, sources: [...progress] });
    };
    let failed = 0;
    let error: string | null = null;
    try {
      for (const [i, source] of sources.entries()) {
        set(i, { source: source.name, state: "running" });
        const report = await refreshSource(runStore, source, runPrefs, { days });
        if (report.outcome === "error") failed++;
        set(i, { source: source.name, state: "done", report });
      }
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    } finally {
      runStore.db.close();
    }
    const ok = error === null && failed < sources.length;
    update({ ...refresh!, finished: { at: new Date().toISOString(), ok, error: error ?? (ok ? null : "every source failed") } });
    if (!ok) return;
    // The check is over; the posting texts the lists left out are fetched next, so scoring reads them.
    await fetchTexts(runPrefs).catch((err) => console.error(`posting texts: ${err instanceof Error ? err.message : String(err)}`));
    // The rule `bun run refresh` follows: with scoring.auto on, scoring starts on its own once per check, after the
    // posting texts are in, in the language the check was asked in, for at most scoring.perCheck jobs.
    const auto = autoScoring(prefs().scoring);
    if (auto.on && scoringQueue(db()).length > 0) startScoring(lang, { limit: auto.perCheck });
  }

  let texts: TextRun | null = null;
  async function fetchTexts(p: Preferences) {
    // One fetch at a time: a check that ends while one runs leaves its jobs to it or the next.
    if (texts && !texts.finished) return;
    const jobs = textQueue(db()).length;
    if (jobs === 0) return;
    texts = { startedAt: new Date().toISOString(), jobs, done: 0, fetched: 0, finished: null };
    // Each stored text changes the DB file, and the watcher tells open pages, which re-read the status and this run.
    await enrichTexts(db(), deps.texts(ws, p), {
      deadline: Date.now() + TEXT_MINUTES * 60_000,
      onDone: (_job, outcome) => {
        texts = { ...texts!, done: texts!.done + 1, fetched: texts!.fetched + (outcome.kind === "ok" ? 1 : 0) };
      },
    });
    texts = { ...texts, finished: new Date().toISOString() };
  }

  const app = new Hono();

  app.onError((err, c) => {
    if (err instanceof Refused) return c.json<ApiErrorBody>({ error: err.message, code: err.code }, err.status);
    throw err;
  });

  app.get("/status", async (c) => {
    const p = prefs();
    const next = await deps.nextRun();
    // The list as the Inbox shows it: a job a "Same job?" question holds back is not counted until it is answered.
    const listed = inboxJobs(judged());
    const held = heldBack(listed, duplicatePairs(db()));
    const shown = listed.filter((j) => !held.has(j.id));
    return c.json<Status>({
      followedCompanies: followed().length,
      linkedin: p.linkedin.enabled,
      newJobs: shown.length,
      freshJobs: shown.filter((j) => j.fresh).length,
      newSince: inboxMark(db()),
      lessOfThis: lessOfThis(),
      lastRun: lastCheck(db(), refresh && !refresh.finished ? refresh.startedAt : undefined),
      nextRun: next,
      refresh,
      scoring: {
        chosen: p.scoring !== null, waiting: scoringQueue(db()).length, waitingText: waitingForText(db()).length,
        failed: scoreAttempts(db()).filter((a) => a.failed).length, run: scoring,
      },
      texts,
      activity: activityOf(refresh, scoring),
    });
  });

  // The main and lower groups as one list, for the screens that read one list.
  app.get("/inbox", (c) => c.json<InboxJob[]>(inboxJobs(judged())));

  // The Inbox read model: main, lower matches and set aside, each set-aside job with its reason.
  app.get("/inbox/groups", (c) => c.json<InboxGroups>(inboxGroups(judged())));

  // Undoes a silent merge (a copy merged as identical, or a city grouped into one job): the job is listed on its own
  // again and is not merged with that job again.
  app.delete("/jobs/:id/merge", (c) => {
    if (!undoMerge(db(), c.req.param("id"))) throw new Refused("not_found", `${c.req.param("id")} was not merged silently`, 404);
    return c.body(null, 204);
  });

  // Body: { at: "now" | "<ISO 8601>" | null }. "Mark all seen" sends "now", and its Undo sends back the mark it replaced
  // (null when there was none). Sending the same value twice leaves the same mark.
  app.put("/inbox/mark", async (c) => {
    const sent = await body(c);
    const at = typeof sent === "object" && sent !== null && "at" in sent ? (sent as { at: unknown }).at : undefined;
    if (!(at === null || at === "now" || (typeof at === "string" && !Number.isNaN(Date.parse(at))))) {
      throw new Refused("bad_request", 'send { at: "now" | an ISO 8601 time | null }', 400);
    }
    return c.json<{ at: string | null }>({ at: setInboxMark(db(), at) });
  });

  const inInbox = (id: string): InboxDetail => {
    const job = inboxDetailOf(judged(), id);
    if (!job) throw new Refused("not_found", `${id} is not in the Inbox`, 404);
    return job;
  };

  app.get("/jobs/:id", (c) => c.json<InboxDetail>(inInbox(c.req.param("id"))));

  // The job was opened. It stays seen.
  app.post("/jobs/:id/seen", (c) => {
    markSeen(db(), inInbox(c.req.param("id")).id);
    return c.body(null, 204);
  });

  // Body: a StatusChange. Saving or skipping takes the job out of the Inbox; `new` puts it back (Undo).
  app.post("/jobs/:id/status", async (c) => {
    const id = c.req.param("id");
    const change = statusChange(await body(c));
    try {
      if (change.status === "skipped") skip(db(), id, change.reasons, change.note);
      else setStatus(db(), id, change.status);
    } catch (err) {
      if (err instanceof IllegalTransition) throw new Refused("bad_request", err.message, 409);
      if (err instanceof Error && err.message.startsWith("no job")) throw new Refused("not_found", err.message, 404);
      throw err;
    }
    return c.body(null, 204);
  });

  // Body, optional: { lang: "en" | "ar", ids: ["<job id>", …] }. With ids, scores those jobs, whatever their tier, and
  // tries again any that failed; during a run they go first in its next batch. Without ids, scores the whole queue, or
  // joins the run going. `lang` is the language summaries are written in.
  app.post("/score", async (c) => {
    const sent = await body(c);
    const raw = typeof sent === "object" && sent !== null ? (sent as Record<string, unknown>).ids : undefined;
    if (raw !== undefined && !(Array.isArray(raw) && raw.length > 0 && raw.every((id) => typeof id === "string"))) {
      throw new Refused("bad_request", 'send "ids" as a list of job ids', 400);
    }
    const ids = raw as string[] | undefined;
    for (const id of ids ?? []) if (!getJob(db(), id)) throw new Refused("not_found", `no job ${id}`, 404);
    return c.json<ScoringRun>(startScoring(langOf(sent), { ids }), 202);
  });

  app.get("/score", (c) => {
    const p = prefs();
    return c.json<ScoringQueue>({
      queued: scoringQueue(db()).map((j) => j.id),
      waitingText: waitingForText(db()),
      failed: scoreAttempts(db()).filter((a) => a.failed).map(({ jobId, reason, detail }) => ({ id: jobId, reason, detail })),
      auto: autoScoring(p.scoring),
      run: scoring,
    });
  });

  app.get("/companies", (c) =>
    c.json<Followed[]>(followed().map(({ name, careersUrl }) => ({ name, careersUrl, ...companyHealth(judged(), { name }) }))),
  );

  // Body, optional: { company: "<a followed company's name>", lang: "en" | "ar", days: 7 | 14 | 30 } checks that
  // company alone; `lang` is the language of the summaries scoring writes afterwards; `days` looks that far back this
  // once. A check already running is joined, whatever it covers.
  app.post("/refresh", async (c) => {
    const sent = await body(c);
    const company = field(sent, "company");
    if (company && !followed().some((f) => f.name === company)) throw new Refused("not_found", `${company} is not followed`, 422);
    const days = typeof sent === "object" && sent !== null && "days" in sent ? (sent as { days: unknown }).days : undefined;
    if (days !== undefined && !DAY_OVERRIDES.includes(days as DaysOverride)) throw new Refused("bad_request", `days must be one of ${DAY_OVERRIDES.join(", ")}`, 400);
    return c.json<RefreshRun>(startRefresh(company ? sourceName(company) : undefined, langOf(sent), days as DaysOverride | undefined), 202);
  });

  // A company already followed is never suggested, whatever finds the suggestions.
  app.get("/suggestions", async (c) => {
    const following = followed();
    const found = await deps.suggest(ws, prefs());
    return c.json<CompanySuggestion[]>(found.filter((s) => !isFollowed(s, following)));
  });

  // Body: { query: "<company name or careers link>", name?: "<what to call a link>" }. Discovery finds how to
  // read the company, it joins the follow list, and the first refresh reads it
  // the way discovery found. A name discovery cannot place is refused, since
  // there is no careers link to follow; a link is followed either way.
  app.post("/companies", async (c) => {
    const sent = await body(c);
    const query = field(sent, "query");
    if (!query) throw new Refused("bad_request", 'send { "query": "<company name or careers link>" }', 400);
    followed();
    const start: DiscoverStart = isHttpUrl(query) ? { url: query } : { name: query };
    const found = await deps.discover(start, prefs().browser);
    const careersUrl = "url" in start ? start.url : found.method.kind === "none" ? null : found.method.url;
    if (!careersUrl) throw new Refused("not_found", nextStep(query, found), 422);
    const result = followCompany(ws.companies, { name: "name" in start ? start.name : field(sent, "name") || undefined, careersUrl });
    if (!result.ok) throw new Refused("bad_files", result.errors.join("\n"), 409);
    if (result.added) setCompanySource(db(), result.company.name, { startUrl: careersUrl, method: found.method, trail: found.trail });
    return c.json<FollowedCompany>({ name: result.company.name, careersUrl: result.company.careersUrl, added: result.added, found: found.method.kind });
  });

  const changed = (result: ListChange, name: string) => {
    if (result.ok) return result.company;
    if ("missing" in result) throw new Refused("not_found", `${name} is not followed`, 404);
    throw new Refused("bad_files", result.errors.join("\n"), 409);
  };

  // Body: { careersUrl: "<http(s) link>" }. The company is read from the new link from the next check on, the way
  // discovery finds it there.
  app.put("/companies/:name", async (c) => {
    const name = c.req.param("name");
    const careersUrl = field(await body(c), "careersUrl");
    if (!isHttpUrl(careersUrl)) throw new Refused("bad_request", 'send { "careersUrl": "<http(s) link>" }', 400);
    const found = await deps.discover({ url: careersUrl }, prefs().browser);
    const company = changed(setCareersUrl(ws.companies, name, careersUrl), name);
    setCompanySource(db(), company.name, { startUrl: careersUrl, method: found.method, trail: found.trail });
    return c.json<Followed>({ name: company.name, careersUrl, ...companyHealth(db(), company) });
  });

  // The company leaves the follow list; what was found from it stays in the jobs DB.
  app.delete("/companies/:name", (c) => {
    const name = c.req.param("name");
    changed(unfollowCompany(ws.companies, name), name);
    return c.body(null, 204);
  });

  // The Tracker board: every row of the tracker CSV, read fresh each time. None when there is no file yet.
  const applications = () => {
    try {
      return readApplications(ws.repo);
    } catch (err) {
      if (err instanceof BadTracker) throw new Refused("bad_files", err.message, 409);
      throw err;
    }
  };
  app.get("/tracker", (c) => c.json<Application[]>(applications()));

  // Body: { company, role, from, to }, as the board showed the row. The row's status becomes `to` in the CSV; a row
  // that has changed or gone since is refused, and the board reloads it.
  app.put("/tracker/:key", async (c) => {
    const sent = await body(c);
    const move = { key: c.req.param("key"), company: field(sent, "company"), role: field(sent, "role"), from: field(sent, "from"), to: field(sent, "to") as TrackerStatus };
    if (!move.company || !move.from || !TRACKER_STATUSES.includes(move.to)) {
      throw new Refused("bad_request", `send { "company", "role", "from", "to": one of ${TRACKER_STATUSES.join(", ")} }`, 400);
    }
    applications();
    try {
      moveTracked(ws.repo, move);
    } catch (err) {
      if (err instanceof MoveRefused) throw new Refused(err.why === "gone" ? "not_found" : "changed", err.message, err.why === "gone" ? 404 : 409);
      throw err;
    }
    return c.json<Application>(applications().find((a) => a.key === move.key)!);
  });

  // "Less of this" rules: proposed first, then approved, then rejected.
  app.get("/rules", (c) => c.json<Rule[]>(listRules(db())));

  // The AI the user chose for scoring proposes rules from the skips it has not reviewed yet. Answers once the AI is
  // done; `outcome` says whether anything was proposed, and `not_chosen` when no AI is chosen yet. A request while a
  // run is going joins it, so the same skips are never proposed from twice.
  let proposing: Promise<ProposeOutcome> | null = null;
  app.post("/rules/propose", async (c) => {
    proposing ??= proposeRules(db(), prefs().scoring, deps.propose).finally(() => {
      proposing = null;
    });
    return c.json<ProposeOutcome>(await proposing);
  });

  // Body: any of { phrase, match, state: "approved" | "rejected", enabled, strength: "low" | "medium" | "high" }.
  // Approve, edit, reject, switch on or off, and set the strength, in one change or several. Every stored score is
  // recomputed; a rule only ever lowers one.
  app.patch("/rules/:id", async (c) => {
    const change = ruleChange(await body(c));
    const rule = updateRule(db(), Number(c.req.param("id")), change);
    if (!rule) throw new Refused("not_found", `no rule ${c.req.param("id")}`, 404);
    return c.json<Rule>(rule);
  });

  // Body: { lang: "en" | "ar" }, the UI language. The job's posting in that language: as it is when it is already
  // in it, else translated by the AI the user chose for scoring and cached until the posting text changes. Answers
  // once the AI is done; a second request for the same job and language joins the first.
  const translating = new Map<string, Promise<TranslateOutcome>>();
  app.post("/jobs/:id/translate", async (c) => {
    const id = c.req.param("id");
    const lang = field(await body(c), "lang");
    if (!(LANGS as readonly string[]).includes(lang)) throw new Refused("bad_request", `send { "lang": ${LANGS.map((l) => `"${l}"`).join(" | ")} }`, 400);
    const job = getJob(db(), id);
    if (!job) throw new Refused("not_found", `no job ${id}`, 404);
    const key = `${id}\n${lang}`;
    let running = translating.get(key);
    if (!running) {
      running = translatePosting(db(), job, lang as Lang, prefs().scoring, deps.translate).finally(() => translating.delete(key));
      translating.set(key, running);
    }
    return c.json<TranslateOutcome>(await running);
  });

  // Likely duplicates waiting for the user's "Same job?" answer, as refresh found them.
  app.get("/duplicates", (c) => c.json<DuplicatePair[]>(duplicatePairs(judged())));

  // Body: { answer: "same" | "different" }. "same" keeps the job with the most complete posting and marks the other
  // merged; "different" keeps the pair from coming back. The same answer again returns the first result; another
  // answer to an answered pair, or a pair whose job was merged elsewhere, is refused.
  app.post("/duplicates/:pair", async (c) => {
    const answer = field(await body(c), "answer");
    if (answer !== "same" && answer !== "different") throw new Refused("bad_request", 'send { "answer": "same" | "different" }', 400);
    const pair = findPair(db(), c.req.param("pair"));
    if (!pair) throw new Refused("not_found", `no pair ${c.req.param("pair")}`, 404);
    try {
      return c.json<DuplicateResult>(answerDuplicate(db(), pair, answer));
    } catch (err) {
      if (err instanceof PairRefused) throw new Refused("bad_request", err.message, 409);
      throw err;
    }
  });

  // Settings: the scoring choice, the schedule, the browser window and the filters, as preferences.json has them.
  app.get("/settings", (c) => c.json<SettingsView>(settingsView(prefs(), deps.installed())));

  // Body: any of { scoring, schedule, browser, filters } (filters may be partial). Merged into preferences.json and
  // checked before it is written; a new schedule also moves the installed scheduled task.
  app.put("/settings", async (c) => {
    let change;
    try {
      change = parseChange(await body(c));
    } catch (err) {
      if (err instanceof BadChange) throw new Refused("bad_request", err.message, 400);
      throw err;
    }
    let saved: Preferences;
    try {
      saved = applyChange(ws.prefs, change);
    } catch (err) {
      if (err instanceof BadChange || err instanceof SyntaxError) throw new Refused("bad_files", err.message, 409);
      throw err;
    }
    // A filter change applies to the jobs already stored, not only to the next check's.
    if (change.filters) syncVerdicts(db(), saved);
    if (change.schedule) {
      await deps.reschedule(ws, saved.schedule);
      await deps.nextRun(true);
    }
    return c.json<SettingsView>(settingsView(saved, deps.installed()));
  });

  // The models a scoring runtime offers, listed live from its CLI.
  app.get("/models/:runtime", async (c) => {
    const runtime = c.req.param("runtime") as Runtime;
    if (!RUNTIMES.includes(runtime)) throw new Refused("bad_request", `runtime must be ${RUNTIMES.join(" or ")}`, 400);
    const models = await deps.models(runtime);
    return c.json<ModelList>({ installed: models !== null, models: models ?? [] });
  });

  // Update: `git pull` in the app's folder, its output streamed as "update" events. Starting while one runs joins it.
  let updates = 0;
  let updating: UpdateRun | null = null;
  const setUpdate = (next: UpdateRun) => {
    updating = next;
    publish({ type: "update", run: next });
  };
  app.get("/update", (c) => c.json<UpdateRun | null>(updating));
  app.post("/update", (c) => {
    if (updating && !updating.finished) return c.json<UpdateRun>(updating, 202);
    setUpdate({ id: ++updates, startedAt: new Date().toISOString(), lines: [], finished: null });
    const lines: string[] = [];
    void (async () => {
      let code: number;
      try {
        code = await deps.update(ws.repo, (line) => {
          lines.push(line);
          setUpdate({ ...updating!, lines: [...lines] });
        });
      } catch (err) {
        lines.push(err instanceof Error ? err.message : String(err));
        code = 1;
      }
      setUpdate({ ...updating!, lines: [...lines], finished: { at: new Date().toISOString(), ok: code === 0, changed: code === 0 && !alreadyCurrent(lines) } });
    })();
    return c.json<UpdateRun>(updating!, 202);
  });

  app.get("/events", (c) =>
    streamSSE(c, async (stream) => {
      const send = (event: LiveEvent) => void stream.writeSSE({ data: JSON.stringify(event) });
      listeners.add(send);
      stream.onAbort(() => {
        listeners.delete(send);
      });
      // A comment line keeps idle proxies and Bun's idle timeout from closing the stream.
      while (!stream.aborted) {
        await stream.sleep(PING_MS);
        if (!stream.aborted) await stream.write(": ping\n\n");
      }
      listeners.delete(send);
    }),
  );

  return {
    routes: app,
    close() {
      stopWatching();
      store?.db.close();
      store = null;
    },
  };
}
