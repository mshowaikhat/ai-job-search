// Refresh: runs one job source, stores what it found, and records the run.
// No AI: hard filters and dedup are code, and a broken source is flagged
// rather than failing silently.
import {
  addLikelyPairs, answeredPairs, companyAliases, dedupJobs, differentPairs, evaluateJobs, finishRun, getFilterResult, inboxJobs, lastSearched,
  markSearched, mergeCopies, sourceRuns, startRun, syncVerdicts, upsertJob, type JobInput, type RunCounts, type SourceRun, type Store,
} from "./db/index.ts";
import { likelyDuplicates } from "./dedup.ts";
import { slowError } from "./discover/failure.ts";
import { BROWSERS_AT_ONCE } from "./fetch/ladder.ts";
import type { ReadHow } from "./fetch/read.ts";
import type { Preferences } from "./prefs.ts";

// `work`'s answer, or `timeUp()`'s once `ms` have passed without one; `work` alone when there is no limit.
async function within<T>(ms: number | undefined, work: Promise<T>, timeUp: () => T): Promise<T> {
  if (ms === undefined) return work;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(timeUp()), ms);
  });
  try {
    return await Promise.race([work, limit]);
  } finally {
    clearTimeout(timer);
  }
}

// How far back a source is asked to look. `hours` gives each LinkedIn search its own window by its key (linkedin.ts
// searchKey), from when it last ran (searchHours); left out (the suggestions run, a window the person chose), every
// search looks back `days`.
export interface Window {
  days: number;
  hours?: (key: string) => number;
}

// `warnings` name parts of the source that failed while the rest worked,
// such as one company's board. `read` counts every posting the source read when it stored only some of them; left
// out, it is the postings' count. `how` says how the source was read and why, for the run's record. `searched` keys the
// LinkedIn searches that ended without an error, which are marked as run once their jobs are stored.
export type SourceResult =
  // `inPlaces`: the board itself was asked for the user's places, so every posting is in one of them (ats-search --place).
  | { kind: "ok"; postings: JobInput[]; warnings?: string[]; read?: number; how?: ReadHow; searched?: string[]; inPlaces?: true }
  | { kind: "error"; message: string; how?: ReadHow };

export interface Source {
  name: string;
  // How many searches one run makes (LinkedIn: one per role and place, and per company by name); 1 when left out.
  // A getter may answer later than the plan does: it is read again as the run starts, after the sources before it ran.
  readonly searches?: number;
  // The LinkedIn searches this check leaves out, because each ran within the last hour (run.ts planRefresh).
  readonly leftOut?: number;
  // `onSearch` hears each search the run finishes, so a check's progress moves while one source runs long.
  run(window: Window, onSearch?: () => void): Promise<SourceResult>;
  // Looks for the source again after a run that needs attention. True when it
  // found a different way to read it, and the run is then tried once more.
  rediscover?(): Promise<boolean>;
  // How long one read may take, its second look and second try included; no limit when left out. A read past it ends
  // as "took too long" and stores nothing, and the check goes on without it.
  readonly capMs?: number;
  // The lane a followed company's read waits its turn in (refreshAll). A source without one starts at once.
  readonly lane?: Lane;
  // A followed company's jobs on LinkedIn, read beside its careers page. It is asked as the run starts and waits its
  // turn in LinkedIn's queue (linkedin.ts linkedinQueue) without holding the lane or counting against `capMs`: the
  // careers read ends and frees both, and LinkedIn's jobs are added to the run when they come (withLinkedIn).
  linkedin?(window: Window): Promise<SourceResult>;
}

// A check reads followed companies in two lanes, each a few at a time, and never more than PER_HOST at once from one
// host. `light`: a job system's reader or a plain request, which costs the computer little, so several go at once.
// `browser`: a page the hidden browser reads, which holds a browser's memory for up to a minute, so at most three.
// `host` is the site the read asks, null when it asks none of its own.
export type Lane = { kind: "light" | "browser"; host: string | null };

// Six readers at once: a reader is one ats-search process waiting on a job system's answer (8 to 11 s on the owner's
// press), so 120 of them, the readers of 200 followed companies, take about 120 × 10 s / 6 = 200 s. The browser lane
// reads as many companies as there may be hidden browsers open (ladder.ts).
export const AT_ONCE: Record<Lane["kind"], number> = { light: 6, browser: BROWSERS_AT_ONCE };
// Two at once from one host: Greenhouse serves every company's board from one host, and a site that sees more from one
// computer may refuse it.
export const PER_HOST = 2;

// Writes one line as a step of a check starts and returns the function that writes its end, each with the time, so the
// server's log shows where a check's minutes went. `said` is what the step did.
export function step(name: string, log: (line: string) => void = console.log): (said?: string) => void {
  const started = new Date();
  log(`${started.toISOString()} ${name}: started`);
  return (said) => {
    const ended = new Date();
    log(`${ended.toISOString()} ${name}: ended after ${((ended.getTime() - started.getTime()) / 1000).toFixed(1)}s${said ? `, ${said}` : ""}`);
  };
}

// What a source's read came to, for its step's last line.
export const reportLine = (r: RunReport): string =>
  r.outcome === "error" ? `error: ${r.error}` : `${r.fetched} fetched, ${r.new} new`;

export const DAY_OVERRIDES = [7, 14, 30] as const;
export type DaysOverride = (typeof DAY_OVERRIDES)[number];

const DAY_MS = 86_400_000;
const OVERLAP_DAYS = 2;
const MIN_DAYS = 2;
const MAX_DAYS = 30;
const FIRST_RUN_DAYS = 14;

// From the last successful run, with two days of overlap, kept between 2 and
// 30 days. 14 days when the source never succeeded. A posting with no date is
// judged by when it was first seen: it is new once, then merges.
export function windowFor(lastSuccess: Date | null, now: Date, override?: DaysOverride): Window {
  if (override) return { days: override };
  if (!lastSuccess) return { days: FIRST_RUN_DAYS };
  const days = Math.ceil((now.getTime() - lastSuccess.getTime()) / DAY_MS) + OVERLAP_DAYS;
  return { days: Math.min(MAX_DAYS, Math.max(MIN_DAYS, days)) };
}

const HOUR_MS = 3_600_000;
const OVERLAP_HOURS = 24;

// One LinkedIn search's window, in whole hours: from when it last ran and its jobs were stored, a day more, up to
// MAX_DAYS. FIRST_RUN_DAYS for a search never run, such as a role added since the last check.
export function searchHours(lastOk: Date | null, now: Date): number {
  if (!lastOk) return FIRST_RUN_DAYS * 24;
  return Math.min(MAX_DAYS * 24, Math.max(0, Math.ceil((now.getTime() - lastOk.getTime()) / HOUR_MS)) + OVERLAP_HOURS);
}

const isOk = (run: SourceRun): run is Extract<SourceRun, { outcome: "ok" }> => run.outcome === "ok";

// True when the last finished run errored, or found nothing where the
// successful run before it found something. `runs` is oldest first.
export function needsAttention(runs: readonly SourceRun[]): boolean {
  const finished = runs.filter((r) => r.outcome !== null);
  const last = finished.at(-1);
  if (!last) return false;
  if (last.outcome === "error") return true;
  // A careers page that says it lists no jobs is an empty list, not a source gone wrong: looking for it again would
  // crawl the site for nothing.
  if (last.how?.empty) return false;
  const previous = finished.slice(0, -1).findLast(isOk);
  // A read where LinkedIn gave the jobs and the careers page none is a careers page that gave nothing.
  if (isOk(last) && last.how?.linkedin && last.fetched === 0) return true;
  return isOk(last) && last.fetched === 0 && previous !== undefined && previous.fetched > 0;
}

// `likelyPairs` counts the pairs this run queued for the user; `silentMerges` the jobs it merged without asking.
type Outcome =
  | ({ outcome: "ok"; likelyPairs: number; silentMerges: number; warnings: string[]; how?: ReadHow } & RunCounts)
  | { outcome: "error"; error: string; how?: ReadHow };
export type RunReport = { source: string; window: Window; needsAttention: boolean; rediscovered: boolean } & Outcome;

// Stores a source's postings, judges the new ones, merges the copies no one needs to be asked about, and queues the
// pairs that stay uncertain. `fetched` counts what the source read, before it left out postings the gate sets aside.
function storePostings(store: Store, postings: readonly JobInput[], fetched: number, prefs: Preferences): RunCounts & { likelyPairs: number; silentMerges: number } {
  // A Settings change since the last run applies to the stored jobs first.
  syncVerdicts(store, prefs);
  const seen = new Set<string>();
  const added: string[] = [];
  const counts = { fetched, new: 0, merged: 0, hidden: 0 };
  for (const posting of postings) {
    const { id, created } = upsertJob(store, posting);
    seen.add(id);
    if (created) added.push(id);
    else counts.merged++;
  }
  evaluateJobs(store, prefs, added);
  counts.new = added.length;
  counts.hidden = added.filter((id) => getFilterResult(store, id).failed.length > 0).length;
  const silent = mergeCopies(store);
  // Likely pairs form only within one company, so pairing every stored job and keeping the pairs that touch this run
  // covers the company's older jobs. Only jobs the Inbox lists are paired: a set-aside job never asks.
  const listed = new Set(inboxJobs(store).map((j) => j.id));
  const pairs = likelyDuplicates(dedupJobs(store).filter((j) => listed.has(j.id)), companyAliases(store), answeredPairs(store))
    .filter(([a, b]) => seen.has(a) || seen.has(b));
  return { ...counts, likelyPairs: addLikelyPairs(store, pairs), silentMerges: silent };
}

// Stores a source's postings and marks its LinkedIn searches as run at `at`, in one transaction: a posting that fails to
// store leaves no half-run behind, and a search is marked only once its jobs are stored.
function storeResult(store: Store, result: Extract<SourceResult, { kind: "ok" }>, fetched: number, prefs: Preferences, at: string) {
  return store.db.transaction(() => {
    const stored = storePostings(store, result.postings, fetched, prefs);
    markSearched(store, result.searched ?? [], at);
    return stored;
  })();
}

// `late` says the source's time ran out while it read: what it found then is not stored, since its run is already
// recorded as one that took too long. `at` is when the read began, which its LinkedIn searches are marked as run at.
async function fetchAndStore(store: Store, source: Source, window: Window, prefs: Preferences, at: string, late: () => boolean, onSearch?: () => void): Promise<Outcome> {
  try {
    const result = await source.run(window, onSearch);
    if (result.kind === "error") return { outcome: "error", error: result.message, ...(result.how ? { how: result.how } : {}) };
    if (late()) return { outcome: "error", error: "ended after its time ran out" };
    const stored = storeResult(store, result, result.read ?? result.postings.length, prefs, at);
    return { outcome: "ok", warnings: result.warnings ?? [], ...stored, ...(result.how ? { how: result.how } : {}) };
  } catch (err) {
    return { outcome: "error", error: err instanceof Error ? err.message : String(err) };
  }
}

const NO_HOW: ReadHow = { start: "plain", remembered: false, steps: [] };

// The run's LinkedIn note (ReadHow.linkedin): what the careers page said when it failed, and what LinkedIn found or why
// it could not.
const noted = (careers: Outcome, found: number, error: string | null): ReadHow =>
  ({ ...(careers.how ?? NO_HOW), linkedin: { careers: careers.outcome === "error" ? careers.error : null, found, error } });

// A company's careers read with its LinkedIn jobs added, as one run. A LinkedIn failure or block never hides what the
// careers page listed: it is said on the run (`how.linkedin.error`), and the row reports it. The other way round, a
// careers page that failed, or took too long, leaves the LinkedIn jobs, and the run says what the page said. `fetched`
// stays the careers page's own count, so the company still shows as a page that gave nothing when it did.
function withLinkedIn(store: Store, careers: Outcome, linkedin: SourceResult, prefs: Preferences, at: string): Outcome {
  if (linkedin.kind === "error") return { ...careers, how: noted(careers, 0, linkedin.message) };
  // A page that failed, with nothing from LinkedIn either, is still the page's failure. LinkedIn's searches ran.
  if (careers.outcome === "error" && linkedin.postings.length === 0) {
    markSearched(store, linkedin.searched ?? [], at);
    return { ...careers, how: noted(careers, 0, null) };
  }
  try {
    const added = storeResult(store, linkedin, 0, prefs, at);
    const read = careers.outcome === "ok" ? careers : { outcome: "ok" as const, fetched: 0, new: 0, merged: 0, hidden: 0, likelyPairs: 0, silentMerges: 0, warnings: [] };
    return {
      ...read, new: read.new + added.new, merged: read.merged + added.merged, hidden: read.hidden + added.hidden,
      likelyPairs: read.likelyPairs + added.likelyPairs, silentMerges: read.silentMerges + added.silentMerges,
      warnings: [...read.warnings, ...(linkedin.warnings ?? [])], how: noted(careers, linkedin.postings.length, null),
    };
  } catch (err) {
    return { ...careers, how: noted(careers, 0, err instanceof Error ? err.message : String(err)) };
  }
}

// `onRead` hears the source's own read end, with its second look: its lane and its time are free from then on, while a
// company's LinkedIn part may still be waiting its turn.
export async function refreshSource(
  store: Store, source: Source, prefs: Preferences,
  { days, now = new Date(), onSearch, onRead }: { days?: DaysOverride; now?: Date; onSearch?: () => void; onRead?: () => void } = {},
): Promise<RunReport> {
  const earlier = sourceRuns(store, source.name);
  const lastSuccess = earlier.findLast(isOk);
  const window = windowFor(lastSuccess ? new Date(lastSuccess.startedAt) : null, now, days);
  // A window the person chose holds for every search; else each LinkedIn search looks back from its own last run.
  const asked: Window = days ? window : { ...window, hours: (key) => searchHours(lastSearched(store, key), now) };
  const at = now.toISOString();
  const runId = startRun(store, source.name);
  // LinkedIn is asked as the read starts, so its turns in the queue come while the careers page loads.
  const linkedin = source.linkedin?.(asked) ?? null;
  let late = false;
  const read = async (): Promise<{ outcome: Outcome; rediscovered: boolean }> => {
    let outcome = await fetchAndStore(store, source, asked, prefs, at, () => late, onSearch);
    let rediscovered = false;
    // A broken source gets one more look before it is flagged: neither attempt stored anything, since an error or an
    // empty run stores no postings. With LinkedIn still to come, the read is judged as it will be stored, with its
    // LinkedIn note.
    const judged = linkedin ? { ...outcome, how: noted(outcome, 0, null) } : outcome;
    if (!late && source.rediscover && needsAttention([...earlier, { id: runId, source: source.name, startedAt: "", ...judged }])) {
      rediscovered = await source.rediscover().catch(() => false);
      if (rediscovered) outcome = await fetchAndStore(store, source, asked, prefs, at, () => late);
    }
    return { outcome, rediscovered };
  };
  // Past its time the check stops waiting. The read itself is not stopped: a browser page or a CLI already open ends
  // within its own time limit, and whatever it finds then is dropped (`late`).
  const { outcome: own, rediscovered } = await within(source.capMs, read(), () => {
    late = true;
    return { outcome: { outcome: "error" as const, error: slowError(source.capMs!) }, rediscovered: false };
  });
  // The run's time is its own read's: LinkedIn's jobs join the run when they come, and do not move its end.
  const ended = finishRun(store, runId, own);
  onRead?.();
  const outcome = linkedin ? withLinkedIn(store, own, await linkedin, prefs, at) : own;
  if (linkedin) finishRun(store, runId, outcome, ended);
  return { source: source.name, window, needsAttention: needsAttention(sourceRuns(store, source.name)), rediscovered, ...outcome };
}

// What a check's runner hears of each source, by its index in the check.
export type CheckProgress = {
  onStart?(i: number): void;
  onSearch?(i: number): void;
  onDone?(i: number, report: RunReport): void;
};

// Runs a check's sources and returns their reports in the sources' order. The followed companies wait their turn in
// their lane (Lane), each taking the first in list order whose host has room, and leave it when their careers read ends,
// their LinkedIn part still to come; the other sources (LinkedIn's sweep, the portals, the companies read on LinkedIn
// alone) start at once beside them. What they share is safe side by side: each company opens its own browser sessions
// (run.ts), LinkedIn's requests wait in one queue (linkedin.ts linkedinQueue), and the store's writes are synchronous,
// each source's postings in one transaction.
export async function refreshAll(
  store: Store, sources: readonly Source[], prefs: Preferences,
  { days, log = (line) => console.log(line), onStart, onSearch, onDone }: { days?: DaysOverride; log?: (line: string) => void } & CheckProgress = {},
): Promise<RunReport[]> {
  const reports: RunReport[] = [];
  const read = async (i: number, free: () => void = () => {}) => {
    const source = sources[i]!;
    onStart?.(i);
    const started = Date.now();
    const ended = step(source.name, log);
    const onRead = () => {
      free();
      if (source.linkedin) log(`${new Date().toISOString()} ${source.name}: careers read ended after ${((Date.now() - started) / 1000).toFixed(1)}s, LinkedIn still to come`);
    };
    const report = await refreshSource(store, source, prefs, { days, onSearch: () => onSearch?.(i), onRead });
    ended(reportLine(report));
    reports[i] = report;
    onDone?.(i, report);
  };
  const waiting = sources.flatMap((s, i) => (s.lane ? [i] : []));
  const busy: Record<Lane["kind"], number> = { light: 0, browser: 0 };
  const onHost = new Map<string, number>();
  const room = ({ kind, host }: Lane) => busy[kind] < AT_ONCE[kind] && (host === null || (onHost.get(host) ?? 0) < PER_HOST);
  const take = ({ kind, host }: Lane, by: 1 | -1) => {
    busy[kind] += by;
    if (host !== null) onHost.set(host, (onHost.get(host) ?? 0) + by);
  };
  // The companies' reads, which may go on after they left their lane.
  const laned: Promise<void>[] = [];
  const lanes = new Promise<void>((done, fail) => {
    const next = () => {
      if (waiting.length === 0 && busy.light + busy.browser === 0) return done();
      for (let at = 0; at < waiting.length; ) {
        const i = waiting[at]!;
        const lane = sources[i]!.lane!;
        if (!room(lane)) {
          at++;
          continue;
        }
        waiting.splice(at, 1);
        take(lane, 1);
        let left = false;
        const leave = () => {
          if (left) return;
          left = true;
          take(lane, -1);
          next();
        };
        laned.push(read(i, leave).then(leave, fail));
      }
    };
    next();
  });
  await Promise.all([...sources.flatMap((s, i) => (s.lane ? [] : [read(i)])), lanes]);
  await Promise.all(laned);
  return reports;
}
