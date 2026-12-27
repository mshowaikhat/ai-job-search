// The UI's server API, mounted at /api. State is read and written through the
// existing modules only (db, companies, prefs, refresh, discovery), and every
// change to the user's files reaches open pages over one server-sent event stream.
import { channelName, liveChannelCheck, type ChannelCheck, type CheckChannel } from "./telegram.ts";
import { livePictureGet, pictureFile, savePictures, type PictureGet } from "./pictures.ts";
import { mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { Hono, type Context } from "hono";
import { streamSSE } from "hono/streaming";
import { yearsLimit } from "./choices.ts";
import { followCompany, isFollowed, loadCompanies, refollowCompany, renameCompany, setCareersUrl, setLinkedIn, setLinkedInOnly, setRobotsAllowed, unfollowCompany, type ListChange } from "./companies.ts";
import { effectOfSave, jobOptions, OFFERS, preferencesView, type Effect, type JobOptions, type Offer, type PreferencesView } from "./changes.ts";
import {
  addRule, askRecheck, confirmCareersPage, getCareersPage, getJob, IllegalTransition, setCareersPage, inboxDetailOf, inboxJobs, inboxTally, inboxView, asidePage, ASIDE_PAGE, MAX_ASIDE_PAGE, PROGRAM_ONLY, noteLook, lastCheck, lastFailures, listRules, markSeen,
  markDoorDone, markRulesSeen, markUnseen, open, redoMerge, getCompanySource, renameCompanyData, savedCount, scoreAttempts, scoreCost, scoringNow, scoringQueue, setCompanySource, setStatus, setUnfollowed, skip, MAX_SKIP_NOTE, SKIP_REASONS, syncVerdicts,
  textQueue, undoMerge, evaluateJobs, jobsTitled, mergeCopies, ownTitle, placesAsked,
  unreviewedSkips, updateRule, waitingForText, type Failure, type InboxDetail, type InboxEntry, type InboxGroups,
  type AsideCount, type AsidePage, type InboxView, type InboxJob, type LastLook, type ListOrder, type RuleChange, type SkipReason, type Store,
} from "./db/index.ts";
import { nameFromLink, type Method } from "./discover/ats.ts";
import { sourceName } from "./discover/company.ts";
import { describeCompanies, type Fit } from "./discover/describe.ts";
import {
  COUNTRY, describePass, judgeLink, judgeStoredPages, liveCareers, liveDescribe, pageOf, pickPage, recordedAsk, recordedCall, type CareersDeps, type DescribeDeps,
} from "./discover/careers_follow.ts";
import type { Found } from "./discover/careers.ts";
import { liveSources, liveWeb } from "./discover/careers_web.ts";
import { captchaOf, fromPosting, interestPage, needsVisibleOf, nextStep, viaDoors, type DiscoverStart, type Discovery } from "./discover/discover.ts";
import { describeFill, fillLinkedInPages } from "./discover/linkedin_page.ts";
import { systemRunner } from "./fetch/ladder.ts";
import { activityOf, foundBy, type Activity, type Ending, type Landed, type Stage } from "./activity.ts";
import { workElsewhere, type Elsewhere } from "./elsewhere.ts";
import { followedViews, type FollowedView } from "./health.ts";
import { learn } from "./learn.ts";
import { liveProposer, NUDGE_AFTER, parseMatch, parsePhrase, phraseOf, RULE_STATES, type Proposer, type Rule, type RuleState } from "./less.ts";
import { runPowerShell } from "./powershell.ts";
import { loadPreferences, type BrowserSettings, type Preferences } from "./prefs.ts";
import { DAY_OVERRIDES, refreshAll, step, type DaysOverride, type RunReport } from "./refresh.ts";
import {
  describeScoring, discoverCompany, findSuggestions, ladderFor, learnLinkedInPages, leftOutNames, planRefresh, proposeRules, RunError, score, scoringProblem, type Planned,
  type ProposeOutcome,
} from "./run.ts";
import { enrichTexts, liveFetcher, type Fetcher } from "./enrich.ts";
import { studentOf } from "./relevance.ts";
import { pageIn } from "./text.ts";
import { isInstalled, RUNTIMES, type Runtime } from "./scoring/runtimes.ts";
import { install, remove, status as taskStatus, taskSpec } from "./schedule.ts";
import { scrapeEntries, shareFound } from "./seen.ts";
import { linkedinFor } from "./source_choice.ts";
import { rankedEntries } from "./scoring/shared.ts";
import { taskRunner, type AnyTask } from "./tasks.ts";
import { markerPath, readMarker, saveLanguage, setupState, type SetupState } from "./setup_marker.ts";
import { applyChange, BadChange, parseChange, settingsView, type SettingsView } from "./settings.ts";
import { listModelsLive, type ModelOption } from "../scripts/models.ts";
import { atRest, planRecheck, RECHECK_IDS, recheckOf, type Recheck, type RecheckId, type RecheckNow } from "./recheck.ts";
import { autoScoring, LANGS, takeRanked, type FailReason, type JobState, type Lang, type ScoringProblem } from "./scoring/score.ts";
import { worthSuggesting } from "./suggest.ts";
import { isSkipped, loadSkipped, skipInterest, skipSuggestion } from "./skipped.ts";
import { loadSuggestions, saveSuggestions, type CompanySuggestion, type SuggestionsFound } from "./suggestions.ts";
import { BadTracker, TRACKER_STATUSES, type Application, type TrackerStatus } from "./tracker.ts";
import { trackedDetail, trackedList, trackerActions, TrackRefused, type RowRef, type TrackChange, type Tracked, type TrackedDetail, type TrackerNote } from "./tracked.ts";
import { liveTranslator, translatePosting, type TranslateOutcome, type Translator } from "./translate.ts";
import { judgeOnce, liveJudge, type DoorJudge } from "./discover/judge.ts";
import { describeJudging, judgeTitles, liveTitleJudge, type TitleJudge } from "./titles/judge.ts";
import { checkForUpdate, knownUpdate, liveLookup, updateNotice, type Lookup, type Release, type Told, type UpdateCheck, type UpdateNotice } from "./update_notice.ts";
import { causeOf } from "./scoring/cause.ts";
import { signIn, SIGNED_OUT, SIGNED_OUT_LINE, type SignIn } from "./scoring/signin.ts";
import { watchWorkspace, type Changed } from "./watch.ts";
import type { Workspace } from "./workspace.ts";

// `searches` counts the searches the source makes and has finished: one for a board, one per role and place (and
// followed company) for LinkedIn.
export type SourceProgress = { source: string; searches: { done: number; of: number } } & (
  | { state: "waiting" | "running" }
  | { state: "done"; report: RunReport }
);

// One refresh, as a snapshot: every event carries the whole run, so a page
// that connects mid-run needs nothing earlier. `ok` is false only when every
// source failed, or the refresh could not start. `leftOut` counts the LinkedIn searches a full check left out because
// each ran within the last hour. "Read again" sends those and counts none: what it leaves out ran in the check before it.
// `held` names the followed companies the check did not read, and why (rotation.ts): "failing" when its last two reads
// failed within the last 20 hours, "later" when a scheduled check left it for the next. A check the person starts holds
// none "later". A company's report says `retried` when its read ran out of time beside others and was read again alone.
export type RefreshRun = {
  id: number;
  startedAt: string;
  leftOut: number;
  held: Planned["held"];
  sources: SourceProgress[];
  finished: { at: string; ok: boolean; error: string | null } | null;
};

// One AI scoring run, as a snapshot like RefreshRun. `jobs` is how many it set out to score (it grows when the user
// asks for one more job mid-run), `read` how many of them are done either way, `scored` and `failed` the split, and
// `states` where each job it touched is now. `remaining` is the queue left after it: "Score N more". A run stopped by
// a limit, a timeout, a missing CLI or an unreadable answer ends as `error` with that `problem`; what it saved stays.
// `stopping` is a run the user asked to stop: it ends after the batch in flight is saved, as `cancelled`.
export type ScoringRun = {
  id: number;
  startedAt: string;
  jobs: number;
  read: number;
  scored: number;
  failed: number;
  states: Record<string, JobState>;
  remaining: number;
  stopping: boolean;
  finished:
    | { at: string; outcome: "ok" | "cancelled"; scored: number }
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
  auto: { on: boolean; perCheck: number | null };
  run: ScoringRun | null;
};

export type LiveEvent =
  | { type: "changed"; what: Changed[] }
  | { type: "refresh"; run: RefreshRun }
  | { type: "scoring"; run: ScoringRun }
  | { type: "texts"; run: TextRun }
  | { type: "activity"; activity: Activity }
  | { type: "elsewhere"; elsewhere: Elsewhere | null }
  | { type: "task"; task: Task }
  | { type: "schedule"; schedule: ScheduleState };

// Background work the page starts and follows (tasks.ts): each kind's result. A second start of the same work while
// it runs (the same kind, and the same job, company or query) joins it.
export type TaskResults = {
  // Companies worth following, best first, less the ones followed or skipped since. Kept on disk: GET /suggestions reads it back.
  suggest: SuggestionsView;
  // Discovery found how to read the company, and it joined the follow list; or the text described several companies,
  // and the person picks the ones to follow.
  follow: FollowedCompany | FollowChoices;
  // A followed company read from a new careers link.
  relink: Followed;
  // Rules proposed from the jobs the user removed.
  propose: ProposeOutcome;
  // A posting in the UI language.
  translate: TranslateOutcome;
};
export type TaskKind = keyof TaskResults;
export type Task = AnyTask<TaskResults>;
// What POST /tasks takes.
export type TaskStart =
  | { kind: "suggest" }
  // `pick`: one of the companies a description found (FollowChoices). It is followed by name with no description call.
  | { kind: "follow"; query: string; name?: string; linkedinOnly?: true; pick?: true }
  // `find`: look for the company's careers page again with the finder, from its name; `careersUrl` is the link it has,
  // kept unless the finder confirms another.
  | { kind: "relink"; name: string; careersUrl: string; find?: true }
  | { kind: "propose" }
  | { kind: "translate"; id: string; lang: Lang };

// The scheduled task as Task Scheduler last said, read off the request path: at start, every few minutes, and after a
// schedule change. `installed` is null until the first answer. `saving` is true while a change is being applied to Task
// Scheduler, and `error` says why the last one failed. `installed` is this copy's task only; `otherCopies` names the
// folders of other copies of the app whose own tasks this copy leaves alone.
export type ScheduleState = {
  installed: boolean | null; nextRun: string | null; checkedAt: string | null; saving: boolean; error: string | null; otherCopies: string[];
};

export type { Effect, JobOptions, ModelOption, PreferencesView, Release, SettingsView, UpdateCheck, UpdateNotice };
// What a save answers: the settings now in effect and, when it changed what jobs the user wants, what that did to the
// jobs listed now.
export type SettingsSaved = SettingsView & { effect: Effect | null };
// The models a runtime offers for scoring, listed live from its CLI; `installed` is false when this computer lacks it.
export type ModelList = { installed: boolean; models: ModelOption[] };

export type Status = {
  followedCompanies: number;
  linkedin: boolean;
  // The jobs the Inbox lists outside Set aside: new jobs that passed the hard filters.
  newJobs: number;
  // Of those, the ones the latest check found.
  freshJobs: number;
  // "Less of this": skips the AI has not turned into proposals yet, whether the nudge to do it is due, how many
  // proposed rules wait for the user's answer, and how many of those the user has not seen (the dot on Preferences).
  lessOfThis: { unreviewedSkips: number; nudge: boolean; proposed: number; unseen: number };
  // The last check, and when a read last worked (null if none ever did).
  lastRun: { at: string; ok: boolean; okAt: string | null } | null;
  // What is failing now, so the bar can open it: each source whose latest read failed, and scoring when its latest run
  // failed. Empty once a later read or run has worked.
  failures: Failure[];
  // When the installed scheduled task runs next (ISO 8601); null when it is not installed or not read yet.
  nextRun: string | null;
  schedule: ScheduleState;
  // The running refresh, or the last one this server ran.
  refresh: RefreshRun | null;
  // Whether the user chose an AI to score jobs, how many Inbox jobs are queued for a score, how many wait for posting
  // text or failed for good, and the running scoring run or the last one this server ran.
  // `cost` is what the last 7 days of scoring cost, when the AI program reported a price (db scoreCost).
  scoring: { chosen: boolean; waiting: number; waitingText: number; failed: number; run: ScoringRun | null; cost: ReturnType<typeof scoreCost> };
  // The posting-text fetch after a check, running or last run; null before the first.
  texts: TextRun | null;
  // The check as one progression: checking, reading postings, scoring, done (activity.ts).
  activity: Activity;
  // A check or scoring another program runs on the same jobs (elsewhere.ts), null when none does. Optional for the same
  // reason as `setup`.
  elsewhere?: Elsewhere | null;
  // Jobs saved from the Inbox that have no application drafted yet: the bar's Tracker count. Optional for the same
  // reason as `setup`.
  savedJobs?: number;
  // "needed" until /setup has finished (profile/setup.json, setup_marker.ts); the page then shows how to run it. The
  // server always sends it; optional so screen fixtures written before it need no change.
  setup?: SetupState;
};

// The enrich step after a refresh (enrich.ts), as a snapshot: `done` of `jobs` waiting jobs tried so far, `fetched` of
// them with text. It starts once the check has finished, so it never holds the check up.
export type TextRun = { startedAt: string; jobs: number; done: number; fetched: number; finished: string | null };

// A job's status as the Inbox sets it: saved, skipped with at least one reason and an optional note (the reason in the
// person's own words), or back to new. `asking` is a removal whose reason may still come (the Undo toast asks "Why?"):
// the app learns nothing from it until that window closes, with a reason or with another status change.
export type StatusChange =
  | { status: "saved" | "new" }
  | { status: "skipped"; reasons: [SkipReason, ...SkipReason[]]; note?: string; asking?: boolean };

export type {
  Activity, Elsewhere, AsideCount, AsidePage, FailReason, InboxDetail, InboxEntry, InboxGroups, InboxJob, InboxView, JobState, LastLook, ScoringProblem, SkipReason,
  TranslateOutcome,
};

export type { CompanySuggestion };
// A search as the Companies screen shows it: what it found less the companies followed or skipped since, and the names of
// every company the person skipped, which the screen offers to bring back.
export type SuggestionsView = SuggestionsFound & { skipped: string[] };

// A company on the follow list, as the Companies screen lists it: how well it is being read, and what it has for the
// user.
export type Followed = FollowedView;
// `page`: the careers page the finder followed it at when it is not sure of it (health.ts PageMark), null when it is.
// `fromPosting`: the link given was one job's posting, and the company's careers page found from it is followed instead.
export type FollowedCompany = {
  kind: "followed"; name: string; careersUrl: string | null; added: boolean; found: Method["kind"]; page: { state: "unsure" | "held"; host: string } | null; fromPosting?: true;
};
// The companies the pages fetched for a description name, best fit first, each with its page, for the person to pick
// from. Companies already followed are left out.
export type FollowChoices = { kind: "choices"; query: string; companies: Fit[] };
// A company taken off the follow list: its entry as the file had it and its place, which POST /companies/restore
// takes to put it back.
export type Unfollowed = { name: string; entry: Record<string, unknown>; at: number };

// `code` names an error the UI words itself; `error` is the detail for logs.
// `not_found_linkedin`: no careers page was found for a name, and LinkedIn is on, so it can be followed there instead.
// `only_linkedin`: the same, and the company's site links only to LinkedIn.
// `posting`: the link is one job's posting, and no careers page was found from it.
// `no_fit`: the search worked and the pages it found name no company that fits a description. `ai_failed`: the AI did
// not answer. `search_refused`: the web search turned the app away, so nothing is known yet of where the company's jobs
// are. `describe_refused`: the same while looking up a description, so nothing is known yet of which companies fit.
// `page_unread`: the page given for a description, or every page its search found, could not be read.
export type ApiErrorCode =
  | "bad_files" | "not_found" | "not_found_linkedin" | "only_linkedin" | "posting" | "no_fit" | "ai_failed" | "search_refused" | "describe_refused" | "page_unread"
  | "bad_request" | "changed" | "taken" | "busy";
export type { Application, TrackChange, Tracked, TrackedDetail, TrackerNote };
export type ApiErrorBody = { error: string; code: ApiErrorCode };

export interface ApiDeps {
  // `only` names the one source to run, or a list of them; every source when absent. `since`, for every source: the LinkedIn searches whose
  // last run began at or after it are left out (run.ts planRefresh); null leaves none out.
  plan(ws: Workspace, only?: string | readonly string[], since?: Date | null): Planned;
  // `answers`: the person's yes or no to each kind of programme; a door for one they said no to is noted, not opened.
  discover(start: DiscoverStart, browser: BrowserSettings, answers?: Pick<Preferences, "graduatePrograms" | "tamheer">): Promise<Discovery>;
  // The careers finder (careers_follow.ts): which page a company named is followed at, and how sure that is. Null in
  // tests that are not about it, which must never reach a site or a model: a follow then runs today's discovery alone
  // and stores no verdict.
  careers: CareersDeps | null;
  suggest(ws: Workspace, prefs: Preferences): Promise<CompanySuggestion[]>;
  // Whether the scheduled task exists and when it runs next, as Windows has it. Slow (PowerShell): never on a request.
  taskState(): Promise<{ installed: boolean; nextRun: string | null; otherCopies: string[] }>;
  // Brings Task Scheduler in line with the schedule: `enabled` true installs or moves the task, false removes it, and
  // absent moves it only when it is installed. A fake in tests, which must never touch Task Scheduler.
  reschedule(ws: Workspace, schedule: Preferences["schedule"]): Promise<void>;
  // The models a scoring runtime offers, or null when it is not installed. A fake in tests, which must never start a CLI.
  models(runtime: Runtime): Promise<ModelOption[] | null>;
  // Which scoring runtimes this computer has.
  installed(): Record<Runtime, boolean>;
  // Whether the AI program that scores is signed in, asked beside a check's sources (scoring/signin.ts); a fake in tests,
  // which must never start a CLI.
  signIn(runtime: Runtime): Promise<SignIn>;
  // What the toast, the Updates row and its "Check for updates" rest on: the newest public release, the newest one this
  // copy has, how far behind it is and whether it has local changes. Fakes in tests, which must never reach GitHub or a
  // git folder.
  updates: Lookup;
  // The AI scoring run after a refresh; a fake in tests, which must never pay for one.
  score: typeof score;
  // Proposes "Less of this" rules from skips; a fake in tests, which must never call a model.
  propose: Proposer;
  // Translates a posting for Job detail; a fake in tests, which must never call a model.
  translate: Translator;
  // What a description is looked up with: the web it searches and reads, and the AI program it asks. Fakes in tests,
  // which must never reach a site or a model. Null leaves what was typed to be looked up as one name.
  describe: DescribeDeps | null;
  // Asks the person's AI, once at follow or relink time, about the doors discovery's rules left open; a fake in tests.
  judgeDoors: DoorJudge;
  // Asks the person's AI, after a check, about every title no rule of the word lists decided; a fake in tests.
  judgeTitles: TitleJudge;
  // Fetches one job's posting text after a refresh; a fake in tests, which must never reach a site.
  texts(ws: Workspace, prefs: Preferences): Fetcher;
  // Fetches a Telegram post's picture after a refresh; a fake in tests, which must never reach a site.
  picture: PictureGet;
  // Reads a Telegram channel's newest posts before it is added (telegram-search check); a fake in tests.
  channelCheck(ws: Workspace): CheckChannel;
}

const SUGGESTIONS_SHOWN = 20;
// How long the posting-text fetch after a check, or resumed at startup, may run; jobs left over wait for the next one.
const TEXT_MINUTES = 15;
const PING_MS = 5000;
const ELSEWHERE_MS = 3000;
// Asking Task Scheduler takes about a second, so it is read in the background this often, and after every change.
const SCHEDULE_READ_MS = 5 * 60_000;
// How long a removal's reason window stays open at most: the Undo toast's 9 s, held a while by a pointer or by typing.
const ASKING_MS = 2 * 60_000;
// Whether two schedules ask Task Scheduler for the same thing: they may differ only in their pause.
const sameTask = ({ pausedUntil: _a, ...a }: Preferences["schedule"], { pausedUntil: _b, ...b }: Preferences["schedule"]) =>
  JSON.stringify(Object.entries(a).sort()) === JSON.stringify(Object.entries(b).sort());

// This copy's ui/ folder: the scheduled task it registers starts here.
const UI_DIR = join(import.meta.dir, "..");

export const liveDeps: ApiDeps = {
  plan: (ws, only, since) => planRefresh(ws, { only, since }),
  discover: (start, browser, answers) => discoverCompany(start, browser, undefined, answers),
  careers: liveCareers(() => liveWeb(systemRunner)),
  suggest: async (ws, prefs) =>
    (await findSuggestions(ws, prefs, { roles: prefs.roles, excludeFollowed: true })).suggestions
      .slice(0, SUGGESTIONS_SHOWN)
      .map(({ evidence: _, ...s }) => s),
  // No Task Scheduler (not Windows) reads as not installed.
  // Only this copy's task counts as installed; another copy's is named in `otherCopies` and never touched.
  async taskState() {
    if (process.platform !== "win32") return { installed: false, nextRun: null, otherCopies: [] };
    const s = await taskStatus(runPowerShell, UI_DIR);
    const otherCopies = s.others.map((o) => o.folder ?? o.name);
    return s.installed ? { installed: true, nextRun: s.nextRun, otherCopies } : { installed: false, nextRun: null, otherCopies };
  },
  async reschedule(ws, schedule) {
    if (process.platform !== "win32") return;
    if (schedule.enabled === false) {
      await remove(runPowerShell, UI_DIR);
      return;
    }
    if (schedule.enabled === undefined && !(await taskStatus(runPowerShell, UI_DIR)).installed) return;
    const uiDir = UI_DIR;
    const root = resolve(ws.repo) === resolve(uiDir, "..") ? undefined : ws.repo;
    await install(runPowerShell, taskSpec(schedule, { bun: process.execPath, uiDir, root }));
  },
  models: listModelsLive,
  installed: () => Object.fromEntries(RUNTIMES.map((r) => [r, isInstalled(r)])) as Record<Runtime, boolean>,
  signIn: (runtime) => signIn(runtime),
  updates: liveLookup(join(UI_DIR, "..")),
  score,
  propose: liveProposer(),
  translate: liveTranslator(),
  describe: liveDescribe(() => liveSources(systemRunner)),
  judgeDoors: liveJudge(),
  judgeTitles: liveTitleJudge(),
  texts: (ws, prefs) => liveFetcher(ws.repo, ladderFor(prefs.browser), { linkedin: prefs.linkedin.enabled }),
  picture: livePictureGet,
  channelCheck: (ws) => liveChannelCheck(ws.repo),
};

class Refused extends Error {
  constructor(readonly code: ApiErrorCode, message: string, readonly status: 400 | 404 | 409 | 422) {
    super(message);
  }
}

const failure = (err: unknown) => (err instanceof Refused ? { error: err.message, code: err.code } : { error: err instanceof Error ? err.message : String(err), code: null });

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


function statusChange(sent: unknown): StatusChange {
  const status = field(sent, "status");
  if (status === "saved" || status === "new") return { status };
  if (status !== "skipped") throw new Refused("bad_request", 'send { "status": "saved" | "new" | "skipped" }', 400);
  const raw = typeof sent === "object" && sent !== null ? (sent as Record<string, unknown>).reasons : undefined;
  const reasons = Array.isArray(raw) ? raw.filter((r): r is SkipReason => (SKIP_REASONS as readonly unknown[]).includes(r)) : [];
  if (!Array.isArray(raw) || reasons.length === 0 || reasons.length !== raw.length) {
    throw new Refused("bad_request", `send "reasons": one or more of ${SKIP_REASONS.join(", ")}`, 400);
  }
  const note = field(sent, "note").slice(0, MAX_SKIP_NOTE);
  const asking = typeof sent === "object" && sent !== null && (sent as Record<string, unknown>).asking === true;
  return { status, reasons: reasons as [SkipReason, ...SkipReason[]], ...(note ? { note } : {}), ...(asking ? { asking } : {}) };
}

// What the Tracker adds to a row's notes, from a request body. A note shares one CSV cell with every other, so it is short.
const MAX_TRACKER_NOTE = 300;
function trackerNote(sent: unknown): TrackerNote {
  const note = typeof sent === "object" && sent !== null ? (sent as Record<string, unknown>).note : undefined;
  const kind = field(note, "kind");
  if (kind === "followed_up") return { kind };
  if (kind === "interview" && /^\d{4}-\d{2}-\d{2}$/.test(field(note, "on")) && !Number.isNaN(Date.parse(field(note, "on")))) return { kind, on: field(note, "on") };
  if (kind === "note" && field(note, "text")) return { kind, text: field(note, "text").slice(0, MAX_TRACKER_NOTE) };
  throw new Refused("bad_request", 'send "note": { kind: "note", text } | { kind: "followed_up" } | { kind: "interview", on: "YYYY-MM-DD" }', 400);
}

const RULE_CHANGE_KEYS = ["phrase", "match", "state", "enabled"];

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
    if (!(RULE_STATES as readonly unknown[]).includes(v.state)) throw bad(`state must be one of ${RULE_STATES.join(", ")}`);
    change.state = v.state as RuleState;
  }
  if ("enabled" in v) {
    if (typeof v.enabled !== "boolean") throw bad("enabled must be true or false");
    change.enabled = v.enabled;
  }
  return change;
}

// A task request from a body, every field checked.
function taskStart(sent: unknown): TaskStart {
  const kind = field(sent, "kind");
  switch (kind) {
    case "suggest":
    case "propose":
      return { kind };
    case "follow": {
      const query = field(sent, "query");
      if (!query) throw new Refused("bad_request", 'send { "query": "<company name or careers link>" }', 400);
      const name = field(sent, "name");
      const linkedinOnly = (sent as Record<string, unknown>).linkedinOnly === true;
      if (linkedinOnly && isHttpUrl(query)) throw new Refused("bad_request", "a company followed on LinkedIn alone is sent by name, not by link", 400);
      const pick = (sent as Record<string, unknown>).pick === true;
      if (pick && isHttpUrl(query)) throw new Refused("bad_request", "a picked company is sent by name, not by link", 400);
      return { kind, query, ...(name ? { name } : {}), ...(linkedinOnly ? { linkedinOnly: true as const } : {}), ...(pick ? { pick: true as const } : {}) };
    }
    case "relink": {
      const careersUrl = field(sent, "careersUrl");
      const name = field(sent, "name");
      if (!name || !isHttpUrl(careersUrl)) throw new Refused("bad_request", 'send { "name": "<a followed company>", "careersUrl": "<http(s) link>" }', 400);
      return { kind, name, careersUrl, ...((sent as Record<string, unknown>).find === true && { find: true as const }) };
    }
    case "translate": {
      const lang = field(sent, "lang");
      if (!(LANGS as readonly string[]).includes(lang)) throw new Refused("bad_request", `send { "lang": ${LANGS.map((l) => `"${l}"`).join(" | ")} }`, 400);
      return { kind, id: field(sent, "id"), lang: lang as Lang };
    }
    default:
      throw new Refused("bad_request", 'send { "kind": "suggest" | "follow" | "relink" | "propose" | "translate", ... }', 400);
  }
}

export function createApi(ws: Workspace, deps: ApiDeps = liveDeps) {
  const listeners = new Set<(event: LiveEvent) => void>();
  const publish = (event: LiveEvent) => {
    for (const send of listeners) send(event);
  };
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
    const proposed = listRules(db()).filter((r) => r.state === "proposed");
    return { unreviewedSkips: unreviewed, nudge: unreviewed >= NUDGE_AFTER, proposed: proposed.length, unseen: proposed.filter((r) => r.seenAt === null).length };
  };

  const prefs = () => {
    const p = loadPreferences(ws.prefs);
    if (!p.ok) throw new Refused("bad_files", p.errors.join("\n"), 409);
    return p.prefs;
  };
  // What the Inbox orders by: the user's places, first choice first, and the companies they follow. A broken file leaves
  // its part out of the order (by score alone, or every agency below the named employers).
  const listOrder = (): ListOrder => {
    const p = loadPreferences(ws.prefs);
    const c = loadCompanies(ws.companies, "followed");
    return { places: p.ok ? p.prefs.locations.allowed : [], followed: c.ok ? c.companies : [] };
  };
  const followed = () => {
    const c = loadCompanies(ws.companies, "followed");
    if (!c.ok) throw new Refused("bad_files", c.errors.join("\n"), 409);
    return c.companies;
  };

  // A check runs as one progression (activity.ts): checking the sources, putting the undecided titles to the AI, reading
  // the postings the lists left out, scoring when scoring.auto is on, then done. `stage` is where it is; `ending` how the last one ended; `cycle` what
  // the one going has done so far.
  let stage: Stage = "idle";
  let ending: Ending | null = null;
  // `since` is when the check began: a job first seen since then is one it found.
  let cycle = { found: 0, read: 0, since: "" };
  let titles = { done: 0, of: 0 };
  let texts: TextRun | null = null;
  // Whether a check, or the texts read at startup, still has its scoring step to come.
  const beforeScoring = () => stage === "checking" || stage === "titles" || stage === "reading";
  const activity = (): Activity =>
    activityOf(stage, {
      // The texts of the check before say nothing of the ones about to be read.
      refresh, titles, texts: texts?.finished && texts.startedAt < cycle.since ? null : texts, scoring, ending,
      queue: () => ({ remaining: scoringQueue(db()).length, waitingText: waitingForText(db()).length, landed: landed(ending?.found ?? 0) }),
    });
  // Another program's work is read from the store when the page asks and when the store changes. While there is some it is
  // looked at again every few seconds, since a program that dies writes nothing.
  let elsewhere: Elsewhere | null = null;
  let lookAgain: Timer | undefined;
  const lookElsewhere = (): Elsewhere | null => {
    const now = workElsewhere(db());
    if (JSON.stringify(now) !== JSON.stringify(elsewhere)) publish({ type: "elsewhere", elsewhere: (elsewhere = now) });
    clearTimeout(lookAgain);
    if (now) lookAgain = setTimeout(lookElsewhere, ELSEWHERE_MS);
    lookAgain?.unref?.();
    return now;
  };
  // Where the jobs the last check found are now.
  const landed = (found: number): Landed => {
    if (found === 0) return { main: 0, unscored: 0, lower: 0, setAside: 0, notListed: 0 };
    const { main, unscored, lower, setAside } = inboxTally(judged(), { since: cycle.since });
    return { main, unscored, lower, setAside, notListed: Math.max(0, found - main - unscored - lower - setAside) };
  };
  const publishActivity = () => publish({ type: "activity", activity: activity() });
  const setStage = (next: Stage) => {
    stage = next;
    publishActivity();
  };
  const finishCycle = (end: Omit<Ending, "at" | "found" | "read" | "stopped"> & { stopped?: boolean }) => {
    ending = { at: new Date().toISOString(), found: cycle.found, read: cycle.read, stopped: false, ...end };
    setStage("done");
    startLateWork();
  };

  let runs = 0;
  // The last check that reached its scoring step: a resume that a check overtook leaves the scoring to it (resumeTexts).
  let scoredCheck = 0;
  let refresh: RefreshRun | null = null;
  const update = (next: RefreshRun) => {
    refresh = next;
    publish({ type: "refresh", run: next });
    if (stage === "checking") publishActivity();
  };

  let scorings = 0;
  let scoring: ScoringRun | null = null;
  const updateScoring = (next: ScoringRun) => {
    scoring = next;
    publish({ type: "scoring", run: next });
    if (stage === "scoring") publishActivity();
  };

  const setTexts = (next: TextRun) => {
    texts = next;
    publish({ type: "texts", run: next });
    if (stage === "reading") publishActivity();
  };

  // Jobs the user asked for by id while a run goes: the run takes them first in its next batch.
  let asked: string[] = [];

  // Starts scoring with the AI the user chose, or returns the run going: `ids` alone, or the queue, at most `limit`
  // jobs of it. Summaries are written in `lang`. With no AI chosen the run ends at once as not_chosen. Scoring the user
  // starts outside a check is a progression of its own; during a check, the check's scoring step joins it.
  function startScoring(lang: Lang, { ids, limit }: { ids?: string[]; limit?: number } = {}): ScoringRun {
    if (scoring && !scoring.finished) {
      // "Score N more" while the run is stopping keeps it going.
      if (!ids) {
        if (scoring.stopping) updateScoring({ ...scoring, stopping: false });
        return scoring;
      }
      const fresh = ids.filter((id) => !(id in scoring!.states) || scoring!.states[id] !== "scoring");
      asked.push(...fresh);
      updateScoring({ ...scoring, jobs: scoring.jobs + fresh.length, states: { ...scoring.states, ...Object.fromEntries(fresh.map((id) => [id, "queued" as const])) } });
      return scoring;
    }
    asked = [];
    const queued = scoringQueue(db()).length;
    const jobs = ids ? ids.length : Math.min(queued, limit ?? queued);
    const states = Object.fromEntries((ids ?? []).map((id) => [id, "queued" as const]));
    updateScoring({ id: ++scorings, startedAt: new Date().toISOString(), jobs, read: 0, scored: 0, failed: 0, states, remaining: queued, stopping: false, finished: null });
    if (!beforeScoring()) {
      if (stage !== "scoring") cycle = { found: 0, read: 0, since: new Date().toISOString() };
      setStage("scoring");
    }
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
      const ended = step("scoring");
      let finished: NonNullable<ScoringRun["finished"]>;
      let remaining = scoring!.remaining;
      try {
        const { runtime, report } = await deps.score(db(), prefs().scoring, { lang, ids, limit, asked: take, onJob, stopped: () => scoring!.stopping, student: studentOf(prefs()), yearsLimit: yearsLimit(prefs()), places: prefs().locations.allowed });
        for (const line of describeScoring(runtime, report)) console.log(line);
        if (report.outcome !== "not_chosen") remaining = report.remaining;
        finished =
          report.outcome === "done" || report.outcome === "cancelled" ? { at: at(), outcome: report.outcome === "done" ? "ok" : "cancelled", scored: report.scored }
          : report.outcome === "stopped" ? { at: at(), outcome: "error", problem: report.problem, error: report.error }
          : { at: at(), outcome: report.outcome };
      } catch (err) {
        const error = err instanceof Error ? err.message : String(err);
        finished = { at: at(), outcome: "error", problem: scoringProblem(error), error };
      }
      ended(`${scoring!.scored} scored, ${finished.outcome}`);
      updateScoring({ ...scoring!, remaining, stopping: false, finished });
      if (stage === "scoring") {
        const failed = finished.outcome === "error" ? finished : null;
        finishCycle({
          ok: failed === null, error: failed?.error ?? null, scored: scoring!.scored, problem: failed?.problem ?? null, stopped: finished.outcome === "cancelled",
        });
      }
    })();
    return started;
  }

  // Starts a check, or returns the one already running. `only` is one source, or the followed companies to read. `days` widens this one check's look-back; the next check
  // goes back to its usual window, from the last read that worked.
  function startRefresh(only?: string | readonly string[], lang: Lang = "en", days?: DaysOverride, again = false): RefreshRun {
    if (refresh && !refresh.finished) {
      // Look now on a company the check under way does not read: the company joins it and is read beside the others,
      // so several companies' looks run at once and each row says it is being read.
      for (const one of [only ?? []].flat()) if (one.startsWith("company:") && !refresh.sources.some((s) => s.source === one)) join(one);
      return refresh!;
    }
    // "Read again" sends what the check before it left out: the searches that last ran before that check began. A
    // window the person chose reads every search.
    const since = days ? null : again && refresh ? new Date(refresh.startedAt) : undefined;
    const base = { id: ++runs, startedAt: new Date().toISOString(), leftOut: 0, held: [] };
    cycle = { found: 0, read: 0, since: base.startedAt };
    let plan: Planned;
    try {
      plan = deps.plan(ws, only, since);
    } catch (err) {
      const error = err instanceof RunError ? err.message : String(err);
      update({ ...base, sources: [], finished: { at: new Date().toISOString(), ok: false, error } });
      finishCycle({ ok: false, error, scored: 0, problem: null });
      return refresh!;
    }
    update({
      ...base,
      leftOut: again ? 0 : plan.leftOut,
      held: plan.held,
      sources: plan.sources.map((s) => ({ source: s.name, state: "waiting", searches: { done: 0, of: s.searches ?? 1 } })),
      finished: null,
    });
    setStage("checking");
    const started = refresh!;
    if (plan.prefs.scoring && autoScoring(plan.prefs.scoring).on) void askSignIn(plan.prefs.scoring.runtime, started.id);
    runAll(plan, lang, days, only).catch((err: unknown) => {
      // What the check stored stays; the line must not say it is still going.
      const error = err instanceof Error ? err.message : String(err);
      console.error(`check: ${error}`);
      if (refresh!.id !== started.id) return;
      // Left unfinished, it would be the check every later press joins.
      if (refresh!.finished === null) update({ ...refresh!, finished: { at: new Date().toISOString(), ok: false, error } });
      if (beforeScoring()) finishCycle({ ok: false, error, scored: 0, problem: null });
    });
    return started;
  }

  // What the AI program said of its sign-in when check `check` began. It counts until that check comes to its scoring step,
  // which then says for itself (failures).
  let signedIn: { check: number; said: SignIn } = { check: 0, said: "unknown" };
  async function askSignIn(runtime: Runtime, check: number) {
    const said = await deps.signIn(runtime).catch((): SignIn => "unknown");
    if (closed || refresh?.id !== check || !beforeScoring() || said === "unknown") return;
    signedIn = { check, said };
    if (said === "out") console.log(SIGNED_OUT_LINE);
    publish({ type: "changed", what: [] });
  }

  // The companies that joined the check under way (startRefresh), each read by a plan of its own beside the check's.
  let joined: Promise<{ read: number; failed: number; error: string | null }>[] = [];

  // Reads `sources` as part of the check under way, their progress written at `at` onwards in its list of sources.
  async function readPart({ store: runStore, prefs: runPrefs, sources }: Planned, at: number, days?: DaysOverride) {
    const set = (i: number, p: SourceProgress) => {
      const all = [...refresh!.sources];
      all[at + i] = p;
      update({ ...refresh!, sources: all });
    };
    const searches = (i: number) => refresh!.sources[at + i]!.searches;
    try {
      // A source's count of searches is read as it starts: LinkedIn's may grow once the companies before it are known.
      const reports = await refreshAll(runStore, sources, runPrefs, {
        days,
        onStart: (i) => set(i, { source: sources[i]!.name, state: "running", searches: { done: 0, of: sources[i]!.searches ?? 1 } }),
        onSearch: (i) => {
          const { done, of } = searches(i);
          set(i, { source: sources[i]!.name, state: "running", searches: { done: Math.min(of, done + 1), of } });
        },
        onDone: (i, report) => set(i, { source: sources[i]!.name, state: "done", report, searches: { done: searches(i).of, of: searches(i).of } }),
      });
      return { read: sources.length, failed: reports.filter((r) => r.outcome === "error").length, error: null };
    } catch (err) {
      return { read: sources.length, failed: 0, error: err instanceof Error ? err.message : String(err) };
    } finally {
      runStore.db.close();
    }
  }

  // A followed company added to the check under way. One that cannot be planned (gone from the list since) is left out.
  function join(only: string) {
    let plan: Planned;
    try {
      plan = deps.plan(ws, only);
    } catch {
      return;
    }
    const at = refresh!.sources.length;
    update({ ...refresh!, sources: [...refresh!.sources, ...plan.sources.map((s): SourceProgress => ({ source: s.name, state: "waiting", searches: { done: 0, of: s.searches ?? 1 } }))] });
    joined.push(readPart(plan, at));
  }

  async function runAll(plan: Planned, lang: Lang, days?: DaysOverride, only?: string | readonly string[]) {
    const runPrefs = plan.prefs;
    const checked = step("check");
    joined = [];
    const parts = [await readPart(plan, 0, days)];
    // The companies that joined while it ran are waited for too; one may join while another is read.
    for (let k = 0; k < joined.length; k++) parts.push(await joined[k]!);
    joined = [];
    const count = parts.reduce((n, p) => n + p.read, 0);
    const failed = parts.reduce((n, p) => n + p.failed, 0);
    const error = parts.find((p) => p.error !== null)?.error ?? null;
    // A check whose every source was left out (LinkedIn alone, read within the hour) read nothing and failed nothing.
    const ok = error === null && (failed < count || count === 0);
    checked(`${count} sources, ${failed} failed`);
    cycle.found = foundBy(refresh!);
    if (ok && count > 0) noteLook(db(), cycle.since);
    // The next step is set before the check reads as finished, so no page sees a gap between the two.
    if (ok) stage = "reading";
    update({ ...refresh!, finished: { at: new Date().toISOString(), ok, error: error ?? (ok ? null : "every source failed") } });
    // A stored LinkedIn page the check's cards showed is another company's is replaced (run.ts learnLinkedInPages).
    if (plan.linkedinPages) for (const line of learnLinkedInPages(ws, plan.linkedinPages)) console.log(line);
    if (!ok) return finishCycle({ ok: false, error: error ?? "every source failed", scored: 0, problem: null });
    const named = [only ?? []].flat();
    // No score waits for the companies' own pages, so they are looked at once the check has ended.
    if (named.every((s) => s.startsWith("company:"))) leaveForLater(only ? named : null);
    // The titles no rule decided go to the AI first, so a title it keeps joins the posting texts.
    const judged = step("titles");
    const verdicts = await judgeTitles(db(), runPrefs, deps.judgeTitles, {
      onProgress: (done, of) => {
        titles = { done, of };
        setStage("titles");
      },
    }).catch((err) => console.error(`titles: ${err instanceof Error ? err.message : String(err)}`));
    judged(describeJudging(verdicts ?? null)[0]);
    setStage("reading");
    // The posting texts the lists left out are fetched next, so scoring reads them.
    const read = step("posting texts");
    await fetchTexts(runPrefs).catch((err) => console.error(`posting texts: ${err instanceof Error ? err.message : String(err)}`));
    read(texts ? `${texts.fetched} of ${texts.jobs} fetched` : undefined);
    // What the check found is known to /scrape and /rank in the terminal too, through upstream's own writer.
    const wrote = step("seen_jobs.json");
    const shared = await shareFound(ws.repo, scrapeEntries(db()));
    wrote("added" in shared ? `${shared.added} added` : shared.error);
    if ("error" in shared && !shared.error.startsWith("no ")) console.error(`seen_jobs.json: ${shared.error}`);
    scoredCheck = refresh!.id;
    scoreAfterTexts(lang, autoScoring(prefs().scoring));
  }

  // What the checks so far left for after they ended: these companies' own pages, by source name, or every followed
  // company's (null). It is quiet work that no job or score waits for, so the check has already said it is done. Each page
  // is stored as it is read and what is left is worked out from the store, so a stop or a crash loses nothing: the next
  // check goes on with the rest.
  let forLater: { only: Set<string> | null } | null = null;
  const leaveForLater = (names: readonly string[] | null) => {
    forLater = { only: names && forLater?.only !== null ? new Set([...(forLater?.only ?? []), ...names]) : null };
  };
  let lateWork: Promise<void> = Promise.resolve();
  let closed = false;
  // One at a time, and never beside a check or scoring the person started: it stops after the page it is on, and that
  // work's end takes up the rest.
  const quietNow = () => !closed && (stage === "idle" || stage === "done");
  function startLateWork() {
    if (!forLater || !deps.careers) return;
    const { careers } = deps;
    lateWork = lateWork.then(async () => {
      if (!forLater || !quietNow()) return;
      const { only } = forLater;
      forLater = null;
      let cut = false;
      const go = () => quietNow() || !(cut = true);
      const mine = () => followed().filter((c) => !only || only.has(sourceName(c.name)));
      const said = (err: unknown) => (err instanceof Error ? err.message : String(err));
      // Careers pages with no verdict are judged a few at a time (careers_follow.ts judgeStoredPages); a company's own
      // look judges its page alone.
      const judging = step("careers pages");
      const pass = await (async () => judgeStoredPages(db(), mine(), careers, undefined, go))().catch((err: unknown) => console.error(`careers pages: ${said(err)}`));
      judging(pass ? describePass(pass) : undefined);
      // A followed company with no LinkedIn page stored gets the one its own site links (linkedin_page.ts fillLinkedInPages).
      const p = loadPreferences(ws.prefs);
      if (go() && p.ok && linkedinFor(p.prefs.linkedin)) {
        const filling = step("linkedin pages");
        const fill = await (async () => fillLinkedInPages(db(), ws.companies, mine(), careers.web(), { go }))().catch((err: unknown) => console.error(`linkedin pages: ${said(err)}`));
        filling(fill ? describeFill(fill) : undefined);
      }
      if (!cut) return;
      leaveForLater(only && [...only]);
      if (quietNow()) startLateWork();
    });
  }

  // The rule `bun run refresh` follows: with scoring.auto on, scoring starts on its own once the posting texts are in,
  // in the language the check was asked in, for at most scoring.perCheck jobs when it is set. A scoring run the user started meanwhile
  // is this scoring step.
  function scoreAfterTexts(lang: Lang, auto: { on: boolean; perCheck: number | null }) {
    if (scoring && !scoring.finished) return setStage("scoring");
    if (auto.on && scoringQueue(db()).length > 0) {
      // Told by the run's own first event, so the line never shows the count of the run before it.
      stage = "scoring";
      startScoring(lang, { limit: auto.perCheck ?? undefined });
      return;
    }
    finishCycle({ ok: true, error: null, scored: 0, problem: null });
  }

  // At startup, the posting texts a stopped app left waiting are read without another press, and scored after, as the
  // check that queued them would have done: in the app's language, for at most scoring.perCheck jobs when it is set. The texts are read
  // whatever the scoring setting; scoring follows only with scoring after checks on. Only while nothing else runs. A
  // check pressed meanwhile reads the rest and scores after; one that ended before its scoring step (its plan or every
  // source failed) leaves the scoring to this. It never rejects: it runs at startup with no one to answer.
  async function resumeTexts() {
    let checks: number | null = null;
    try {
      const p = loadPreferences(ws.prefs);
      if (!p.ok || stage !== "idle") return;
      const auto = autoScoring(p.prefs.scoring);
      if (textQueue(db()).length === 0) return;
      checks = runs;
      cycle = { found: 0, read: 0, since: new Date().toISOString() };
      setStage("reading");
      const read = step("posting texts left from before the app started");
      await fetchTexts(p.prefs).catch((err) => console.error(`posting texts: ${err instanceof Error ? err.message : String(err)}`));
      read(texts ? `${texts.fetched} of ${texts.jobs} fetched` : undefined);
      const lang = readMarker(markerPath(ws))?.language ?? "en";
      if (runs === checks) scoreAfterTexts(lang, auto);
      else if (refresh?.finished && scoredCheck <= checks && auto.on && scoringQueue(db()).length > 0) startScoring(lang, { limit: auto.perCheck ?? undefined });
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      console.error(`posting texts left from before the app started: ${error}`);
      if (checks !== null && runs === checks && stage === "reading") finishCycle({ ok: false, error, scored: 0, problem: null });
    }
  }

  // One text step at a time: a check's waits for the one going (resumed at startup), then takes the jobs still waiting.
  let reading: Promise<void> = Promise.resolve();
  function fetchTexts(p: Preferences): Promise<void> {
    const next = reading.then(() => readTexts(p));
    reading = next.catch(() => {});
    return next;
  }

  // Sets the step's run before anything else, so the first "reading" a page sees already counts the jobs.
  async function readTexts(p: Preferences) {
    const jobs = textQueue(db()).length;
    setTexts({ startedAt: new Date().toISOString(), jobs, done: 0, fetched: 0, finished: jobs === 0 ? new Date().toISOString() : null });
    // Telegram's picture links expire within hours: the pictures are saved beside the texts, never waited on, and a
    // failure never holds the texts up.
    void savePictures(db(), ws.pictures, deps.picture).catch((err: unknown) => console.error(`pictures: ${err instanceof Error ? err.message : String(err)}`));
    if (jobs === 0) return;
    // Each stored text changes the DB file, and the watcher tells open pages, which re-read the status and this run.
    await enrichTexts(db(), deps.texts(ws, p), {
      prefs: p,
      deadline: Date.now() + TEXT_MINUTES * 60_000,
      onDone: (_job, outcome) => {
        cycle.read += outcome.kind === "ok" ? 1 : 0;
        setTexts({ ...texts!, done: texts!.done + 1, fetched: texts!.fetched + (outcome.kind === "ok" ? 1 : 0) });
      },
    });
    setTexts({ ...texts!, finished: new Date().toISOString() });
  }

  // The scheduled task, read off the request path. A change applies the preferences on disk when it runs, and a change
  // made while one applies runs once more after it, so the last choice always wins.
  let schedule: ScheduleState = { installed: null, nextRun: null, checkedAt: null, saving: false, error: null, otherCopies: [] };
  const setSchedule = (next: Partial<ScheduleState>) => {
    schedule = { ...schedule, ...next };
    publish({ type: "schedule", schedule });
  };
  const readSchedule = () =>
    deps.taskState().then(
      (t) => setSchedule({ ...t, checkedAt: new Date().toISOString() }),
      (err) => setSchedule({ checkedAt: new Date().toISOString(), error: err instanceof Error ? err.message : String(err) }),
    );
  let applying: Promise<void> | null = null;
  let applyAgain = false;
  function applySchedule() {
    if (applying) {
      applyAgain = true;
      return;
    }
    setSchedule({ saving: true });
    applying = (async () => {
      let error: string | null = null;
      // A change made while the task is read back is applied too, or Task Scheduler keeps the one before it.
      do {
        applyAgain = false;
        const p = loadPreferences(ws.prefs);
        if (p.ok) error = await deps.reschedule(ws, p.prefs.schedule).then(() => null, (err) => (err instanceof Error ? err.message : String(err)));
        if (applyAgain) continue;
        setSchedule({ error });
        await readSchedule();
      } while (applyAgain);
    })().finally(() => {
      applying = null;
      setSchedule({ saving: false });
    });
  }
  void readSchedule();
  const scheduleTimer = setInterval(() => void readSchedule(), SCHEDULE_READ_MS);
  scheduleTimer.unref?.();

  // A job /rank in the terminal scored, or scored again, takes that score. seen_jobs.json is read when it changes.
  const pickUpRanked = () => {
    try {
      const p = loadPreferences(ws.prefs);
      const taken = takeRanked(db(), rankedEntries(ws.repo), p.ok ? p.prefs.scoring : null);
      if (taken.length) console.log(`${taken.length} score(s) taken from /rank's seen_jobs.json`);
    } catch (err) {
      console.error(`seen_jobs.json: ${err instanceof Error ? err.message : String(err)}`);
    }
  };
  const stopWatching = watchWorkspace(ws, (what) => {
    if (what.includes("seen")) pickUpRanked();
    if (what.includes("jobs")) lookElsewhere();
    publish({ type: "changed", what });
  });
  const firstPickUp = setTimeout(pickUpRanked, 0);

  // Long work runs as a task (tasks.ts) and the request answers at once.
  const tasks = taskRunner<TaskResults>((task) => publish({ type: "task", task }), failure);

  // The followed companies as the Companies screen lists them.
  const views = (): Followed[] => {
    const list = followed();
    const store = judged();
    const p = loadPreferences(ws.prefs);
    return followedViews(store, list, { inbox: inboxTally(store).companies.map((company) => ({ company })), linkedinOn: p.ok && linkedinFor(p.prefs.linkedin), skipped: new Set(loadSkipped(ws.skipped).interest) });
  };

  // A company already followed is never suggested, whatever found the suggestions and whenever it was followed; nor is
  // one the person skipped or left out since, a placeholder employer or a recruitment agency (worthSuggesting).
  const notFollowed = (found: SuggestionsFound): SuggestionsView => {
    const following = followed();
    const skipped = loadSkipped(ws.skipped);
    const seed = loadCompanies(ws.seed, "seed");
    const leftOut = leftOutNames(db(), seed.ok ? seed.companies : []);
    const kept = found.suggestions.filter((s) => !isFollowed(s, following) && !isSkipped(s, skipped));
    return { ...found, suggestions: worthSuggesting(kept, leftOut), skipped: skipped.suggestions.map((s) => s.name) };
  };

  // The search is kept on disk as it was found, so the page shows it again after a reload or a restart.
  const suggestWork = async (): Promise<SuggestionsView> => {
    followed();
    const ended = step("suggestions");
    const suggestions = await deps.suggest(ws, prefs()).catch((err: unknown) => {
      ended(`error: ${err instanceof Error ? err.message : String(err)}`);
      throw err;
    });
    const found = { foundAt: new Date().toISOString(), suggestions };
    saveSuggestions(ws.suggestions, found);
    ended(`${suggestions.length} suggested`);
    return notFollowed(found);
  };

  // Whether a company with no careers page can be read: LinkedIn is on, with the search of followed companies.
  const linkedinCompanies = () => linkedinFor(prefs().linkedin);

  // The LinkedIn page a refused follow found for a name whose careers page only links to LinkedIn, by what was typed:
  // following it on LinkedIn next keeps the page, so its jobs are searched by that company and not by its name alone.
  // Kept in memory for this run of the app only; without it the company is followed by name.
  const linkedinFound = new Map<string, string>();

  // A company with no careers page is followed by name and read on LinkedIn alone: nothing is discovered.
  const followOnLinkedIn = (name: string) => async (): Promise<FollowedCompany> => {
    const linkedinUrl = linkedinFound.get(name.trim().toLowerCase());
    const result = followCompany(ws.companies, { name, careersUrl: null, ...(linkedinUrl && { linkedinUrl }) });
    if (!result.ok) throw new Refused("bad_files", result.errors.join("\n"), 409);
    return { kind: "followed", name: result.company.name, careersUrl: result.company.careersUrl, added: result.added, found: "none", page: null };
  };

  // A failure the follow or relink goes on without, said in the log.
  const logged = <T,>(what: string, fallback: T) => (err: unknown): T => {
    console.error(`${what}: ${err instanceof Error ? err.message : String(err)}`);
    return fallback;
  };
  // Today's discovery from a start, with the person's browser settings and programme answers.
  const discoverWith = (start: DiscoverStart) => deps.discover(start, prefs().browser, prefs());
  // The finder's AI: the person's scoring AI, each call recorded as a run. Null with no AI chosen.
  const careersAsk = (careers: CareersDeps) => {
    const choice = prefs().scoring;
    return choice ? recordedAsk(db(), choice, careers) : null;
  };
  // The page discovery found to follow: its job list, or a site with no list but a way to register interest (Companies
  // shows the task).
  const pageFrom = (d: Discovery) => (d.method.kind === "none" ? (viaDoors(d) ? interestPage(d) : null) : d.method.url);
  // What a follow answers of the page's verdict: the mark the row shows, for a page the app is not sure of.
  const markOf = (url: string, page: ReturnType<typeof pageOf>): FollowedCompany["page"] =>
    page.origin === "owner" || page.state === "confirmed" ? null : { state: page.state, host: new URL(url).host.replace(/^www\./, "") };

  // A name goes to the careers finder (careers_follow.ts), which picks the page and says how sure it is; a link is the
  // person's word, checked by the script and never replaced. Discovery then finds how to read the page, it joins the
  // follow list, and the first check reads it the way discovery found. A page the finder could not tie to the company is
  // followed held: its jobs wait out of the Inbox until the person confirms the page or changes it. A name with no page
  // is refused, since there is no careers link to follow: with LinkedIn on, the refusal says it can be followed there
  // instead (a page that wants a human check exists, so that is no such case), and a search the web turned away is said
  // as that. A link is followed either way, unless it is one job's posting: then the careers page found from it is
  // followed, and with none found it is refused.
  const followFound = async (start: DiscoverStart, name: string): Promise<FollowedCompany> => {
    const query = "url" in start ? start.url : start.name;
    let found: Discovery;
    let careersUrl: string | null;
    let verdict: Found | null = null;
    let posting = false;
    const { careers } = deps;
    if ("url" in start) {
      found = await discoverWith(start);
      posting = fromPosting(found);
      careersUrl = posting ? pageFrom(found) : start.url;
    } else if (!careers) {
      found = await discoverWith(start);
      careersUrl = pageFrom(found);
    } else {
      const picked = await pickPage(start.name, { careers, discover: discoverWith, ask: careersAsk(careers) });
      found = picked.discovery;
      careersUrl = picked.kind === "page" ? picked.url : null;
      if (picked.kind === "page") verdict = picked.found;
      else if (picked.refused) throw new Refused("search_refused", `the web search turned the app away while looking for ${query}; try again later, or give its careers link`, 422);
    }
    if (!careersUrl && posting) throw new Refused("posting", `${query} is one job's posting, and no careers page was found from it; give the careers page link`, 422);
    if (!careersUrl) {
      const offer = linkedinCompanies() && !captchaOf(found) && !needsVisibleOf(found);
      if (offer && found.linkedin) linkedinFound.set(query.trim().toLowerCase(), found.linkedin);
      throw new Refused(offer ? (found.linkedin ? "only_linkedin" : "not_found_linkedin") : "not_found", nextStep(query, found), 422);
    }
    const result = followCompany(ws.companies, {
      name: "name" in start ? start.name : name || nameFromLink(careersUrl, found.method), careersUrl, ...(found.linkedin && { linkedinUrl: found.linkedin }),
    });
    if (!result.ok) throw new Refused("bad_files", result.errors.join("\n"), 409);
    let page: FollowedCompany["page"] = null;
    if (result.added) {
      const { doors, verdicts } = await judgeOnce(result.company.name, found, prefs().scoring, deps.judgeDoors);
      setCompanySource(db(), result.company.name, { startUrl: careersUrl, method: found.method, trail: found.trail, doors, doorVerdicts: verdicts });
      // The person's link, or the page their posting link led to, is checked too, so its verdict is on record. A check
      // that fails leaves none, and the link is followed anyway.
      const origin = verdict ? "ai" : "owner";
      if (careers) verdict ??= await judgeLink(result.company.name, careersUrl, careers, { cap: false }).catch(logged("careers check", null));
      if (verdict) {
        const stored = pageOf(careersUrl, verdict, origin);
        setCareersPage(db(), result.company.name, stored);
        page = markOf(careersUrl, stored);
      }
    }
    return {
      kind: "followed", name: result.company.name, careersUrl: result.company.careersUrl, added: result.added, found: found.method.kind, page,
      ...(posting && { fromPosting: true as const }),
    };
  };

  // Text that is not a link goes to the AI the person chose for scoring: it names one company, followed by name, or
  // describes several, which are looked up on the web (describe.ts) and come back for the person to pick from, each
  // with the page that names it, and are never followed here. Words with a link among them are the companies on that
  // page. With no AI chosen the text is looked up as a name, as it always was. A company picked from a description is
  // followed by name with no description call.
  const followWork = (query: string, name: string, pick: boolean) => async (stage: (name: string) => void): Promise<FollowedCompany | FollowChoices> => {
    if (isHttpUrl(query)) return followFound({ url: query }, name);
    const choice = prefs().scoring;
    const { describe } = deps;
    if (pick || !choice || !describe) return followFound({ name: query }, name);
    stage("asking");
    const page = pageIn(query);
    const words = page?.words ?? query;
    const list = followed();
    const described = await describeCompanies(words, page?.url ?? null, {
      web: describe.web(), ask: recordedCall(db(), choice, describe, "describe"), country: COUNTRY, followed: (n) => isFollowed({ name: n, careersUrl: null }, list),
    }).catch((err: unknown) => {
      throw new Refused("ai_failed", err instanceof Error ? err.message : String(err), 422);
    });
    if (described.kind !== "one") console.log(`describe "${words}": ${described.kind}, ${JSON.stringify(described.spent)}`);
    switch (described.kind) {
      case "one":
        stage("finding");
        return followFound({ name: query }, name);
      case "found":
        return { kind: "choices", query: words, companies: described.companies };
      case "none":
        throw new Refused("no_fit", `the pages found for "${words}" name no company that fits`, 422);
      case "refused":
        throw new Refused("describe_refused", `the web search turned the app away (${described.why}); try again later, or give a page that lists them`, 422);
      case "unread":
        throw new Refused("page_unread", `no page could be read for "${words}" (${described.why})`, 422);
    }
  };

  // The company is read from the new link from the next check on, the way discovery finds it there. The new link is the
  // person's word: checked, never held and never replaced by the finder. The page the finder judged, sent back as it is
  // ("Use this page"), is confirmed as it stands, with nothing read again. `find` runs the finder from the company's
  // name first ("Find its careers page again"): its page replaces the link only when the script confirmed it, and otherwise the link
  // the company has is judged where it stands.
  const relinkWork = (name: string, careersUrl: string, find = false) => async (): Promise<Followed> => {
    const view = (company: string) => views().find((v) => v.name === company)!;
    const before = getCareersPage(db(), name);
    if (!find && before?.url === careersUrl && before.origin === "ai" && confirmCareersPage(db(), name, careersUrl)) return view(name);
    let url = careersUrl;
    let verdict: Found | null = null;
    let found: Discovery | null = null;
    const { careers } = deps;
    if (find && careers) {
      const picked = await pickPage(name, { careers, discover: discoverWith, ask: careersAsk(careers) });
      if (picked.kind === "page" && picked.found.outcome === "confirmed") ({ url, found: verdict, discovery: found } = picked);
    }
    found ??= await discoverWith({ url });
    const company = changed(setCareersUrl(ws.companies, name, url), name);
    const { doors, verdicts } = await judgeOnce(company.name, found, prefs().scoring, deps.judgeDoors);
    setCompanySource(db(), company.name, { startUrl: url, method: found.method, trail: found.trail, doors, doorVerdicts: verdicts });
    if (careers) verdict ??= await judgeLink(company.name, url, careers, { cap: find }).catch(logged("careers check", null));
    if (verdict) setCareersPage(db(), company.name, pageOf(url, verdict, find ? "ai" : "owner"));
    return view(company.name);
  };

  const changed = (result: ListChange, name: string) => {
    if (result.ok) return result.company;
    if ("missing" in result) throw new Refused("not_found", `${name} is not followed`, 404);
    throw new Refused("bad_files", result.errors.join("\n"), 409);
  };

  // Each kind of task, from its checked request: what it works on is the key that joins a second press.
  type Start<K extends TaskKind> = Extract<TaskStart, { kind: K }>;
  const starters = {
    suggest: () => tasks.start("suggest", "suggest", suggestWork),
    follow: ({ query, name, linkedinOnly, pick }: Start<"follow">) => {
      followed();
      if (linkedinOnly && !linkedinCompanies()) throw new Refused("bad_request", "following on LinkedIn needs LinkedIn on in Settings, with the search of followed companies", 409);
      const work = linkedinOnly ? followOnLinkedIn(name || query) : followWork(query, name ?? "", pick === true);
      return tasks.start("follow", `follow:${query.toLowerCase()}`, work, name || query);
    },
    relink: ({ name, careersUrl, find }: Start<"relink">) => tasks.start("relink", `relink:${name}`, relinkWork(name, careersUrl, find), name),
    propose: () => tasks.start("propose", "propose", () => proposeRules(db(), prefs().scoring, deps.propose, prefs().roles)),
    translate: ({ id, lang }: Start<"translate">) => {
      const job = getJob(db(), id);
      if (!job) throw new Refused("not_found", `no job ${id}`, 404);
      return tasks.start("translate", `translate:${id}:${lang}`, () => translatePosting(db(), job, lang, prefs().scoring, deps.translate));
    },
  };
  // The app's own proposals (learn.ts), brought up to date whenever what they are learned from has changed: a job's
  // status (from any screen, or the CLI), the preferences, the rules or the followed companies. Read before Status and
  // Preferences answer, so the dot and the list are never behind.
  let learnedFrom = "";
  // Removals whose reason may still come, by when the window opened. A page that went away leaves one open, so a window
  // closes on its own after ASKING_MS.
  const asking = new Map<string, number>();
  const stillAsking = (): string[] => {
    for (const [id, at] of asking) if (Date.now() - at > ASKING_MS) asking.delete(id);
    return [...asking.keys()].sort();
  };
  const relearn = () => {
    const p = loadPreferences(ws.prefs);
    const c = loadCompanies(ws.companies, "followed");
    if (!p.ok || !c.ok) return;
    const { db: sql } = db();
    const stamp = () => JSON.stringify([
      sql.query<{ a: number | null; b: string | null; c: string | null }, []>(
        `SELECT (SELECT max(id) FROM status_history) AS a, (SELECT group_concat(job_id || reason) FROM (SELECT * FROM skip_reasons ORDER BY job_id, reason)) AS b,
           (SELECT group_concat(id || state || enabled || match) FROM less_rules) AS c`,
      ).get(),
      p.prefs, c.companies.map((x) => x.name), stillAsking(),
    ]);
    if (stamp() === learnedFrom) return;
    learn(db(), p.prefs, c.companies, { asking: new Set(stillAsking()) });
    learnedFrom = stamp();
  };

  const startTask = (t: TaskStart) => starters[t.kind](t as never).task as Task;

  const app = new Hono();

  app.onError((err, c) => {
    if (err instanceof Refused) return c.json<ApiErrorBody>({ error: err.message, code: err.code }, err.status);
    throw err;
  });

  // What is failing now (db lastFailures). A scoring run that stopped for want of the AI program made no call, so it left no
  // row: the run this server holds says so until a later run replaces it.
  // A company the user no longer follows is no part of either answer: its failed read is nothing left to fix.
  const stillRead = () => {
    const names = new Set(followed().map((c) => sourceName(c.name)));
    return (source: string) => !source.startsWith("company:") || names.has(source);
  };
  const failures = (): Failure[] => {
    const list = lastFailures(db(), refresh && !refresh.finished ? refresh.startedAt : undefined, stillRead());
    const ended = scoring?.finished;
    if (ended?.outcome === "error" && ended.problem === "not_installed" && !list.some((f) => f.kind === "scoring")) {
      list.push({ kind: "scoring", at: ended.at, problem: ended.problem, error: ended.error });
    }
    if (!refresh || signedIn.check !== refresh.id || !beforeScoring()) return list;
    // Signed out is known before the check scores anything, and a sign-in made since ends an older "signed out".
    if (signedIn.said === "in") return list.filter((f) => f.kind !== "scoring" || causeOf(f.error) !== "signed_out");
    return [...list.filter((f) => f.kind !== "scoring"), { kind: "scoring", at: refresh.startedAt, problem: "failed", error: SIGNED_OUT }];
  };

  // Never waits on Task Scheduler: the schedule is the last answer read in the background.
  app.get("/status", (c) => {
    const p = prefs();
    const store = judged();
    relearn();
    const listed = inboxTally(store);
    return c.json<Status>({
      followedCompanies: followed().length,
      linkedin: p.linkedin.enabled,
      newJobs: listed.main + listed.unscored + listed.lower,
      freshJobs: listed.fresh,
      lessOfThis: lessOfThis(),
      lastRun: lastCheck(db(), refresh && !refresh.finished ? refresh.startedAt : undefined, stillRead()),
      failures: failures(),
      nextRun: schedule.nextRun,
      schedule,
      refresh,
      scoring: {
        chosen: p.scoring !== null, waiting: scoringQueue(db()).length, waitingText: waitingForText(db()).length,
        failed: scoreAttempts(db()).filter((a) => a.failed).length, run: scoring, cost: scoreCost(db()),
      },
      texts,
      activity: activity(),
      elsewhere: lookElsewhere(),
      savedJobs: savedCount(db()),
      setup: setupState(ws),
    });
  });

  // Every group but Set aside as one list, for the screens that read one list.
  app.get("/inbox", (c) => c.json<InboxJob[]>(inboxJobs(judged(), listOrder())));

  // The Inbox read model: the listed groups in full, set aside counted.
  app.get("/inbox/groups", (c) => c.json<InboxView>(inboxView(judged(), new Date(), listOrder())));

  // ?offset=&limit=&q=&only=graduate|tamheer|programs&look=1. A page of set aside, each job with its reason, narrowed by the
  // Inbox's search, its programmes filter and what the last look found.
  app.get("/inbox/aside", (c) => {
    const count = (name: string, fallback: number, max: number) => {
      const text = c.req.query(name);
      if (text === undefined || text === "") return fallback;
      const n = Number(text);
      if (!Number.isInteger(n) || n < 0 || n > max) throw new Refused("bad_request", `${name} must be a whole number from 0 to ${max}`, 400);
      return n;
    };
    const asked = c.req.query("only") || null;
    const only = PROGRAM_ONLY.find((o) => o === asked) ?? null;
    if (asked !== null && only === null) throw new Refused("bad_request", `only must be one of ${PROGRAM_ONLY.join(", ")}`, 400);
    const ask = { query: c.req.query("q") ?? "", only, look: c.req.query("look") === "1", offset: count("offset", 0, Number.MAX_SAFE_INTEGER), limit: count("limit", ASIDE_PAGE, MAX_ASIDE_PAGE) };
    return c.json<AsidePage>(asidePage(judged(), ask, new Date(), listOrder()));
  });

  // Undoes a silent merge (a copy merged as identical, or a city grouped into one job): the job is listed on its own
  // again and is not merged with that job again.
  app.delete("/jobs/:id/merge", (c) => {
    if (!undoMerge(db(), c.req.param("id"))) throw new Refused("not_found", `${c.req.param("id")} was not merged silently`, 404);
    return c.body(null, 204);
  });

  // Body: { into: "<job id>", kind: "identical" | "places" }. Joins a job split off by the DELETE above back into the
  // job it was merged with: the Undo of "These are different jobs".
  app.put("/jobs/:id/merge", async (c) => {
    const sent = await body(c);
    const kind = field(sent, "kind");
    if (kind !== "identical" && kind !== "places") throw new Refused("bad_request", 'send { "into": "<job id>", "kind": "identical" | "places" }', 400);
    if (!redoMerge(db(), c.req.param("id"), field(sent, "into"), kind)) throw new Refused("not_found", `${c.req.param("id")} cannot be merged into that job`, 404);
    return c.body(null, 204);
  });

  const inInbox = (id: string): InboxDetail => {
    const job = inboxDetailOf(judged(), id);
    if (!job) throw new Refused("not_found", `${id} is not in the Inbox`, 404);
    return job;
  };

  app.get("/jobs/:id", (c) => c.json<InboxDetail>(inInbox(c.req.param("id"))));

  // A Telegram job's saved picture, from the app's own folder: the page never loads Telegram's link.
  app.get("/jobs/:id/picture", (c) => {
    const file = pictureFile(db(), ws.pictures, c.req.param("id"));
    if (!file) throw new Refused("not_found", `${c.req.param("id")} has no picture`, 404);
    return c.body(new Uint8Array(file.bytes), 200, { "Content-Type": file.type, "Cache-Control": "private, max-age=86400", "X-Content-Type-Options": "nosniff" });
  });

  // The job was opened. It stays seen.
  app.post("/jobs/:id/seen", (c) => {
    markSeen(db(), inInbox(c.req.param("id")).id);
    return c.body(null, 204);
  });

  // "Mark as unread": the job reads as unopened again.
  app.delete("/jobs/:id/seen", (c) => {
    markUnseen(db(), inInbox(c.req.param("id")).id);
    return c.body(null, 204);
  });

  // Body: a StatusChange. Saving or skipping takes the job out of the Inbox; `new` puts it back (Undo).
  app.post("/jobs/:id/status", async (c) => {
    const id = c.req.param("id");
    const change = statusChange(await body(c));
    try {
      if (change.status === "skipped") skip(db(), id, change.reasons, change.note);
      else setStatus(db(), id, change.status);
      if (change.status === "skipped" && change.asking) asking.set(id, Date.now());
      else asking.delete(id);
    } catch (err) {
      if (err instanceof IllegalTransition) throw new Refused("bad_request", err.message, 409);
      if (err instanceof Error && err.message.startsWith("no job")) throw new Refused("not_found", err.message, 404);
      throw err;
    }
    return c.body(null, 204);
  });

  // Body, optional: { lang: "en" | "ar", ids: ["<job id>", …] }. With ids, scores those jobs, whatever their tier, tries
  // again any that failed, and scores again any that has a score ("Score again"); during a run they go first in its next
  // batch. Without ids, scores the whole queue, or joins the run going. `lang` is the language summaries are written in.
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

  // Asks the scoring run going to stop: it sends no further batch and ends once the batch in flight is saved. Answers
  // the run, or 409 when none is going.
  app.post("/score/stop", (c) => {
    if (!scoring || scoring.finished) throw new Refused("bad_request", "no scoring run is going", 409);
    if (!scoring.stopping) updateScoring({ ...scoring, stopping: true });
    return c.json<ScoringRun>(scoring);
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

  app.get("/companies", (c) => c.json<Followed[]>(views()));

  // Body, optional: { company: "<a followed company's name>", lang: "en" | "ar", days: 7 | 14 | 30, again: true } checks
  // that company alone; `lang` is the language of the summaries scoring writes afterwards; `days` looks that far back
  // this once; `again` sends the LinkedIn searches the last check left out. A check already running is joined, whatever
  // it covers.
  app.post("/refresh", async (c) => {
    const sent = await body(c);
    const company = field(sent, "company");
    if (company && !followed().some((f) => f.name === company)) throw new Refused("not_found", `${company} is not followed`, 422);
    const days = typeof sent === "object" && sent !== null && "days" in sent ? (sent as { days: unknown }).days : undefined;
    if (days !== undefined && !DAY_OVERRIDES.includes(days as DaysOverride)) throw new Refused("bad_request", `days must be one of ${DAY_OVERRIDES.join(", ")}`, 400);
    const again = typeof sent === "object" && sent !== null && "again" in sent && (sent as { again: unknown }).again === true;
    return c.json<RefreshRun>(startRefresh(company ? sourceName(company) : undefined, langOf(sent), days as DaysOverride | undefined, again), 202);
  });

  const recheckNow = (): RecheckNow => ({
    ...atRest(prefs(), followed()),
    scoring: (id) => scoring !== null && !scoring.finished && ["queued", "scoring"].includes(scoring.states[id] ?? ""),
    reading: (source) => refresh !== null && !refresh.finished && refresh.sources.some((s) => s.source === source && s.state !== "done"),
  });

  // What an earlier version hid or lost for this person, group by group (recheck.ts); null when there is nothing to say.
  app.get("/recheck", (c) => c.json<Recheck | null>(recheckOf(judged(), recheckNow())));

  // Body: { groups: ["moved" | "cities" | "years", ...], lang: "en" | "ar" } checks what is left of these groups again,
  // through the same check and scoring the app always runs. A group already going, or with nothing left, starts nothing.
  app.post("/recheck/run", async (c) => {
    const sent = await body(c);
    const groups = typeof sent === "object" && sent !== null ? (sent as Record<string, unknown>).groups : undefined;
    if (!Array.isArray(groups) || groups.length === 0 || !groups.every((g): g is RecheckId => RECHECK_IDS.includes(g as RecheckId))) {
      throw new Refused("bad_request", `send "groups": one or more of ${RECHECK_IDS.join(", ")}`, 400);
    }
    const now = recheckNow();
    const picked = planRecheck(judged(), now).filter((p) => groups.includes(p.group.id) && p.left.length > 0);
    const jobs = picked.filter((p) => p.group.id !== "cities").flatMap((p) => p.left).filter((id) => !now.scoring(id));
    const companies = picked.filter((p) => p.group.id === "cities").flatMap((p) => p.left).map(sourceName).filter((s) => !now.reading(s));
    if (jobs.length && !now.chosen) throw new Refused("bad_request", "no AI is chosen for scoring yet; choose one in Settings, or run /setup", 409);
    // Two programs scoring the same jobs would pay twice, so the second waits.
    if (jobs.length && (!scoring || scoring.finished) && scoringNow(db())) throw new Refused("busy", "jobs are being scored in another window; try again in a few minutes", 409);
    for (const { group } of picked) askRecheck(db(), group.id, group.count);
    if (companies.length) startRefresh(companies, langOf(sent));
    if (jobs.length) startScoring(langOf(sent), { ids: jobs });
    return c.json<Recheck | null>(recheckOf(db(), recheckNow()), 202);
  });

  // Background work: POST starts a task (or joins the one running on the same thing) and answers at once with it; its
  // progress and result come as "task" events, and GET reads it.
  app.post("/tasks", async (c) => c.json<Task>(startTask(taskStart(await body(c))), 202));
  app.get("/tasks", (c) => c.json<Task[]>(tasks.list()));
  app.get("/tasks/:id", (c) => {
    const task = tasks.get(Number(c.req.param("id")));
    if (!task) throw new Refused("not_found", `no task ${c.req.param("id")}`, 404);
    return c.json<Task>(task);
  });

  // What the last "suggest" task found, read from disk and answered at once; null before the first search. Following
  // a company (the "follow" task) and fixing its link (the "relink" task) are tasks only, with no route that waits.
  app.get("/suggestions", (c) => {
    const found = loadSuggestions(ws.suggestions);
    return c.json<SuggestionsView | null>(found && notFollowed(found));
  });

  // Body: { name, skipped: true | false }. Skips a suggested company, so no later search suggests it again under that
  // name or careers link, or takes the skip back. Answers as GET /suggestions does.
  app.post("/suggestions/skip", async (c) => {
    const sent = await body(c) as { name?: unknown; skipped?: unknown } | null;
    const name = typeof sent?.name === "string" ? sent.name.trim() : "";
    if (!name || typeof sent?.skipped !== "boolean") throw new Refused("bad_request", 'send { "name": "<the company>", "skipped": true | false }', 400);
    const found = loadSuggestions(ws.suggestions);
    const careersUrl = found?.suggestions.find((s) => s.name === name)?.careersUrl ?? null;
    skipSuggestion(ws.skipped, { name, careersUrl }, sent.skipped);
    return c.json<SuggestionsView | null>(found && notFollowed(found));
  });

  // The company leaves the follow list; what was found from it, and how it is read, stay in the jobs DB. The answer
  // is what POST /companies/restore takes to undo it. An unfollow is remembered, so the company is not suggested again;
  // `?undo=1` takes back a follow just made instead, and leaves the company as suggestible as it was before.
  app.delete("/companies/:name", (c) => {
    const name = c.req.param("name");
    const result = unfollowCompany(ws.companies, name);
    changed(result, name);
    if (c.req.query("undo") !== "1") setUnfollowed(db(), name);
    const { entry, at } = result as Extract<ListChange, { ok: true }>;
    return c.json<Unfollowed>({ name, entry, at });
  });

  // Body: { name }. The followed company is shown under that name from now on, with everything found from it. A name
  // another followed company has is refused as `taken`, and so is a rename while a check is reading the companies.
  app.patch("/companies/:name", async (c) => {
    const name = c.req.param("name");
    const to = field(await body(c), "name");
    if (!to) throw new Refused("bad_request", 'send { "name": "<the new name>" }', 400);
    if (refresh && !refresh.finished) throw new Refused("busy", "a check is running; rename the company when it is done", 409);
    if (to !== name) {
      const result = renameCompany(ws.companies, name, to);
      if (!result.ok && "taken" in result) throw new Refused("taken", `${to} is already followed`, 409);
      changed(result, name);
      renameCompanyData(db(), { from: name, to }, { from: sourceName(name), to: sourceName(to) });
    }
    const view = views().find((v) => v.name === to);
    if (!view) throw new Refused("not_found", `${name} is not followed`, 404);
    return c.json<Followed>(view);
  });

  // Body: { read: true | false }. Reads this one company on LinkedIn too (true) or on its careers page only (false),
  // from the next check on. It is the person's choice for that company whatever Settings say, and only means something
  // for a company with a careers page: one followed on LinkedIn alone has nothing else to read.
  app.post("/companies/:name/linkedin", async (c) => {
    const name = c.req.param("name");
    const read = (await body(c) as { read?: unknown } | null)?.read;
    if (typeof read !== "boolean") throw new Refused("bad_request", 'send { "read": true | false }', 400);
    const company = followed().find((f) => f.name === name);
    if (!company) throw new Refused("not_found", `${name} is not followed`, 404);
    if (company.careersUrl === null) throw new Refused("bad_request", `${name} has no careers page, so LinkedIn is the only place it is read`, 400);
    changed(setLinkedIn(ws.companies, name, read), name);
    return c.json<Followed>(views().find((v) => v.name === name)!);
  });

  // Reads this one company on LinkedIn only from the next check on: its careers link goes (companies.ts setLinkedInOnly).
  // For a careers page the app cannot use. Refused without LinkedIn on for followed companies, as a follow on LinkedIn
  // alone is. `before` is what POST /companies/restore takes, after DELETE ?undo=1, to put the careers link back.
  app.post("/companies/:name/linkedin-only", (c) => {
    const name = c.req.param("name");
    const company = followed().find((f) => f.name === name);
    if (!company) throw new Refused("not_found", `${name} is not followed`, 404);
    if (company.careersUrl === null) throw new Refused("bad_request", `${name} is already read on LinkedIn only`, 400);
    if (!linkedinCompanies()) throw new Refused("bad_request", "reading on LinkedIn needs LinkedIn on in Settings, with the search of followed companies", 409);
    const result = setLinkedInOnly(ws.companies, name);
    changed(result, name);
    const { entry, at } = result as Extract<ListChange, { ok: true }>;
    return c.json<{ company: Followed; before: Unfollowed }>({ company: views().find((v) => v.name === name)!, before: { name, entry, at } });
  });

  // Body: { allow: true | false }. Allows (or stops allowing) reading this one company's pages although its robots.txt
  // asks tools to stay out; the allowance is kept on the company in the follow list, and covers its careers site, and
  // the site its list was found on. The page then looks again, which is a check of its own. Refused while a check runs,
  // since that check has read the list already. A captcha is never passed either way.
  app.post("/companies/:name/robots", async (c) => {
    const name = c.req.param("name");
    const allow = (await body(c) as { allow?: unknown } | null)?.allow;
    if (typeof allow !== "boolean") throw new Refused("bad_request", 'send { "allow": true | false }', 400);
    if (refresh && !refresh.finished) throw new Refused("busy", "a check is running; change this when it is done", 409);
    const company = followed().find((f) => f.name === name);
    if (!company) throw new Refused("not_found", `${name} is not followed`, 404);
    // A company with no careers page has no site to allow: it needs a link first (Change careers link).
    if (company.careersUrl === null) throw new Refused("bad_request", `${name} has no careers page, so there is nothing to allow`, 400);
    const found = getCompanySource(db(), name);
    const origins = [company.careersUrl, ...(found && found.method.kind !== "none" ? [found.method.url] : [])].map((u) => `${new URL(u).origin}/`);
    changed(setRobotsAllowed(ws.companies, name, allow ? { now: new Date(), also: origins } : false), name);
    return c.json<Followed>(views().find((v) => v.name === name)!);
  });

  // Body: { url, done: true | false } or { url, skipped: true | false }. Marks one of the company's register-interest
  // tasks (a form or a mailbox its careers site showed, as the company's `interest` lists it) done or skipped, or takes
  // the mark back. Both are kept: a skip by the task's link, so a new discovery of the same door stays skipped.
  app.post("/companies/:name/interest", async (c) => {
    const name = c.req.param("name");
    const { url, done, skipped } = ((await body(c)) ?? {}) as { url?: unknown; done?: unknown; skipped?: unknown };
    if (typeof url !== "string" || (typeof done === "boolean") === (typeof skipped === "boolean")) {
      throw new Refused("bad_request", 'send { "url": "<the task\'s link>", "done": true | false } or { "url", "skipped": true | false }', 400);
    }
    const view = views().find((v) => v.name === name);
    if (!view) throw new Refused("not_found", `${name} is not followed`, 404);
    if (!view.interest.some((t) => t.url === url)) throw new Refused("not_found", `${name} has no such task`, 404);
    if (typeof done === "boolean") markDoorDone(db(), name, url, done);
    else if (typeof skipped === "boolean") skipInterest(ws.skipped, url, skipped);
    return c.json<Followed>(views().find((v) => v.name === name)!);
  });

  // Body: { entry, at }, as DELETE /companies/:name answered. The company is followed again where it was, as it was
  // written; one followed again meanwhile is left as it is.
  app.post("/companies/restore", async (c) => {
    const sent = await body(c);
    const { entry, at } = typeof sent === "object" && sent !== null ? (sent as Record<string, unknown>) : {};
    if (typeof entry !== "object" || entry === null || typeof at !== "number") {
      throw new Refused("bad_request", 'send { "entry": <the company as it was written>, "at": <its place in the list> }', 400);
    }
    followed();
    const result = refollowCompany(ws.companies, entry, at);
    if (!result.ok) throw new Refused("bad_request", result.errors.join("\n"), 400);
    setUnfollowed(db(), result.company.name, true);
    return c.json<Followed>(views().find((v) => v.name === result.company.name)!);
  });

  // The Tracker: jobs saved from the Inbox and every row of the tracker CSV, read fresh each time (tracked.ts). Each
  // change answers with the item as it is now and a token that takes exactly that change back.
  const track = trackerActions(db);
  const tracking = <T>(work: () => T): T => {
    try {
      return work();
    } catch (err) {
      if (err instanceof BadTracker) throw new Refused("bad_files", err.message, 409);
      if (err instanceof TrackRefused) throw new Refused(err.why === "gone" ? "not_found" : err.why === "changed" ? "changed" : "bad_request", err.message, err.why === "gone" ? 404 : err.why === "changed" ? 409 : 400);
      if (err instanceof IllegalTransition) throw new Refused("changed", err.message, 409);
      throw err;
    }
  };
  // What every change sends along: the item as the page showed it, so one changed elsewhere since is refused.
  const shown = (c: Context, sent: unknown): RowRef => {
    // `source` tells two openings of one company and title apart; a client that leaves it out is not checked on it.
    const source = (sent as { source?: unknown } | null)?.source;
    const ref: RowRef = {
      key: c.req.param("key")!, company: field(sent, "company"), role: field(sent, "role"), from: field(sent, "from"),
      ...(source === null || typeof source === "string" ? { source } : {}),
    };
    if (!ref.role || !ref.from) throw new Refused("bad_request", 'send { "company", "role", "from" } as the Tracker showed the item', 400);
    return ref;
  };
  app.get("/tracker", (c) => c.json<Tracked[]>(tracking(() => trackedList(db()))));

  app.get("/tracker/:key", (c) => {
    const item = tracking(() => trackedDetail(db(), c.req.param("key")));
    if (!item) throw new Refused("not_found", `${c.req.param("key")} is not tracked`, 404);
    return c.json<TrackedDetail>(item);
  });

  // Body: { company, role, from, to }. `to` is a stage's status: "saved" (only from "drafted"), or one the CSV holds.
  app.put("/tracker/:key", async (c) => {
    const sent = await body(c);
    const to = field(sent, "to") as "saved" | TrackerStatus;
    if (to !== "saved" && !TRACKER_STATUSES.includes(to)) throw new Refused("bad_request", `"to" is saved or one of ${TRACKER_STATUSES.join(", ")}`, 400);
    return c.json<TrackChange>(tracking(() => track.move(shown(c, sent), to)));
  });

  // Body: { company, role, from }. "Remove from Tracker": a saved job, or an application not sent yet.
  app.delete("/tracker/:key", async (c) => {
    const sent = await body(c);
    return c.json<TrackChange>(tracking(() => track.remove(shown(c, sent))));
  });

  // Body: { company, role, from, note }, `note` one of { kind: "note", text }, { kind: "followed_up" },
  // { kind: "interview", on: "YYYY-MM-DD" }. Appended to the row's notes in the CSV.
  app.post("/tracker/:key/notes", async (c) => {
    const sent = await body(c);
    return c.json<TrackChange>(tracking(() => track.note(shown(c, sent), trackerNote(sent))));
  });

  // Body: { undo: "<token>" }. Takes one Tracker change back; answers with the item as it is again, if it is tracked.
  app.post("/tracker/undo", async (c) => {
    const token = field(await body(c), "undo");
    return c.json<{ item: Tracked | null }>({ item: tracking(() => track.undo(token)) });
  });

  // The rules that set jobs aside: proposed first, then approved, then rejected (deleted).
  app.get("/rules", (c) => c.json<Rule[]>(listRules(db())));

  // Body: { match: { title?: [...], company?: [...], location?: [...] }, jobId?: "<the job it was made from>" }. A rule
  // the user makes ("Fewer like this"): in use at once. The same match again returns the rule it already made, back
  // in use.
  app.post("/rules", async (c) => {
    const sent = await body(c);
    const match = parseMatch(typeof sent === "object" && sent !== null ? (sent as Record<string, unknown>).match : undefined);
    if (match instanceof Error) throw new Refused("bad_request", match.message, 400);
    return c.json<Rule>(addRule(db(), match, phraseOf(match), field(sent, "jobId") || null), 201);
  });

  // The Preferences screen's read model: the three groups as they are now, and each rule with the jobs it covers.
  app.get("/preferences", (c) => {
    judged();
    relearn();
    return c.json<PreferencesView>(preferencesView(db(), prefs(), listRules(db())));
  });

  // The person has seen every proposal there is now: the dot on Preferences goes.
  app.post("/rules/seen", (c) => {
    markRulesSeen(db());
    return c.body(null, 204);
  });

  // The changes Preferences offers for one Inbox job, each with what it would do to the jobs listed now. `?offer=aside`
  // or `?offer=back` asks for that kind whatever group the job is in now; without it, the kind that fits the job.
  app.get("/preferences/job/:id", (c) => {
    const offer = c.req.query("offer");
    if (offer !== undefined && !(OFFERS as readonly string[]).includes(offer)) throw new Refused("bad_request", `offer must be ${OFFERS.join(" or ")}`, 400);
    return c.json<JobOptions>(jobOptions(db(), prefs(), listRules(db()), followed(), inInbox(c.req.param("id")), offer as Offer | undefined));
  });

  // Body: { title, keep: true | false }. "Bring back" on a title the AI set aside: kept by the person from now on, under
  // any settings, and never put to the AI again. keep false is its Undo. The jobs with that title are tiered again.
  app.post("/titles/keep", async (c) => {
    const sent = await body(c);
    const title = field(sent, "title");
    const keep = typeof sent === "object" && sent !== null ? (sent as Record<string, unknown>).keep : undefined;
    if (!title || typeof keep !== "boolean") throw new Refused("bad_request", "send { title, keep: true | false }", 400);
    ownTitle(db(), title, keep);
    evaluateJobs(db(), prefs(), jobsTitled(db(), title));
    mergeCopies(db());
    return c.body(null, 204);
  });

  // Body: any of { phrase, match, state: "proposed" | "approved" | "rejected", enabled }.
  // Approve, edit, delete (reject), switch on or off, in one change or several.
  app.patch("/rules/:id", async (c) => {
    const change = ruleChange(await body(c));
    const rule = updateRule(db(), Number(c.req.param("id")), change);
    if (!rule) throw new Refused("not_found", `no rule ${c.req.param("id")}`, 404);
    return c.json<Rule>(rule);
  });

  // Settings: the scoring choice, the schedule, the browser window, LinkedIn and the filters, as preferences.json has them.
  // The followed companies read for the person's places only (db placesAsked): a change of places reaches them at their
  // next look. A companies file that cannot be read counts none, and Companies says what is wrong with it.
  const readForPlaces = () => {
    const c = loadCompanies(ws.companies, "followed");
    return c.ok ? placesAsked(db(), c.companies.map((f) => sourceName(f.name))) : 0;
  };
  app.get("/settings", (c) => c.json<SettingsView>(settingsView(prefs(), deps.installed(), readForPlaces())));

  // Body: any of { scoring, schedule, browser, linkedin, telegram, filters } (filters may be partial). Merged into
  // preferences.json and checked before it is written; a new schedule also moves the installed scheduled task. A filter
  // change answers with what it did to the jobs listed now.
  // Body: { channel } (a username or a t.me link). What the channel's newest posts give, before it is added; adding is
  // the PUT below, which the page and the agent's command send unless the channel cannot be read at all.
  app.post("/settings/telegram/check", async (c) => {
    const name = channelName(field(await body(c), "channel"));
    if (!name) throw new Refused("bad_request", "send { \"channel\": \"<username or t.me link>\" }: a channel username is 5 to 32 letters, digits or _", 400);
    return c.json<ChannelCheck>(await deps.channelCheck(ws)(name));
  });

  app.put("/settings", async (c) => {
    let change;
    try {
      change = parseChange(await body(c));
    } catch (err) {
      if (err instanceof BadChange) throw new Refused("bad_request", err.message, 400);
      throw err;
    }
    const before = change.filters || change.schedule ? loadPreferences(ws.prefs) : null;
    let saved: Preferences;
    try {
      saved = applyChange(ws.prefs, change);
    } catch (err) {
      if (err instanceof BadChange || err instanceof SyntaxError) throw new Refused("bad_files", err.message, 409);
      throw err;
    }
    // A filter change applies to the jobs already stored, not only to the next check's.
    if (change.filters) syncVerdicts(db(), saved);
    // The file is the save; Task Scheduler follows in the background, and Status.schedule says when it has.
    // A pause is read by the scheduled run itself, so pausing or resuming leaves Task Scheduler alone.
    if (change.schedule && !(before?.ok && sameTask(before.prefs.schedule, saved.schedule))) applySchedule();
    const effect = before?.ok && change.filters ? effectOfSave(db(), before.prefs, saved, listRules(db())) : null;
    return c.json<SettingsSaved>({ ...settingsView(saved, deps.installed(), readForPlaces()), effect });
  });

  // Body: { lang }. The language chosen in Settings, saved where /setup keeps it so the launcher and the scheduled
  // check use it too. `saved` is false before setup has finished: the page keeps the choice on its own until then.
  app.put("/language", async (c) => {
    const lang = ((await body(c)) as { lang?: unknown } | null)?.lang;
    if (lang !== "en" && lang !== "ar") throw new Refused("bad_request", "lang must be en or ar", 400);
    return c.json({ saved: saveLanguage(markerPath(ws), lang) });
  });

  // The models a scoring runtime offers, listed live from its CLI.
  app.get("/models/:runtime", async (c) => {
    const runtime = c.req.param("runtime") as Runtime;
    if (!RUNTIMES.includes(runtime)) throw new Refused("bad_request", `runtime must be ${RUNTIMES.join(" or ")}`, 400);
    const models = await deps.models(runtime);
    return c.json<ModelList>({ installed: models !== null, models: models ?? [] });
  });

  // The looks for a newer version share profile/update_notice.json, so they wait for each other: one look is made, and a
  // release is told once for each start of the app.
  const told: Told = { tag: null };
  let updateQueue: Promise<unknown> = Promise.resolve();
  const inTurn = <T>(work: () => Promise<T>): Promise<T> => {
    const mine = updateQueue.then(work);
    updateQueue = mine.catch(() => {});
    return mine;
  };

  // Check for updates: looks now and compares as the toast does, and changes nothing of the app. The update itself is the
  // person's AI agent's.
  app.post("/update/check", async (c) => {
    const found = await inTurn(() => checkForUpdate(ws.updateNotice, deps.updates, told)).catch((): UpdateCheck => ({ state: "unknown", why: "offline" }));
    return c.json<UpdateCheck>(found);
  });

  // The newer release to tell the person about, once each start (one look a day at most, a look that fails shows nothing), and the
  // newer release this copy has not installed, for Settings and its dot.
  app.get("/update/notice", async (c) => {
    const answer = await inTurn(async (): Promise<UpdateNotice> => ({
      notice: await updateNotice(ws.updateNotice, deps.updates, told),
      known: await knownUpdate(ws.updateNotice, deps.updates),
    })).catch((): UpdateNotice => ({ notice: null, known: null }));
    return c.json<UpdateNotice>(answer);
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
    resume: resumeTexts,
    // Until the quiet work a check leaves for after its end is over, for a command that closes the app when it is done.
    settled: () => lateWork,
    close() {
      closed = true;
      stopWatching();
      clearInterval(scheduleTimer);
      clearTimeout(lookAgain);
      clearTimeout(firstPickUp);
      store?.db.close();
      store = null;
    },
  };
}
