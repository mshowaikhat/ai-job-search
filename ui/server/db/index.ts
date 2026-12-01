// The KSA edition's local store. All SQL lives in this module and schema.sql.
import { Database } from "bun:sqlite";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { writeDrafted, type TrackerFields } from "../../scripts/tracker_write.ts";
import { certainKey, cleanUrl, type CompanyAlias, type DedupJob, type Pair } from "../dedup.ts";
import type { FilterName, Label } from "../filters.ts";
import { makeKey } from "./job_key.ts";
import type { EmploymentType, Period } from "../prefs.ts";
import type { Method } from "../discover/ats.ts";
import type { TrailStep } from "../discover/discover.ts";
import type { SeenPosting } from "../suggest.ts";
import type { Runtime } from "../scoring/runtimes.ts";
import type { Band, Lang, Usage } from "../scoring/score.ts";

const SCHEMA_VERSION = 1;
const SCHEMA = readFileSync(join(import.meta.dir, "schema.sql"), "utf8");
const REPO_ROOT = join(import.meta.dir, "..", "..", "..");

export type PreStatus = "new" | "saved" | "skipped";
// /outcome's Tracker status vocabulary. These live in job_search_tracker.csv.
export type TrackedStatus =
  | "drafted" | "applied" | "interview" | "offer"
  | "hired" | "rejected" | "no_response" | "offer_declined" | "withdrawn";
export const SKIP_REASONS = ["salary", "location", "seniority", "company", "role_type", "other"] as const;
export type SkipReason = (typeof SKIP_REASONS)[number];
type Target = PreStatus | Extract<TrackedStatus, "drafted">;

// A skipped job goes back through `saved` or `new` before it can be drafted,
// so its skip reasons never sit beside a tracker row that contradicts them.
const TRANSITIONS: Record<PreStatus, readonly Target[]> = {
  new: ["saved", "skipped", "drafted"],
  saved: ["new", "skipped", "drafted"],
  skipped: ["new", "saved"],
};

export class IllegalTransition extends Error {
  constructor(readonly from: PreStatus | null, readonly to: Target) {
    super(`job cannot move from ${from ?? "tracked upstream"} to ${to}`);
  }
}

export interface Store {
  readonly db: Database;
  readonly repo: string;
}

export function open(path: string, repo = REPO_ROOT): Store {
  const db = new Database(path, { create: true, strict: true });
  db.exec("PRAGMA foreign_keys = ON");
  // The UI server and the CLI scripts share this file; a writer waits for the other rather than failing.
  db.exec("PRAGMA busy_timeout = 5000");
  const { user_version } = db.query<{ user_version: number }, []>("PRAGMA user_version").get()!;
  if (user_version > SCHEMA_VERSION) {
    throw new Error(`${path} has schema version ${user_version}; this code knows ${SCHEMA_VERSION}`);
  }
  db.exec(SCHEMA);
  return { db, repo };
}

export interface JobInput {
  source: string;
  url: string;
  company: string | null;
  title: string;
  location?: string | null;
  // The source's own remote flag; null when the source did not say.
  remote?: boolean | null;
  postedAt?: string | null;
  salaryText?: string | null;
  salaryMin?: number | null;
  salaryMax?: number | null;
  salaryCurrency?: string | null;
  salaryPeriod?: Period | null;
  employmentType?: EmploymentType | null;
  description?: string | null;
  // The certain key built from the vendor's own job id, for a source that has one.
  vendorKey?: string | null;
}

export interface Job {
  id: string;
  upstreamKey: string;
  source: string;
  url: string;
  urlClean: string;
  company: string | null;
  title: string;
  location: string | null;
  remote: boolean | null;
  postedAt: string | null;
  salaryText: string | null;
  salaryMin: number | null;
  salaryMax: number | null;
  salaryCurrency: string | null;
  salaryPeriod: Period | null;
  employmentType: EmploymentType | null;
  description: string | null;
  summary: string | null;
  translation: string | null;
  firstSeen: string;
  lastSeen: string;
}

const now = () => new Date().toISOString();

function companyId({ db }: Store, name: string): number {
  db.query("INSERT INTO companies (name) VALUES (?) ON CONFLICT (name) DO NOTHING").run(name);
  return db.query<{ id: number }, [string]>("SELECT id FROM companies WHERE name = ?").get(name)!.id;
}

// Inserts a job as `new`, under its certain key. A job already stored under
// that key is the same posting: it is only marked as seen again, and `created`
// is false.
export function upsertJob(store: Store, job: JobInput): { id: string; created: boolean } {
  const { db } = store;
  const id = job.vendorKey ?? certainKey(job);
  const at = now();
  return db.transaction(() => {
    const inserted = db
      .query(
        `INSERT INTO jobs (id, upstream_key, source, url, url_clean, company_id, title, location, remote, posted_at, salary_text,
           salary_min, salary_max, salary_currency, salary_period, employment_type, description, first_seen, last_seen)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (id) DO NOTHING`,
      )
      .run(
        id, makeKey(job.company, job.title, job.url), job.source, job.url, cleanUrl(job.url),
        job.company ? companyId(store, job.company) : null, job.title, job.location ?? null,
        job.remote == null ? null : job.remote ? 1 : 0, job.postedAt ?? null,
        job.salaryText ?? null, job.salaryMin ?? null, job.salaryMax ?? null, job.salaryCurrency ?? null,
        job.salaryPeriod ?? null, job.employmentType ?? null, job.description ?? null, at, at,
      );
    if (inserted.changes === 0) {
      db.query("UPDATE jobs SET last_seen = ? WHERE id = ?").run(at, id);
      return { id, created: false };
    }
    db.query("INSERT INTO job_status (job_id, status, updated_at) VALUES (?, 'new', ?)").run(id, at);
    db.query("INSERT INTO status_history (job_id, from_status, to_status, at) VALUES (?, NULL, 'new', ?)").run(id, at);
    return { id, created: true };
  })();
}

export function getJob({ db }: Store, id: string): Job | null {
  const row = db
    .query<Omit<Job, "remote"> & { remote: number | null }, [string]>(
      `SELECT j.id, j.upstream_key AS upstreamKey, j.source, j.url, j.url_clean AS urlClean, c.name AS company, j.title, j.location, j.remote,
         j.posted_at AS postedAt, j.salary_text AS salaryText, j.salary_min AS salaryMin, j.salary_max AS salaryMax,
         j.salary_currency AS salaryCurrency, j.salary_period AS salaryPeriod,
         j.employment_type AS employmentType, j.description, j.summary, j.translation,
         j.first_seen AS firstSeen, j.last_seen AS lastSeen
       FROM jobs j LEFT JOIN companies c ON c.id = j.company_id WHERE j.id = ?`,
    )
    .get(id);
  return row && { ...row, remote: row.remote === null ? null : row.remote === 1 };
}

// The pre-application status, or null once the job is tracked upstream.
export function getStatus({ db }: Store, id: string): PreStatus | null {
  return db.query<{ status: PreStatus }, [string]>("SELECT status FROM job_status WHERE job_id = ?").get(id)?.status ?? null;
}

export function getHistory({ db }: Store, id: string): { from: PreStatus | null; to: Target; at: string }[] {
  return db
    .query<{ from: PreStatus | null; to: Target; at: string }, [string]>(
      `SELECT from_status AS "from", to_status AS "to", at FROM status_history WHERE job_id = ? ORDER BY id`,
    )
    .all(id);
}

export function getSkip({ db }: Store, id: string): { reasons: SkipReason[]; note: string | null } {
  const reasons = db
    .query<{ reason: SkipReason }, [string]>("SELECT reason FROM skip_reasons WHERE job_id = ? ORDER BY reason")
    .all(id)
    .map((r) => r.reason);
  const note = db.query<{ note: string }, [string]>("SELECT note FROM skip_notes WHERE job_id = ?").get(id)?.note ?? null;
  return { reasons, note };
}

// Moves a job to `to`. Reaching `to` again is a no-op, and `drafted` on a job
// already tracked upstream rewrites the tracker entry, which is itself idempotent.
// `fields` fills the tracker columns this DB does not hold.
export function setStatus(store: Store, id: string, to: Exclude<Target, "skipped">, fields?: TrackerFields): void {
  move(store, id, to, () => {
    if (to === "drafted") writeDrafted({ repo: store.repo, job: getJob(store, id)!, fields });
  });
}

export function skip(store: Store, id: string, reasons: [SkipReason, ...SkipReason[]], note?: string): void {
  move(store, id, "skipped", () => {
    const { db } = store;
    db.query("DELETE FROM skip_reasons WHERE job_id = ?").run(id);
    for (const reason of new Set(reasons)) db.query("INSERT INTO skip_reasons (job_id, reason) VALUES (?, ?)").run(id, reason);
    if (note) db.query("INSERT INTO skip_notes (job_id, note) VALUES (?, ?) ON CONFLICT DO UPDATE SET note = excluded.note").run(id, note);
    else db.query("DELETE FROM skip_notes WHERE job_id = ?").run(id);
  });
}

function move(store: Store, id: string, to: Target, effect: () => void): void {
  const { db } = store;
  db.transaction(() => {
    if (!getJob(store, id)) throw new Error(`no job ${id}`);
    const from = getStatus(store, id);
    if (from === null && to !== "drafted") throw new IllegalTransition(null, to);
    if (from !== null && from !== to) {
      if (!TRANSITIONS[from].includes(to)) throw new IllegalTransition(from, to);
      const at = now();
      if (to === "drafted") db.query("DELETE FROM job_status WHERE job_id = ?").run(id);
      else db.query("UPDATE job_status SET status = ?, updated_at = ? WHERE job_id = ?").run(to, at, id);
      if (from === "skipped") {
        db.query("DELETE FROM skip_reasons WHERE job_id = ?").run(id);
        db.query("DELETE FROM skip_notes WHERE job_id = ?").run(id);
      }
      db.query("INSERT INTO status_history (job_id, from_status, to_status, at) VALUES (?, ?, ?, ?)").run(id, from, to, at);
    }
    // Inside the transaction: a failed file write rolls the status back.
    effect();
  })();
}

export type DuplicateAnswer = "same" | "different";

export function answeredPairs({ db }: Store): Pair[] {
  return db
    .query<{ a: string; b: string }, []>("SELECT job_a AS a, job_b AS b FROM duplicate_pairs WHERE answer IS NOT NULL")
    .all()
    .map(({ a, b }) => [a, b] as const);
}

// Records the user's "Same job?" answer. A later answer replaces an earlier one.
export function answerPair({ db }: Store, x: string, y: string, answer: DuplicateAnswer): void {
  const [a, b] = x < y ? [x, y] : [y, x];
  db.query(
    `INSERT INTO duplicate_pairs (job_a, job_b, answer, answered_at) VALUES (?, ?, ?, ?)
     ON CONFLICT (job_a, job_b) DO UPDATE SET answer = excluded.answer, answered_at = excluded.answered_at`,
  ).run(a, b, answer, now());
}

// Pairs waiting for the user's "Same job?" answer.
export function pendingPairs({ db }: Store): Pair[] {
  return db
    .query<{ a: string; b: string }, []>("SELECT job_a AS a, job_b AS b FROM duplicate_pairs WHERE answer IS NULL ORDER BY job_a, job_b")
    .all()
    .map(({ a, b }) => [a, b] as const);
}

// Queues likely duplicates for the user and returns how many were not queued
// before. A pair already queued or answered stays as it is.
export function addLikelyPairs({ db }: Store, pairs: readonly Pair[]): number {
  const add = db.query("INSERT INTO duplicate_pairs (job_a, job_b) VALUES (?, ?) ON CONFLICT DO NOTHING");
  return pairs.reduce((added, [a, b]) => added + add.run(a, b).changes, 0);
}

export function dedupJobs({ db }: Store): DedupJob[] {
  return db
    .query<DedupJob, []>("SELECT j.id, j.url, c.name AS company, j.title, j.location FROM jobs j LEFT JOIN companies c ON c.id = j.company_id")
    .all();
}

// Every stored job with a company, from any source, for company suggestions.
export function companyJobs({ db }: Store): SeenPosting[] {
  return db
    .query<Omit<SeenPosting, "remote"> & { remote: number | null }, []>(
      `SELECT j.id AS key, c.name AS company, j.title, j.location, j.remote, j.posted_at AS postedAt,
         j.first_seen AS firstSeen, j.last_seen AS seenAt
       FROM jobs j JOIN companies c ON c.id = j.company_id ORDER BY j.id`,
    )
    .all()
    .map((row) => ({ ...row, remote: row.remote === null ? null : row.remote === 1 }));
}

export function companyAliases({ db }: Store): CompanyAlias[] {
  return db
    .query<CompanyAlias, []>("SELECT c.name AS company, a.alias FROM company_aliases a JOIN companies c ON c.id = a.company_id")
    .all();
}

export interface FilterResult {
  failed: readonly FilterName[];
  labels: readonly Label[];
}

// Replaces the job's hard-filter verdict. A job with any failed filter is hidden.
export function setFilterResult({ db }: Store, id: string, { failed, labels }: FilterResult): void {
  db.transaction(() => {
    db.query("DELETE FROM filter_results WHERE job_id = ?").run(id);
    const add = db.query("INSERT INTO filter_results (job_id, name, outcome) VALUES (?, ?, ?)");
    for (const name of failed) add.run(id, name, "failed");
    for (const name of labels) add.run(id, name, "label");
  })();
}

export function getFilterResult({ db }: Store, id: string): FilterResult {
  const rows = db
    .query<{ name: string; outcome: "failed" | "label" }, [string]>("SELECT name, outcome FROM filter_results WHERE job_id = ? ORDER BY name")
    .all(id);
  return {
    failed: rows.filter((r) => r.outcome === "failed").map((r) => r.name as FilterName),
    labels: rows.filter((r) => r.outcome === "label").map((r) => r.name as Label),
  };
}

export interface RunCounts {
  fetched: number;
  new: number;
  merged: number;
  hidden: number;
}
export type RunOutcome = ({ outcome: "ok" } & RunCounts) | { outcome: "error"; error: string };
// `outcome: null` is a run that never finished: the process died mid-run.
export type SourceRun = { id: number; source: string; startedAt: string } & (RunOutcome | { outcome: null });

export function startRun({ db }: Store, source: string): number {
  return Number(db.query("INSERT INTO source_runs (source, started_at) VALUES (?, ?)").run(source, now()).lastInsertRowid);
}

export function finishRun({ db }: Store, id: number, run: RunOutcome): void {
  const counts = run.outcome === "ok" ? [run.fetched, run.new, run.merged, run.hidden] : [null, null, null, null];
  db.query("UPDATE source_runs SET finished_at = ?, outcome = ?, error = ?, fetched = ?, new = ?, merged = ?, hidden = ? WHERE id = ?")
    .run(now(), run.outcome, run.outcome === "error" ? run.error : null, ...counts, id);
}

// A job as the Inbox lists it. `fresh` is a job its source's latest finished read found (or one still reading);
// `seen` is one the user has opened. `score` is null until the AI scored it.
export interface InboxJob {
  id: string;
  title: string;
  company: string | null;
  location: string | null;
  remote: boolean | null;
  postedAt: string | null;
  firstSeen: string;
  url: string;
  // The pay as the posting wrote it, and as numbers when a source could read them, so the page can say it in its own
  // language. `salary` is null when no amount was read.
  salaryText: string | null;
  salary: { min: number | null; max: number | null; currency: string | null; period: Period | null } | null;
  employmentType: EmploymentType | null;
  summary: string | null;
  fresh: boolean;
  seen: boolean;
  score: { score: number; band: Band; reasons: string[]; gaps: string[] } | null;
  labels: Label[];
}
export type InboxDetail = InboxJob & { description: string | null };

// The list leaves each posting's text out; one job's detail reads it.
const inboxSql = (description: "j.description" | "NULL") => `
  SELECT j.id, j.title, c.name AS company, j.location, j.remote, j.posted_at AS postedAt, j.first_seen AS firstSeen, j.url,
    j.salary_text AS salaryText, j.salary_min AS salaryMin, j.salary_max AS salaryMax, j.salary_currency AS salaryCurrency,
    j.salary_period AS salaryPeriod, j.employment_type AS employmentType, j.summary, ${description} AS description,
    j.first_seen >= coalesce((SELECT max(r.started_at) FROM source_runs r WHERE r.source = j.source AND r.finished_at IS NOT NULL), '') AS fresh,
    EXISTS (SELECT 1 FROM job_seen v WHERE v.job_id = j.id) AS seen,
    x.score, x.band, x.reasons, x.gaps,
    (SELECT json_group_array(f.name) FROM filter_results f WHERE f.job_id = j.id AND f.outcome = 'label') AS labels
  FROM jobs j
  JOIN job_status s ON s.job_id = j.id
  LEFT JOIN companies c ON c.id = j.company_id
  LEFT JOIN job_scores x ON x.job_id = j.id
  WHERE s.status = 'new'
    AND NOT EXISTS (SELECT 1 FROM filter_results f WHERE f.job_id = j.id AND f.outcome = 'failed')`;

type InboxRow = Omit<InboxDetail, "remote" | "fresh" | "seen" | "score" | "labels" | "salary"> & {
  remote: number | null; fresh: number; seen: number; score: number | null; band: Band | null; reasons: string | null; gaps: string | null; labels: string;
  salaryMin: number | null; salaryMax: number | null; salaryCurrency: string | null; salaryPeriod: Period | null;
};
const inboxDetail = ({ remote, fresh, seen, score, band, reasons, gaps, labels, salaryMin, salaryMax, salaryCurrency, salaryPeriod, ...row }: InboxRow): InboxDetail => ({
  ...row,
  salary: salaryMin === null && salaryMax === null ? null : { min: salaryMin, max: salaryMax, currency: salaryCurrency, period: salaryPeriod },
  remote: remote === null ? null : remote === 1,
  fresh: fresh === 1,
  seen: seen === 1,
  score: score === null ? null : { score, band: band!, reasons: JSON.parse(reasons!) as string[], gaps: JSON.parse(gaps!) as string[] },
  labels: JSON.parse(labels) as Label[],
});

// The Inbox: new jobs that passed the hard filters, without their posting text. Jobs from the latest check first,
// then the best scored, then the most recently posted.
export function inboxJobs({ db }: Store): InboxJob[] {
  return db
    .query<InboxRow, []>(`${inboxSql("NULL")} ORDER BY fresh DESC, x.score IS NULL, x.score DESC, coalesce(j.posted_at, j.first_seen) DESC, j.id`)
    .all()
    .map((row) => {
      const { description: _, ...job } = inboxDetail(row);
      return job;
    });
}

// One Inbox job with its posting text, or null when it is not in the Inbox.
export function inboxDetailOf({ db }: Store, id: string): InboxDetail | null {
  const row = db.query<InboxRow, [string]>(`${inboxSql("j.description")} AND j.id = ?`).get(id);
  return row && inboxDetail(row);
}

// Marks a job opened. Opening it again keeps the first time.
export function markSeen({ db }: Store, id: string): void {
  db.query("INSERT INTO job_seen (job_id, seen_at) VALUES (?, ?) ON CONFLICT DO NOTHING").run(id, now());
}

// New jobs that passed the hard filters: what the Inbox shows.
export function inboxCount({ db }: Store): number {
  return db
    .query<{ n: number }, []>(
      `SELECT count(*) AS n FROM job_status s
       WHERE s.status = 'new' AND NOT EXISTS (SELECT 1 FROM filter_results f WHERE f.job_id = s.job_id AND f.outcome = 'failed')`,
    )
    .get()!.n;
}

// When the last run finished, and whether every source's latest finished run is ok. `before` leaves out runs started
// at or after it, so a check still under way does not stand in for the last one that ended. `okAt` is when a read last
// worked, which is what "Checked 2 hours ago" means after a check whose every read failed.
export function lastCheck({ db }: Store, before = "9999"): { at: string; ok: boolean; okAt: string | null } | null {
  const okAt = db
    .query<{ at: string | null }, [string]>(`SELECT max(finished_at) AS at FROM source_runs WHERE outcome = 'ok' AND finished_at IS NOT NULL AND started_at < ?`)
    .get(before)!.at;
  const row = db
    .query<{ at: string | null; errors: number }, [string, string]>(
      `SELECT max(finished_at) AS at, count(*) FILTER (WHERE outcome = 'error') AS errors FROM source_runs r
       WHERE finished_at IS NOT NULL AND started_at < ?
         AND id = (SELECT max(id) FROM source_runs WHERE source = r.source AND finished_at IS NOT NULL AND started_at < ?)`,
    )
    .get(before, before)!;
  return row.at === null ? null : { at: row.at, ok: row.errors === 0, okAt };
}

// Oldest first.
export function sourceRuns({ db }: Store, source: string): SourceRun[] {
  type Row = { id: number; source: string; startedAt: string; outcome: "ok" | "error" | null; error: string | null } & {
    [K in keyof RunCounts]: number | null;
  };
  return db
    .query<Row, [string]>(
      `SELECT id, source, started_at AS startedAt, outcome, error, fetched, new, merged, hidden
       FROM source_runs WHERE source = ? ORDER BY id`,
    )
    .all(source)
    .map(({ id, source, startedAt, outcome, error, fetched, new: added, merged, hidden }): SourceRun => {
      const base = { id, source, startedAt };
      if (outcome === "ok") return { ...base, outcome, fetched: fetched!, new: added!, merged: merged!, hidden: hidden! };
      if (outcome === "error") return { ...base, outcome, error: error ?? "" };
      return { ...base, outcome };
    });
}

export type CompanySource = { startUrl: string; method: Method; foundAt: string; trail: TrailStep[] };

export function getCompanySource({ db }: Store, company: string): CompanySource | null {
  type Row = { startUrl: string; kind: Method["kind"]; vendor: string | null; board: string | null; url: string | null; foundAt: string; trail: string };
  const row = db
    .query<Row, [string]>(
      `SELECT s.start_url AS startUrl, s.kind, s.vendor, s.board, s.url, s.found_at AS foundAt, s.trail
       FROM company_sources s JOIN companies c ON c.id = s.company_id WHERE c.name = ?`,
    )
    .get(company);
  if (!row) return null;
  // The table's CHECKs guarantee the fields each kind needs.
  const method: Method =
    row.kind === "reader" ? { kind: "reader", vendor: row.vendor!, board: row.board!, url: row.url! }
    : row.kind === "list" ? { kind: "list", url: row.url!, vendor: row.vendor }
    : { kind: "none" };
  return { startUrl: row.startUrl, method, foundAt: row.foundAt, trail: JSON.parse(row.trail) as TrailStep[] };
}

export function setCompanySource(store: Store, company: string, { startUrl, method, trail }: Omit<CompanySource, "foundAt">): void {
  const vendor = method.kind === "none" ? null : method.vendor;
  const board = method.kind === "reader" ? method.board : null;
  const url = method.kind === "none" ? null : method.url;
  store.db
    .query(
      `INSERT INTO company_sources (company_id, start_url, kind, vendor, board, url, found_at, trail) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (company_id) DO UPDATE SET start_url = excluded.start_url, kind = excluded.kind, vendor = excluded.vendor,
         board = excluded.board, url = excluded.url, found_at = excluded.found_at, trail = excluded.trail`,
    )
    .run(companyId(store, company), startUrl, method.kind, vendor, board, url, now(), JSON.stringify(trail));
}

// AI scoring (ui/server/scoring/score.ts). A run row is written before the AI
// starts and finished after, so every run is on record.
export interface ScoreRunStart {
  runtime: Runtime;
  model: string;
  effort: string | null;
  lang: Lang;
  jobs: number;
}
export type ScoreRunEnd = { durationMs: number; usage: Usage | null } & (
  | { outcome: "ok"; scored: number }
  | { outcome: "error"; error: string }
);
type ScoreRunCost = { durationMs: number; costUsd: number | null; tokensIn: number | null; tokensOut: number | null };
export type ScoreRun = { id: number; startedAt: string; finishedAt: string | null } & ScoreRunStart & (
  | { outcome: null }
  | ({ outcome: "ok"; scored: number } & ScoreRunCost)
  | ({ outcome: "error"; error: string } & ScoreRunCost)
);

export function startScoreRun({ db }: Store, run: ScoreRunStart): number {
  return Number(
    db.query("INSERT INTO score_runs (runtime, model, effort, lang, jobs, started_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(run.runtime, run.model, run.effort, run.lang, run.jobs, now()).lastInsertRowid,
  );
}

// The model the runtime reports, when it reports one, replaces the requested one.
export function finishScoreRun({ db }: Store, id: number, end: ScoreRunEnd): void {
  const u = end.usage;
  db.query(
    `UPDATE score_runs SET finished_at = ?, outcome = ?, error = ?, scored = ?, duration_ms = ?, cost_usd = ?, tokens_in = ?,
       tokens_out = ?, model = coalesce(?, model) WHERE id = ?`,
  ).run(
    now(), end.outcome, end.outcome === "error" ? end.error : null, end.outcome === "ok" ? end.scored : null, end.durationMs,
    u?.costUsd ?? null, u?.tokensIn ?? null, u?.tokensOut ?? null, u?.model ?? null, id,
  );
}

// Oldest first.
export function scoreRuns({ db }: Store): ScoreRun[] {
  type Row = ScoreRunStart & { id: number; startedAt: string; finishedAt: string | null; outcome: "ok" | "error" | null;
    error: string | null; scored: number | null; durationMs: number | null } & Omit<ScoreRunCost, "durationMs">;
  return db
    .query<Row, []>(
      `SELECT id, runtime, model, effort, lang, jobs, started_at AS startedAt, finished_at AS finishedAt, outcome, error, scored,
         duration_ms AS durationMs, cost_usd AS costUsd, tokens_in AS tokensIn, tokens_out AS tokensOut
       FROM score_runs ORDER BY id`,
    )
    .all()
    .map(({ outcome, error, scored, durationMs, costUsd, tokensIn, tokensOut, ...base }): ScoreRun => {
      const cost = { durationMs: durationMs!, costUsd, tokensIn, tokensOut };
      if (outcome === "ok") return { ...base, ...cost, outcome, scored: scored! };
      if (outcome === "error") return { ...base, ...cost, outcome, error: error ?? "" };
      return { ...base, outcome };
    });
}

export interface NewScore {
  jobId: string;
  aiScore: number;
  score: number;
  reasons: readonly string[];
  gaps: readonly string[];
  summary: string;
  lang: Lang;
  guard: string;
}
export type JobScore = Omit<NewScore, "summary"> & { band: Band; runId: number; scoredAt: string };

// Writes a run's scores and each job's summary, all or none. Never touches a title.
export function saveScores({ db }: Store, runId: number, scores: readonly NewScore[]): void {
  const at = now();
  db.transaction(() => {
    for (const s of scores) {
      db.query(
        `INSERT INTO job_scores (job_id, run_id, ai_score, score, reasons, gaps, guard, summary_lang, scored_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (job_id) DO UPDATE SET run_id = excluded.run_id, ai_score = excluded.ai_score, score = excluded.score,
           reasons = excluded.reasons, gaps = excluded.gaps, guard = excluded.guard, summary_lang = excluded.summary_lang,
           scored_at = excluded.scored_at`,
      ).run(s.jobId, runId, s.aiScore, s.score, JSON.stringify(s.reasons), JSON.stringify(s.gaps), s.guard, s.lang, at);
      db.query("UPDATE jobs SET summary = ? WHERE id = ?").run(s.summary, s.jobId);
    }
  })();
}

export function getScore({ db }: Store, id: string): JobScore | null {
  type Row = Omit<JobScore, "reasons" | "gaps"> & { reasons: string; gaps: string };
  const row = db
    .query<Row, [string]>(
      `SELECT job_id AS jobId, run_id AS runId, ai_score AS aiScore, score, band, reasons, gaps, guard, summary_lang AS lang,
         scored_at AS scoredAt FROM job_scores WHERE job_id = ?`,
    )
    .get(id);
  return row && { ...row, reasons: JSON.parse(row.reasons) as string[], gaps: JSON.parse(row.gaps) as string[] };
}

// Jobs waiting for a score: new, not hidden by a filter, never scored. Oldest first.
export function unscoredJobs(store: Store): Job[] {
  return store.db
    .query<{ id: string }, []>(
      `SELECT j.id FROM jobs j JOIN job_status s ON s.job_id = j.id
       WHERE s.status = 'new'
         AND NOT EXISTS (SELECT 1 FROM filter_results f WHERE f.job_id = j.id AND f.outcome = 'failed')
         AND NOT EXISTS (SELECT 1 FROM job_scores x WHERE x.job_id = j.id)
       ORDER BY j.first_seen, j.id`,
    )
    .all()
    .map(({ id }) => getJob(store, id)!);
}
