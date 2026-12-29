// Refresh: runs one job source, stores what it found, and records the run.
// No AI: hard filters and dedup are code, and a broken source is flagged
// rather than failing silently.
import {
  addLikelyPairs, answeredPairs, boardSize, companyAliases, dedupJobs, differentPairs, dropOutOfPlace, evaluateJobs, finishRun, getFilterResult, getJob,
  inboxJobs, jobId, lastSearched, markSearched, mergeCopies, rememberOutside, seenOutside, sourceRuns, startRun, syncVerdicts, upsertJob, type JobInput, type RunCounts,
  type SourceRun, type Store,
} from "./db/index.ts";
import { likelyDuplicates } from "./dedup.ts";
import { busyError, slowError } from "./discover/failure.ts";
import { BROWSERS_AT_ONCE, type ReadTime } from "./fetch/ladder.ts";
import type { ReadHow } from "./fetch/read.ts";
import { placeVerdict, type PlaceVerdict } from "./filters.ts";
import type { Preferences } from "./prefs.ts";
import { joinPlaces } from "./text.ts";

// A read's time against its cap (Source.capMs). It runs while the read works and stands still while the read only waits
// for one of the hidden browsers (ladder.ts ReadTime), so the cap measures the read and not the queue. `up` resolves
// when the cap is used; `abort` stops the read.
function readClock(capMs: number) {
  const controller = new AbortController();
  let used = 0;
  let since: number | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let ended = false;
  const parts = { waiting: 0, holding: 0 };
  let fire = () => {};
  const up = new Promise<void>((resolve) => (fire = resolve));
  const settle = () => {
    const runs = !ended && (parts.waiting === 0 || parts.holding > 0);
    if (runs && since === null) {
      since = performance.now();
      timer = setTimeout(fire, Math.max(0, capMs - used));
    } else if (!runs && since !== null) {
      used += performance.now() - since;
      since = null;
      clearTimeout(timer);
    }
  };
  const part = (kind: keyof typeof parts) => () => {
    parts[kind]++;
    settle();
    let done = false;
    return () => {
      if (done) return;
      done = true;
      parts[kind]--;
      settle();
    };
  };
  settle();
  const time: ReadTime = { signal: controller.signal, waiting: part("waiting"), holding: part("holding") };
  return { time, up, abort: () => controller.abort(), end: () => ((ended = true), settle()) };
}

// A read stopped at its time gets this share of its time more to close its browser and hand back what it has read.
const HAND_BACK_SHARE = 10;

// The followed companies' reads under way in this process, whichever check they belong to. A read that another ran
// beside is crowded: when it runs out of time, the computer may have been what was slow.
const underWay = new Set<{ crowded: boolean }>();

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
  // `inPlaces`: the board itself was asked for the user's places, so a posting that states no place is in one of them
  // (ats-search --place). `board`: how many jobs the board lists in all, when it was asked for the places or their
  // country: the count it states, or null when it states none. Left out for a board read whole: what was read is it.
  | { kind: "ok"; postings: JobInput[]; warnings?: string[]; read?: number; how?: ReadHow; searched?: string[]; inPlaces?: true; board?: number | null }
  | { kind: "error"; message: string; how?: ReadHow };

export interface Source {
  name: string;
  // How many searches one run makes (LinkedIn: one per role and place, and per company by name); 1 when left out.
  // A getter may answer later than the plan does: it is read again as the run starts, after the sources before it ran.
  readonly searches?: number;
  // The LinkedIn searches this check leaves out, because each ran within the last hour (run.ts planRefresh).
  readonly leftOut?: number;
  // `onSearch` hears each search the run finishes, so a check's progress moves while one source runs long. `time` is
  // given to a source with `capMs`: the read stops when its signal aborts, and says when it waits for a browser.
  run(window: Window, onSearch?: () => void, time?: ReadTime): Promise<SourceResult>;
  // Looks for the source again after a run that needs attention. True when it
  // found a different way to read it, and the run is then tried once more.
  rediscover?(): Promise<boolean>;
  // How much of its own time one read may take, its second look included; no limit when left out (refreshSource).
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
// successful run before it found something. `runs` is oldest first. A board with jobs, none of them in the user's
// places, found something (boardSize).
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
  if (isOk(last) && last.how?.linkedin && boardSize(last) === 0) return true;
  return isOk(last) && boardSize(last) === 0 && previous !== undefined && boardSize(previous) > 0;
}

// `likelyPairs` counts the pairs this run queued for the user; `silentMerges` the jobs it merged without asking.
type Outcome =
  | ({ outcome: "ok"; likelyPairs: number; silentMerges: number; warnings: string[]; how?: ReadHow } & RunCounts)
  | { outcome: "error"; error: string; how?: ReadHow };
// `retried`: the careers read ran out of its time while other companies were read beside it, and was read again alone
// at the end of the check; the outcome is that second read's.
export type RunReport = { source: string; window: Window; needsAttention: boolean; rediscovered: boolean; retried?: true } & Outcome;

// Where a posting stands against the places (filters.ts placeVerdict). One whose own place says nothing, from a source
// that does not list only jobs of the places, is out when a check saw it outside these same places and did not keep it
// (db seenOutside): its page is then not opened again (discover/company.ts), and it is not stored.
export function placeOf(store: Store, posting: JobInput, allowed: readonly string[], inPlaces: boolean): PlaceVerdict {
  const verdict = placeVerdict({ ...posting, location: posting.location ?? null }, allowed);
  if (verdict !== "unknown" || inPlaces) return verdict;
  const id = jobId(posting);
  return !getJob(store, id) && seenOutside(store, id, allowed) ? "out" : verdict;
}

// Whether an earlier check read this posting's page and left the job out for these same places, and nothing the list
// says now puts it in them.
export function seenOut(store: Store, posting: JobInput, allowed: readonly string[], inPlaces: boolean): boolean {
  return seenOutside(store, jobId(posting), allowed) && placeOf(store, posting, allowed, inPlaces) === "out";
}

// One posting per job, in the order they came. A source may list a job once for each place it is open in, under one id:
// the place of the one posting names them all, and is remote when any of them is. What the first row leaves out is taken
// from the others.
export function onePerJob(postings: readonly JobInput[]): JobInput[] {
  return [...Map.groupBy(postings, jobId).values()].map((rows) => {
    if (rows.length === 1) return rows[0]!;
    const filled = rows.slice(1).reduce<JobInput>(
      (job, row) => ({ ...job, ...Object.fromEntries(Object.entries(row).filter(([k, v]) => v != null && job[k as keyof JobInput] == null)) }), rows[0]!,
    );
    return { ...filled, location: joinPlaces(rows.map((r) => r.location)) ?? rows[0]!.location, remote: rows.some((r) => r.remote) || rows[0]!.remote };
  });
}

// Stores a source's postings, judges the new ones and the ones whose place moved, merges the copies no one needs to be
// asked about, and queues the pairs that stay uncertain. `fetched` counts what the source read, before it left out
// postings the gate sets aside.
//
// With places chosen, the app's place rule (filters.ts placeVerdict) decides what is kept: a posting outside the places
// is not stored, and a stored job whose place was not known goes once it turns out to be outside them (db
// dropOutOfPlace), so a global board's jobs abroad never fill the store. A job once in the places is never deleted. A posting that states no place, or names none the app can read ("KAFD"),
// is kept: in place when `inPlaces` (the source
// lists only jobs of the places), else waiting for its place (filters.ts location_unknown). `inPlaces` in the counts is
// how many jobs are in the places; with none chosen every posting is kept, as before.
function storePostings(
  store: Store, postings: readonly JobInput[], fetched: number, prefs: Preferences, inPlaces: boolean,
): RunCounts & { likelyPairs: number; silentMerges: number } {
  // A Settings change since the last run applies to the stored jobs first.
  syncVerdicts(store, prefs);
  const { allowed } = prefs.locations;
  const seen = new Set<string>();
  const added: string[] = [];
  const moved: string[] = [];
  const outside: string[] = [];
  const counts = { fetched, new: 0, merged: 0, hidden: 0, inPlaces: allowed.length ? 0 : null };
  for (const posting of onePerJob(postings)) {
    const verdict = placeOf(store, posting, allowed, inPlaces);
    const kept = verdict !== "out";
    // A job outside the places is stored only when it is stored already: its place is refreshed, and it is kept if the
    // user acted on it. One not stored whose page was read is remembered, so the page is not opened again
    // (discover/company.ts); one whose page was not read yet may still turn out remote.
    if (!kept && !getJob(store, jobId(posting))) {
      if (posting.description || posting.missing) outside.push(jobId(posting));
      continue;
    }
    const { id, created, moved: placeMoved } = upsertJob(store, { ...posting, spansPlaces: !inPlaces });
    if (placeMoved) moved.push(id);
    if (!kept) continue;
    if (counts.inPlaces !== null && (verdict !== "unknown" || inPlaces)) counts.inPlaces++;
    seen.add(id);
    if (created) added.push(id);
    else counts.merged++;
  }
  evaluateJobs(store, prefs, [...added, ...moved]);
  rememberOutside(store, outside, allowed);
  dropOutOfPlace(store, allowed);
  const kept = added.filter((id) => getJob(store, id) !== null);
  counts.new = kept.length;
  counts.hidden = kept.filter((id) => getFilterResult(store, id).failed.length > 0).length;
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
// A source asked for the places, by the CLI or by the site's own filter (fetch/read.ts ReadHow.places), lists only
// theirs; the board's size is then the one it states, if any.
function storeResult(store: Store, result: Extract<SourceResult, { kind: "ok" }>, fetched: number, prefs: Preferences, at: string) {
  const inPlaces = result.inPlaces === true || result.how?.places === "asked";
  const board = result.board !== undefined ? result.board : inPlaces ? null : fetched;
  return store.db.transaction(() => {
    const stored = storePostings(store, result.postings, fetched, prefs, inPlaces);
    markSearched(store, result.searched ?? [], at);
    return { ...stored, board };
  })();
}

// `late` says the source's time ran out while it read: what it found then is not stored, since its run is already
// recorded as one that took too long. `at` is when the read began, which its LinkedIn searches are marked as run at.
async function fetchAndStore(
  store: Store, source: Source, window: Window, prefs: Preferences, at: string, late: () => boolean, onSearch?: () => void, time?: ReadTime,
): Promise<Outcome> {
  try {
    const result = await source.run(window, onSearch, time);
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

type Read = { outcome: Outcome; rediscovered: boolean };

// Runs `read` within `capMs` of its own time (readClock), with no limit when there is none. Past it the read is stopped,
// and it gets a tenth of its time more to close its browser and hand back what it has: an answer with jobs is kept, so a
// list read before the time ran out is stored though not every job page was opened. Without one the read ran out of
// time, "busy" when another company's read ran beside it (`crowded`), and what it finds later is dropped (`late`).
async function withinCap(capMs: number | undefined, read: (time: ReadTime | undefined, late: () => boolean) => Promise<Read>): Promise<Read & { crowded: boolean; timedOut: boolean }> {
  if (capMs === undefined) return { ...(await read(undefined, () => false)), crowded: false, timedOut: false };
  const clock = readClock(capMs);
  const me = { crowded: underWay.size > 0 };
  for (const other of underWay) other.crowded = true;
  underWay.add(me);
  let late = false;
  const reading = read(clock.time, () => late);
  try {
    const done = await Promise.race([reading, clock.up]);
    if (done) return { ...done, crowded: me.crowded, timedOut: false };
    clock.abort();
    const handed = await Promise.race([reading, Bun.sleep(capMs / HAND_BACK_SHARE)]);
    if (handed && handed.outcome.outcome === "ok") return { ...handed, crowded: me.crowded, timedOut: false };
    late = true;
    return { outcome: { outcome: "error", error: (me.crowded ? busyError : slowError)(capMs) }, rediscovered: false, crowded: me.crowded, timedOut: true };
  } finally {
    clock.end();
    underWay.delete(me);
  }
}

// `onRead` hears the source's own read end, with its second look: its lane and its time are free from then on, while a
// company's LinkedIn part may still be waiting its turn. `alone` waits until the source may be read with no other
// company's read beside it, and returns the function that ends its turn: a read that ran out of its time while others
// ran gets that one more read (refreshAll). Without it, such a read ends as "busy".
export async function refreshSource(
  store: Store, source: Source, prefs: Preferences,
  { days, now = new Date(), onSearch, onRead, alone }: { days?: DaysOverride; now?: Date; onSearch?: () => void; onRead?: () => void; alone?: () => Promise<() => void> } = {},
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
  const read = async (time: ReadTime | undefined, late: () => boolean): Promise<Read> => {
    const stopped = () => late() || time?.signal.aborted === true;
    let outcome = await fetchAndStore(store, source, asked, prefs, at, late, onSearch, time);
    let rediscovered = false;
    // A broken source gets one more look before it is flagged: neither attempt stored anything, since an error or an
    // empty run stores no postings. With LinkedIn still to come, the read is judged as it will be stored, with its
    // LinkedIn note.
    const judged = linkedin ? { ...outcome, how: noted(outcome, 0, null) } : outcome;
    if (!stopped() && source.rediscover && needsAttention([...earlier, { id: runId, source: source.name, startedAt: "", ...judged }])) {
      rediscovered = await source.rediscover().catch(() => false);
      if (rediscovered && !stopped()) outcome = await fetchAndStore(store, source, asked, prefs, at, late, undefined, time);
    }
    return { outcome, rediscovered };
  };
  let freed = false;
  const free = () => {
    if (!freed) onRead?.();
    freed = true;
  };
  let first = await withinCap(source.capMs, read);
  let retried = false;
  if (first.timedOut && first.crowded && alone) {
    free();
    const leave = await alone();
    try {
      first = await withinCap(source.capMs, read);
      retried = true;
    } finally {
      leave();
    }
  }
  const { outcome: own, rediscovered } = first;
  // The run's time is its own read's: LinkedIn's jobs join the run when they come, and do not move its end.
  const ended = finishRun(store, runId, own);
  free();
  const outcome = linkedin ? withLinkedIn(store, own, await linkedin, prefs, at) : own;
  if (linkedin) finishRun(store, runId, outcome, ended);
  return { source: source.name, window, needsAttention: needsAttention(sourceRuns(store, source.name)), rediscovered, ...(retried && { retried: true as const }), ...outcome };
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
// each source's postings in one transaction. A company whose read ran out of its time while others were read is read
// once more when every lane is empty, alone, one after another in the order they ran out.
export async function refreshAll(
  store: Store, sources: readonly Source[], prefs: Preferences,
  { days, log = (line) => console.log(line), onStart, onSearch, onDone }: { days?: DaysOverride; log?: (line: string) => void } & CheckProgress = {},
): Promise<RunReport[]> {
  const reports: RunReport[] = [];
  let lanesEmpty = () => {};
  let turns: Promise<unknown> = new Promise<void>((resolve) => (lanesEmpty = resolve));
  const alone = () => new Promise<() => void>((enter) => {
    turns = turns.then(() => new Promise<void>((leave) => enter(leave)));
  });
  const read = async (i: number, free: () => void = () => {}) => {
    const source = sources[i]!;
    onStart?.(i);
    const started = Date.now();
    const ended = step(source.name, log);
    const onRead = () => {
      free();
      if (source.linkedin) log(`${new Date().toISOString()} ${source.name}: careers read ended after ${((Date.now() - started) / 1000).toFixed(1)}s, LinkedIn still to come`);
    };
    const report = await refreshSource(store, source, prefs, { days, onSearch: () => onSearch?.(i), onRead, ...(source.lane && { alone }) });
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
      if (waiting.length === 0 && busy.light + busy.browser === 0) {
        lanesEmpty();
        return done();
      }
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
