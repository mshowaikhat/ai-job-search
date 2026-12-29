// The Saudi edition's local store. All SQL lives in this module and schema.sql.
import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { writeDrafted, type TrackerFields } from "../../scripts/tracker_write.ts";
import { linkKeys, listsJob, type LineJob } from "../tracker.ts";
import { seeksEntry, yearsLimit, type WorkMode } from "../choices.ts";
import {
  certainKey, cleanUrl, silentMerges, type CompanyAlias, type DedupJob, type MergeJob, type MergeKind, type Pair,
} from "../dedup.ts";
import { applyFilters, locationVerdict as readLocation, type FilterName, type Label } from "../filters.ts";
import { makeKey } from "./job_key.ts";
import type { EmploymentType, Period, Preferences } from "../prefs.ts";
import { isAgency } from "../agency.ts";
import { companyMatcher, type Company } from "../companies.ts";
import { closingDate } from "../closing.ts";
import { forGraduates, yearsStated } from "../level.ts";
import { foundInLook, matches, newInLook, type LookFound } from "../search.ts";
import {
  JUDGED, programFor, requiresEnrolment, stageOf, studentGate, studentOf, titleGate, titleKey, type DoorKind, type ProgramKind, type Tier, type TitleVerdict, type VerdictOf,
  type Why, type WhyCode,
} from "../relevance.ts";
import { joinPlaces, namesPlace, normalizeLocation, placeFit, placesIn, samePlaces, saysLess, statesPlace, wantedFirst, workModeOf } from "../text.ts";
import type { Method } from "../discover/ats.ts";
import { counts, isInterest, type Door } from "../discover/doors.ts";
import type { Doubt } from "../discover/careers_check.ts";
import { timedOut } from "../discover/failure.ts";
import type { DoorVerdicts } from "../discover/judge.ts";
import type { Rung } from "../fetch/ladder.ts";
import type { ReadHow } from "../fetch/read.ts";
import type { TrailStep } from "../discover/discover.ts";
import type { SeenPosting } from "../suggest.ts";
import type { Runtime } from "../scoring/runtimes.ts";
import { bandOf, FITS, fitOf, leadYears, yearsCeiling, type Band, type FailReason, type Fit, type Lang, type ScoringProblem, type Usage, type Verdict, type Verdicts, type YearsAsked } from "../scoring/score.ts";
import {
  setAsideBy, type MatchField, type Proposal, type Rule, type RuleHit, type RuleMatch, type RuleState,
  type SkipEvidence,
} from "../less.ts";

const SCHEMA_VERSION = 1;
const SCHEMA = readFileSync(join(import.meta.dir, "schema.sql"), "utf8");
const REPO_ROOT = join(import.meta.dir, "..", "..", "..");

export type PreStatus = "new" | "saved" | "skipped";
// /outcome's Tracker status vocabulary. These live in job_search_tracker.csv.
export type TrackedStatus =
  | "drafted" | "applied" | "interview" | "offer"
  | "hired" | "rejected" | "no_response" | "offer_declined" | "withdrawn";
export const SKIP_REASONS = ["salary", "location", "seniority", "company", "role_type", "job_type", "other"] as const;
export type SkipReason = (typeof SKIP_REASONS)[number];
export { MAX_SKIP_NOTE } from "../choices.ts";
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

// Every transaction in this module writes, so each takes the write lock as it begins and waits for it (busy_timeout). One
// that read first and asked for the lock at its first write would fail at once with "database is locked" whenever
// another program wrote in between, whatever the timeout.
class JobsFile extends Database {
  override transaction<A extends any[], T>(fn: (...args: A) => T): ReturnType<typeof Database.prototype.transaction<A, T>> {
    return super.transaction(fn).immediate as ReturnType<typeof Database.prototype.transaction<A, T>>;
  }
}

const isLocked = (err: unknown) => /^SQLITE_BUSY/.test(String((err as { code?: unknown } | null)?.code));
// How long opening is tried again while another program holds the file.
const OPEN_FOR_MS = 15_000;

// Opens the file, and again while another program holds it: moving a file to WAL and bringing an older one up to date
// need it alone for a moment, which the busy timeout does not always wait for.
export function open(path: string, repo = REPO_ROOT): Store {
  const until = Date.now() + OPEN_FOR_MS;
  for (let first = true; ; first = false) {
    const db = new JobsFile(path, { create: true, strict: true });
    try {
      prepare(db, path, first);
      return { db, repo };
    } catch (err) {
      db.close();
      if (!isLocked(err) || Date.now() > until) throw err;
      Bun.sleepSync(20 + Math.random() * 80);
    }
  }
}

function prepare(db: Database, path: string, first: boolean): void {
  // The UI server and the CLI scripts share this file; a writer waits for the other rather than failing.
  db.exec("PRAGMA busy_timeout = 5000");
  db.exec("PRAGMA foreign_keys = ON");
  const { user_version } = db.query<{ user_version: number }, []>("PRAGMA user_version").get()!;
  if (user_version > SCHEMA_VERSION) {
    throw new Error(`${path} has schema version ${user_version}; this code knows ${SCHEMA_VERSION}`);
  }
  // WAL: a reader and a writer do not wait for each other. What was written last is in jobs.db-wal beside the file until
  // SQLite moves it over, so a copy of jobs.db alone may lack it: copy with copyStore. The file stays in WAL once moved.
  const { journal_mode } = db.query<{ journal_mode: string }, []>("PRAGMA journal_mode = WAL").get()!;
  // A write then holds the lock for well under a millisecond instead of a flush to the disk, so a press waits far less
  // for a busy program. A crash of the app loses nothing; a power cut can lose the last moments, never harm the file.
  if (journal_mode === "wal") db.exec("PRAGMA synchronous = NORMAL");
  widenRunPurposes(db);
  addScoreYears(db);
  const older = db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'jobs'").get() !== null;
  // One transaction: a new file is written once rather than once per statement, and an older one is brought up to
  // date whole or not at all. The first try locks the file only if a statement writes, so opening a current file waits on
  // no one; a try after that waits for the lock.
  const bringUpToDate = Database.prototype.transaction.call(db, () => {
    db.exec(SCHEMA);
    widenSkipReasons(db);
    addColumns(db);
    dropRuleStrength(db);
    dropPageChrome(db);
    normalizeLocations(db);
    startRecheck(db, older);
  });
  if (first) bringUpToDate();
  else bringUpToDate.immediate();
}

// The whole store as the bytes of one file, with what still waits in jobs.db-wal. Bytes 18 and 19 of the header say WAL
// (2) or not (1): the copy has no WAL beside it, so it says not, and opens anywhere, read-only too.
function wholeStore(db: Database): Buffer {
  const bytes = db.serialize();
  bytes[18] = bytes[19] = 1;
  return bytes;
}

// Copies the store at `from` to `to`, whole even while the app has it open.
export function copyStore(from: string, to: string): void {
  const db = new Database(from, { readonly: true });
  try {
    db.exec("PRAGMA busy_timeout = 5000");
    mkdirSync(dirname(to), { recursive: true });
    writeFileSync(to, wholeStore(db));
  } finally {
    db.close();
  }
}

// A LinkedIn posting read as a whole page, which is what the ladder gives a job a company's list linked to, holds the
// page's sign-in text, menus and a list of other jobs along with the description. That text is not kept: the job's
// text is fetched again, through linkedin-search's detail, in the next enrich step (`description_source = 'page'` is
// only ever written for a page read through the ladder, and the enrich step no longer reads a LinkedIn page that way).
// A scored job keeps its score; "Score again" reads the new text.
function dropPageChrome(db: Database): void {
  const chrome = "description_source = 'page' AND url_clean LIKE '%linkedin.com/jobs/view/%'";
  db.exec(`DELETE FROM job_enrich WHERE job_id IN (SELECT id FROM jobs WHERE ${chrome})`);
  db.exec(`UPDATE jobs SET description = NULL, description_source = NULL, description_at = NULL, closes_on = NULL WHERE ${chrome}`);
}

// A place text that repeats itself ("Riyadh, Riyadh, Saudi Arabia") reads once ("Riyadh, Saudi Arabia"), for every job
// stored before upsertJob did it.
function normalizeLocations(db: Database): void {
  const rows = db.query<{ id: string; location: string }, []>("SELECT id, location FROM jobs WHERE location LIKE '%,%' OR location LIKE '%،%'").all();
  const set = db.query("UPDATE jobs SET location = ? WHERE id = ?");
  for (const { id, location } of rows) {
    const clean = normalizeLocation(location);
    if (clean && clean !== location) set.run(clean, id);
  }
}

// Columns schema.sql declares that a file made before them lacks. Adding them is safe for older code, which never
// names them, so the schema version stays.
const ADD_COLUMNS: readonly [table: string, column: string, declaration: string][] = [
  ["jobs", "portal_id", "TEXT"],
  ["jobs", "description_source", "TEXT CHECK (description_source IN ('list', 'detail', 'page'))"],
  ["jobs", "description_at", "TEXT"],
  ["jobs", "work_mode", "TEXT CHECK (work_mode IN ('onsite', 'hybrid', 'remote'))"],
  ["jobs", "closes_on", "TEXT"],
  ["jobs", "door", "TEXT CHECK (door IN ('internship', 'graduate', 'tamheer'))"],
  ["jobs", "ends_on", "TEXT"],
  ["merged_jobs", "kind", "TEXT NOT NULL DEFAULT 'user' CHECK (kind IN ('user', 'identical', 'places'))"],
  ["less_rules", "origin", "TEXT NOT NULL DEFAULT 'you' CHECK (origin IN ('you', 'ai', 'app'))"],
  ["less_rules", "seen_at", "TEXT"],
  ["job_scores", "reasons_ar", "TEXT CHECK (json_valid(reasons_ar))"],
  ["job_scores", "gaps_ar", "TEXT CHECK (json_valid(gaps_ar))"],
  ["source_runs", "how", "TEXT CHECK (how IS NULL OR json_valid(how))"],
  ["company_sources", "read_rung", "TEXT CHECK (read_rung IN ('plain', 'headless', 'visible'))"],
  ["company_sources", "door_verdicts", "TEXT CHECK (door_verdicts IS NULL OR json_valid(door_verdicts))"],
  ["company_sources", "place_filter", "TEXT CHECK (place_filter IS NULL OR json_valid(place_filter))"],
  ["company_sources", "doors_at", "TEXT"],
  ["score_runs", "purpose", "TEXT NOT NULL DEFAULT 'score' CHECK (purpose IN ('score', 'translate', 'propose', 'titles', 'careers', 'describe'))"],
  ["derived_state", "student", "INTEGER CHECK (student IN (0, 1))"],
  ["derived_state", "max_years", "INTEGER CHECK (max_years >= 0)"],
  ["derived_state", "years_limit", "INTEGER CHECK (years_limit >= 0)"],
  ["derived_state", "places", "TEXT CHECK (places IS NULL OR json_valid(places))"],
  ["derived_state", "entry", "INTEGER CHECK (entry IN (0, 1))"],
  ["derived_state", "scoring", "INTEGER CHECK (scoring IN (0, 1))"],
  ["jobs", "years_stated", "INTEGER"],
  ["jobs", "for_graduates", "INTEGER CHECK (for_graduates IN (0, 1))"],
  ["linkedin_queue", "sending", "INTEGER NOT NULL DEFAULT 0 CHECK (sending IN (0, 1))"],
  ["jobs", "spans_places", "INTEGER NOT NULL DEFAULT 0 CHECK (spans_places IN (0, 1))"],
  ["source_runs", "board", "INTEGER"],
  ["source_runs", "in_places", "INTEGER"],
  ["source_runs", "pid", "INTEGER"],
  ["score_runs", "pid", "INTEGER"],
  ["linkedin_requests", "server_failed", "INTEGER NOT NULL DEFAULT 0"],
  ["careers_pages", "doubt", "TEXT CHECK (doubt IS NULL OR json_valid(doubt))"],
  ["jobs", "title_from_kind", "INTEGER NOT NULL DEFAULT 0 CHECK (title_from_kind IN (0, 1))"],
  ["jobs", "was_in_place", "INTEGER CHECK (was_in_place IN (0, 1))"],
];

function addColumns(db: Database): void {
  for (const [table, column, declaration] of ADD_COLUMNS) {
    const has = db.query<{ name: string }, []>(`PRAGMA table_info(${table})`).all().some((c) => c.name === column);
    if (has) continue;
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${declaration}`);
    // Before origins, a rule the AI proposed was the one with reasons: one the user made had none. Every rule then
    // stored has been seen, so none lights the Preferences dot.
    if (table === "less_rules" && column === "origin") db.exec("UPDATE less_rules SET origin = 'ai' WHERE reasons <> '[]'");
    if (table === "less_rules" && column === "seen_at") db.exec("UPDATE less_rules SET seen_at = updated_at");
    // Before it, every followed company's board was read whole: a job of one that states no place may be anywhere.
    if (table === "jobs" && column === "spans_places") db.exec("UPDATE jobs SET spans_places = 1 WHERE source LIKE 'company:%'");
  }
}

// A file from before the 'job_type' skip reason: its skip_reasons table refuses it, and a CHECK cannot be changed in
// place, so the table is copied into one that allows it.
function widenSkipReasons(db: Database): void {
  const sql = db.query<{ sql: string }, []>("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'skip_reasons'").get()?.sql ?? "";
  if (sql.includes("'job_type'")) return;
  db.transaction(() => {
    db.exec(`CREATE TABLE skip_reasons_wide (
      job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
      reason TEXT NOT NULL CHECK (reason IN ('salary', 'location', 'seniority', 'company', 'role_type', 'job_type', 'other')),
      PRIMARY KEY (job_id, reason)
    )`);
    db.exec("INSERT INTO skip_reasons_wide SELECT job_id, reason FROM skip_reasons; DROP TABLE skip_reasons; ALTER TABLE skip_reasons_wide RENAME TO skip_reasons");
  })();
}

// A file from before the title judge, the careers finder or descriptions read from pages: its score_runs refuses a run
// with purpose 'titles', 'careers' or 'describe'. A CHECK cannot be changed in place, and job_scores points at the
// table, so it is copied into one that allows every purpose with foreign keys off, as SQLite's own steps for changing
// a table say. Before the main
// transaction, since foreign keys cannot be switched inside one; a new file has no table yet and gets schema.sql's.
const PURPOSES = "purpose IN ('score', 'translate', 'propose', 'titles', 'careers', 'describe')";
function widenRunPurposes(db: Database): void {
  const sql = db.query<{ sql: string }, []>("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'score_runs'").get()?.sql;
  if (!sql || sql.includes(PURPOSES) || !/purpose IN \([^)]*\)/.test(sql)) return;
  db.exec("PRAGMA foreign_keys = OFF");
  try {
    db.transaction(() => {
      // A table renamed by an earlier copy is stored as CREATE TABLE "score_runs".
      db.exec(sql.replace(/^CREATE TABLE\s+["`[]?score_runs["`\]]?/, "CREATE TABLE score_runs_wide").replace(/purpose IN \([^)]*\)/, PURPOSES));
      db.exec("INSERT INTO score_runs_wide SELECT * FROM score_runs; DROP TABLE score_runs; ALTER TABLE score_runs_wide RENAME TO score_runs");
    })();
  } finally {
    db.exec("PRAGMA foreign_keys = ON");
  }
}

// A file from before the AI stated the years a posting asks for: its job_scores lacks the two years columns, and the
// check that ties them together cannot be added in place, so the table is copied into schema.sql's, with foreign keys
// off as SQLite's own steps for changing a table say. Every score keeps its numbers and has years_read 0. The new table
// is made from schema.sql, never from the stored statement, so a table an earlier copy stored under a quoted name
// (CREATE TABLE "score_runs") changes nothing here. Before the main transaction, as widenRunPurposes.
function addScoreYears(db: Database): void {
  const has = db.query<{ name: string }, []>("PRAGMA table_info(job_scores)").all().map((c) => c.name);
  if (has.length === 0 || has.includes("years_read")) return;
  const create = SCHEMA.match(/CREATE TABLE IF NOT EXISTS job_scores \([\s\S]*?\n\);/)![0].replace("IF NOT EXISTS job_scores", "job_scores_years");
  const kept = has.join(", ");
  db.exec("PRAGMA foreign_keys = OFF");
  try {
    db.transaction(() => {
      db.exec(create);
      db.exec(`INSERT INTO job_scores_years (${kept}) SELECT ${kept} FROM job_scores; DROP TABLE job_scores; ALTER TABLE job_scores_years RENAME TO job_scores`);
    })();
  } finally {
    db.exec("PRAGMA foreign_keys = ON");
  }
}

// A file from when a rule lowered scores by its strength: the column goes, and every score is the AI's own again.
function dropRuleStrength(db: Database): void {
  if (!db.query<{ name: string }, []>("PRAGMA table_info(less_rules)").all().some((c) => c.name === "strength")) return;
  db.exec("ALTER TABLE less_rules DROP COLUMN strength; UPDATE job_scores SET score = ai_score WHERE score <> ai_score");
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
  // The last day to apply, YYYY-MM-DD, when the source states one (a board's end date, a page's validThrough).
  closesOn?: string | null;
  // The posting text, when the source's list carries it.
  description?: string | null;
  // Where that text came from: "list" when absent, "page" for the job's own page.
  descriptionSource?: Exclude<DescriptionSource, "detail">;
  // The certain key built from the vendor's own job id, for a source that has one.
  vendorKey?: string | null;
  // The id the source's `detail` command takes, for a source that has one.
  portalId?: string | null;
  // What the job's own page answered when it was opened at the list and gave no posting (fill.ts): stored as the text
  // step's answer (textMissing), so a gone job leaves the lists and a blocked one says so.
  missing?: { state: "gone" | "blocked" | "empty"; error: string };
  // The internship, graduate or Tamheer door of the company's careers site the job was read from (doors.ts). The title
  // is left as the posting wrote it.
  door?: DoorKind | null;
  // A LinkedIn card's own link to its company's page. Read by the LinkedIn searches to tell companies of one name
  // apart (linkedin.ts keepMatching), then dropped: it is never stored.
  companyUrl?: string;
  // The source lists jobs of any place, not only the user's (jobs.spans_places). Left out: it lists only theirs.
  spansPlaces?: boolean;
  // A Telegram post's first picture: kept in job_pictures and saved by pictures.ts.
  picture?: { url: string; width: number; height: number };
  // The title is only the kind of offer a Telegram post named: the posting's own title replaces it once (saveTitle).
  titleFromKind?: true;
}

export type DescriptionSource = "list" | "detail" | "page";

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
  descriptionSource: DescriptionSource | null;
  descriptionAt: string | null;
  portalId: string | null;
  workMode: WorkMode | null;
  door: DoorKind | null;
  summary: string | null;
  firstSeen: string;
  lastSeen: string;
  spansPlaces: boolean;
}

const now = () => new Date().toISOString();

function companyId({ db }: Store, name: string): number {
  db.query("INSERT INTO companies (name) VALUES (?) ON CONFLICT (name) DO NOTHING").run(name);
  return db.query<{ id: number }, [string]>("SELECT id FROM companies WHERE name = ?").get(name)!.id;
}

// The id a posting is stored under: its source's own key, else its certain key.
export const jobId = (job: JobInput): string => job.vendorKey ?? certainKey(job);

// Inserts a job as `new`, under its certain key. A job already stored under
// that key is the same posting: it is marked as seen again, an empty description
// or detail id is filled in from this reading, and `created` is false. Its place is the one this reading states, unless
// that says less than the stored one (text.ts saysLess), states none, or names no place the app can read where the
// stored one does (text.ts namesPlace); `moved` says the place changed. Only the source that stored the job can move it:
// another source that reads the same job in another place adds that place to the ones it has.
export function upsertJob(store: Store, job: JobInput): { id: string; created: boolean; moved: boolean } {
  const { db } = store;
  const id = jobId(job);
  const at = now();
  const text = job.description?.trim() ? job.description.trim() : null;
  const place = normalizeLocation(job.location);
  return db.transaction(() => {
    const inserted = db
      .query(
        `INSERT INTO jobs (id, upstream_key, source, url, url_clean, company_id, title, location, remote, posted_at, salary_text,
           salary_min, salary_max, salary_currency, salary_period, employment_type, description, description_source, description_at,
           portal_id, work_mode, door, first_seen, last_seen, ends_on, closes_on, spans_places, title_from_kind, was_in_place)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0) ON CONFLICT (id) DO NOTHING`,
      )
      .run(
        id, makeKey(job.company, job.title, job.url), job.source, job.url, cleanUrl(job.url),
        job.company ? companyId(store, job.company) : null, job.title, place,
        job.remote == null ? null : job.remote ? 1 : 0, job.postedAt ?? null,
        job.salaryText ?? null, job.salaryMin ?? null, job.salaryMax ?? null, job.salaryCurrency ?? null,
        job.salaryPeriod ?? null, job.employmentType ?? null, text, text ? (job.descriptionSource ?? "list") : null, text ? at : null,
        job.portalId ?? null, workModeOf({ remote: job.remote, location: job.location ?? null, title: job.title, description: text }), job.door ?? null, at, at,
        job.closesOn ?? null, job.closesOn ?? null, job.spansPlaces ? 1 : 0, job.titleFromKind ? 1 : 0,
      );
    if (inserted.changes === 0) {
      const { location: stored, source } = db.query<{ location: string | null; source: string }, [string]>("SELECT location, source FROM jobs WHERE id = ?").get(id)!;
      const read = source === job.source ? place : joinPlaces([stored, place]);
      const moved = statesPlace(read) && !(statesPlace(stored) && (samePlaces(read, stored) || saysLess(read, stored) || (namesPlace(stored) && !namesPlace(read))));
      // A closing date the source states again replaces the stored one: a board may extend a posting. A source that
      // lists only the user's places says the job is in them. A title stored with an entity in it, from before titles
      // were decoded where they enter (fetch/detect.ts plainTitle), takes this reading's.
      db.query(
        `UPDATE jobs SET last_seen = ?1, portal_id = coalesce(portal_id, ?2), door = coalesce(door, ?5),
           ends_on = coalesce(?6, ends_on), closes_on = coalesce(?6, closes_on),
           description_source = CASE WHEN description IS NULL AND ?3 IS NOT NULL THEN 'list' ELSE description_source END,
           description_at = CASE WHEN description IS NULL AND ?3 IS NOT NULL THEN ?1 ELSE description_at END,
           description = coalesce(description, ?3), location = coalesce(?7, location), spans_places = min(spans_places, ?8),
           title = CASE WHEN title GLOB '*&*;*' THEN ?9 ELSE title END
         WHERE id = ?4`,
      ).run(at, job.portalId ?? null, text, id, job.door ?? null, job.closesOn ?? null, moved ? read : null, job.spansPlaces ? 1 : 0, job.title);
      if (job.missing) textMissing(store, id, job.missing.state, job.missing.error);
      if (job.picture) keepPicture(store, id, job.picture);
      return { id, created: false, moved };
    }
    db.query("INSERT INTO job_status (job_id, status, updated_at) VALUES (?, 'new', ?)").run(id, at);
    db.query("INSERT INTO status_history (job_id, from_status, to_status, at) VALUES (?, NULL, 'new', ?)").run(id, at);
    if (job.missing) textMissing(store, id, job.missing.state, job.missing.error);
    if (job.picture) keepPicture(store, id, job.picture);
    return { id, created: true, moved: false };
  })();
}

// A post's picture for a job. A picture already saved stays; one still waiting takes the newer link, which has not
// expired yet, and is tried again.
function keepPicture({ db }: Store, id: string, { url, width, height }: { url: string; width: number; height: number }): void {
  db.query(
    `INSERT INTO job_pictures (job_id, url, width, height) VALUES (?1, ?2, ?3, ?4)
     ON CONFLICT (job_id) DO UPDATE SET url = ?2, width = ?3, height = ?4, error = NULL WHERE file IS NULL`,
  ).run(id, url, width, height);
}

export function getJob({ db }: Store, id: string): Job | null {
  const row = db
    .query<Omit<Job, "remote" | "spansPlaces"> & { remote: number | null; spansPlaces: number }, [string]>(
      `SELECT j.id, j.upstream_key AS upstreamKey, j.source, j.url, j.url_clean AS urlClean, c.name AS company, j.title, j.location, j.remote,
         j.posted_at AS postedAt, j.salary_text AS salaryText, j.salary_min AS salaryMin, j.salary_max AS salaryMax,
         j.salary_currency AS salaryCurrency, j.salary_period AS salaryPeriod,
         j.employment_type AS employmentType, j.description, j.description_source AS descriptionSource,
         j.description_at AS descriptionAt, j.portal_id AS portalId, j.work_mode AS workMode, j.door, j.summary,
         j.first_seen AS firstSeen, j.last_seen AS lastSeen, j.spans_places AS spansPlaces
       FROM jobs j LEFT JOIN companies c ON c.id = j.company_id WHERE j.id = ?`,
    )
    .get(id);
  return row && { ...row, remote: row.remote === null ? null : row.remote === 1, spansPlaces: row.spansPlaces === 1 };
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
// The job leaves this DB's lists only when the tracker file has a line for it: writeDrafted throws otherwise.
export function setStatus(store: Store, id: string, to: Exclude<Target, "skipped">, fields?: TrackerFields): void {
  // Read before the move, so a line without a link stays with the job the Tracker shows it for.
  const jobs = to === "drafted" ? jobRefs(store) : [];
  move(store, id, to, () => {
    if (to !== "drafted") return;
    // A copy merged into another job is tracked as that job.
    const as = (jobs.find((j) => j.id === id) ?? jobs.find((j) => j.keys.includes(id)))!;
    // Its claim to a line comes before that of a job nobody acted on.
    const acted = (j: JobRef) => j === as || j.status === null || j.status === "saved";
    const claims = [...jobs.filter(acted), ...jobs.filter((j) => !acted(j))];
    writeDrafted({ repo: store.repo, job: getJob(store, id)!, fields, listed: listsJob(claims, as.id) });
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

// Sets a job's status for the Tracker, which moves jobs in ways the Inbox does not. A tracked job has no status here
// (`null`): its application lives in the tracker CSV. When its tracker row is taken away the job gets a status again,
// `saved` (the Undo of starting an application) or `skipped` (the user removed it), and the Undo of that puts it back
// as tracked. It writes no tracker row; the caller has written or removed it. Setting the status a job has does nothing.
export function putStatus(store: Store, id: string, to: PreStatus | null): void {
  const { db } = store;
  db.transaction(() => {
    if (!getJob(store, id)) throw new Error(`no job ${id}`);
    const from = getStatus(store, id);
    if (from === to) return;
    if (from !== null && to !== null) return to === "skipped" ? skip(store, id, ["other"]) : setStatus(store, id, to);
    const at = now();
    if (to === null) {
      db.query("DELETE FROM job_status WHERE job_id = ?").run(id);
      db.query("DELETE FROM skip_reasons WHERE job_id = ?").run(id);
      db.query("DELETE FROM skip_notes WHERE job_id = ?").run(id);
      db.query("DELETE FROM reviewed_skips WHERE job_id = ?").run(id);
      db.query("INSERT INTO status_history (job_id, from_status, to_status, at) VALUES (?, ?, 'drafted', ?)").run(id, from, at);
      return;
    }
    db.query("INSERT INTO job_status (job_id, status, updated_at) VALUES (?, ?, ?)").run(id, to, at);
    if (to === "skipped") db.query("INSERT INTO skip_reasons (job_id, reason) VALUES (?, 'other')").run(id);
    db.query("INSERT INTO status_history (job_id, from_status, to_status, at) VALUES (?, NULL, ?, ?)").run(id, to, at);
  })();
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
        db.query("DELETE FROM reviewed_skips WHERE job_id = ?").run(id);
      }
      db.query("INSERT INTO status_history (job_id, from_status, to_status, at) VALUES (?, ?, ?, ?)").run(id, from, to, at);
    }
    // Inside the transaction: a failed file write rolls the status back.
    effect();
  })();
}

export function answeredPairs({ db }: Store): Pair[] {
  return db
    .query<{ a: string; b: string }, []>("SELECT job_a AS a, job_b AS b FROM duplicate_pairs WHERE answer IS NOT NULL")
    .all()
    .map(({ a, b }) => [a, b] as const);
}

// Likely duplicates a check found that are neither merged nor told apart. A pair with a job merged since it was
// queued is left out: the next refresh pairs the job it was merged into instead, if they still look alike.
export function pendingPairs({ db }: Store): Pair[] {
  return db
    .query<{ a: string; b: string }, []>(
      `SELECT job_a AS a, job_b AS b FROM duplicate_pairs p
       WHERE answer IS NULL AND NOT EXISTS (SELECT 1 FROM merged_jobs m WHERE m.job_id IN (p.job_a, p.job_b))
       ORDER BY job_a, job_b`,
    )
    .all()
    .map(({ a, b }) => [a, b] as const);
}

// Every `new` job not merged into another, as silentMerges reads them.
export function mergeCandidates({ db }: Store): MergeJob[] {
  return db
    .query<Omit<MergeJob, "hidden"> & { hidden: number }, []>(
      `SELECT j.id, j.url, c.name AS company, j.title, j.location, j.first_seen AS firstSeen, length(coalesce(j.description, '')) AS textLength,
         EXISTS (SELECT 1 FROM filter_results f WHERE f.job_id = j.id AND f.outcome = 'failed') AS hidden
       FROM jobs j JOIN job_status s ON s.job_id = j.id AND s.status = 'new' LEFT JOIN companies c ON c.id = j.company_id
       WHERE NOT EXISTS (SELECT 1 FROM merged_jobs m WHERE m.job_id = j.id)`,
    )
    .all()
    .map((row) => ({ ...row, hidden: row.hidden === 1 }));
}

// Pairs the user answered "different": silentMerges never merges them.
export function differentPairs({ db }: Store): Pair[] {
  return db
    .query<{ a: string; b: string }, []>("SELECT job_a AS a, job_b AS b FROM duplicate_pairs WHERE answer = 'different'")
    .all()
    .map(({ a, b }) => [a, b] as const);
}

// Records silent merges. A job already merged is left as it is. Returns how many were recorded.
export function recordMerges({ db }: Store, merges: readonly { job: string; into: string; kind: MergeKind }[]): number {
  const add = db.query("INSERT INTO merged_jobs (job_id, into_id, merged_at, kind) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING");
  const at = now();
  return db.transaction(() => merges.reduce((n, m) => n + add.run(m.job, m.into, at, m.kind).changes, 0))();
}

// Undoes a silent merge: the job is listed again, and the pair is recorded as "different" so it is not merged again.
// False when the job was not silently merged.
export function undoMerge(store: Store, id: string): boolean {
  const { db } = store;
  return db.transaction(() => {
    const row = db
      .query<{ target: string }, [string]>("SELECT into_id AS target FROM merged_jobs WHERE job_id = ? AND kind IN ('identical', 'places')")
      .get(id);
    if (!row) return false;
    db.query("DELETE FROM merged_jobs WHERE job_id = ?").run(id);
    const [a, b] = id < row.target ? [id, row.target] : [row.target, id];
    db.query(
      `INSERT INTO duplicate_pairs (job_a, job_b, answer, answered_at) VALUES (?, ?, 'different', ?)
       ON CONFLICT (job_a, job_b) DO UPDATE SET answer = 'different', answered_at = excluded.answered_at`,
    ).run(a, b, now());
    return true;
  })();
}

// Joins a job split off by undoMerge back into `into` (the Undo of "These are different jobs"): the merge is recorded
// again and the "different" answer that kept the two apart is dropped. False when either job is missing, the job is
// already merged, or the two are the same job.
export function redoMerge(store: Store, id: string, into: string, kind: Exclude<MergeKind, "user">): boolean {
  const { db } = store;
  return db.transaction(() => {
    const known = (job: string) => db.query("SELECT 1 FROM jobs WHERE id = ?").get(job) !== null;
    if (id === into || !known(id) || !known(into) || db.query("SELECT 1 FROM merged_jobs WHERE job_id IN (?, ?)").get(id, into)) return false;
    const [a, b] = id < into ? [id, into] : [into, id];
    db.query("DELETE FROM duplicate_pairs WHERE job_a = ? AND job_b = ? AND answer = 'different'").run(a, b);
    db.query("INSERT INTO merged_jobs (job_id, into_id, merged_at, kind) VALUES (?, ?, ?, ?)").run(id, into, now(), kind);
    return true;
  })();
}

// Queues likely duplicates for the user and returns how many were not queued
// before. A pair already queued or answered stays as it is.
export function addLikelyPairs({ db }: Store, pairs: readonly Pair[]): number {
  const add = db.query("INSERT INTO duplicate_pairs (job_a, job_b) VALUES (?, ?) ON CONFLICT DO NOTHING");
  return pairs.reduce((added, [a, b]) => added + add.run(a, b).changes, 0);
}

export function dedupJobs({ db }: Store): DedupJob[] {
  return db
    .query<DedupJob, []>(
      `SELECT j.id, j.url, c.name AS company, j.title, j.location FROM jobs j LEFT JOIN companies c ON c.id = j.company_id
       WHERE NOT EXISTS (SELECT 1 FROM merged_jobs m WHERE m.job_id = j.id)`,
    )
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

// A company the person stopped following, or (`undone`) one whose unfollow they took back.
export function setUnfollowed({ db }: Store, name: string, undone = false): void {
  if (undone) db.query("DELETE FROM unfollowed_companies WHERE name = ?").run(name);
  else db.query("INSERT INTO unfollowed_companies (name, at) VALUES (?, ?) ON CONFLICT (name) DO UPDATE SET at = excluded.at").run(name, new Date().toISOString());
}

// The companies never to suggest: those the person stopped following, and those whose job they removed as "not this
// company" (while it stays removed).
export function leftOutCompanies({ db }: Store): string[] {
  return db
    .query<{ name: string }, []>(
      `SELECT name FROM unfollowed_companies
       UNION SELECT c.name FROM skip_reasons r JOIN job_status s ON s.job_id = r.job_id AND s.status = 'skipped'
         JOIN jobs j ON j.id = r.job_id JOIN companies c ON c.id = j.company_id WHERE r.reason = 'company'
       ORDER BY name`,
    )
    .all()
    .map((r) => r.name);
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

export function getRelevance({ db }: Store, id: string): { tier: Tier; why: Why } | null {
  const row = db
    .query<{ tier: Tier; code: WhyCode; term: string | null }, [string]>("SELECT tier, why_code AS code, why_term AS term FROM job_relevance WHERE job_id = ?")
    .get(id);
  return row && { tier: row.tier, why: { code: row.code, term: row.term } };
}

// Bump when the folding of places changes what it decides, so stored verdicts are recomputed. The code that decides
// the rest is read below: an update that changes it recomputes them without anyone remembering to bump this.
const DERIVED_VERSION = 4;
const DERIVED_CODE = (() => {
  const hash = createHash("sha256");
  for (const file of ["filters.ts", "relevance.ts", "text.ts", "closing.ts", "choices.ts", "level.ts"]) {
    try {
      hash.update(readFileSync(join(import.meta.dir, "..", file)));
    } catch {
      hash.update(`${file} unread`);
    }
  }
  return hash.digest("hex");
})();

// The preferences the stored verdicts depend on, as a hash.
export function prefsHash(prefs: Preferences): string {
  const { roles, experience, excludeTitleTerms, locations, workModes, employmentTypes, salaryMin, graduatePrograms, tamheer, maxYearsAsked } = prefs;
  const basis = {
    v: DERIVED_VERSION, code: DERIVED_CODE, roles, experience, excludeTitleTerms, locations, workModes, employmentTypes, salaryMin: salaryMin ?? null, graduatePrograms: graduatePrograms ?? null,
    tamheer: tamheer ?? null, student: studentOf(prefs), titles: settingsHash(prefs), maxYears: maxYearsAsked ?? null,
    scoring: prefs.scoring !== null,
  };
  return createHash("sha256").update(JSON.stringify(basis)).digest("hex");
}

// The title judge's instructions, read into the settings hash: a changed prompt judges every title again. Line ends
// are a checkout's choice, not a change.
const JUDGE_PROMPT = (() => {
  try {
    return readFileSync(join(import.meta.dir, "..", "titles", "prompt.md"), "utf8").replace(/\r\n/g, "\n");
  } catch {
    return "prompt unread";
  }
})();

// The settings the title judge is given (titles/judge.ts), as a hash: an AI verdict counts only under the settings it
// was given, so a change to any of them falls back to the word lists until the next look judges the titles again.
export function settingsHash(prefs: Pick<Preferences, "roles" | "experience" | "student" | "graduatePrograms" | "tamheer">): string {
  const basis = {
    prompt: JUDGE_PROMPT, roles: prefs.roles, levels: prefs.experience, student: studentOf(prefs), graduatePrograms: prefs.graduatePrograms ?? null,
    tamheer: prefs.tamheer ?? null,
  };
  return createHash("sha256").update(JSON.stringify(basis)).digest("hex");
}

// The key an owner's verdict is stored under: it counts under any settings.
const ANY_SETTINGS = "";

// The stored verdicts that count under `hash`: the AI's under those settings, the owner's under any, the owner's
// winning.
export function titleVerdicts({ db }: Store, hash: string): VerdictOf {
  const rows = db
    .query<{ title: string; verdict: TitleVerdict; origin: "ai" | "owner" }, [string, string]>(
      "SELECT title_norm AS title, verdict, origin FROM title_verdicts WHERE settings_hash IN (?, ?) ORDER BY origin = 'owner'",
    )
    .all(hash, ANY_SETTINGS);
  const map = new Map(rows.map((r) => [r.title, r.verdict]));
  return (title) => map.get(titleKey(title)) ?? null;
}

// Stores the AI's verdicts, by title, under `hash`. An owner's verdict is never replaced: it sits under its own key.
export function saveTitleVerdicts({ db }: Store, hash: string, verdicts: readonly (readonly [title: string, verdict: TitleVerdict])[]): void {
  const put = db.query(
    `INSERT INTO title_verdicts (title_norm, settings_hash, verdict, origin, at) VALUES (?, ?, ?, 'ai', ?)
     ON CONFLICT DO UPDATE SET verdict = excluded.verdict, at = excluded.at`,
  );
  const at = now();
  db.transaction(() => {
    for (const [title, verdict] of verdicts) put.run(titleKey(title), hash, verdict, at);
  })();
}

// "Bring back" on a title the AI set aside: the owner keeps it, under any settings, for good. `keep` false takes the
// owner's verdict back (Undo), and the AI's, if any, counts again.
export function ownTitle({ db }: Store, title: string, keep: boolean): void {
  if (keep) {
    db.query("INSERT INTO title_verdicts (title_norm, settings_hash, verdict, origin, at) VALUES (?, ?, 'keep', 'owner', ?) ON CONFLICT DO UPDATE SET verdict = 'keep', at = excluded.at")
      .run(titleKey(title), ANY_SETTINGS, now());
  } else {
    db.query("DELETE FROM title_verdicts WHERE title_norm = ? AND settings_hash = ?").run(titleKey(title), ANY_SETTINGS);
  }
}

// Every job with this title, as titleKey reads it.
export function jobsTitled({ db }: Store, title: string): string[] {
  const key = titleKey(title);
  return db.query<{ id: string; title: string }, []>("SELECT id, title FROM jobs").all().filter((r) => titleKey(r.title) === key).map((r) => r.id);
}

// The titles the judge is asked about (titles/judge.ts): those of new jobs no rule of the word lists decided
// (relevance.ts JUDGED), passing every filter, not merged into another, with no verdict under `prefs`. One entry
// per title, with every job that carries it (merged copies and saved jobs too), for the verdict to tier.
export function titlesToJudge(store: Store, prefs: Preferences): { title: string; ids: string[] }[] {
  const listed = titleGate(prefs);
  const verdictOf = titleVerdicts(store, settingsHash(prefs));
  const rows = store.db
    .query<{ id: string; title: string; door: DoorKind | null; open: number }, []>(
      `SELECT j.id, j.title, j.door, coalesce(s.status, 'new') = 'new'
         AND NOT EXISTS (SELECT 1 FROM merged_jobs m WHERE m.job_id = j.id)
         AND NOT EXISTS (SELECT 1 FROM filter_results f WHERE f.job_id = j.id AND f.outcome = 'failed') AS open
       FROM jobs j LEFT JOIN job_status s ON s.job_id = j.id ORDER BY j.first_seen, j.id`,
    )
    .all();
  const out = new Map<string, { title: string; ids: string[] }>();
  for (const { title, door, open } of rows) {
    const key = titleKey(title);
    if (open && !out.has(key) && JUDGED.has(listed(title, door).why.code) && verdictOf(title) === null) out.set(key, { title, ids: [] });
  }
  for (const { id, title } of rows) out.get(titleKey(title))?.ids.push(id);
  return [...out.values()];
}

// Recomputes the hard-filter verdict, the title gate's tier, the stated work mode, the stated closing date, the level its
// words state and which of its places is shown first, of `ids` (every job when left out) under `prefs`. A stored title verdict overrides the word lists unless a rule decided.
export function evaluateJobs(store: Store, prefs: Preferences, ids?: readonly string[]): void {
  const { db } = store;
  const gate = titleGate(prefs, titleVerdicts(store, settingsHash(prefs)));
  const postingGate = studentGate(studentOf(prefs));
  const setTier = db.query(
    `INSERT INTO job_relevance (job_id, tier, why_code, why_term) VALUES (?, ?, ?, ?)
     ON CONFLICT (job_id) DO UPDATE SET tier = excluded.tier, why_code = excluded.why_code, why_term = excluded.why_term`,
  );
  const setPlace = db.query("UPDATE jobs SET location = ? WHERE id = ?");
  const setInPlace = db.query("UPDATE jobs SET was_in_place = 1 WHERE id = ?");
  const setMode = db.query("UPDATE jobs SET work_mode = ? WHERE id = ?");
  // The date the source states wins over the one read from the text.
  const setCloses = db.query("UPDATE jobs SET closes_on = coalesce(ends_on, ?) WHERE id = ?");
  const setLevel = levelWriter(db);
  const all = ids ?? db.query<{ id: string }, []>("SELECT id FROM jobs").all().map((r) => r.id);
  db.transaction(() => {
    for (const id of all) {
      const job = getJob(store, id);
      if (!job) continue;
      const place = job.location && wantedFirst(job.location, prefs.locations.allowed);
      if (place !== job.location) setPlace.run(place, id);
      const filtered = applyFilters(job, prefs);
      setFilterResult(store, id, filtered);
      if (!filtered.failed.includes("location") && !filtered.labels.includes("location_unknown")) setInPlace.run(id);
      // A posting that asks for a current student, for a user who is not one, sets the job aside whatever its title says:
      // a title's reason gives way to a score, and this one must not.
      const { tier, why } = postingGate(job.description) ?? gate(job.title, job.door);
      // A job that may be anywhere is not on target until its place is read (filters.ts location_unknown).
      const waits = tier === "on_target" && filtered.labels.includes("location_unknown");
      setTier.run(id, waits ? "maybe" : tier, why.code, why.term);
      const mode = workModeOf(job);
      if (mode !== job.workMode) setMode.run(mode, id);
      setCloses.run(closingDate(job.description, job.postedAt ?? job.firstSeen), id);
      setLevel(job);
    }
  })();
}

// Stores what a posting's words say of its level (level.ts).
function levelWriter(db: Database): (job: Pick<Job, "id" | "title" | "door" | "description">) => void {
  const set = db.query("UPDATE jobs SET years_stated = ?, for_graduates = ? WHERE id = ?");
  return ({ id, title, door, description }) => void set.run(yearsStated(description), Number(forGraduates(title, door, description)), id);
}

// A merge of `merged_jobs m` that folds one job's places into a job still new. Which jobs the filters hide decides
// these (dedup.ts silentMerges), so they are made again whenever the jobs or the verdicts change.
const PLACES_FOLD = "m.kind = 'places' AND m.into_id IN (SELECT job_id FROM job_status WHERE status = 'new')";
// A copy in the user's places that was merged into a job still new, whose own place has since left them: that job is set
// aside, and the copy would be hidden behind it.
const outside = (id: string) => `EXISTS (SELECT 1 FROM filter_results f WHERE f.job_id = ${id} AND f.name = 'location' AND f.outcome = 'failed')`;
const LEFT_BEHIND = `m.kind = 'identical' AND m.into_id IN (SELECT job_id FROM job_status WHERE status = 'new') AND ${outside("m.into_id")} AND NOT ${outside("m.job_id")}`;

// Merges the copies no one needs to be asked about, for the jobs and verdicts as they are now: every places fold, and
// every copy left behind by its job, is taken apart and made again with them. Returns how many more jobs are merged than before. The grouper folds the same
// jobs the same way under other preferences, which is what keeps its counts the Inbox's own.
export function mergeCopies(store: Store): number {
  const { db } = store;
  const merged = () => db.query<{ n: number }, []>("SELECT count(*) AS n FROM merged_jobs").get()!.n;
  return db.transaction(() => {
    const before = merged();
    db.query(`DELETE FROM merged_jobs AS m WHERE (${PLACES_FOLD}) OR (${LEFT_BEHIND})`).run();
    recordMerges(store, silentMerges(mergeCandidates(store), companyAliases(store), differentPairs(store)));
    return merged() - before;
  })();
}

// Brings every stored verdict in line with `prefs`: a Settings change applies to the jobs already stored, not only
// to the next check's. Does nothing while the verdicts already match. True when it recomputed.
export function syncVerdicts(store: Store, prefs: Preferences): boolean {
  const { db } = store;
  const hash = prefsHash(prefs);
  const stored = db.query<{ hash: string }, []>("SELECT prefs_hash AS hash FROM derived_state").get()?.hash ?? null;
  const missing = db.query("SELECT 1 FROM jobs j WHERE NOT EXISTS (SELECT 1 FROM job_relevance r WHERE r.job_id = j.id) LIMIT 1").get() !== null;
  if (stored === hash && !missing) return false;
  evaluateJobs(store, prefs);
  mergeCopies(store);
  const student = studentOf(prefs);
  db.query(
    `INSERT INTO derived_state (id, prefs_hash, student, max_years, years_limit, places, entry, scoring) VALUES (1, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT DO UPDATE SET prefs_hash = excluded.prefs_hash, student = excluded.student, max_years = excluded.max_years, years_limit = excluded.years_limit,
       places = excluded.places, entry = excluded.entry, scoring = excluded.scoring`,
  ).run(hash, student === null ? null : Number(student), typeof prefs.maxYearsAsked === "number" ? prefs.maxYearsAsked : null, yearsLimit(prefs), JSON.stringify(prefs.locations.allowed), Number(seeksEntry(prefs.experience)), Number(prefs.scoring !== null));
  return true;
}

// `fetched` is every posting the source read. `board` is how many jobs the board itself lists: the read's count for a
// board read whole, the count the board states for one asked for the places or their country, null when that is not
// known. `inPlaces` is how many of the postings read are in the user's places (filters.ts placeVerdict), null when the
// user chose none. Both are left out by a run from before they were counted (source_runs.board, in_places).
export interface RunCounts {
  fetched: number;
  new: number;
  merged: number;
  hidden: number;
  board?: number | null;
  inPlaces?: number | null;
}

// How many jobs a read found on the board, in the user's places or not: a board that lists jobs, none of them in the
// places, is not a board that lists none.
export const boardSize = (run: RunCounts): number => Math.max(run.fetched, run.board ?? 0);
// `how` says how the source was read and why (fetch/read.ts); a source with nothing to say about it leaves it out.
export type RunOutcome = ({ outcome: "ok" } & RunCounts & { how?: ReadHow }) | { outcome: "error"; error: string; how?: ReadHow };
// `outcome: null` is a run that never finished: the process died mid-run.
export type SourceRun = { id: number; source: string; startedAt: string } & (RunOutcome | { outcome: null });

export function startRun({ db }: Store, source: string): number {
  return Number(db.query("INSERT INTO source_runs (source, started_at, pid) VALUES (?, ?, ?)").run(source, now(), process.pid).lastInsertRowid);
}

// LinkedIn's queue (linkedin.ts linkedinQueue): when the last request started, the gap before the one after it, and
// whether it is still under way (its start is then its turn's, until it ends and says when it left); null before the
// first.
export function linkedinTurn({ db }: Store): { lastStart: number; gapMs: number; sending: boolean } | null {
  const row = db.query<{ lastStart: number; gapMs: number; sending: number }, []>("SELECT last_start AS lastStart, gap_ms AS gapMs, sending FROM linkedin_queue WHERE id = 1").get();
  return row && { ...row, sending: row.sending === 1 };
}

// Takes the next turn at `at`, if no one took it since `after` (the last start read, null before the first). False when
// another process took it first.
export function takeLinkedInTurn({ db }: Store, at: number, gapMs: number, after: number | null): boolean {
  const took = after === null
    ? db.query("INSERT OR IGNORE INTO linkedin_queue (id, last_start, gap_ms, sending) VALUES (1, ?, ?, 1)").run(at, gapMs)
    : db.query("UPDATE linkedin_queue SET last_start = ?, gap_ms = ?, sending = 1 WHERE id = 1 AND last_start = ?").run(at, gapMs, after);
  return took.changes === 1;
}

// Ends the request whose turn was at `at`: it left at `left`, which the next gap counts from. A turn another process
// has taken since stays theirs.
export function endLinkedInTurn({ db }: Store, at: number, left: number): void {
  db.query("UPDATE linkedin_queue SET last_start = ?, sending = 0 WHERE id = 1 AND last_start = ? AND sending = 1").run(left, at);
}

export type LinkedInKind = "role" | "company" | "detail" | "suggest";
// `serverFailed`: retries after LinkedIn's server failed (a 5xx), kept apart from the refusals (a 429, a 999, a sign-in page).
export type LinkedInCount = { day: string; kind: LinkedInKind; sent: number; refused: number; serverFailed: number };

export function countLinkedIn({ db }: Store, day: string, kind: LinkedInKind, what: "sent" | "refused" | "server_failed", n = 1): void {
  if (n === 0) return;
  db.query(`INSERT INTO linkedin_requests (day, kind, ${what}) VALUES (?, ?, ?) ON CONFLICT (day, kind) DO UPDATE SET ${what} = ${what} + ?`).run(day, kind, n, n);
}

export function linkedinCounts({ db }: Store): LinkedInCount[] {
  return db.query<LinkedInCount, []>("SELECT day, kind, sent, refused, server_failed AS serverFailed FROM linkedin_requests ORDER BY day, kind").all();
}

// When the LinkedIn search `key` last ran and its jobs were stored (linkedin_searches); null for one never run.
export function lastSearched({ db }: Store, key: string): Date | null {
  const row = db.query<{ at: string }, [string]>("SELECT last_ok AS at FROM linkedin_searches WHERE key = ?").get(key);
  return row ? new Date(row.at) : null;
}

// A check that began before a Look now and ends after it leaves the later time.
export function markSearched({ db }: Store, keys: readonly string[], at: string): void {
  const set = db.query("INSERT INTO linkedin_searches (key, last_ok) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET last_ok = max(last_ok, excluded.last_ok)");
  for (const key of keys) set.run(key, at);
}

// The last read of a LinkedIn company page's own id (linkedin_company_ids), by the page's slug; null for a page never
// read. `id` is null when the read found none, `error` set when it failed.
export type CompanyIdRead = { id: string | null; error: string | null; lookedAt: string };
export function linkedinCompanyId({ db }: Store, slug: string): CompanyIdRead | null {
  return db.query<CompanyIdRead, [string]>("SELECT id, error, looked_at AS lookedAt FROM linkedin_company_ids WHERE slug = ?").get(slug);
}

export function setLinkedInCompanyId({ db }: Store, slug: string, { id, error }: Omit<CompanyIdRead, "lookedAt">, at = now()): void {
  db.query("INSERT INTO linkedin_company_ids (slug, id, looked_at, error) VALUES (?, ?, ?, ?) ON CONFLICT (slug) DO UPDATE SET id = excluded.id, looked_at = excluded.looked_at, error = excluded.error")
    .run(slug, id, at, error);
}

// The last look on a followed company's own site for its LinkedIn page (linkedin_page_looks); null for none.
export type PageLook = { url: string; outcome: "found" | "none" | "unread"; lookedAt: string };
export function linkedinPageLook({ db }: Store, company: string): PageLook | null {
  return db.query<PageLook, [string]>("SELECT url, outcome, looked_at AS lookedAt FROM linkedin_page_looks WHERE company = ?").get(company);
}

export function setLinkedInPageLook({ db }: Store, company: string, { url, outcome }: Omit<PageLook, "lookedAt">, at = now()): void {
  db.query("INSERT INTO linkedin_page_looks (company, url, looked_at, outcome) VALUES (?, ?, ?, ?) ON CONFLICT (company) DO UPDATE SET url = excluded.url, looked_at = excluded.looked_at, outcome = excluded.outcome")
    .run(company, url, at, outcome);
}

// Returns the run's end. `at` keeps an end already stored when the run's outcome is written again (a company's LinkedIn
// jobs, which join its run after its careers read ended).
export function finishRun({ db }: Store, id: number, run: RunOutcome, at = now()): string {
  const counts = run.outcome === "ok" ? [run.fetched, run.new, run.merged, run.hidden, run.board ?? null, run.inPlaces ?? null] : [null, null, null, null, null, null];
  db.query("UPDATE source_runs SET finished_at = ?, outcome = ?, error = ?, fetched = ?, new = ?, merged = ?, hidden = ?, board = ?, in_places = ?, how = ? WHERE id = ?")
    .run(at, run.outcome, run.outcome === "error" ? run.error : null, ...counts, run.how ? JSON.stringify(run.how) : null, id);
  return at;
}

// A job as the Inbox lists it. `fresh` is a job its source's latest finished read found (or one still reading);
// `seen` is one the user has opened. `score` is null until the AI scored it.
export type Held = { score: number; asked: number; limit: number };

export interface InboxJob {
  id: string;
  title: string;
  company: string | null;
  location: string | null;
  remote: boolean | null;
  postedAt: string | null;
  firstSeen: string;
  url: string;
  // The source that stored it first: a portal CLI's name ("linkedin-search", "telegram-search") or "company:<name>".
  source: string;
  // The pay as the posting wrote it, and as numbers when a source could read them, so the page can say it in its own
  // language. `salary` is null when no amount was read.
  salaryText: string | null;
  salary: { min: number | null; max: number | null; currency: string | null; period: Period | null } | null;
  employmentType: EmploymentType | null;
  summary: string | null;
  fresh: boolean;
  seen: boolean;
  // `band` is the Inbox's three bands; `fit` is upstream /rank's five. `verdicts` is null for a job scored before they
  // were stored. `reasons` and `gaps` are as the job was scored; `ar` holds them in Arabic when the scorer gave both
  // languages (they are then English), and is null for a score from before that, which the page shows as it is.
  score: {
    score: number; band: Band; fit: Fit; reasons: string[]; gaps: string[]; ar: { reasons: string[]; gaps: string[] } | null; verdicts: Verdicts | null;
    // Set when the years the posting asks for hold the score down: the score without that, the years and the limit.
    held: Held | null;
  } | null;
  labels: Label[];
}

// Where an Inbox job is listed. main: a Strong, Good or Moderate score (45 and up), a Weak one of a job for fresh
// graduates when the user looks for a first job, and, while no AI is chosen for scoring, every unscored job on target or
// maybe. unscored: those jobs once an AI is chosen, until it has read them. lower: a Weak score (30 to 44). set_aside:
// off target, a Poor score (under 30), a location or language FAIL, a posting for current students when the user is not
// one, more years of experience asked than the user allows, hidden by a hard filter, covered by a rule the user has in use,
// or removed by the user. Nothing is deleted: set-aside jobs stay reachable, each with its reason, until the tidy in
// inboxGroups takes them out of view.
export const INBOX_GROUPS = ["main", "unscored", "lower", "set_aside"] as const;
export type InboxGroup = (typeof INBOX_GROUPS)[number];
export type SetAside =
  | { kind: "filter"; filters: FilterName[] }
  // A rule the user has in use covers the job: which rule, and the field and term of it that matched.
  | { kind: "rule"; ruleId: number; field: MatchField; term: string }
  | { kind: "low_score"; score: number }
  | { kind: "off_target"; why: Why }
  // The AI's gate failed: the posting needs a move (never to one of the user's places, filters.ts locationVerdict) or a
  // language the profile does not have. `note` quotes it.
  | { kind: "veto"; gates: ("location" | "language")[]; note: string | null }
  // The AI read that the posting asks for `asked` years of experience, more than the user's `limit`.
  | { kind: "years"; asked: number; limit: number }
  // The user removed it ("Not for me", or Remove in the Tracker). "Bring back" lists it as new again.
  | { kind: "removed" };

// The state of a job's posting text. ready: stored (`source` says from where). waiting: the next enrich step fetches
// it. not_fetched: set aside, so never fetched. closed: its closing date has passed, so never fetched. gone, blocked,
// failed, empty: the last fetch's outcome.
export type TextState = "ready" | "waiting" | "not_fetched" | "closed" | "gone" | "blocked" | "failed" | "empty";

// Today as YYYY-MM-DD where the user is: a closing date is a day on the posting's own calendar.
const localToday = (at = new Date()) => new Date(at.getTime() - at.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
// A posting has closed once the day after its closing date begins. A future date, or none, changes nothing.
export const closedBy = (closesOn: string | null, today = localToday()) => closesOn !== null && closesOn < today;
// A job's closing date: the stored one, else the day the AI read from the text when it read one.
const closingOf = (closesOn: string | null, deadline: string | null) => closesOn ?? (deadline && /^\d{4}-\d{2}-\d{2}$/.test(deadline) ? deadline : null);
export type PostingText = { state: TextState; source: DescriptionSource | null; at: string | null };

export interface InboxEntry extends InboxJob {
  // The kind of programme the job is (relevance.ts programFor: its door's, else the one its title names), or null for any
  // other job.
  program: ProgramKind | null;
  // The internship, graduate or Tamheer door of the company's careers site the job was read from, or null (doors.ts).
  door: DoorKind | null;
  // The company is a recruiting agency, or hides its name (agency.ts): the posting does not say who the employer is.
  agency: boolean;
  // The last day to apply, YYYY-MM-DD: the date the posting text states (closing.ts), else the one the AI read from
  // it; null when neither says.
  closesOn: string | null;
  group: InboxGroup;
  tier: Tier;
  why: Why;
  setAside: SetAside | null;
  workMode: WorkMode | null;
  text: PostingText;
  // Other places the same job is open in: the rest of its own posting's, and those of the jobs merged into it as `places`.
  places: string[];
  // The same posting found elsewhere, merged into it as `identical`: each copy's id, source and link.
  copies: { id: string; source: string; url: string }[];
  // Every job merged into it without asking, by how: what "These are different jobs" splits off, and its Undo joins back.
  merged: { id: string; kind: SilentMerge }[];
}
export type SilentMerge = Exclude<MergeKind, "user">;
export type InboxGroups = { [G in InboxGroup as G extends "set_aside" ? "setAside" : G]: InboxEntry[] };
// `picture`: the shape of the Telegram post's saved picture (pictures.ts), served at /jobs/<id>/picture; `pictureOnly`:
// the post is a picture with no words; `linkedinOff`: the posting is on LinkedIn, which is off, so the job holds only
// what its source said (enrich.ts).
export type InboxDetail = InboxEntry & { description: string | null; picture: { width: number; height: number } | null; pictureOnly: boolean; linkedinOff: boolean };

// telegram-search's mark for a post that is a picture with no words, kept as the text step's answer (sources.ts).
export const PICTURE_ONLY = "the post is a picture with no words; open it in Telegram to read it";

// A job's detail with what its Telegram post adds.
function withPost(store: Store, detail: (InboxEntry & { description: string | null }) | null): InboxDetail | null {
  if (!detail) return null;
  const picture = store.db.query<{ width: number; height: number }, [string]>("SELECT width, height FROM job_pictures WHERE job_id = ? AND file IS NOT NULL").get(detail.id) ?? null;
  const said = store.db.query<{ error: string | null }, [string]>("SELECT error FROM job_enrich WHERE job_id = ?").get(detail.id)?.error;
  return { ...detail, picture, pictureOnly: !detail.description && said === PICTURE_ONLY, linkedinOff: !detail.description && said === LINKEDIN_OFF };
}

// Each fit band's group, as upstream /rank reads its bands: Strong, Good and Moderate are worth a look, Weak is
// "probably skip", Poor is "skip".
export const FIT_GROUP: Record<Fit, InboxGroup> = { strong: "main", good: "main", moderate: "main", weak: "lower", poor: "set_aside" };

// The group of one job, by the rule above. A hard filter wins over everything, then a rule of the user's, then a FAIL
// from the AI's location or language gate, then a posting for students, then an unscored job's title, then the years
// asked, then the score's band. The score is the AI's own. `years` is the fewest years of experience the AI read the
// posting asks for, null when it does not say or no AI has read it; `maxYears` is the limit the user typed, null for
// none. A posting that does not say is kept. What only the app's own patterns read of the years (level.ts) moves a job
// within the list and never out of it: a wrong reading would hide a job no AI would then read. `forEntry`: the job is for fresh graduates and the user
// looks for a first job (isForEntry). `scoring`: an AI is chosen. `kept`: the user put the job in the list themselves
// (keptBy), so what the app reads from the posting's words does not move it.
export function inboxGroup({ failed, score, tier, why, verdicts = null, rule = null, years = null, maxYears = null, forEntry = false, scoring = false, kept = false }: {
  failed: readonly FilterName[]; score: number | null; tier: Tier; why: Why; verdicts?: Verdicts | null; rule?: RuleHit | null; years?: number | null;
  maxYears?: number | null; forEntry?: boolean; scoring?: boolean; kept?: boolean;
}): { group: InboxGroup; setAside: SetAside | null } {
  if (failed.length) return { group: "set_aside", setAside: { kind: "filter", filters: [...failed] } };
  if (rule) return { group: "set_aside", setAside: { kind: "rule", ...rule } };
  const vetoed = verdicts ? (["location", "language"] as const).filter((g) => verdicts[g] === "FAIL") : [];
  if (vetoed.length) return { group: "set_aside", setAside: { kind: "veto", gates: vetoed, note: verdicts!.languageNote } };
  // A posting for a current student, for a user who is not one, is set aside whatever the AI scored it.
  if (why.code === "student_only" && !kept) return { group: "set_aside", setAside: { kind: "off_target", why } };
  if (score === null && tier === "off_target" && why.code !== "student_only") return { group: "set_aside", setAside: { kind: "off_target", why } };
  if (years !== null && maxYears !== null && years > maxYears) return { group: "set_aside", setAside: { kind: "years", asked: years, limit: maxYears } };
  if (score !== null) {
    const group = FIT_GROUP[fitOf(score)];
    if (group === "lower" && forEntry && tier !== "off_target") return { group: "main", setAside: null };
    return { group, setAside: group === "set_aside" ? { kind: "low_score", score } : null };
  }
  return { group: scoring && !kept ? "unscored" : "main", setAside: null };
}

// The jobs the user put in the list themselves: one they moved (saved, or brought back after removing it), and one whose
// title they told the app to keep (ownTitle).
function keptBy({ db }: Store): (row: Pick<InboxRow, "title" | "status" | "moved">) => boolean {
  const own = new Set(db.query<{ title: string }, [string]>("SELECT title_norm AS title FROM title_verdicts WHERE settings_hash = ? AND verdict = 'keep'").all(ANY_SETTINGS).map((r) => r.title));
  return (row) => row.status !== "new" || row.moved === 1 || (own.size > 0 && own.has(titleKey(row.title)));
}

// The years a job is ordered and lifted by: as the AI read them once it has, else as the posting's words say.
const yearsFor = (row: Pick<InboxRow, "yearsAsked" | "yearsRead" | "yearsStated">): number | null => (row.yearsRead === 1 ? row.yearsAsked : row.yearsStated);

// Whether a job is one the user can start with: it asks for a year at most or, when it states no years, says it is for
// fresh graduates.
const isForEntry = (row: Pick<InboxRow, "forGraduates" | "yearsAsked" | "yearsRead" | "yearsStated">): boolean => {
  const years = yearsFor(row);
  return years === null ? row.forGraduates === 1 : years <= 1;
};

// Whether a job is above the level of a user who looks for a first job: more years than their limit, or a title of a
// later career stage.
const isAbove = (row: Pick<InboxRow, "title" | "whyCode" | "yearsAsked" | "yearsRead" | "yearsStated" | "yearsLimit">): boolean =>
  (row.yearsLimit !== null && (yearsFor(row) ?? 0) > row.yearsLimit) || (row.whyCode === "stage" && ["mid", "senior"].includes(stageOf(row.title)?.stage ?? ""));

// A job held back with its careers page: the page of a followed company that nothing ties to the company (a possible
// namesake, careers_pages state 'held'). Its jobs are stored but wait out of the Inbox and out of scoring until the user
// confirms the page or changes it. `company:` is a followed company's source (discover/company.ts sourceName).
const HELD = `EXISTS (SELECT 1 FROM careers_pages p JOIN companies hc ON hc.id = p.company_id WHERE p.state = 'held' AND j.source = 'company:' || hc.name)`;

// Jobs as the lists read them, less any merged into another. `where` picks which: the new ones (the Inbox), the ones
// the user removed or saved, or one job by id. The lists leave each posting's text out. `unfolded` keeps the jobs
// whose places are folded into another: every job mergeCopies would fold again.
const entrySql = (description: "j.description" | "NULL", where: string, unfolded = false) => `
  SELECT j.id, j.title, c.name AS company, j.location, j.remote, j.posted_at AS postedAt, j.first_seen AS firstSeen, j.url, j.source,
    j.salary_text AS salaryText, j.salary_min AS salaryMin, j.salary_max AS salaryMax, j.salary_currency AS salaryCurrency,
    j.salary_period AS salaryPeriod, j.employment_type AS employmentType, j.summary, ${description} AS description,
    j.work_mode AS workMode, j.door, length(trim(coalesce(j.description, ''))) >= ${MIN_POSTING_CHARS} AS hasText, j.description_source AS textSource, j.description_at AS textAt,
    length(coalesce(j.description, '')) AS textLength, e.state AS fetchState,
    j.first_seen >= coalesce((SELECT max(r.started_at) FROM source_runs r WHERE r.source = j.source AND r.finished_at IS NOT NULL), '') AS fresh,
    EXISTS (SELECT 1 FROM job_seen v WHERE v.job_id = j.id) AS seen,
    x.score, x.band, x.reasons, x.gaps, x.reasons_ar AS reasonsAr, x.gaps_ar AS gapsAr,
    x.years_asked AS yearsAsked, x.years_read AS yearsRead, j.years_stated AS yearsStated, j.for_graduates AS forGraduates,
    (SELECT d.entry FROM derived_state d) AS entry, (SELECT d.scoring FROM derived_state d) AS scoring,
    EXISTS (SELECT 1 FROM status_history h WHERE h.job_id = j.id AND h.from_status IS NOT NULL) AS moved,
    (SELECT d.max_years FROM derived_state d) AS maxYears, (SELECT d.years_limit FROM derived_state d) AS yearsLimit, (SELECT d.places FROM derived_state d) AS wantedPlaces,
    sv.location AS locationVerdict, sv.language AS languageGate, sv.language_note AS languageNote, sv.deadline, j.closes_on AS closesOn,
    coalesce(rel.tier, 'maybe') AS tier, coalesce(rel.why_code, 'no_roles') AS whyCode, rel.why_term AS whyTerm,
    (SELECT json_group_array(f.name) FROM filter_results f WHERE f.job_id = j.id AND f.outcome = 'label') AS labels,
    (SELECT json_group_array(f.name) FROM filter_results f WHERE f.job_id = j.id AND f.outcome = 'failed') AS failed,
    s.status, s.updated_at AS statusAt
  FROM jobs j
  LEFT JOIN job_status s ON s.job_id = j.id
  LEFT JOIN companies c ON c.id = j.company_id
  LEFT JOIN job_scores x ON x.job_id = j.id
  LEFT JOIN score_verdicts sv ON sv.job_id = j.id
  LEFT JOIN job_relevance rel ON rel.job_id = j.id
  LEFT JOIN job_enrich e ON e.job_id = j.id
  WHERE ${where}
    AND NOT EXISTS (SELECT 1 FROM merged_jobs m WHERE m.job_id = j.id${unfolded ? ` AND NOT (${PLACES_FOLD})` : ""})`;

type InboxRow = Omit<InboxJob, "remote" | "fresh" | "seen" | "score" | "labels" | "salary"> & {
  description: string | null; workMode: WorkMode | null; door: DoorKind | null; hasText: number; textLength: number; textSource: DescriptionSource | null; textAt: string | null;
  fetchState: Exclude<TextState, "ready" | "waiting" | "not_fetched" | "closed"> | null;
  remote: number | null; fresh: number; seen: number; score: number | null; band: Band | null; reasons: string | null; gaps: string | null;
  reasonsAr: string | null; gapsAr: string | null; yearsAsked: number | null; maxYears: number | null; yearsLimit: number | null; wantedPlaces: string | null; tier: Tier; whyCode: WhyCode; whyTerm: string | null; labels: string; failed: string;
  salaryMin: number | null; salaryMax: number | null; salaryCurrency: string | null; salaryPeriod: Period | null;
  locationVerdict: Verdict | null; languageGate: Verdict | null; languageNote: string | null; deadline: string | null; closesOn: string | null;
  // What the posting's words say of its level, as stored, and the preferences and moves it is judged by.
  yearsRead: number | null; yearsStated: number | null; forGraduates: number | null; entry: number | null; scoring: number | null; moved: number;
  // Null once the job is tracked upstream.
  status: PreStatus | null; statusAt: string | null;
};
type ReadRow = InboxRow & { held: Held | null };

type Merged = { into: string; id: string; source: string; url: string; location: string | null; kind: MergeKind };

// A stored job sorted into its group, before its list entry is built: everything the lists count, order and tidy by.
type Sorted = { row: ReadRow; group: InboxGroup; setAside: SetAside | null; text: TextState; closesOn: string | null };

// A scored row as it is shown: held down, with the years first in its gaps, when the posting asks for more years of
// experience than the person's limit. The stored score is not changed, so a new limit applies to it at once.
function holdYears(row: InboxRow): ReadRow {
  const ceiling = yearsCeiling(row.yearsAsked, row.yearsLimit);
  if (row.score === null || ceiling === null) return { ...row, held: null };
  const score = Math.min(row.score, ceiling);
  const held = score < row.score ? { score: row.score, asked: row.yearsAsked!, limit: row.yearsLimit! } : null;
  const { gaps, ar } = leadYears({ gaps: JSON.parse(row.gaps!) as string[], ar: row.gapsAr === null ? null : { gaps: JSON.parse(row.gapsAr) as string[] } }, row.yearsAsked!);
  return { ...row, score, band: bandOf(score), gaps: JSON.stringify(gaps), gapsAr: ar && JSON.stringify(ar.gaps), held };
}

// A scored row with the AI's location verdict as the person's places read it (filters.ts locationVerdict). The stored
// verdict is not changed, so new places apply to it at once.
function readPlace(row: ReadRow): ReadRow {
  if (row.locationVerdict !== "FAIL" || row.wantedPlaces === null) return row;
  return { ...row, locationVerdict: readLocation("FAIL", row.location, JSON.parse(row.wantedPlaces) as string[]) };
}

// What every row is judged by besides itself: the user's rules, and which jobs they put in the list themselves.
type Judge = { rules: readonly Rule[]; isKept: ReturnType<typeof keptBy> };
const judgeOf = (store: Store): Judge => ({ rules: listRules(store), isKept: keptBy(store) });

function sortRow(stored: InboxRow, { rules, isKept }: Judge): Sorted {
  const own = isKept(stored);
  const row = readPlace(holdYears(stored));
  const { failed, score, tier, whyCode, whyTerm, hasText, fetchState, locationVerdict, languageGate, languageNote, deadline, status, yearsAsked, maxYears, held } = row;
  const verdicts: Verdicts | null = locationVerdict && languageGate ? { location: locationVerdict, language: languageGate, languageNote, deadline } : null;
  // A job the user removed is set aside for that reason, whatever else is true of it.
  const sorted: ReturnType<typeof inboxGroup> =
    status === "skipped"
      ? { group: "set_aside", setAside: { kind: "removed" } }
      : inboxGroup({ failed: JSON.parse(failed) as FilterName[], score, tier, why: { code: whyCode, term: whyTerm }, verdicts, rule: setAsideBy(rules, row), years: yearsAsked, maxYears, forEntry: row.entry === 1 && isForEntry(row), scoring: row.scoring === 1, kept: own });
  const { group } = sorted;
  // A Poor score that only the years hold down is set aside for the years, not for the score.
  const setAside: SetAside | null = sorted.setAside?.kind === "low_score" && held && fitOf(held.score) !== "poor" ? { kind: "years", asked: held.asked, limit: held.limit } : sorted.setAside;
  // A job kept in the Tracker has its posting fetched whatever its group (textQueue).
  const kept = status === "saved" || status === null;
  const closesOn = closingOf(row.closesOn, deadline);
  // A posting taken down says so; one whose closing date has passed is not fetched again, whatever an earlier try found.
  const text: TextState = hasText ? "ready"
    : fetchState === "gone" ? "gone"
    : closedBy(closesOn) ? "closed"
    : (fetchState ?? (group === "set_aside" && !kept ? "not_fetched" : "waiting"));
  return { row, group, setAside, text, closesOn };
}

// What a title and a company name say of a job, read from their words alone: its kind of programme, and whether its
// employer is an agency. These reads cost far more than the rest of a list entry, and the same names come back on every
// read of the lists, so each name is read once.
const once = <V>(read: (key: string) => V) => {
  const seen = new Map<string, V>();
  return (key: string): V => {
    if (seen.has(key)) return seen.get(key)!;
    if (seen.size >= 50_000) seen.clear();
    const value = read(key);
    seen.set(key, value);
    return value;
  };
};
const programKind = once((key) => {
  const cut = key.indexOf("\n");
  return programFor(key.slice(cut + 1), (key.slice(0, cut) || null) as DoorKind | null)?.kind ?? null;
});
const programOfRow = (row: Pick<InboxRow, "title" | "door">) => programKind(`${row.door ?? ""}\n${row.title}`);
const agencyOf = once((company) => isAgency(company));

function inboxEntry({ row, group, setAside, text, closesOn }: Sorted, mine: readonly Merged[]): InboxEntry & { description: string | null } {
  const {
    remote, fresh, seen, score, band, reasons, gaps, reasonsAr, gapsAr, labels, failed: _failed, tier, whyCode, whyTerm, hasText, textLength: _length, textSource, textAt,
    fetchState: _fetch, locationVerdict, languageGate, languageNote, deadline, closesOn: _closes, status: _status, statusAt: _at, yearsAsked: _years, maxYears: _max, yearsLimit: _limit, wantedPlaces: _wanted, held,
    yearsRead: _read, yearsStated: _stated, forGraduates: _graduates, entry: _entry, scoring: _scoring, moved: _moved, ...rest
  } = row;
  const { salaryMin, salaryMax, salaryCurrency, salaryPeriod, ...job } = rest;
  const [first = null, ...more] = row.location ? placesIn(row.location) : [];
  const verdicts: Verdicts | null = locationVerdict && languageGate ? { location: locationVerdict, language: languageGate, languageNote, deadline } : null;
  return {
    ...job,
    location: first,
    salary: salaryMin === null && salaryMax === null ? null : { min: salaryMin, max: salaryMax, currency: salaryCurrency, period: salaryPeriod },
    remote: remote === null ? null : remote === 1,
    fresh: fresh === 1,
    seen: seen === 1,
    score: score === null ? null : {
      score, band: band!, fit: fitOf(score), reasons: JSON.parse(reasons!) as string[], gaps: JSON.parse(gaps!) as string[],
      ar: reasonsAr && gapsAr ? { reasons: JSON.parse(reasonsAr) as string[], gaps: JSON.parse(gapsAr) as string[] } : null, verdicts, held,
    },
    labels: JSON.parse(labels) as Label[],
    program: programOfRow(row),
    agency: agencyOf(row.company ?? ""),
    closesOn,
    group,
    tier,
    why: { code: whyCode, term: whyTerm },
    setAside,
    text: { state: text, source: hasText ? textSource : null, at: hasText ? textAt : null },
    places: [...new Set([...more, ...placesOf(mine)])],
    copies: mine.filter((m) => m.kind === "identical").map(({ id, source, url }) => ({ id, source, url })),
    merged: mine.filter((m) => m.kind !== "user").map(({ id, kind }) => ({ id, kind: kind as SilentMerge })),
  };
}

const placesOf = (mine: readonly Merged[]) => [...new Set(mine.filter((m) => m.kind === "places" && m.location).flatMap((m) => placesIn(m.location!)))];

// Every job merged into another, by the job it was merged into.
function mergedInto({ db }: Store): Map<string, Merged[]> {
  const by = new Map<string, Merged[]>();
  const rows = db.query<Merged, []>(`SELECT m.into_id AS "into", j.id, j.source, j.url, j.location, m.kind FROM merged_jobs m JOIN jobs j ON j.id = m.job_id ORDER BY j.id`).all();
  for (const m of rows) {
    const list = by.get(m.into);
    if (list) list.push(m);
    else by.set(m.into, [m]);
  }
  return by;
}

const TIER_RANK: Record<Tier, number> = { on_target: 0, maybe: 1, off_target: 2 };
// `agency` here is an agency the person does not follow: one they follow is a choice, so its jobs are ordered like a
// named employer's (the entry still marks them as an agency's).
type Ordered = Pick<InboxEntry, "id" | "tier" | "fresh" | "postedAt" | "firstSeen"> & { score: { score: number } | null } & Partial<Pick<InboxEntry, "agency">> & { above?: boolean };
const dated = (e: Ordered) => e.postedAt ?? e.firstSeen;

// How early the user ranked the place a job is in: 0 for the first place they listed (`locations.allowed` is in order
// of preference), and so on. A listed place that holds the job's city counts in full; one that holds only its region
// or country, half a step behind. A job in no listed place, or with none named, comes after every listed place.
export function placeRank(job: Pick<InboxEntry, "location" | "places">, ranked: readonly string[]): number {
  let best = ranked.length;
  for (const where of [job.location, ...job.places]) {
    if (!where) continue;
    ranked.forEach((place, i) => {
      const fit = placeFit(where, [place]);
      if (fit === "yes" || fit === "broad") best = Math.min(best, fit === "yes" ? i : i + 0.5);
    });
  }
  return best;
}

// Within a group: postings of a named employer, or of an agency the user follows, above another agency's, whatever their
// fit (such a posting does not say who the user would work for); then, for a user who looks for a first job, the jobs at
// their level above those `above` it (isAbove); then scored jobs first, a better fit band above a worse one whatever their tier or age;
// then the jobs not yet scored, on target before maybe, the latest check's first, then the most recently posted. With
// `rankOf` (the user's ranked places) a job in an earlier place goes above one in a later place when both are in the same
// fit band, which is how /setup's "place order" works. Without it, or with one place, the order within a band is by score.
export function inboxOrder(a: Ordered, b: Ordered, rankOf: (e: Ordered) => number = () => 0): number {
  const band = (e: Ordered) => (e.score ? FITS.indexOf(fitOf(e.score.score)) : FITS.length);
  return (
    Number(a.agency ?? false) - Number(b.agency ?? false) ||
    Number(a.above ?? false) - Number(b.above ?? false) ||
    band(a) - band(b) ||
    rankOf(a) - rankOf(b) ||
    (b.score?.score ?? -1) - (a.score?.score ?? -1) ||
    TIER_RANK[a.tier] - TIER_RANK[b.tier] ||
    Number(b.fresh) - Number(a.fresh) ||
    (dated(a) < dated(b) ? 1 : dated(a) > dated(b) ? -1 : 0) ||
    (a.id < b.id ? -1 : 1)
  );
}

// The jobs `where` picks, each sorted into its group.
function sorted(store: Store, where: string): Sorted[] {
  const judge = judgeOf(store);
  return store.db.query<InboxRow, []>(entrySql("NULL", where)).all().map((row) => sortRow(row, judge));
}

// A job's list entry, without its posting text.
function entryOf(job: Sorted, merged: ReadonlyMap<string, readonly Merged[]>): InboxEntry {
  const { description: _, ...entry } = inboxEntry(job, merged.get(job.row.id) ?? []);
  return entry;
}

// The new jobs the Inbox lists: none held back with its careers page, none whose posting was taken down.
const listedWhere = () => `s.status = 'new' AND NOT ${HELD} AND NOT ${GONE}`;

// What the Inbox orders by besides the jobs themselves: the user's places, first choice first (`locations.allowed`), and
// the companies they follow.
export type ListOrder = { places?: readonly string[]; followed?: readonly Pick<Company, "name" | "aliases">[] };

// `jobs` grouped and in list order.
function inOrder(jobs: readonly Sorted[], merged: ReadonlyMap<string, readonly Merged[]>, { places: ranked = [], followed = [] }: ListOrder): Sorted[] {
  const isFollowed = companyMatcher(followed);
  // Most jobs share a handful of places, so each set of places is ranked once.
  const placeRanks = new Map<string, number>();
  const keyed = jobs.map((job) => {
    const { row } = job;
    let rank = 0;
    if (ranked.length > 1) {
      const places = placesOf(merged.get(row.id) ?? []);
      const key = [row.location, ...places].join("\n");
      rank = placeRanks.get(key) ?? placeRank({ location: row.location, places }, ranked);
      placeRanks.set(key, rank);
    }
    const order: Ordered = {
      id: row.id, tier: row.tier, fresh: row.fresh === 1, score: row.score === null ? null : { score: row.score }, postedAt: row.postedAt, firstSeen: row.firstSeen,
      agency: agencyOf(row.company ?? "") && !isFollowed(row.company), above: row.entry === 1 && isAbove(row),
    };
    return { job, order, rank };
  });
  const ranks = new Map(keyed.map((k) => [k.order.id, k.rank]));
  const rankOf = (e: Ordered) => ranks.get(e.id) ?? 0;
  return INBOX_GROUPS.flatMap((g) => keyed.filter((k) => k.job.group === g).sort((a, b) => inboxOrder(a.order, b.order, rankOf)).map((k) => k.job));
}

// Every new job not merged into another, grouped and in list order, without its posting text.
export function inboxEntries(store: Store, order: ListOrder = {}): InboxEntry[] {
  const merged = mergedInto(store);
  return inOrder(sorted(store, listedWhere()), merged, order).map((job) => entryOf(job, merged));
}

// The jobs `where` picks, without their posting text, each with when its status was last set.
function listed(store: Store, where: string): { entry: InboxEntry; at: string | null }[] {
  const merged = mergedInto(store);
  return sorted(store, where).map((job) => ({ entry: entryOf(job, merged), at: job.row.statusAt }));
}

const newestFirst = (a: { at: string; id: string }, b: { at: string; id: string }) => (a.at < b.at ? 1 : a.at > b.at ? -1 : a.id < b.id ? -1 : 1);

// The jobs kept in the Tracker: saved for review, or sent on to the tracker CSV (no status here).
const KEPT = "(s.status = 'saved' OR s.job_id IS NULL)";

// How long a job stays in view under Set aside.
export const TIDY_DAYS = 60;

// The groups the Inbox renders, each in list order, before any list entry is built: building one costs far more
// than sorting the job into its group, so each read builds only the entries it sends (`entry`). Set aside holds the jobs
// the user removed, the latest first, then the ones the app set aside. It is tidied as it is read: a job whose posting
// has closed, or that was removed (for one the app set aside, found) more than TIDY_DAYS ago, leaves the view. Its row
// stays in the DB, so a later check knows the posting and never lists it as new again.
function inboxRead(store: Store, today: Date, order: ListOrder): Record<keyof InboxGroups, Sorted[]> & { entry: (job: Sorted) => InboxEntry } {
  const merged = mergedInto(store);
  const listedJobs = inOrder(sorted(store, listedWhere()), merged, order);
  const cutoff = new Date(today.getTime() - TIDY_DAYS * 86_400_000).toISOString();
  const day = localToday(today);
  const inView = (job: Sorted, since: string) => job.text !== "gone" && !closedBy(job.closesOn, day) && since >= cutoff;
  const removed = sorted(store, "s.status = 'skipped'")
    .map((job) => ({ job, at: job.row.statusAt!, id: job.row.id }))
    .filter((l) => inView(l.job, l.at))
    .sort(newestFirst)
    .map((l) => l.job);
  return {
    main: listedJobs.filter((job) => job.group === "main"),
    unscored: listedJobs.filter((job) => job.group === "unscored"),
    lower: listedJobs.filter((job) => job.group === "lower"),
    setAside: [...removed, ...listedJobs.filter((job) => job.group === "set_aside" && inView(job, job.row.firstSeen))],
    entry: (job) => entryOf(job, merged),
  };
}

// The Inbox read model in full: every group with every entry.
export function inboxGroups(store: Store, today = new Date(), order: ListOrder = {}): InboxGroups {
  const read = inboxRead(store, today, order);
  return { main: read.main.map(read.entry), unscored: read.unscored.map(read.entry), lower: read.lower.map(read.entry), setAside: read.setAside.map(read.entry) };
}

// Set aside as the Inbox first shows it, closed: how many jobs it holds, and how many of each kind of programme, for the
// programmes filter's counts.
export type AsideCount = { count: number; programs: Record<ProgramKind, number> };
// The Inbox as the page first reads it: the main, unscored and lower groups in full, and Set aside counted. Its jobs come by the
// page (asidePage) once it is opened or searched, so a store with thousands of jobs set aside answers as fast as one with
// none.
export type InboxView = Omit<InboxGroups, "setAside"> & { setAside: AsideCount; last: LastLook | null };
export function inboxView(store: Store, today = new Date(), order: ListOrder = {}): InboxView {
  const read = inboxRead(store, today, order);
  const programs: Record<ProgramKind, number> = { graduate: 0, tamheer: 0 };
  for (const job of read.setAside) {
    const kind = programOfRow(job.row);
    if (kind) programs[kind]++;
  }
  return { main: read.main.map(read.entry), unscored: read.unscored.map(read.entry), lower: read.lower.map(read.entry), setAside: { count: read.setAside.length, programs }, last: lastLook(store, read) };
}

// What the last look found, by where each job is now: listed, waiting for a score, a lower match, set aside, or the same as a job already
// known.
export type LastLook = LookFound & { main: number; unscored: number; lower: number; setAside: number; repeats: number };

export function recordLook({ db }: Store, since: string): void {
  db.query("INSERT INTO last_look (id, started_at, ended_at) VALUES (1, ?1, ?2) ON CONFLICT (id) DO UPDATE SET started_at = ?1, ended_at = ?2").run(since, now());
}

// The same, for a check: the line is worth less than the rest of the check, so a write that fails is only logged.
export function noteLook(store: Store, since: string): void {
  try {
    recordLook(store, since);
  } catch (err) {
    console.error(`last look: not written: ${err instanceof Error ? err.message : String(err)}`);
  }
}

function lastLook({ db }: Store, read: Record<keyof InboxGroups, Sorted[]>): LastLook | null {
  const at = db.query<{ since: string; until: string }, []>("SELECT started_at AS since, ended_at AS until FROM last_look").get();
  if (!at) return null;
  const found = (jobs: readonly Sorted[]) => jobs.filter(({ row }) => newInLook(row, at)).length;
  const into = db
    .query<{ id: string }, [string, string]>("SELECT m.into_id AS id FROM merged_jobs m JOIN jobs j ON j.id = m.job_id WHERE j.first_seen BETWEEN ? AND ?")
    .all(at.since, at.until)
    .map((r) => r.id);
  return { ...at, main: found(read.main), unscored: found(read.unscored), lower: found(read.lower), setAside: found(read.setAside), repeats: into.length, into: [...new Set(into)] };
}

// One page of Set aside, in its order: the jobs a search (`query`, as the Inbox's search box reads it) and the
// programmes filter (`only`) leave, of all of them or of what the last look found (`look`), and how many they leave in all.
export type ProgramOnly = ProgramKind | "programs";
export const PROGRAM_ONLY: readonly ProgramOnly[] = ["graduate", "tamheer", "programs"];
export type AsideAsk = { query?: string; only?: ProgramOnly | null; look?: boolean; offset?: number; limit?: number };
export type AsidePage = { total: number; jobs: InboxEntry[] };
export const ASIDE_PAGE = 50;
export const MAX_ASIDE_PAGE = 200;
export function asidePage(store: Store, { query = "", only = null, look = false, offset = 0, limit = ASIDE_PAGE }: AsideAsk = {}, today = new Date(), order: ListOrder = {}): AsidePage {
  const read = inboxRead(store, today, order);
  const isOnly = (kind: ProgramKind | null) => only === null || (only === "programs" ? kind !== null : kind === only);
  const last = look ? lastLook(store, read) : null;
  const hits = read.setAside.filter((job) => (!look || foundInLook(job.row, last)) && matches(job.row, query) && isOnly(programOfRow(job.row)));
  return { total: hits.length, jobs: hits.slice(offset, offset + limit).map(read.entry) };
}

// The Inbox counted, without building a list entry: how many jobs each group lists, how many of the listed ones (all but
// Set aside) the latest check found, and the company of each of those, for the status line, the Companies screen and where a
// check's jobs landed. `since` counts only the jobs first seen since then.
export type InboxTally = { main: number; unscored: number; lower: number; setAside: number; fresh: number; companies: (string | null)[] };
export function inboxTally(store: Store, { today = new Date(), since = "" }: { today?: Date; since?: string } = {}): InboxTally {
  const read = inboxRead(store, today, {});
  const mine = (jobs: readonly Sorted[]) => jobs.filter((job) => job.row.firstSeen >= since);
  const listedJobs = mine([...read.main, ...read.unscored, ...read.lower]);
  return {
    main: mine(read.main).length,
    unscored: mine(read.unscored).length,
    lower: mine(read.lower).length,
    setAside: mine(read.setAside).length,
    fresh: listedJobs.filter((job) => job.row.fresh === 1).length,
    companies: listedJobs.map((job) => job.row.company),
  };
}

// The Inbox as one list, as the screens before the groups read it: the main group, the unscored jobs, then the lower matches. Set-aside
// jobs are left out, as hidden jobs always were.
export function inboxJobs(store: Store, order: ListOrder = {}): InboxEntry[] {
  const read = inboxRead(store, new Date(), order);
  return [...read.main, ...read.unscored, ...read.lower].map(read.entry);
}

// One job the Inbox lists (new, or removed by the user) with its posting text, or null when there is none or it was
// merged into another.
export function inboxDetailOf(store: Store, id: string): InboxDetail | null {
  const row = store.db.query<InboxRow, [string]>(`${entrySql("j.description", "s.status IN ('new', 'skipped')")} AND j.id = ?`).get(id);
  return withPost(store, row && inboxEntry(sortRow(row, judgeOf(store)), mergedInto(store).get(id) ?? []));
}

// What the Inbox's Set aside shows that the grouping alone does not say: how many jobs the user removed are in view,
// and which new jobs the tidy in inboxGroups takes out of view once they are set aside.
export type AsideView = { removed: number; tidied: ReadonlySet<string> };
// `kept`: titles to count as kept by the owner, for a "Bring back" counted before it is made.
export type Grouper = ((prefs: Preferences, rules: readonly Rule[], kept?: readonly string[]) => Map<string, InboxGroup>) & { view: AsideView };

// Where every Inbox job would be listed under other preferences and rules, by the same rule as inboxEntries and
// without writing anything: what a change would do, counted before it is made. Which places fold into one job
// follows the preferences too (mergeCopies), so a job folded into another under them is in no group. The jobs are read once; the returned
// function groups them under any preferences and rules, and its `view` is what turns a grouping into the numbers the
// Inbox shows. It judges the filters once per preferences object and the title gate once per set of roles, levels and
// left-out words, so trying many rules against the same preferences costs only the rule matching, and trying another
// place or way of working does not read every title again.
export function grouper(store: Store, today = new Date()): Grouper {
  const read = (where: string, unfolded = false) => store.db.query<InboxRow, []>(entrySql("NULL", where, unfolded)).all();
  const cutoff = new Date(today.getTime() - TIDY_DAYS * 86_400_000).toISOString();
  // The tidy's rule, read off a row: the posting has closed (taken down, or its closing date has passed), or `since` is
  // longer ago than the tidy keeps.
  const day = localToday(today);
  const tidied = (row: Pick<InboxRow, "hasText" | "fetchState" | "closesOn" | "deadline">, since: string) =>
    (!row.hasText && row.fetchState === "gone") || closedBy(closingOf(row.closesOn, row.deadline), day) || since < cutoff;
  const jobs = read(`s.status = 'new' AND NOT ${GONE}`, true).map((row) => ({
    ...row,
    remote: row.remote === null ? null : row.remote === 1,
    verdicts: (row.locationVerdict && row.languageGate
      ? { location: row.locationVerdict, language: row.languageGate, languageNote: row.languageNote, deadline: row.deadline }
      : null) as Verdicts | null,
  }));
  const view: AsideView = {
    removed: read("s.status = 'skipped'").filter((row) => !tidied(row, row.statusAt!)).length,
    tidied: new Set(jobs.filter((job) => tidied(job, job.firstSeen)).map((job) => job.id)),
  };
  const filtered = new WeakMap<Preferences, { failed: FilterName[][]; folded: Set<string> }>();
  const [aliases, different] = [companyAliases(store), differentPairs(store)];
  const isKept = keptBy(store);
  const gated = new Map<string, { tier: Tier; why: Why }[]>();
  const under = (prefs: Preferences, rules: readonly Rule[], kept: readonly string[] = []) => {
    let judged = filtered.get(prefs);
    if (!judged) {
      const failed = jobs.map((job) => applyFilters(job, prefs).failed);
      const folded = new Set(silentMerges(jobs.map((job, i) => ({ ...job, hidden: failed[i]!.length > 0 })), aliases, different).map((m) => m.job));
      filtered.set(prefs, (judged = { failed, folded }));
    }
    const { failed, folded } = judged;
    const limit = yearsLimit(prefs);
    const [entry, scoring] = [seeksEntry(prefs.experience), prefs.scoring !== null];
    const hash = settingsHash(prefs);
    const keep = new Set(kept.map(titleKey));
    const reads = JSON.stringify([prefs.roles, prefs.experience, prefs.excludeTitleTerms, prefs.graduatePrograms, prefs.tamheer, hash, [...keep]]);
    let gates = gated.get(reads);
    if (!gates) {
      // The verdicts stored under these settings, and `kept` as the owner's. Under changed settings there are none yet
      // but the owner's, so a preview counts with the word lists, as the Inbox will until the next look judges the
      // titles: no AI is asked.
      const stored = titleVerdicts(store, hash);
      const gate = titleGate(prefs, (title) => (keep.has(titleKey(title)) ? "keep" : stored(title)));
      // A posting set aside for asking for a current student stays so under any roles: the text decided it.
      gated.set(reads, (gates = jobs.map((job): { tier: Tier; why: Why } => (job.whyCode === "student_only" ? { tier: "off_target", why: { code: "student_only", term: job.whyTerm } } : gate(job.title, job.door)))));
    }
    return new Map(
      jobs.flatMap((job, i) => {
        if (folded.has(job.id)) return [];
        const own = isKept(job) || (keep.size > 0 && keep.has(titleKey(job.title)));
        return [[job.id, inboxGroup({
          failed: failed[i]!, ...gates[i]!, score: job.score === null ? null : Math.min(job.score, yearsCeiling(job.yearsAsked, limit) ?? 100), verdicts: job.verdicts && { ...job.verdicts, location: readLocation(job.verdicts.location, job.location, prefs.locations.allowed) }, rule: setAsideBy(rules, job), years: job.yearsAsked, maxYears: typeof prefs.maxYearsAsked === "number" ? prefs.maxYearsAsked : null,
          forEntry: entry && isForEntry(job), scoring, kept: own,
        }).group] as const];
      }),
    );
  };
  return Object.assign(under, { view });
}

// Any job by id, whatever its status, with its posting text: what the Tracker opens.
export function jobDetailOf(store: Store, id: string): InboxDetail | null {
  const row = store.db.query<InboxRow, [string]>(entrySql("j.description", "j.id = ?")).get(id);
  return withPost(store, row && inboxEntry(sortRow(row, judgeOf(store)), mergedInto(store).get(id) ?? []));
}

// The jobs saved from the Inbox with no application started yet, the latest saved first: the Tracker's "To review".
export function savedJobs(store: Store): { job: InboxEntry; savedAt: string }[] {
  return listed(store, "s.status = 'saved'")
    .map((l) => ({ job: l.entry, at: l.at!, id: l.entry.id }))
    .sort(newestFirst)
    .map((l) => ({ job: l.job, savedAt: l.at }));
}

// What a tracker row is matched to a stored job by (tracker.ts jobsOfLines), the job with the better claim to a line
// first: one already tracked, the earliest first, then a saved one. A merged copy's links count as those of the job it
// was merged into.
export type JobRef = LineJob & { status: PreStatus | null };
export function jobRefs({ db }: Store): JobRef[] {
  const rows = db
    .query<Omit<JobRef, "keys"> & { url: string; urlClean: string; into: string | null }, []>(
      `SELECT j.id, j.url, j.url_clean AS urlClean, c.name AS company, j.title, s.status, m.into_id AS "into" FROM jobs j
       LEFT JOIN companies c ON c.id = j.company_id LEFT JOIN job_status s ON s.job_id = j.id LEFT JOIN merged_jobs m ON m.job_id = j.id
       ORDER BY CASE s.status WHEN 'saved' THEN 1 WHEN 'new' THEN 2 WHEN 'skipped' THEN 3 ELSE 0 END,
         (SELECT max(h.id) FROM status_history h WHERE h.job_id = j.id), j.id`,
    )
    .all();
  const byId = new Map(rows.map((r) => [r.id, { ...r, keys: [] as string[] }]));
  for (const { id, url, urlClean } of rows) {
    let job = byId.get(id)!;
    for (let hops = 0; job.into && hops < rows.length; hops++) job = byId.get(job.into)!;
    // The file holds no comma or quote, so a link with one is also known as it is written there.
    job.keys.push(id, `url:${urlClean}`, ...(/[,"]/.test(url) ? linkKeys(url) : []));
  }
  return [...byId.values()].filter((j) => j.into === null).map(({ id, company, title, status, keys }) => ({ id, company, title, status, keys }));
}

// Marks a job opened. Opening it again keeps the first time.
export function markSeen({ db }: Store, id: string): void {
  db.query("INSERT INTO job_seen (job_id, seen_at) VALUES (?, ?) ON CONFLICT DO NOTHING").run(id, now());
}

// Marks a job unopened again ("Mark as unread").
export function markUnseen({ db }: Store, id: string): void {
  db.query("DELETE FROM job_seen WHERE job_id = ?").run(id);
}

// Jobs the user saved from the Inbox and has not drafted an application for yet: the bar's Tracker count.
export function savedCount({ db }: Store): number {
  return db
    .query<{ n: number }, []>("SELECT count(*) AS n FROM job_status s WHERE s.status = 'saved' AND NOT EXISTS (SELECT 1 FROM merged_jobs m WHERE m.job_id = s.job_id)")
    .get()!.n;
}

// What the Inbox lists: every group but Set aside.
export function inboxCount(store: Store): number {
  const { main, unscored, lower } = inboxTally(store);
  return main + unscored + lower;
}

// Jobs whose posting text the enrich step fetches next: kept in the Tracker, or listed in the Inbox outside Set
// aside, with no text or with only a list's text and no place yet (PLACE_WAITS: the page is where it is said), and not
// given up on (a posting taken down or past its closing date, a refusal, or a failure tried
// `maxTries` times). A rate limit is not an answer: it is tried once more, on a later run. The kept ones first (the user
// chose them), then on target, then the newest.
export const TEXT_TRIES = 3;
const RATE_LIMITED = /\b429\b|too many requests/i;
// The answer for a LinkedIn posting while LinkedIn is off (enrich.ts): asked again on every run, at no cost, so the
// posting is read once the user turns LinkedIn on.
export const LINKEDIN_OFF = "LinkedIn is off in Settings, so the app does not open LinkedIn's pages";
// A job that may be anywhere and states no place yet (filters.ts location_unknown); PLACE_WAITS, one of those whose
// page was not read yet (its text is the list's), on `jobs` itself.
const PLACE_UNREAD = "EXISTS (SELECT 1 FROM filter_results u WHERE u.job_id = j.id AND u.name = 'location_unknown')";
const PLACE_WAITS = "description_source = 'list' AND id IN (SELECT job_id FROM filter_results WHERE name = 'location_unknown')";
export function textQueue(store: Store, { maxTries = TEXT_TRIES } = {}): Pick<Job, "id" | "source" | "url" | "portalId" | "title">[] {
  const tries = new Map(
    store.db.query<{ id: string; state: string; error: string | null; tries: number }, []>("SELECT job_id AS id, state, error, tries FROM job_enrich").all().map((r) => [r.id, r]),
  );
  const kept = new Set(listed(store, KEPT).map((l) => l.entry));
  const rank = (e: InboxEntry) => (kept.has(e) ? -1 : TIER_RANK[e.tier]);
  const placeWaits = new Set(store.db.query<{ id: string }, []>(`SELECT id FROM jobs WHERE ${PLACE_WAITS}`).all().map((r) => r.id));
  return [...kept, ...inboxJobs(store)]
    .filter((e) => (e.text.state !== "ready" || placeWaits.has(e.id)) && e.text.state !== "closed")
    .filter((e) => {
      const t = tries.get(e.id);
      return !t || (t.state === "failed" && t.tries < maxTries) || (t.state === "blocked" && t.tries < 2 && RATE_LIMITED.test(t.error ?? "")) || t.error === LINKEDIN_OFF;
    })
    .sort((a, b) => rank(a) - rank(b) || (a.firstSeen < b.firstSeen ? 1 : a.firstSeen > b.firstSeen ? -1 : 0))
    .map((e) => {
      const { id, source, url, portalId, title } = getJob(store, e.id)!;
      return { id, source, url, portalId, title };
    });
}

const postedOn = (db: Database, id: string) =>
  db.query<{ day: string }, [string]>("SELECT coalesce(posted_at, first_seen) AS day FROM jobs WHERE id = ?").get(id)?.day ?? now();

// Stores a fetched posting text. A job that already has enough text to score keeps it; a list's short excerpt gives
// way to the full posting, and so does a list's text of a job whose place waits for its page (PLACE_WAITS), so the
// page is read once.
export function saveText({ db }: Store, id: string, text: string, source: Exclude<DescriptionSource, "list">): void {
  db.transaction(() => {
    db.query(
      `UPDATE jobs SET description = ?, description_source = ?, description_at = ?
       WHERE id = ? AND (length(trim(coalesce(description, ''))) < ${MIN_POSTING_CHARS} OR ${PLACE_WAITS})`,
    ).run(text, source, now(), id);
    db.query("UPDATE jobs SET closes_on = coalesce(ends_on, ?1) WHERE id = ?2 AND description = ?3").run(closingDate(text, postedOn(db, id)), id, text);
    // A user who is not a student does not see a posting that asks for one: the text decides it only now it is here.
    const stored = db.query<{ student: number | null }, []>("SELECT student FROM derived_state").get()?.student ?? null;
    const job = db.query<Pick<Job, "id" | "title" | "door" | "description">, [string]>("SELECT id, title, door, description FROM jobs WHERE id = ?").get(id);
    if (job) levelWriter(db)(job);
    const aside = studentGate(stored === null ? null : stored === 1)(job?.description ?? null);
    if (aside) db.query("UPDATE job_relevance SET tier = ?, why_code = ?, why_term = ? WHERE job_id = ?").run(aside.tier, aside.why.code, aside.why.term, id);
    db.query("DELETE FROM job_enrich WHERE job_id = ?").run(id);
  })();
}

// What a fetched posting states of the job itself, kept where the job has none: its place, the kind of employment and
// the day it was posted. The source's own value is never replaced, except a place that says no place ("2 Locations",
// text.ts statesPlace) or names none the app can read ("KAFD", text.ts namesPlace): the posting's own is where the
// job is. The work mode is read from the text by evaluateJobs, so it is not stored here. A closing date the posting
// states is the newest word on it, so it replaces the stored one.
export type Facts = { location?: string | null; employmentType?: EmploymentType | null; postedAt?: string | null; closesOn?: string | null };
export function saveFacts({ db }: Store, id: string, { location, employmentType, postedAt, closesOn }: Facts): void {
  const stored = db.query<{ location: string | null }, [string]>("SELECT location FROM jobs WHERE id = ?").get(id)?.location ?? null;
  const place = normalizeLocation(location);
  db.query(
    `UPDATE jobs SET location = coalesce(?1, location), employment_type = coalesce(employment_type, ?2), posted_at = coalesce(posted_at, ?3),
       ends_on = coalesce(?5, ends_on), closes_on = coalesce(?5, closes_on)
     WHERE id = ?4`,
  ).run(statesPlace(place) && (!statesPlace(stored) || (!namesPlace(stored) && namesPlace(place))) ? place : null, employmentType ?? null, postedAt ?? null, id, closesOn ?? null);
}

// The posting's own title, for a job whose title is only the kind of offer its Telegram post named; once, and for no
// other job.
export function saveTitle({ db }: Store, id: string, title: string): void {
  db.query("UPDATE jobs SET title = ?, title_from_kind = 0 WHERE id = ? AND title_from_kind = 1").run(title, id);
}

// The last answer a fetch of the job's text gave when it brought none, or null when none is recorded.
export function textAnswer({ db }: Store, id: string): "gone" | "blocked" | "failed" | "empty" | null {
  return db.query<{ state: "gone" | "blocked" | "failed" | "empty" }, [string]>("SELECT state FROM job_enrich WHERE job_id = ?").get(id)?.state ?? null;
}

// Records a fetch that brought no text, counting the tries.
export function textMissing({ db }: Store, id: string, state: "gone" | "blocked" | "failed" | "empty", error: string | null): void {
  db.query(
    `INSERT INTO job_enrich (job_id, state, error, tries, at) VALUES (?, ?, ?, 1, ?)
     ON CONFLICT (job_id) DO UPDATE SET state = excluded.state, error = excluded.error, tries = tries + 1, at = excluded.at`,
  ).run(id, state, error, now());
}

// A followed company's open jobs as the user sees them: the jobs its last good read listed (`since`, when that read
// started) that pass the hard filters and the title gate, less the ones whose place is still to be read, which are not
// counted in the user's places either.
export function matchingJobs({ db }: Store, source: string, since: string): number {
  return db
    .query<{ n: number }, [string, string]>(
      `SELECT count(*) AS n FROM jobs j
       WHERE j.source = ? AND j.last_seen >= ?
         AND NOT EXISTS (SELECT 1 FROM filter_results f WHERE f.job_id = j.id AND f.outcome = 'failed')
         AND NOT EXISTS (SELECT 1 FROM job_relevance r WHERE r.job_id = j.id AND r.tier = 'off_target')
         AND NOT ${GONE} AND NOT ${PLACE_UNREAD}`,
    )
    .get(source, since)!.n;
}



// The jobs a check no longer keeps: outside the user's places (the location filter failed them), never in them, and
// never acted on. Those are the jobs whose place was not known when they were stored and turned out to be elsewhere. A
// job that was ever in the user's places stays, set aside for its place, when the user changes the places or the
// posting moves; one stored before the app noted that (NULL) stays too. A job the user saved, removed, brought back, tracked, wrote a note on or answered a duplicate question about stays,
// set aside for its place, and so does a job with a score; the rest go, as if never stored, and a later check that
// finds them in the places stores them again as new. Returns how many went.
const OUT_OF_PLACE = `SELECT j.id FROM jobs j JOIN job_status s ON s.job_id = j.id
       WHERE s.status = 'new' AND j.was_in_place = 0
         AND EXISTS (SELECT 1 FROM filter_results f WHERE f.job_id = j.id AND f.name = 'location' AND f.outcome = 'failed')
         AND NOT EXISTS (SELECT 1 FROM status_history h WHERE h.job_id = j.id AND h.from_status IS NOT NULL)
         AND NOT EXISTS (SELECT 1 FROM notes n WHERE n.job_id = j.id)
         AND NOT EXISTS (SELECT 1 FROM job_scores x WHERE x.job_id = j.id)
         AND NOT EXISTS (SELECT 1 FROM duplicate_pairs p WHERE p.answer IS NOT NULL AND j.id IN (p.job_a, p.job_b))
         AND NOT EXISTS (SELECT 1 FROM merged_jobs m WHERE m.kind = 'user' AND j.id IN (m.job_id, m.into_id))`;

// Before jobs go for their place, a store on disk is copied beside it under backup/ as it was, so a place rule that
// read a place wrong costs nothing that cannot be had back: `jobs.before-places.<UTC time>.db`, at most one a day, the
// newest PLACES_BACKUPS_KEPT kept. A copy is written under a temporary name and renamed, so one cut short never counts.
export const PLACES_BACKUP = /^jobs\.before-places\.(\d{4}-\d\d-\d\dT\d\d-\d\d-\d\dZ)\.db$/;
export const PLACES_BACKUPS_KEPT = 3;
const BACKUP_EVERY_MS = 24 * 60 * 60 * 1000;
const backupTime = (name: string) => Date.parse(PLACES_BACKUP.exec(name)![1]!.replace(/T(\d\d)-(\d\d)-(\d\d)Z$/, "T$1:$2:$3Z"));

function placesBackup(db: Database): void {
  if (!db.filename || db.filename === ":memory:") return;
  const folder = join(dirname(db.filename), "backup");
  mkdirSync(folder, { recursive: true });
  const copies = readdirSync(folder).filter((n) => PLACES_BACKUP.test(n)).sort().reverse();
  const at = Date.now();
  if (copies[0] && at - backupTime(copies[0]) < BACKUP_EVERY_MS) return;
  const name = `jobs.before-places.${new Date(at).toISOString().slice(0, 19).replace(/:/g, "-")}Z.db`;
  const part = join(folder, `${name}.part`);
  try {
    writeFileSync(part, wholeStore(db));
    renameSync(part, join(folder, name));
  } finally {
    rmSync(part, { force: true });
  }
  for (const old of [name, ...copies.filter((c) => c !== name)].slice(PLACES_BACKUPS_KEPT)) rmSync(join(folder, old), { force: true });
}

// The jobs that go with their page's text are remembered as seen outside `allowed`, the places they were judged against
// (rememberOutside).
export function dropOutOfPlace(store: Store, allowed: readonly string[]): number {
  const { db } = store;
  const going = db.query<{ id: string }, []>(OUT_OF_PLACE).all().map((j) => j.id);
  if (going.length === 0) return 0;
  const read = going.filter((id) => !!getJob(store, id)?.description);
  // No copy, no drop: the jobs stay until a later check can keep one.
  try {
    placesBackup(db);
  } catch (err) {
    console.error(`jobs outside your places kept: no copy of the jobs file could be written (${err instanceof Error ? err.message : String(err)})`);
    return 0;
  }
  const gone = db.query(`DELETE FROM jobs WHERE id IN (${OUT_OF_PLACE})`).run().changes;
  rememberOutside(store, read, allowed);
  return gone;
}

// A row of seen_outside not seen again for this long goes.
export const SEEN_OUTSIDE_DAYS = 30;

// The places a job is judged against, as a key: other places, or a change to the code that reads them, is another key.
const placesKey = (allowed: readonly string[]) =>
  createHash("sha256").update(JSON.stringify({ v: DERIVED_VERSION, code: DERIVED_CODE, allowed: [...allowed].sort() })).digest("hex");

// Remembers jobs a check saw outside `allowed` and did not keep, and forgets the ones not seen for SEEN_OUTSIDE_DAYS.
export function rememberOutside({ db }: Store, ids: readonly string[], allowed: readonly string[]): void {
  const key = placesKey(allowed);
  const at = new Date();
  const put = db.query("INSERT INTO seen_outside (job_id, places, seen_at) VALUES (?, ?, ?) ON CONFLICT (job_id) DO UPDATE SET places = excluded.places, seen_at = excluded.seen_at");
  for (const id of ids) put.run(id, key, at.toISOString());
  db.query("DELETE FROM seen_outside WHERE seen_at < ?").run(new Date(at.getTime() - SEEN_OUTSIDE_DAYS * 86_400_000).toISOString());
}

// Whether a check saw the job outside these same places.
export function seenOutside({ db }: Store, id: string, allowed: readonly string[]): boolean {
  return db.query("SELECT 1 FROM seen_outside WHERE job_id = ? AND places = ?").get(id, placesKey(allowed)) !== null;
}


// How many of these sources were last read asked for the person's places only (fetch/read.ts ReadHow.places): a change
// of places reaches them at their next look, since the jobs of other places were never read.
export function placesAsked({ db }: Store, sources: readonly string[]): number {
  if (sources.length === 0) return 0;
  return db
    .query<{ n: number }, string[]>(
      `SELECT count(*) AS n FROM source_runs r
       WHERE r.source IN (${sources.map(() => "?").join(", ")})
         AND r.id = (SELECT max(id) FROM source_runs WHERE source = r.source AND outcome IS NOT NULL)
         AND json_extract(r.how, '$.places') = 'asked'`,
    )
    .get(...sources)!.n;
}

// When the last run finished, and whether it worked as a whole (below). `before` leaves out runs started
// at or after it, so a check still under way does not stand in for the last one that ended. `okAt` is when a read last
// worked, which is what "Checked 2 hours ago" means after a check whose every read failed. `live` leaves out the sources
// the user no longer follows: a company taken off the list is no part of the last check.
export function lastCheck({ db }: Store, before = "9999", live: (source: string) => boolean = () => true): { at: string; ok: boolean; okAt: string | null } | null {
  const okAt = db
    .query<{ at: string | null }, [string]>(`SELECT max(finished_at) AS at FROM source_runs WHERE outcome = 'ok' AND finished_at IS NOT NULL AND started_at < ?`)
    .get(before)!.at;
  const latest = db
    .query<{ source: string; at: string; outcome: string | null }, [string, string]>(
      `SELECT source, finished_at AS at, outcome FROM source_runs r
       WHERE finished_at IS NOT NULL AND started_at < ?
         AND id = (SELECT max(id) FROM source_runs WHERE source = r.source AND finished_at IS NOT NULL AND started_at < ?)`,
    )
    .all(before, before)
    .filter((r) => live(r.source));
  if (latest.length === 0) return null;
  const newest = (rows: readonly { at: string }[]) => rows.reduce((a, r) => (r.at > a ? r.at : a), "");
  // One followed company that failed is that company's problem, which its row on Companies says: the look as a whole
  // failed only when a job board or LinkedIn's search failed, or every followed company did. Then its time is the
  // failure's, not the newest read's.
  const failed = latest.filter((r) => r.outcome === "error");
  const companies = latest.filter((r) => r.source.startsWith("company:"));
  const others = failed.filter((r) => !r.source.startsWith("company:"));
  const all = companies.length > 0 && companies.every((r) => r.outcome === "error") ? failed : others;
  return all.length > 0 ? { at: newest(all), ok: false, okAt } : { at: newest(latest), ok: true, okAt };
}

// What is failing now: each source whose latest finished read failed, and the AI's scoring when its latest finished run
// failed. A later read of a source that works, or a later scoring run that works, takes its entry away, so the list is
// empty once everything last tried has worked. `before` leaves out reads started at or after it, as lastCheck does, and
// `live` the sources the user no longer follows: a company taken off the list is no longer something to fix.
export type Failure =
  | { kind: "source"; source: string; at: string; error: string }
  | { kind: "scoring"; at: string; problem: ScoringProblem; error: string };

const PROBLEMS: readonly ScoringProblem[] = ["limit", "timeout", "not_installed", "parse", "failed"];

export function lastFailures({ db }: Store, before = "9999", live: (source: string) => boolean = () => true): Failure[] {
  const sources = db
    .query<{ source: string; at: string; error: string | null }, [string, string]>(
      `SELECT source, finished_at AS at, error FROM source_runs r
       WHERE outcome = 'error' AND finished_at IS NOT NULL AND started_at < ?
         AND id = (SELECT max(id) FROM source_runs WHERE source = r.source AND finished_at IS NOT NULL AND started_at < ?)
       ORDER BY source`,
    )
    .all(before, before)
    .filter((r) => live(r.source))
    .map((r): Failure => ({ kind: "source", source: r.source, at: r.at, error: r.error ?? "" }));
  const run = db
    .query<{ outcome: string; at: string; error: string | null }, []>(
      "SELECT outcome, finished_at AS at, error FROM score_runs WHERE purpose = 'score' AND finished_at IS NOT NULL ORDER BY id DESC LIMIT 1",
    )
    .get();
  if (run?.outcome !== "error") return sources;
  // finishScoreRun stored it as "<problem>: <what the AI program said>".
  const [, problem, said] = /^(\w+): ([\s\S]*)$/.exec(run.error ?? "") ?? [];
  const known = PROBLEMS.find((p) => p === problem);
  return [...sources, { kind: "scoring", at: run.at, problem: known ?? "failed", error: known ? said! : (run.error ?? "") }];
}

// What scoring cost over the last `days` days, from the runs the AI program reported a price for: the dollars, and how many
// jobs those runs scored. Null when no run in that time reported a price.
export function scoreCost({ db }: Store, days = 7, today = new Date()): { days: number; usd: number; scored: number } | null {
  const since = new Date(today.getTime() - days * 86_400_000).toISOString();
  const row = db
    .query<{ usd: number | null; scored: number | null; known: number }, [string]>(
      `SELECT sum(cost_usd) AS usd, sum(scored) AS scored, count(cost_usd) AS known FROM score_runs
       WHERE purpose = 'score' AND outcome = 'ok' AND started_at >= ?`,
    )
    .get(since)!;
  return row.known === 0 ? null : { days, usd: row.usd ?? 0, scored: row.scored ?? 0 };
}

// Oldest first.
export function sourceRuns({ db }: Store, source: string): SourceRun[] {
  type Row = { id: number; source: string; startedAt: string; outcome: "ok" | "error" | null; error: string | null; how: string | null } & {
    [K in keyof RunCounts]-?: number | null;
  };
  return db
    .query<Row, [string]>(
      `SELECT id, source, started_at AS startedAt, outcome, error, fetched, new, merged, hidden, board, in_places AS inPlaces, how
       FROM source_runs WHERE source = ? ORDER BY id`,
    )
    .all(source)
    .map(({ id, source, startedAt, outcome, error, fetched, new: added, merged, hidden, board, inPlaces, how }): SourceRun => {
      const base = { id, source, startedAt, ...(how ? { how: JSON.parse(how) as ReadHow } : {}) };
      if (outcome === "ok") return { ...base, outcome, fetched: fetched!, new: added!, merged: merged!, hidden: hidden!, board, inPlaces };
      if (outcome === "error") return { ...base, outcome, error: error ?? "" };
      return { ...base, outcome };
    });
}

// A followed company under another name: its jobs, its runs and the way its site is read go with it. `source` is the
// name its jobs and runs are stored under, before and after. Jobs a posting already listed under the new name join it.
export function renameCompanyData({ db }: Store, company: { from: string; to: string }, source: { from: string; to: string }): void {
  const idOf = (name: string) => db.query<{ id: number }, [string]>("SELECT id FROM companies WHERE name = ?").get(name)?.id;
  db.transaction(() => {
    const [old, taken] = [idOf(company.from), idOf(company.to)];
    if (old !== undefined && taken === undefined) db.query("UPDATE companies SET name = ? WHERE id = ?").run(company.to, old);
    else if (old !== undefined && taken !== undefined && old !== taken) {
      db.query("UPDATE jobs SET company_id = ? WHERE company_id = ?").run(taken, old);
      db.query("UPDATE OR REPLACE company_sources SET company_id = ? WHERE company_id = ?").run(taken, old);
      db.query("UPDATE OR REPLACE company_doors SET company_id = ? WHERE company_id = ?").run(taken, old);
      db.query("DELETE FROM company_aliases WHERE company_id = ?").run(old);
      db.query("DELETE FROM companies WHERE id = ?").run(old);
    }
    db.query("UPDATE jobs SET source = ? WHERE source = ?").run(source.to, source.from);
    db.query("UPDATE source_runs SET source = ? WHERE source = ?").run(source.to, source.from);
    db.query("UPDATE OR REPLACE held_back SET source = ? WHERE source = ?").run(source.to, source.from);
  })();
}

// What a check needs to know of a source's last finished checks: when the last began, how long it took, and whether the
// last two both failed. A read that ran out of its time is not a failure here: it says the check was slow or busy, not
// that the site is down, and is not held back a day for it.
export type CheckRecord = { lastAt: string | null; lastMs: number | null; failedTwice: boolean };
export function checkRecord({ db }: Store, source: string): CheckRecord {
  const runs = db
    .query<{ startedAt: string; finishedAt: string; outcome: "ok" | "error"; error: string | null }, [string]>(
      "SELECT started_at AS startedAt, finished_at AS finishedAt, outcome, error FROM source_runs WHERE source = ? AND outcome IS NOT NULL ORDER BY id DESC LIMIT 2",
    )
    .all(source);
  const last = runs[0];
  return {
    lastAt: last?.startedAt ?? null,
    lastMs: last ? Date.parse(last.finishedAt) - Date.parse(last.startedAt) : null,
    failedTwice: runs.length === 2 && runs.every((r) => r.outcome === "error" && !timedOut(r.error ?? "")),
  };
}

export type Hold = "failing" | "later";

// Replaces what the last full check held back with this one's (`at`: when it began).
export function setHeldBack({ db }: Store, held: readonly { source: string; why: Hold }[], at: string): void {
  db.transaction(() => {
    db.query("DELETE FROM held_back").run();
    const add = db.query("INSERT INTO held_back (source, why, at) VALUES (?, ?, ?)");
    for (const h of held) add.run(h.source, h.why, at);
  })();
}

// Why the last full check held the source back, or null when it checked it (or the source was checked since).
export function heldBack({ db }: Store, source: string): Hold | null {
  const row = db.query<{ why: Hold; at: string }, [string]>("SELECT why, at FROM held_back WHERE source = ?").get(source);
  if (!row) return null;
  const since = db.query<{ n: number }, [string, string]>("SELECT COUNT(*) AS n FROM source_runs WHERE source = ? AND started_at >= ?").get(source, row.at)!.n;
  return since ? null : row.why;
}

// `rung` is the rung of the ladder that last held the company's job list: the next read starts there.
// `doors`: every door careers discovery found on the site (doors.ts), with the time the person marked a register-interest
// task done. Left out when discovery has not looked for doors.
export type StoredDoor = Door & { doneAt: string | null };
// `doorVerdicts`: the AI's yes or no for each door the rules left open, asked once when the company was followed or its link
// changed (discover/judge.ts); every later discovery reads them.
// `placeFilter`: the list's own filter for the person's places (fetch/place_filter.ts), looked for once per set of
// places (`for`): the filtered list and the place it asks for, or null when the page offers none that holds. Left out
// when it has not been looked for.
export type PlaceFilter = { for: string; found: { url: string; place: string } | null };
export type CompanySource = {
  startUrl: string; method: Method; foundAt: string; trail: TrailStep[]; rung: Rung | null; doors?: StoredDoor[]; doorVerdicts?: DoorVerdicts; placeFilter?: PlaceFilter;
};

// A stored form or mailbox is judged again by the door rules of this version (doors.ts counts): a row an older version
// stored that they drop is not given back, unless the person marked it done.
export function getCompanyDoors({ db }: Store, company: string): StoredDoor[] {
  return db
    .query<StoredDoor, [string]>(
      `SELECT d.program, d.how, d.url, d.label, d.done_at AS doneAt FROM company_doors d JOIN companies c ON c.id = d.company_id
       WHERE c.name = ? ORDER BY d.rowid`,
    )
    .all(company)
    .filter((d) => !isInterest(d) || d.doneAt !== null || counts(d, { company }));
}

// The doors discovery found now replace the ones before it; a door found again keeps its done mark. `keep`: a check's
// look at the doors (discover/company.ts) also keeps a form or mailbox it did not find again when the person marked it
// done, or when `keep` says so (one they skipped): it is their record of what they did.
export function setCompanyDoors(store: Store, company: string, doors: readonly Door[], keep?: (url: string) => boolean): void {
  const id = companyId(store, company);
  const { db } = store;
  const when = now();
  db.transaction(() => {
    const before = db.query<StoredDoor & { foundAt: string }, [number]>("SELECT program, how, url, label, done_at AS doneAt, found_at AS foundAt FROM company_doors WHERE company_id = ? ORDER BY rowid").all(id);
    const kept = new Map(before.map((r) => [r.url, r.doneAt]));
    db.query("DELETE FROM company_doors WHERE company_id = ?").run(id);
    const add = db.query("INSERT OR IGNORE INTO company_doors (company_id, url, program, how, label, found_at, done_at) VALUES (?, ?, ?, ?, ?, ?, ?)");
    if (keep) {
      for (const d of before) if (isInterest(d) && (d.doneAt !== null || keep(d.url)) && !doors.some((x) => x.url === d.url)) add.run(id, d.url, d.program, d.how, d.label, d.foundAt, d.doneAt);
    }
    for (const d of doors) add.run(id, d.url, d.program, d.how, d.label, when, d.how === "form" || d.how === "mailbox" ? (kept.get(d.url) ?? null) : null);
    db.query("UPDATE company_sources SET doors_at = ? WHERE company_id = ?").run(when, id);
  })();
}

// Of `companies`, the `n` whose doors were last looked for before `before`, longest ago first. A source stored before
// doors_at came counts from when it was found. A company with no stored source has none to look at.
export function doorsDue({ db }: Store, companies: readonly string[], n: number, before: Date): string[] {
  if (companies.length === 0 || n <= 0) return [];
  return db
    .query<{ name: string }, string[]>(
      `SELECT c.name FROM company_sources s JOIN companies c ON c.id = s.company_id
       WHERE c.name IN (${companies.map(() => "?").join(", ")}) AND coalesce(s.doors_at, s.found_at) < ?
       ORDER BY coalesce(s.doors_at, s.found_at), s.company_id LIMIT ${Math.floor(n)}`,
    )
    .all(...companies, before.toISOString())
    .map((r) => r.name);
}

// Marks a register-interest task done, or takes the mark back. False when the company has no such task.
export function markDoorDone({ db }: Store, company: string, url: string, done: boolean): boolean {
  const r = db
    .query(
      `UPDATE company_doors SET done_at = ? WHERE url = ? AND how IN ('form', 'mailbox')
       AND company_id = (SELECT id FROM companies WHERE name = ?)`,
    )
    .run(done ? now() : null, url, company);
  return r.changes > 0;
}

export function getCompanySource(store: Store, company: string): CompanySource | null {
  const { db } = store;
  type Row = { startUrl: string; kind: Method["kind"]; vendor: string | null; board: string | null; url: string | null; foundAt: string; trail: string; rung: Rung | null; verdicts: string | null; placeFilter: string | null };
  const row = db
    .query<Row, [string]>(
      `SELECT s.start_url AS startUrl, s.kind, s.vendor, s.board, s.url, s.found_at AS foundAt, s.trail, s.read_rung AS rung, s.door_verdicts AS verdicts,
         s.place_filter AS placeFilter
       FROM company_sources s JOIN companies c ON c.id = s.company_id WHERE c.name = ?`,
    )
    .get(company);
  if (!row) return null;
  // The table's CHECKs guarantee the fields each kind needs.
  const method: Method =
    row.kind === "reader" ? { kind: "reader", vendor: row.vendor!, board: row.board!, url: row.url! }
    : row.kind === "list" ? { kind: "list", url: row.url!, vendor: row.vendor }
    : { kind: "none" };
  return {
    startUrl: row.startUrl, method, foundAt: row.foundAt, trail: JSON.parse(row.trail) as TrailStep[], rung: row.rung, doors: getCompanyDoors(store, company),
    ...(row.verdicts && { doorVerdicts: JSON.parse(row.verdicts) as DoorVerdicts }),
    ...(row.placeFilter && { placeFilter: JSON.parse(row.placeFilter) as PlaceFilter }),
  };
}

// Remembers what a company's list was found to offer for a set of places. Does nothing for a company not stored yet.
export function setPlaceFilter({ db }: Store, company: string, filter: PlaceFilter): void {
  db.query("UPDATE company_sources SET place_filter = ? WHERE company_id = (SELECT id FROM companies WHERE name = ?)").run(JSON.stringify(filter), company);
}

// Remembers the rung that held a company's job list. Does nothing for a company discovery has not stored yet.
export function setReadRung({ db }: Store, company: string, rung: Rung): void {
  db.query("UPDATE company_sources SET read_rung = ? WHERE company_id = (SELECT id FROM companies WHERE name = ?)").run(rung, company);
}

// Verdicts left out keep the ones stored: they are keyed by each door's url, so they hold for any later discovery. A
// place filter holds for the list it was found on: a list found at another address is looked at again.
export function setCompanySource(store: Store, company: string, { startUrl, method, trail, doors, doorVerdicts }: Omit<CompanySource, "foundAt" | "rung" | "doors"> & { doors?: readonly Door[] }): void {
  const vendor = method.kind === "none" ? null : method.vendor;
  const board = method.kind === "reader" ? method.board : null;
  const url = method.kind === "none" ? null : method.url;
  store.db
    .query(
      `INSERT INTO company_sources (company_id, start_url, kind, vendor, board, url, found_at, trail, door_verdicts) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (company_id) DO UPDATE SET start_url = excluded.start_url, kind = excluded.kind, vendor = excluded.vendor,
         board = excluded.board, url = excluded.url, found_at = excluded.found_at, trail = excluded.trail,
         door_verdicts = COALESCE(excluded.door_verdicts, door_verdicts),
         place_filter = CASE WHEN excluded.url IS company_sources.url THEN company_sources.place_filter END`,
    )
    .run(companyId(store, company), startUrl, method.kind, vendor, board, url, now(), JSON.stringify(trail), doorVerdicts ? JSON.stringify(doorVerdicts) : null);
  if (doors) setCompanyDoors(store, company, doors);
}

// The careers page the careers finder judged for a company (schema.sql careers_pages).
export type CareersPage = {
  url: string;
  state: "confirmed" | "unsure" | "held";
  origin: "ai" | "owner";
  by: "script" | "ai" | "no_ai" | "owner";
  tie: string | null;
  confirm: string | null;
  why: string[];
  // What the check doubts of the page (careers_check.ts Doubt); null for a verdict from before doubts were kept.
  doubt: Doubt | null;
  judgedAt: string;
};

export function getCareersPage({ db }: Store, company: string): CareersPage | null {
  type Row = Omit<CareersPage, "why" | "doubt"> & { why: string; doubt: string | null };
  const row = db
    .query<Row, [string]>(
      `SELECT p.url, p.state, p.origin, p.by, p.tie, p.confirm, p.why, p.doubt, p.judged_at AS judgedAt
       FROM careers_pages p JOIN companies c ON c.id = p.company_id WHERE c.name = ?`,
    )
    .get(company);
  return row && { ...row, why: JSON.parse(row.why) as string[], doubt: row.doubt === null ? null : (JSON.parse(row.doubt) as Doubt) };
}

// A verdict of the finder never replaces the user's own for the same page: their link, or a page they confirmed.
export function setCareersPage(store: Store, company: string, page: Omit<CareersPage, "judgedAt">): void {
  const before = getCareersPage(store, company);
  if (page.origin === "ai" && before?.origin === "owner" && before.url === page.url) return;
  store.db
    .query(
      `INSERT INTO careers_pages (company_id, url, state, origin, by, tie, confirm, why, doubt, judged_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (company_id) DO UPDATE SET url = excluded.url, state = excluded.state, origin = excluded.origin, by = excluded.by,
         tie = excluded.tie, confirm = excluded.confirm, why = excluded.why, doubt = excluded.doubt, judged_at = excluded.judged_at`,
    )
    .run(companyId(store, company), page.url, page.state, page.origin, page.by, page.tie, page.confirm, JSON.stringify(page.why), page.doubt && JSON.stringify(page.doubt), now());
}

// The user confirms the page the finder judged: it becomes their word, and its held jobs reach the Inbox.
export function confirmCareersPage({ db }: Store, company: string, url: string): boolean {
  return (
    db
      .query(
        `UPDATE careers_pages SET origin = 'owner', state = CASE state WHEN 'held' THEN 'unsure' ELSE state END, judged_at = ?
         WHERE url = ? AND company_id = (SELECT id FROM companies WHERE name = ?)`,
      )
      .run(now(), url, company).changes > 0
  );
}

// How many of a company's new jobs wait with its held careers page.
export function heldJobs({ db }: Store, company: string): number {
  return db
    .query<{ n: number }, [string]>(
      `SELECT count(*) AS n FROM jobs j JOIN job_status s ON s.job_id = j.id
       WHERE s.status = 'new' AND ${HELD} AND j.source = 'company:' || ?
         AND NOT EXISTS (SELECT 1 FROM merged_jobs m WHERE m.job_id = j.id)`,
    )
    .get(company)!.n;
}

// AI scoring (ui/server/scoring/score.ts). A run row is written before the AI
// starts and finished after, so every run is on record. A translation and "Suggest rules" are recorded the same way,
// under their own purpose, so every AI call's spend is in one table.
export type AiPurpose = "score" | "translate" | "propose" | "titles" | "careers" | "describe";
export interface ScoreRunStart {
  // "score" when left out.
  purpose?: AiPurpose;
  runtime: Runtime;
  model: string;
  effort: string | null;
  lang: Lang;
  jobs: number;
}
export type ScoreRunEnd = { durationMs: number; usage: Usage | null } & (
  // `scored` only for a scoring run.
  | { outcome: "ok"; scored?: number }
  | { outcome: "error"; error: string }
);
type ScoreRunCost = { durationMs: number; costUsd: number | null; tokensIn: number | null; tokensOut: number | null };
type ScoreRunBase = { id: number; startedAt: string; finishedAt: string | null; purpose: AiPurpose } & Omit<ScoreRunStart, "purpose">;
export type ScoreRun = ScoreRunBase & (
  | { outcome: null }
  | ({ outcome: "ok"; scored: number | null } & ScoreRunCost)
  | ({ outcome: "error"; error: string } & ScoreRunCost)
);

export function startScoreRun({ db }: Store, run: ScoreRunStart): number {
  return Number(
    db.query("INSERT INTO score_runs (purpose, runtime, model, effort, lang, jobs, started_at, pid) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .run(run.purpose ?? "score", run.runtime, run.model, run.effort, run.lang, run.jobs, now(), process.pid).lastInsertRowid,
  );
}

// The model the runtime reports, when it reports one, replaces the requested one.
export function finishScoreRun({ db }: Store, id: number, end: ScoreRunEnd): void {
  const u = end.usage;
  db.query(
    `UPDATE score_runs SET finished_at = ?, outcome = ?, error = ?, scored = ?, duration_ms = ?, cost_usd = ?, tokens_in = ?,
       tokens_out = ?, model = coalesce(?, model) WHERE id = ?`,
  ).run(
    now(), end.outcome, end.outcome === "error" ? end.error : null, end.outcome === "ok" ? (end.scored ?? null) : null, end.durationMs,
    u?.costUsd ?? null, u?.tokensIn ?? null, u?.tokensOut ?? null, u?.model ?? null, id,
  );
}

// Oldest first.
export function scoreRuns({ db }: Store): ScoreRun[] {
  type Row = ScoreRunBase & { outcome: "ok" | "error" | null; error: string | null; scored: number | null; durationMs: number | null } & Omit<ScoreRunCost, "durationMs">;
  return db
    .query<Row, []>(
      `SELECT id, purpose, runtime, model, effort, lang, jobs, started_at AS startedAt, finished_at AS finishedAt, outcome, error, scored,
         duration_ms AS durationMs, cost_usd AS costUsd, tokens_in AS tokensIn, tokens_out AS tokensOut
       FROM score_runs ORDER BY id`,
    )
    .all()
    .map(({ outcome, error, scored, durationMs, costUsd, tokensIn, tokensOut, ...base }): ScoreRun => {
      const cost = { durationMs: durationMs!, costUsd, tokensIn, tokensOut };
      if (outcome === "ok") return { ...base, ...cost, outcome, scored };
      if (outcome === "error") return { ...base, ...cost, outcome, error: error ?? "" };
      return { ...base, outcome };
    });
}

export interface NewScore {
  jobId: string;
  aiScore: number;
  reasons: readonly string[];
  gaps: readonly string[];
  // `reasons` and `gaps` in Arabic, when the scorer gave both languages; `reasons` and `gaps` are then English.
  ar?: { reasons: readonly string[]; gaps: readonly string[] } | null;
  // Null keeps the job's summary as it is: /rank writes none.
  summary: string | null;
  lang: Lang;
  guard: string;
  verdicts?: Verdicts;
  // The fewest years of experience the AI read the posting asks for. Absent when it was not asked (/rank's scores).
  years?: YearsAsked;
}
// score is the one stored, the same number as aiScore: a rule sets a job aside and changes no score, and the hold for the
// years asked is put on as a list reads it (holdYears). `years` is null for a score from before the AI was asked.
export type JobScore = Omit<NewScore, "summary" | "verdicts" | "ar" | "years"> & {
  score: number; band: Band; runId: number; scoredAt: string; verdicts: Verdicts | null; years: YearsAsked | null;
};

// Writes scores, each job's summary and verdicts, all or none, and ends each job's failed tries. Never touches a title.
export function saveScores(store: Store, runId: number, scores: readonly NewScore[]): void {
  const { db } = store;
  const at = now();
  db.transaction(() => {
    for (const s of scores) {
      if (!getJob(store, s.jobId)) throw new Error(`no job ${s.jobId}`);
      db.query(
        `INSERT INTO job_scores (job_id, run_id, ai_score, score, reasons, gaps, reasons_ar, gaps_ar, guard, summary_lang, scored_at, years_asked, years_read)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (job_id) DO UPDATE SET run_id = excluded.run_id, ai_score = excluded.ai_score, score = excluded.score,
           reasons = excluded.reasons, gaps = excluded.gaps, reasons_ar = excluded.reasons_ar, gaps_ar = excluded.gaps_ar, guard = excluded.guard,
           summary_lang = excluded.summary_lang, scored_at = excluded.scored_at, years_asked = excluded.years_asked, years_read = excluded.years_read`,
      ).run(
        s.jobId, runId, s.aiScore, s.aiScore, JSON.stringify(s.reasons), JSON.stringify(s.gaps), s.ar ? JSON.stringify(s.ar.reasons) : null,
        s.ar ? JSON.stringify(s.ar.gaps) : null, s.guard, s.lang, at, typeof s.years === "number" ? s.years : null, Number(s.years !== undefined),
      );
      db.query("UPDATE jobs SET summary = coalesce(?, summary) WHERE id = ?").run(s.summary, s.jobId);
      db.query("DELETE FROM score_attempts WHERE job_id = ?").run(s.jobId);
      const v = s.verdicts;
      if (!v) continue;
      db.query(
        `INSERT INTO score_verdicts (job_id, location, language, language_note, deadline) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (job_id) DO UPDATE SET location = excluded.location, language = excluded.language,
           language_note = excluded.language_note, deadline = excluded.deadline`,
      ).run(s.jobId, v.location, v.language, v.languageNote, v.deadline);
    }
  })();
}

export function getScore({ db }: Store, id: string): JobScore | null {
  type Row = Omit<JobScore, "reasons" | "gaps" | "verdicts" | "years"> & { reasons: string; gaps: string } & {
    location: Verdict | null; language: Verdict | null; languageNote: string | null; deadline: string | null; yearsAsked: number | null; yearsRead: number;
  };
  const row = db
    .query<Row, [string]>(
      `SELECT x.job_id AS jobId, x.run_id AS runId, x.ai_score AS aiScore, x.score, x.band, x.reasons, x.gaps, x.guard,
         x.summary_lang AS lang, x.scored_at AS scoredAt, x.years_asked AS yearsAsked, x.years_read AS yearsRead, v.location, v.language,
         v.language_note AS languageNote, v.deadline
       FROM job_scores x LEFT JOIN score_verdicts v ON v.job_id = x.job_id WHERE x.job_id = ?`,
    )
    .get(id);
  if (!row) return null;
  const { location, language, languageNote, deadline, yearsAsked, yearsRead, ...score } = row;
  return {
    ...score, reasons: JSON.parse(row.reasons) as string[], gaps: JSON.parse(row.gaps) as string[],
    verdicts: location && language ? { location, language, languageNote, deadline } : null,
    years: yearsRead ? (yearsAsked ?? "not_stated") : null,
  };
}

// Scoring's queue. A job takes part while it is new, passed the filters, states where it is (or comes from a source
// that lists only the user's places), is not merged into another and has no score.
// Of those, a job whose relevance tier is off_target is left to the user, and one whose stored posting text is shorter
// than MIN_POSTING_CHARS waits for text: scoring never works from a title. The rest are queued, on_target before
// maybe, then newest first, less any whose tries have failed for good.
export const MIN_POSTING_CHARS = 400;
const TAKES_PART = `s.status = 'new' AND NOT ${HELD} AND NOT ${PLACE_UNREAD}
  AND NOT EXISTS (SELECT 1 FROM filter_results f WHERE f.job_id = j.id AND f.outcome = 'failed')
  AND NOT EXISTS (SELECT 1 FROM merged_jobs m WHERE m.job_id = j.id)
  AND NOT EXISTS (SELECT 1 FROM job_scores x WHERE x.job_id = j.id)`;
const HAS_TEXT = `length(trim(coalesce(j.description, ''))) >= ${MIN_POSTING_CHARS}`;
// A job whose posting is gone and whose text was never read: taken down, closed by its own notice, or a page that is not
// a posting at all (a category the list linked to). No list shows it; its row stays, so a later check knows the address
// and never lists it as new again.
const GONE = `(EXISTS (SELECT 1 FROM job_enrich g WHERE g.job_id = j.id AND g.state = 'gone') AND NOT ${HAS_TEXT})`;
const NOT_FAILED = "NOT EXISTS (SELECT 1 FROM score_attempts a WHERE a.job_id = j.id AND a.failed = 1)";

// Off-target titles are left to the user; a job with no relevance row yet counts as maybe.
const NOT_OFF_TARGET = "coalesce((SELECT r.tier FROM job_relevance r WHERE r.job_id = j.id), 'maybe') <> 'off_target'";
const TIER_ORDER = "CASE coalesce((SELECT r.tier FROM job_relevance r WHERE r.job_id = j.id), 'maybe') WHEN 'on_target' THEN 0 ELSE 1 END";
// The enrich step still means to fetch it: no outcome stored, or a failure it tries again (textQueue's rule).
const TEXT_COMING = `NOT EXISTS (SELECT 1 FROM job_enrich e WHERE e.job_id = j.id AND (e.state <> 'failed' OR e.tries >= ${TEXT_TRIES}))`;

// Of the jobs `where` picks, those the Inbox lists: one set aside by a rule of the user's, or for the years its words ask
// for, is left to the user as an off-target one is.
const listedOf = (store: Store, where: string): Set<string> => new Set(sorted(store, where).filter((job) => job.group !== "set_aside").map((job) => job.row.id));

export function scoringQueue(store: Store): Job[] {
  const where = `${TAKES_PART} AND ${HAS_TEXT} AND ${NOT_FAILED} AND ${NOT_OFF_TARGET}`;
  const listedJobs = listedOf(store, where);
  return store.db
    .query<{ id: string }, []>(
      `SELECT j.id FROM jobs j JOIN job_status s ON s.job_id = j.id
       WHERE ${where}
       ORDER BY ${TIER_ORDER}, coalesce(j.posted_at, j.first_seen) DESC, j.id`,
    )
    .all()
    .filter(({ id }) => listedJobs.has(id))
    .map(({ id }) => getJob(store, id)!);
}

// Queued jobs whose posting text the enrich step has yet to fetch. A job whose fetch gave up is not waiting: it is
// "couldn't read", and "Score now" on it says so.
export function waitingForText(store: Store): string[] {
  return [...listedOf(store, `${TAKES_PART} AND NOT (${HAS_TEXT}) AND ${NOT_FAILED} AND ${NOT_OFF_TARGET} AND ${TEXT_COMING}`)].sort();
}

export type ScoreAttempt = { jobId: string; attempts: number; reason: FailReason; detail: string | null; failed: boolean };

export function scoreAttempts({ db }: Store): ScoreAttempt[] {
  return db
    .query<Omit<ScoreAttempt, "failed"> & { failed: number }, []>(
      "SELECT job_id AS jobId, attempts, reason, detail, failed FROM score_attempts ORDER BY job_id",
    )
    .all()
    .map((a) => ({ ...a, failed: a.failed === 1 }));
}

// Counts one try at a job that gave no score. At `limit` tries, or with `final`, the job has failed for good. Returns
// whether it has.
export function recordAttempt({ db }: Store, jobId: string, reason: FailReason, detail: string | null, { limit, final = false }: { limit: number; final?: boolean }): boolean {
  const { attempts } = db
    .query<{ attempts: number }, [string, string, string | null, string, string]>(
      `INSERT INTO score_attempts (job_id, attempts, reason, detail, failed, updated_at) VALUES (?, 1, ?, ?, 0, ?)
       ON CONFLICT (job_id) DO UPDATE SET attempts = attempts + 1, reason = excluded.reason, detail = excluded.detail,
         updated_at = ? RETURNING attempts`,
    )
    .get(jobId, reason, detail?.slice(0, 200) ?? null, now(), now())!;
  const failed = final || attempts >= limit;
  if (failed) db.query("UPDATE score_attempts SET failed = 1 WHERE job_id = ?").run(jobId);
  return failed;
}

// The user asked for these jobs again: their failed tries no longer count.
export function clearAttempts({ db }: Store, ids: readonly string[]): void {
  const del = db.query("DELETE FROM score_attempts WHERE job_id = ?");
  for (const id of ids) del.run(id);
}

// Whether a job the user asked for by id can be scored, whatever its tier, text, tries or score: one that takes part
// in scoring (see scoringQueue), or one the user kept, which is scored whatever the filters say of it. Kept is saved,
// or in the Tracker (a tracked job has no status row). A scored job is scored again ("Score again"). A job merged into
// another cannot.
export function canScore({ db }: Store, id: string): boolean {
  const open = `s.status = 'new'
    AND NOT EXISTS (SELECT 1 FROM filter_results f WHERE f.job_id = j.id AND f.outcome = 'failed')`;
  const kept = "(s.status IS NULL OR s.status = 'saved')";
  return db.query(
    `SELECT 1 FROM jobs j LEFT JOIN job_status s ON s.job_id = j.id
     WHERE j.id = ? AND ((${open}) OR (${kept}))
       AND NOT EXISTS (SELECT 1 FROM merged_jobs m WHERE m.job_id = j.id)`,
  ).get(id) !== null;
}

// The new jobs scored before the AI was asked the years a posting asks for: what `bun run score --again` scores again.
export function scoredWithoutYears({ db }: Store): string[] {
  return db
    .query<{ id: string }, []>(
      `SELECT j.id FROM jobs j JOIN job_status s ON s.job_id = j.id JOIN job_scores x ON x.job_id = j.id
       WHERE s.status = 'new' AND x.years_read = 0 AND NOT EXISTS (SELECT 1 FROM merged_jobs m WHERE m.job_id = j.id) ORDER BY j.id`,
    )
    .all()
    .map((r) => r.id);
}

// ---- "Check again" (recheck.ts): what an earlier version got wrong for this person, read from what is stored.

// The notice this version gives. A later version with another one to give names it here: every file then gets a new row.
export const RECHECK_NOTICE = "hidden-jobs";
const RECHECK_SINCE = `(SELECT n.since FROM rechecks n WHERE n.notice = '${RECHECK_NOTICE}')`;

function startRecheck(db: Database, older: boolean): void {
  if (db.query("SELECT 1 FROM rechecks WHERE notice = ?").get(RECHECK_NOTICE)) return;
  db.query("INSERT INTO rechecks (notice, since, older) VALUES (?, ?, ?)").run(RECHECK_NOTICE, now(), older ? 1 : 0);
}

export type RecheckNotice = { older: boolean; asked: Record<string, { at: string; total: number }> };
export function recheckNotice({ db }: Store): RecheckNotice {
  const row = db.query<{ older: number; asked: string }, [string]>("SELECT older, asked FROM rechecks WHERE notice = ?").get(RECHECK_NOTICE)!;
  return { older: row.older === 1, asked: JSON.parse(row.asked) as RecheckNotice["asked"] };
}
// A group asked for again (a run that stopped half way) keeps the number it began with.
export function askRecheck({ db }: Store, group: string, total: number): void {
  db.query("UPDATE rechecks SET asked = json_insert(asked, '$.' || ?, json_object('at', ?, 'total', ?)) WHERE notice = ?").run(group, now(), total, RECHECK_NOTICE);
}

export type RecheckJob = { id: string; title: string; company: string | null; score: number | null; hasText: boolean };
// The listed jobs scored before the notice. `moved`: the AI called the job's place a move, which set it aside, and the
// person's places now say it is not one, so it is back. `years`: the rest, scored before the AI was asked how many years
// a posting asks for.
export function recheckJobs(store: Store): { moved: RecheckJob[]; years: RecheckJob[] } {
  const listed = (where: string) =>
    sorted(store, `${listedWhere()} AND x.scored_at < ${RECHECK_SINCE} AND ${where}`)
      .filter((job) => job.group !== "set_aside")
      .map(({ row }): RecheckJob => ({ id: row.id, title: row.title, company: row.company, score: row.score, hasText: row.hasText === 1 }));
  return { moved: listed("sv.location = 'FAIL'"), years: listed("x.years_read = 0 AND coalesce(sv.location, '') <> 'FAIL'") };
}

// Whether the source's last two reads before the notice (or its only one) each counted more new jobs than are stored
// from it: the read saved jobs and then removed some as outside the person's places. How many of those were removed by
// mistake is not known. `again` is whether a read since then worked; `lastMs` how long its last one took.
export function savedThenRemoved({ db }: Store, source: string): { again: boolean; lastMs: number } | null {
  const runs = db
    .query<{ lost: number; ms: number }, [string]>(
      `SELECT r.new > (SELECT count(*) FROM jobs j WHERE j.source = r.source AND j.first_seen >= r.started_at
           AND j.first_seen < coalesce((SELECT min(n.started_at) FROM source_runs n WHERE n.source = r.source AND n.id > r.id), '9999')) AS lost,
         (julianday(r.finished_at) - julianday(r.started_at)) * 86400000 AS ms
       FROM source_runs r WHERE r.source = ? AND r.outcome = 'ok' AND r.started_at < ${RECHECK_SINCE} ORDER BY r.id DESC LIMIT 2`,
    )
    .all(source);
  if (runs.length === 0 || runs.some((r) => !r.lost)) return null;
  const again = db.query(`SELECT 1 FROM source_runs WHERE source = ? AND outcome = 'ok' AND started_at >= ${RECHECK_SINCE} LIMIT 1`).get(source) !== null;
  return { again, lastMs: runs[0]!.ms };
}

// The jobs of these sources first stored since `at` that the Inbox lists.
export function listedSince(store: Store, sources: readonly string[], at: string): number {
  const wanted = new Set(sources);
  return sorted(store, listedWhere()).filter(({ row, group }) => group !== "set_aside" && wanted.has(row.source) && row.firstSeen >= at).length;
}

// What scoring took of late: the mean time of a call to the AI, and the price of a job when the AI program reports one.
// Null where nothing says. Scores /rank or an agent wrote took no call of the app's, so they carry no time.
export function scoringPace({ db }: Store): { callMs: number | null; jobUsd: number | null } {
  return db
    .query<{ callMs: number | null; jobUsd: number | null }, []>(
      `SELECT avg(duration_ms) AS callMs, sum(cost_usd) / sum(CASE WHEN cost_usd IS NOT NULL THEN scored END) AS jobUsd
       FROM (SELECT duration_ms, cost_usd, scored FROM score_runs WHERE purpose = 'score' AND outcome = 'ok' AND scored > 0 AND duration_ms > 0 ORDER BY id DESC LIMIT 10)`,
    )
    .get()!;
}

// Whether a scoring call began in the last two minutes and has not ended: another program (the app's server, or an
// agent's command) may be scoring on this file. A call a crash cut off never ends, so an older one does not count.
export function scoringNow({ db }: Store): boolean {
  const since = new Date(Date.now() - 120_000).toISOString();
  return db.query("SELECT 1 FROM score_runs WHERE purpose = 'score' AND finished_at IS NULL AND started_at >= ? LIMIT 1").get(since) !== null;
}

// The runs of a check's steps that processes other than `mine` began since then, the newest first: a source read
// (`name`), titles put to the AI, or a scoring call. Its other calls to the AI are quiet work.
export type OtherRun = { pid: number; kind: "source" | "titles" | "score"; name: string; startedAt: string; finishedAt: string | null; scored: number };
export function otherRuns({ db }: Store, mine: number, since: string): OtherRun[] {
  return db
    .query<OtherRun, [number, string]>(
      `SELECT pid, 'source' AS kind, source AS name, started_at AS startedAt, finished_at AS finishedAt, 0 AS scored
         FROM source_runs WHERE pid <> ?1 AND started_at >= ?2
       UNION ALL
       SELECT pid, purpose, '', started_at, finished_at, coalesce(scored, 0) FROM score_runs WHERE pid <> ?1 AND started_at >= ?2 AND purpose IN ('titles', 'score')
       ORDER BY startedAt DESC`,
    )
    .all(mine, since);
}

// When a posting's text was last fetched or tried, if that was after `since`.
export function textsReadSince({ db }: Store, since: string): string | null {
  return db
    .query<{ at: string | null }, [string]>("SELECT max(at) AS at FROM (SELECT max(at) AS at FROM job_enrich UNION ALL SELECT max(description_at) FROM jobs) WHERE at > ?")
    .get(since)!.at;
}

// Every job with a stored score that is still new: the ones /rank in the terminal may have scored again.
export function scoredJobs(store: Store): Job[] {
  return store.db
    .query<{ id: string }, []>(
      `SELECT j.id FROM jobs j JOIN job_status s ON s.job_id = j.id JOIN job_scores x ON x.job_id = j.id WHERE s.status = 'new' ORDER BY j.id`,
    )
    .all()
    .map(({ id }) => getJob(store, id)!);
}

// Every job that takes part in scoring and has no score, whatever its tier, text or tries: the jobs /rank's record
// may already hold a score for.
export function unscoredJobs(store: Store): Job[] {
  return store.db
    .query<{ id: string }, []>(`SELECT j.id FROM jobs j JOIN job_status s ON s.job_id = j.id WHERE ${TAKES_PART} ORDER BY j.first_seen, j.id`)
    .all()
    .map(({ id }) => getJob(store, id)!);
}

// The rules that set jobs aside (ui/server/less.ts). A rule is matched to the jobs when the lists are read, so a
// change to one shows at once and stores nothing on a job.

type RuleRow = Omit<Rule, "match" | "source" | "enabled"> & { match: string; reasons: string; enabled: number; jobIds: string };
const RULE_SQL = `
  SELECT r.id, r.phrase, r.match, r.reasons, r.state, r.enabled, r.created_at AS createdAt, r.updated_at AS updatedAt, r.origin, r.seen_at AS seenAt,
    (SELECT json_group_array(s.job_id) FROM (SELECT job_id FROM less_rule_sources WHERE rule_id = r.id ORDER BY job_id) s) AS jobIds
  FROM less_rules r`;
const ruleOf = ({ match, reasons, enabled, jobIds, ...row }: RuleRow): Rule => ({
  ...row,
  match: JSON.parse(match) as RuleMatch,
  source: { jobIds: JSON.parse(jobIds) as string[], reasons: JSON.parse(reasons) as SkipReason[] },
  enabled: enabled === 1,
});

// Proposed rules first, then approved, then rejected; newest first within each.
export function listRules({ db }: Store): Rule[] {
  return db
    .query<RuleRow, []>(`${RULE_SQL} ORDER BY CASE r.state WHEN 'proposed' THEN 0 WHEN 'approved' THEN 1 ELSE 2 END, r.id DESC`)
    .all()
    .map(ruleOf);
}

export function getRule({ db }: Store, id: number): Rule | null {
  const row = db.query<RuleRow, [number]>(`${RULE_SQL} WHERE r.id = ?`).get(id);
  return row && ruleOf(row);
}

// What the user can change on a rule. `rejected` is how a rule is deleted: it stays stored, so it is never proposed
// again, and Undo puts it back as it was (`proposed` for a suggestion that was dismissed).
export type RuleChange = {
  phrase?: string;
  match?: RuleMatch;
  state?: RuleState;
  enabled?: boolean;
};

// Applies the change. Null when there is no such rule.
export function updateRule(store: Store, id: number, change: RuleChange): Rule | null {
  const { db } = store;
  return db.transaction(() => {
    const rule = getRule(store, id);
    if (!rule) return null;
    const next = { ...rule, ...change };
    db.query("UPDATE less_rules SET phrase = ?, match = ?, state = ?, enabled = ?, updated_at = ? WHERE id = ?").run(
      next.phrase, JSON.stringify(next.match), next.state, next.enabled ? 1 : 0, now(), id,
    );
    return getRule(store, id);
  })();
}

// A rule the user makes from a job ("Fewer like this"): in use at once, with that job as its source. Making the same
// rule again (a match with the same fields and terms) puts the stored one back in use instead of adding a second.
export function addRule(store: Store, match: RuleMatch, phrase: string, jobId: string | null): Rule {
  const { db } = store;
  const key = (m: RuleMatch) => JSON.stringify(Object.entries(m).map(([f, terms]) => [f, [...(terms ?? [])].map((t) => t.toLocaleLowerCase()).sort()]).sort());
  return db.transaction(() => {
    const same = listRules(store).find((r) => key(r.match) === key(match));
    if (same) return updateRule(store, same.id, { state: "approved", enabled: true })!;
    const at = now();
    const id = Number(
      db.query("INSERT INTO less_rules (phrase, match, reasons, state, enabled, created_at, updated_at, seen_at) VALUES (?, ?, '[]', 'approved', 1, ?, ?, ?)")
        .run(phrase, JSON.stringify(match), at, at, at).lastInsertRowid,
    );
    if (jobId !== null && getJob(store, jobId)) db.query("INSERT INTO less_rule_sources (rule_id, job_id) VALUES (?, ?)").run(id, jobId);
    return getRule(store, id)!;
  })();
}

// Stores the AI's proposals and marks the `reviewed` skips as turned into proposals, all or none.
export function addProposals(store: Store, proposals: readonly Proposal[], reviewed: readonly string[]): Rule[] {
  const { db } = store;
  return db.transaction(() => {
    const at = now();
    const ids = proposals.map((p) => {
      const id = Number(
        db.query("INSERT INTO less_rules (phrase, match, reasons, state, enabled, created_at, updated_at, origin) VALUES (?, ?, ?, 'proposed', 1, ?, ?, 'ai')")
          .run(p.phrase, JSON.stringify(p.match), JSON.stringify(p.reasons), at, at).lastInsertRowid,
      );
      for (const jobId of p.jobIds) db.query("INSERT INTO less_rule_sources (rule_id, job_id) VALUES (?, ?)").run(id, jobId);
      return id;
    });
    for (const jobId of reviewed) {
      db.query("INSERT INTO reviewed_skips (job_id, reviewed_at) VALUES (?, ?) ON CONFLICT DO NOTHING").run(jobId, at);
    }
    return ids.map((id) => getRule(store, id)!);
  })();
}

// Skipped jobs the AI has not turned into proposals yet, oldest skip first, with their reasons and note.
export function unreviewedSkips(store: Store): SkipEvidence[] {
  return store.db
    .query<{ id: string }, []>(
      `SELECT s.job_id AS id FROM job_status s
       WHERE s.status = 'skipped' AND NOT EXISTS (SELECT 1 FROM reviewed_skips r WHERE r.job_id = s.job_id)
       ORDER BY (SELECT max(h.id) FROM status_history h WHERE h.job_id = s.job_id)`,
    )
    .all()
    .map(({ id }) => {
      const { title, company, location } = getJob(store, id)!;
      return { jobId: id, title, company, location, ...getSkip(store, id) };
    });
}

// What the app learns from (learn.ts) and shows scoring (scoring/taste.ts): the jobs the user acted on, the latest
// first. `at` is when they last did. A removed job carries its reasons; 'other' alone is a removal with no reason
// tapped, and `note` the reason in the person's own words, if they typed one.
export type ActedJob = {
  id: string; title: string; company: string | null; location: string | null; remote: boolean | null; employmentType: EmploymentType | null;
  workMode: WorkMode | null; at: string;
};
export type Removal = ActedJob & { reasons: SkipReason[]; note: string | null };

const ACTED_SQL = `
  SELECT j.id, j.title, c.name AS company, j.location, j.remote, j.employment_type AS employmentType, j.work_mode AS workMode,
    (SELECT max(h.at) FROM status_history h WHERE h.job_id = j.id) AS at, (SELECT max(h.id) FROM status_history h WHERE h.job_id = j.id) AS step
  FROM jobs j LEFT JOIN companies c ON c.id = j.company_id LEFT JOIN job_status s ON s.job_id = j.id`;
type ActedRow = Omit<ActedJob, "remote"> & { remote: number | null; step: number | null };
const actedOf = ({ remote, step: _, ...row }: ActedRow): ActedJob => ({ ...row, remote: remote === null ? null : remote === 1 });

export function removals(store: Store): Removal[] {
  return store.db
    .query<ActedRow, []>(`${ACTED_SQL} WHERE s.status = 'skipped' ORDER BY step DESC, j.id`)
    .all()
    .map((row) => ({ ...actedOf(row), ...getSkip(store, row.id) }));
}

// The jobs the user kept: saved for review, or sent on to an application (no status here, a `drafted` step in its
// history).
export function keptJobs({ db }: Store): ActedJob[] {
  return db
    .query<ActedRow, []>(
      `${ACTED_SQL} WHERE s.status = 'saved'
         OR (s.job_id IS NULL AND EXISTS (SELECT 1 FROM status_history h WHERE h.job_id = j.id AND h.to_status = 'drafted'))
       ORDER BY step DESC, j.id`,
    )
    .all()
    .map(actedOf);
}

// A proposal from the app's own pattern finder, with the removed jobs it came from. Not yet seen.
export function addLearned(store: Store, p: Proposal): Rule {
  const { db } = store;
  return db.transaction(() => {
    const at = now();
    const id = Number(
      db.query("INSERT INTO less_rules (phrase, match, reasons, state, enabled, created_at, updated_at, origin) VALUES (?, ?, ?, 'proposed', 1, ?, ?, 'app')")
        .run(p.phrase, JSON.stringify(p.match), JSON.stringify(p.reasons), at, at).lastInsertRowid,
    );
    setSources(store, id, p.jobIds);
    return getRule(store, id)!;
  })();
}

// The jobs a rule came from, replaced. `again` puts a dismissed rule back as a proposal the user has not seen.
export function setRuleSources(store: Store, id: number, jobIds: readonly string[], { again = false } = {}): void {
  const { db } = store;
  db.transaction(() => {
    setSources(store, id, jobIds);
    if (again) db.query("UPDATE less_rules SET state = 'proposed', enabled = 1, seen_at = NULL, updated_at = ? WHERE id = ?").run(now(), id);
  })();
}

function setSources({ db }: Store, id: number, jobIds: readonly string[]): void {
  db.query("DELETE FROM less_rule_sources WHERE rule_id = ?").run(id);
  for (const jobId of jobIds) db.query("INSERT INTO less_rule_sources (rule_id, job_id) VALUES (?, ?) ON CONFLICT DO NOTHING").run(id, jobId);
}

// A proposal nobody answered whose pattern has gone (the jobs were brought back): it is taken away, not kept as
// dismissed, so it may come again.
export function dropProposal({ db }: Store, id: number): void {
  db.query("DELETE FROM less_rules WHERE id = ? AND state = 'proposed'").run(id);
}

// The user has seen every proposal there is now.
export function markRulesSeen({ db }: Store): number {
  return db.query("UPDATE less_rules SET seen_at = ? WHERE state = 'proposed' AND seen_at IS NULL").run(now()).changes;
}

// On-demand translations (ui/server/translate.ts), one per job and UI language. A stored translation is served only
// while `sourceHash` is the hash of the posting it was made from.
export function getTranslation({ db }: Store, id: string, lang: Lang, sourceHash: string): string | null {
  return db
    .query<{ text: string }, [string, Lang, string]>("SELECT text FROM job_translations WHERE job_id = ? AND lang = ? AND source_hash = ?")
    .get(id, lang, sourceHash)?.text ?? null;
}

// Replaces the job's translation into `lang`, a stale one included.
export function saveTranslation({ db }: Store, id: string, lang: Lang, sourceHash: string, text: string): void {
  db.query(
    `INSERT INTO job_translations (job_id, lang, source_hash, text, translated_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (job_id, lang) DO UPDATE SET source_hash = excluded.source_hash, text = excluded.text, translated_at = excluded.translated_at`,
  ).run(id, lang, sourceHash, text, now());
}
