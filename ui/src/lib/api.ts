// The UI's only door to the server. Reads go through TanStack Query; one event
// stream tells the query cache when the user's files change, from this page or
// from anywhere else, and carries refresh progress.
import type { ChannelCheck } from "../../server/telegram.ts";
import type { QueryClient } from "@tanstack/react-query";
import type {
  Activity, ApiErrorBody, ApiErrorCode, AsideCount, AsidePage, CompanySuggestion, FailReason, Followed, FollowedCompany, InboxDetail, InboxEntry, InboxGroups, InboxView, JobState, LiveEvent,
  ModelList, ModelOption, RefreshRun, ScoringProblem, ScoringQueue, ScoringRun, SettingsSaved, SettingsView, SkipReason, Status, StatusChange, SuggestionsView, Task,
  TaskStart, TrackChange, Tracked, TrackedDetail, TrackerNote, TranslateOutcome, Unfollowed, UpdateCheck, UpdateNotice,
} from "../../server/api.ts";
import type { Apply, Effect, GroupCounts, JobOptions, Offer, Option, PreferencesView, RuleView, What } from "../../server/changes.ts";
import type { Failure, ProgramOnly, SetAside, SilentMerge, TextState } from "../../server/db/index.ts";
import type { Ending, HistoryEntry, Stage, TrackerStatus } from "../../server/tracker.ts";
import type { Filters, SettingsChange } from "../../server/settings.ts";
import type { Runtime } from "../../server/scoring/runtimes.ts";
import type { MatchField, Rule, RuleMatch, RuleState } from "../../server/less.ts";
import type { ProposeOutcome } from "../../server/run.ts";
import type { Recheck, RecheckGroup, RecheckId } from "../../server/recheck.ts";
import type { Lang } from "./format.ts";

export type {
  Activity, AsideCount, AsidePage, CompanySuggestion, FailReason, Failure, Followed, FollowedCompany, InboxDetail, InboxEntry, InboxGroups, InboxView, JobState, RefreshRun, ScoringProblem, ScoringQueue,
  ScoringRun, SetAside, SilentMerge, SkipReason, Status, StatusChange, SuggestionsView, Task, TaskStart, TextState, TranslateOutcome, Unfollowed,
};
export type { Filters, ModelList, ModelOption, Runtime, SettingsChange, SettingsSaved, SettingsView, UpdateCheck, UpdateNotice };
export type { Apply, Effect, GroupCounts, JobOptions, MatchField, Offer, Option, PreferencesView, RuleMatch, RuleView, What };
export type { Ending, HistoryEntry, Stage, TrackChange, Tracked, TrackedDetail, TrackerNote, TrackerStatus };
export type { ProposeOutcome, Rule };
export type { Recheck, RecheckGroup, RecheckId };

export class ApiError extends Error {
  constructor(readonly code: ApiErrorCode | "offline", message: string) {
    super(message);
    this.name = "ApiError";
  }
}

// Reads under way are given up when the page is left (connectLive), as the stream is closed: Chrome keeps a page left
// for Back with its requests open, and a server that does not answer would hold the connections the next page loads on.
let reads = new AbortController();

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api${path}`, init?.method ? init : { ...init, signal: reads.signal });
  } catch (err) {
    throw new ApiError("offline", String(err));
  }
  if (res.status === 204) return null as T;
  if (res.ok) return (await res.json()) as T;
  const body = (await res.json().catch(() => null)) as ApiErrorBody | null;
  throw new ApiError(body?.code ?? "bad_request", body?.error ?? `${res.status} ${res.statusText}`);
}

const post = <T>(path: string, body?: unknown) =>
  call<T>(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });

export const STATUS_KEY = ["status"] as const;

export function getStatus(): Promise<Status> {
  return call<Status>("/status");
}

export const COMPANIES_KEY = ["companies"] as const;

export function getCompanies(): Promise<Followed[]> {
  return call<Followed[]>("/companies");
}

// What the last search for companies to follow found, kept by the server; null before the first search. A new search
// is the "suggest" task.
export const SUGGESTIONS_KEY = ["suggestions"] as const;

export function getSuggestions(): Promise<SuggestionsView | null> {
  return call<SuggestionsView | null>("/suggestions");
}

// Skips a suggested company, so no later search suggests it again, or takes the skip back.
export function skipSuggestion(name: string, skipped: boolean): Promise<SuggestionsView | null> {
  return post<SuggestionsView | null>("/suggestions/skip", { name, skipped });
}

// Stops following a company, which is then never suggested again. The answer is what `refollowCompany` takes to put
// it back as it was: the Undo. `undo` takes back a follow just made instead, and leaves the company suggestible.
export function unfollowCompany(name: string, { undo = false }: { undo?: boolean } = {}): Promise<Unfollowed> {
  return call<Unfollowed>(`/companies/${encodeURIComponent(name)}${undo ? "?undo=1" : ""}`, { method: "DELETE" });
}

// Gives a followed company another name. Refused as `taken` when another followed company has it, and as `busy`
// while a check is reading the companies.
export function renameCompany(name: string, to: string): Promise<Followed> {
  return call<Followed>(`/companies/${encodeURIComponent(name)}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: to }) });
}

// Allows (or stops allowing) reading one company's pages although its robots.txt asks tools to stay out. Refused as
// `busy` while a check is running.
export function allowRobots(name: string, allow: boolean): Promise<Followed> {
  return post<Followed>(`/companies/${encodeURIComponent(name)}/robots`, { allow });
}

// Marks one of a company's register-interest tasks (a form or a mailbox, by its link) done or skipped, or takes the mark back.
export function markInterest(name: string, url: string, change: { done: boolean } | { skipped: boolean }): Promise<Followed> {
  return post<Followed>(`/companies/${encodeURIComponent(name)}/interest`, { url, ...change });
}

// Reads one company on LinkedIn too (true) or on its careers page only (false), from the next check on.
export function setLinkedInRead(name: string, read: boolean): Promise<Followed> {
  return post<Followed>(`/companies/${encodeURIComponent(name)}/linkedin`, { read });
}

// Reads one company on LinkedIn only from the next check on: its careers link goes. `before` puts it back as it was,
// through unfollowCompany(name, { undo: true }) then refollowCompany(before).
export function setLinkedInOnly(name: string): Promise<{ company: Followed; before: Unfollowed }> {
  return post<{ company: Followed; before: Unfollowed }>(`/companies/${encodeURIComponent(name)}/linkedin-only`, {});
}

export function refollowCompany({ entry, at }: Unfollowed): Promise<Followed> {
  return post<Followed>("/companies/restore", { entry, at });
}

// The Inbox read model: main and lower matches, and how many jobs are set aside.
export const INBOX_KEY = ["inbox"] as const;

export function getInbox(): Promise<InboxView> {
  return call<InboxView>("/inbox/groups");
}

// What an earlier version hid or lost, offered once after an update (server/recheck.ts); null when there is nothing.
export const RECHECK_KEY = ["recheck"] as const;

export function getRecheck(): Promise<Recheck | null> {
  return call<Recheck | null>("/recheck");
}

export function runRecheck(groups: readonly RecheckId[]): Promise<Recheck | null> {
  return post<Recheck | null>("/recheck/run", { groups, lang: uiLang() });
}

export function answerRecheck(answer: "later" | "never" | null): Promise<Recheck | null> {
  return post<Recheck | null>("/recheck/answer", { answer });
}

// Set aside, a page at a time, narrowed as the list is by the search and the programmes filter. Under INBOX_KEY, so
// whatever makes the Inbox stale makes its pages stale too.
export const ASIDE_KEY = [...INBOX_KEY, "aside"] as const;
export type AsideFilter = { query: string; only: ProgramOnly | null };
export const asideKey = (filter: AsideFilter) => [...ASIDE_KEY, filter] as const;

export function getAside({ query, only }: AsideFilter, offset: number): Promise<AsidePage> {
  const ask = new URLSearchParams({ offset: String(offset) });
  if (query.trim()) ask.set("q", query.trim());
  if (only) ask.set("only", only);
  return call<AsidePage>(`/inbox/aside?${ask}`);
}

const jobPath = (id: string) => `/jobs/${encodeURIComponent(id)}`;
export const jobKey = (id: string) => ["job", id] as const;

// A Telegram job's saved picture, served by the app (never Telegram's own link).
export const picturePath = (id: string) => `/api${jobPath(id)}/picture`;

export function getJob(id: string): Promise<InboxDetail> {
  return call<InboxDetail>(jobPath(id));
}

// Opening a job marks it read; "Mark as unread" takes that back.
export function markSeen(id: string): Promise<null> {
  return post<null>(`${jobPath(id)}/seen`);
}

export function markUnseen(id: string): Promise<null> {
  return call<null>(`${jobPath(id)}/seen`, { method: "DELETE" });
}

export function setJobStatus(id: string, change: StatusChange): Promise<null> {
  return post<null>(`${jobPath(id)}/status`, change);
}

// "These are different jobs": a job merged into another without asking is listed on its own again. `joinMerged` is
// its Undo.
export function splitMerged(id: string): Promise<null> {
  return call<null>(`${jobPath(id)}/merge`, { method: "DELETE" });
}

export function joinMerged(id: string, into: string, kind: SilentMerge): Promise<null> {
  return call<null>(`${jobPath(id)}/merge`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ into, kind }) });
}

// The page's language, set with its `lang` attribute by LangProvider. Scoring writes its summaries in it.
const uiLang = (): Lang => (typeof document !== "undefined" && document.documentElement.lang === "ar" ? "ar" : "en");

// Where scoring stands for every Inbox job without a score: queued, waiting for posting text, or failed with a reason.
export const SCORE_KEY = ["score"] as const;

export function getScoreQueue(): Promise<ScoringQueue> {
  return call<ScoringQueue>("/score");
}

// Scores `ids`, or without them the whole queue. A run already going takes them next.
export function startScoring(ids?: string[]): Promise<ScoringRun> {
  return post<ScoringRun>("/score", { lang: uiLang(), ...(ids ? { ids } : {}) });
}

// Asks the scoring run going to stop after the batch in flight is saved.
export function stopScoring(): Promise<ScoringRun> {
  return post<ScoringRun>("/score/stop", {});
}

// Starts a check ("Find new jobs"), or joins the one running. Its progress arrives as Status.activity. `again` sends the
// LinkedIn searches the last check left out ("Read LinkedIn again").
export function startRefresh(company?: string, days?: 7 | 14 | 30, again?: true): Promise<RefreshRun> {
  return post<RefreshRun>("/refresh", { company, lang: uiLang(), days, again });
}

// Background work (a translation, a company search), followed through the "task" events, which land in this list.
// Screens start and read it through lib/tasks.ts.
export const TASKS_KEY = ["tasks"] as const;

export function getTasks(): Promise<Task[]> {
  return call<Task[]>("/tasks");
}

export function startTask(start: TaskStart): Promise<Task> {
  return post<Task>("/tasks", start);
}

// A task this run of the server, told apart from the same id after a restart.
export const tagOf = (task: Task) => `${task.id}:${task.startedAt}`;

// A posting in the page's language: the "translate" task for one job.
export const translateTask = (id: string, lang: Lang): TaskStart => ({ kind: "translate", id, lang });
export const translateKey = (id: string, lang: Lang) => `translate:${id}:${lang}`;

// The Tracker: jobs saved from the Inbox and the applications in the tracker file, as one list.
export const TRACKER_KEY = ["tracker"] as const;

export function getTracker(): Promise<Tracked[]> {
  return call<Tracked[]>("/tracker");
}

const trackedPath = (key: string) => `/tracker/${encodeURIComponent(key)}`;
export const trackedKey = (key: string) => ["tracked", key] as const;

// One tracked item with its job's posting text.
export function getTracked(key: string): Promise<TrackedDetail> {
  return call<TrackedDetail>(trackedPath(key));
}

// Every change sends the item as the page shows it, so one changed elsewhere meanwhile is refused instead of
// overwritten, and answers with the item as it is now and a token for `undoTracked`.
const shown = (item: Tracked) => ({ company: item.company, role: item.role, from: item.status });
const json = (method: string, body: unknown): RequestInit => ({ method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

export function moveTracked(item: Tracked, to: "saved" | TrackerStatus): Promise<TrackChange> {
  return call<TrackChange>(trackedPath(item.key), json("PUT", { ...shown(item), to }));
}

// "Remove from Tracker": the job is set aside in the Inbox, where it can be brought back.
export function removeTracked(item: Tracked): Promise<TrackChange> {
  return call<TrackChange>(trackedPath(item.key), json("DELETE", shown(item)));
}

export function noteTracked(item: Tracked, note: TrackerNote): Promise<TrackChange> {
  return call<TrackChange>(`${trackedPath(item.key)}/notes`, json("POST", { ...shown(item), note }));
}

export function undoTracked(undo: string): Promise<{ item: Tracked | null }> {
  return post<{ item: Tracked | null }>("/tracker/undo", { undo });
}

export const SETTINGS_KEY = ["settings"] as const;

export function getSettings(): Promise<SettingsView> {
  return call<SettingsView>("/settings");
}

// Saves at once. A change to what jobs the user wants answers with what it did to the jobs listed now.
// The page's language, saved for the launcher and the scheduled check as well as this browser.
export function saveLanguage(lang: "en" | "ar"): Promise<{ saved: boolean }> {
  return call<{ saved: boolean }>("/language", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ lang }) });
}

// What a Telegram channel's newest posts give, before it is added.
export function checkChannel(channel: string): Promise<ChannelCheck> {
  return post<ChannelCheck>("/settings/telegram/check", { channel });
}

export function saveSettings(change: SettingsChange): Promise<SettingsSaved> {
  return call<SettingsSaved>("/settings", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(change) });
}

// The Preferences screen's own numbers: the three groups as they are now, and each rule with the jobs it covers.
export const PREFERENCES_KEY = ["preferences"] as const;

export function getPreferences(): Promise<PreferencesView> {
  return call<PreferencesView>("/preferences");
}

// The changes offered for one Inbox job ("Fewer like this"), each with what it would do. `offer` asks for the same
// kind of change again after one was made, so the other rows' counts stay true.
export const jobOptionsKey = (id: string) => ["job-options", id] as const;

export function getJobOptions(id: string, offer?: Offer): Promise<JobOptions> {
  return call<JobOptions>(`/preferences/job/${encodeURIComponent(id)}${offer ? `?offer=${offer}` : ""}`);
}

export const modelsKey = (runtime: Runtime) => ["models", runtime] as const;

export function getModels(runtime: Runtime): Promise<ModelList> {
  return call<ModelList>(`/models/${runtime}`);
}

// Fetches and compares only: whether a newer version is out. The update itself is the person's AI agent's.
export function checkUpdate(): Promise<UpdateCheck> {
  return post<UpdateCheck>("/update/check");
}

// The newer release to tell the person about once (`notice`), and the newer release this copy has not installed (`known`).
// The server looks at most once a day, keeps the answer, and gives `notice` only the first time it is asked after the
// release is found.
export const UPDATE_NOTICE_KEY = ["update-notice"] as const;

export function getUpdateNotice(): Promise<UpdateNotice> {
  return call<UpdateNotice>("/update/notice");
}

export const RULES_KEY = ["rules"] as const;

export function getRules(): Promise<Rule[]> {
  return call<Rule[]>("/rules");
}

// Asks the AI chosen for scoring to turn the removed jobs it has not seen into proposed rules: the "propose" task.
export const PROPOSE_TASK: TaskStart = { kind: "propose" };
export const PROPOSE_KEY = "propose";

// A rule the user makes from a job: in use at once.
export function addRule(match: RuleMatch, jobId?: string): Promise<Rule> {
  return post<Rule>("/rules", { match, jobId });
}

// Keeps a title the AI set aside, from now on; keep false is its Undo.
export function keepTitle(title: string, keep: boolean): Promise<null> {
  return post<null>("/titles/keep", { title, keep });
}

// `rejected` deletes a rule; Undo sends back the state it had.
export type RuleChange = Partial<Pick<Rule, "phrase" | "match" | "enabled">> & { state?: RuleState };

export function changeRule(id: number, change: RuleChange): Promise<Rule> {
  return call<Rule>(`/rules/${id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(change) });
}

// The person has seen the proposals there are now: the dot on Preferences goes.
export function markRulesSeen(): Promise<null> {
  return post<null>("/rules/seen");
}

const listeners = new Set<(event: LiveEvent) => void>();
// Called when the stream comes back after a gap, in which events were missed.
const resumed = new Set<() => void>();
let stream: EventSource | null = null;

// Whether the app answers. The stream reconnects by itself within a few seconds of a restart; one that stays down
// longer means the app was closed, and what the page last heard about work under way is no longer true.
const UNREACHABLE_AFTER_MS = 5000;
let reachable = true;
let lost: ReturnType<typeof setTimeout> | null = null;
const reachListeners = new Set<() => void>();
function setReachable(next: boolean) {
  if (lost) clearTimeout(lost);
  lost = null;
  if (reachable === next) return;
  reachable = next;
  for (const l of reachListeners) l();
}
export const isReachable = () => reachable;
export function onReachable(listener: () => void): () => void {
  reachListeners.add(listener);
  return () => void reachListeners.delete(listener);
}

function connect(): EventSource {
  if (stream) return stream;
  const source = new EventSource("/api/events");
  let dropped = false;
  source.onmessage = (m) => {
    const event = JSON.parse(m.data as string) as LiveEvent;
    for (const l of listeners) l(event);
  };
  source.onerror = () => {
    dropped = true;
    lost ??= setTimeout(() => setReachable(false), UNREACHABLE_AFTER_MS);
  };
  source.onopen = () => {
    setReachable(true);
    if (dropped) for (const r of resumed) r();
    dropped = false;
  };
  stream = source;
  return source;
}

// A page being left closes its stream: the browser allows six connections per
// server, and pages kept for Back would each hold one open.
if (typeof window !== "undefined") {
  window.addEventListener("pagehide", () => {
    stream?.close();
    stream = null;
    if (lost) clearTimeout(lost);
    lost = null;
  });
  window.addEventListener("pageshow", (e) => {
    if (!e.persisted || listeners.size === 0) return;
    connect();
    for (const r of resumed) r();
  });
}

function listen(fn: (event: LiveEvent) => void): () => void {
  listeners.add(fn);
  connect();
  return () => listeners.delete(fn);
}

// What the page has heard so far that decides what the next event makes stale: how many sources the check under way has
// read, and the phase the last activity event was in.
export type Heard = { read: number; phase: Activity["phase"] };
export const HEARD_NOTHING: Heard = { read: 0, phase: "idle" };

// The reads an event makes stale, beyond what it lays into the cache itself: every read, or the ones under these keys.
// A file change, or a scoring run's end, changes anything. A source read changes the companies' health. A check's end,
// and the whole action reaching done (check, posting texts, scores), change the Inbox, the status, the scoring queue
// and what the "check again" card says as well: the file watcher can miss them, and nothing else refetches.
export function staleAfter(e: LiveEvent, heard: Heard): { stale: "all" | readonly (readonly string[])[]; heard: Heard } {
  const ended = [INBOX_KEY, STATUS_KEY, SCORE_KEY, RECHECK_KEY];
  switch (e.type) {
    case "changed":
      return { stale: "all", heard };
    case "scoring":
      return { stale: e.run.finished ? "all" : [], heard };
    case "activity":
      return { stale: e.activity.phase === "done" && heard.phase !== "done" ? ended : [], heard: { ...heard, phase: e.activity.phase } };
    case "refresh": {
      const done = e.run.sources.filter((s) => s.state === "done").length;
      if (e.run.finished) return { stale: [COMPANIES_KEY, ...ended], heard: { ...heard, read: 0 } };
      return { stale: done !== heard.read ? [COMPANIES_KEY] : [], heard: { ...heard, read: done } };
    }
    default:
      return { stale: [], heard };
  }
}

// Keeps the query cache in step with the server: progress lands in the status without a refetch, and what an event makes
// stale is refetched (staleAfter). A stream that comes back after a gap (server restart, page restored from Back), or a
// page shown again after it was hidden, refetches everything: events may have been missed meanwhile.
export function connectLive(client: QueryClient): () => void {
  let heard = HEARD_NOTHING;
  const stop = listen((e) => {
    lay(client, e);
    const next = staleAfter(e, heard);
    heard = next.heard;
    if (next.stale === "all") void client.invalidateQueries();
    else for (const queryKey of next.stale) void client.invalidateQueries({ queryKey });
  });
  const refetch = () => void client.invalidateQueries();
  resumed.add(refetch);
  const shown = () => document.visibilityState === "visible" && refetch();
  document.addEventListener("visibilitychange", shown);
  // The queries go back to how they were before they asked, so a page restored from Back shows them loading, not failed,
  // and asks again (resumed).
  const left = () => {
    void client.cancelQueries();
    reads.abort();
    reads = new AbortController();
  };
  window.addEventListener("pagehide", left);
  return () => {
    stop();
    resumed.delete(refetch);
    document.removeEventListener("visibilitychange", shown);
    window.removeEventListener("pagehide", left);
  };
}

// What an event carries, laid into the cache as it is.
function lay(client: QueryClient, e: LiveEvent): void {
  switch (e.type) {
    case "changed":
      return;
    case "scoring":
      return void client.setQueryData<Status>(STATUS_KEY, (s) => s && { ...s, scoring: { ...s.scoring, run: e.run } });
    case "activity":
      return void client.setQueryData<Status>(STATUS_KEY, (s) => s && { ...s, activity: e.activity });
    case "texts":
      return void client.setQueryData<Status>(STATUS_KEY, (s) => s && { ...s, texts: e.run });
    case "schedule":
      return void client.setQueryData<Status>(STATUS_KEY, (s) => s && { ...s, schedule: e.schedule, nextRun: e.schedule.nextRun });
    case "refresh":
      return void client.setQueryData<Status>(STATUS_KEY, (s) => s && { ...s, refresh: e.run });
    case "task": {
      // The latest task under each key replaces the one before it. A list not read yet is left to its first read, so
      // one event never stands in for the tasks already running.
      if (client.getQueryData(TASKS_KEY)) client.setQueryData<Task[]>(TASKS_KEY, (list) => list && [e.task, ...list.filter((t) => t.key !== e.task.key)]);
      else void client.invalidateQueries({ queryKey: TASKS_KEY });
      // A finished search is the new list of suggestions; a follow or a new link changed the followed companies.
      if (e.task.kind === "suggest" && e.task.finished?.ok) client.setQueryData<SuggestionsView | null>(SUGGESTIONS_KEY, e.task.finished.result);
      if (e.task.kind === "follow" && e.task.finished?.ok && e.task.finished.result.kind === "followed") {
        // The company just followed leaves the suggestions at once, ahead of the server's own list.
        const { name, careersUrl } = e.task.finished.result;
        client.setQueryData<SuggestionsView | null>(SUGGESTIONS_KEY, (found) => found && { ...found, suggestions: found.suggestions.filter((s) => s.name !== name && (careersUrl === null || s.careersUrl !== careersUrl)) });
      }
      if ((e.task.kind === "follow" || e.task.kind === "relink") && e.task.finished) {
        void client.invalidateQueries({ queryKey: COMPANIES_KEY });
        void client.invalidateQueries({ queryKey: SUGGESTIONS_KEY });
      }
    }
  }
}
