// The only writer of upstream's job_search_tracker.csv and seen_jobs.json for
// this edition, besides scores, which ui/server/scoring/shared.ts writes
// through tools/rank_state.py apply. It copies a job across when it reaches `drafted`, in the
// formats /apply Step 6b and tools/rank_state.py write, and moves a tracked
// row to another status for the Tracker board, the way /outcome Step 4 does.
//
//   bun ui/scripts/tracker_write.ts --job <id> --status drafted [--repo <dir>] [--db <path>]
//     [--sector ..] [--role-type ..] [--channel ..] [--contact-person ..]
//     [--fit-rating ..] [--cv-file ..] [--cover-letter-file ..] [--deadline YYYY-MM-DD]
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { canonicalStatus, columnIndex, NOTE_COMMA, parseTracker, trackerPath, type TrackerStatus } from "../server/tracker.ts";

// /apply Step 6b's standard header, shared with /outcome Step 1.1.
export const TRACKER_HEADER = [
  "date", "company", "sector", "role", "role_type", "channel", "status", "contact_person",
  "fit_rating", "notes", "cv_file", "cover_letter_file", "source", "deadline",
] as const;

// /outcome's Tracker status vocabulary, legacy space spellings included.
const FINAL_STATUSES = new Set(["hired", "rejected", "no_response", "offer_declined", "withdrawn", "no response", "offer declined"]);

export const OPTIONAL_FIELDS = [
  "sector", "role_type", "channel", "contact_person", "fit_rating", "cv_file", "cover_letter_file", "deadline",
] as const;
export type TrackerFields = Partial<Record<(typeof OPTIONAL_FIELDS)[number], string>>;

export interface TrackedJob {
  // tools/job_key.py's make_key: the seen_jobs.json key.
  upstreamKey: string;
  company: string | null;
  title: string;
  url: string;
  source: string;
  firstSeen: string;
  postedAt: string | null;
}

export interface DraftedWrite {
  repo: string;
  job: TrackedJob;
  fields?: TrackerFields;
  today?: string;
}

export function writeDrafted({ repo, job, fields = {}, today = localDate() }: DraftedWrite): void {
  const trackerPath = join(repo, "job_search_tracker.csv");
  const seenPath = join(repo, "job_scraper", "seen_jobs.json");
  const tracker = readIfExists(trackerPath);
  const nextTracker = withDraftedRow(tracker, job, fields, today);
  if (nextTracker !== tracker) writeAtomic(trackerPath, nextTracker);
  const seen = readIfExists(seenPath);
  const nextSeen = withSeenEntry(seen, job, fields);
  if (nextSeen !== seen) writeAtomic(seenPath, nextSeen);
}

// No tracker writer quotes a field and no reader unquotes one, so a comma, a
// double quote or a line break would shift or split the row (gmail-sync.md Step 7a).
export const csvSafe = (text: string) => text.replace(/\r\n|\r|\n/g, " ").replace(/[,"]/g, "").trim();

function withDraftedRow(text: string | null, job: TrackedJob, fields: TrackerFields, today: string): string {
  const bom = text?.startsWith("﻿") ? "﻿" : "";
  const body = text?.slice(bom.length) ?? "";
  const eol = body.includes("\r\n") ? "\r\n" : "\n";
  const lines = body === "" ? [TRACKER_HEADER.join(",")] : body.split(eol);
  if (lines.at(-1) === "" && lines.length > 1) lines.pop();
  let header = lines[0]!;
  if (!header.endsWith(",deadline")) header += ",deadline";
  const columns = header.split(",");
  const at = (name: string) => {
    const index = columns.indexOf(name);
    if (index < 0) throw new Error(`job_search_tracker.csv header has no ${name} column`);
    return index;
  };
  const [company, role, status] = [at("company"), at("role"), at("status")];

  const values: Record<string, string> = {
    ...fields,
    date: today,
    company: job.company ?? "",
    role: job.title,
    status: "drafted",
    notes: "",
    source: job.url,
  };
  const row = columns.map((name) => csvSafe(values[name] ?? ""));
  const open = lines.slice(1).some((line) => {
    const cells = line.split(",");
    return (
      cells[company]?.trim().toLowerCase() === row[company]!.toLowerCase() &&
      cells[role]?.trim().toLowerCase() === row[role]!.toLowerCase() &&
      !FINAL_STATUSES.has(cells[status]?.trim().toLowerCase() ?? "")
    );
  });
  if (open && header === lines[0] && text !== null) return text;
  const out = [header, ...lines.slice(1)];
  if (!open) out.push(row.join(","));
  return bom + out.join(eol) + eol;
}

// A row as the Tracker showed it. `company`, `role` and `from` (its status) are sent with every change, so a row
// changed elsewhere since is refused rather than overwritten.
export type RowRef = { key: string; company: string; role: string; from: string };
export type TrackerMove = RowRef & { to: TrackerStatus };

export class MoveRefused extends Error {
  constructor(readonly why: "gone" | "changed", message: string) {
    super(message);
  }
}

// One change to the file, kept so Undo can take exactly it back: the data row it touched (counted from 0), and the
// row's line before and after. `before` is null for a row the change added, `after` for one it took away.
export type RowChange = { index: number; before: string | null; after: string | null };

type Columns = Record<"company" | "role" | "status" | "notes" | "date", number>;

// Rewrites the one row `ref` names and leaves every other line byte for byte. `edit` changes the row's cells, or
// returns "remove" to take the row out, or null to leave the file alone.
function editRow(repo: string, ref: RowRef, edit: (row: string[], at: Columns, status: string) => "remove" | null | void): RowChange | null {
  const path = trackerPath(repo);
  const text = readIfExists(path);
  if (text === null) throw new MoveRefused("gone", "job_search_tracker.csv does not exist");
  const table = parseTracker(text);
  const at = Object.fromEntries((["company", "role", "status", "notes", "date"] as const).map((c) => [c, columnIndex(table, c)])) as Columns;
  const index = Number(/^row-(\d+)$/.exec(ref.key)?.[1] ?? 0) - 1;
  const row = table.rows[index];
  const same = (a: string | undefined, b: string) => (a ?? "").trim().toLowerCase() === b.trim().toLowerCase();
  if (!row || !same(row[at.company], ref.company) || !same(row[at.role], ref.role)) {
    throw new MoveRefused("gone", `${ref.key} is no longer ${ref.company} ${ref.role}`);
  }
  const lines = text.slice(table.bom.length).split(table.eol);
  const before = lines[index + 1]!;
  while (row.length < table.header.length) row.push("");
  const done = edit(row, at, canonicalStatus(row[at.status] ?? ""));
  if (done === null) return null;
  const after = done === "remove" ? null : row.join(",");
  if (after === null) lines.splice(index + 1, 1);
  else lines[index + 1] = after;
  writeAtomic(path, table.bom + lines.join(table.eol));
  return { index, before, after };
}

const refuseUnless = (ref: RowRef, status: string) => {
  if (status !== ref.from) throw new MoveRefused("changed", `${ref.key} is ${status} now, not ${ref.from}`);
};

const withNote = (notes: string, note: string) => (notes.trim() ? `${notes.trim()}; ${note}` : note);

// Sets one row's status the way /outcome Step 4 does: only `status` and `notes` change (plus `date` when the row
// leaves `drafted`, which then becomes the day it was sent), a dated note is appended, and every other cell and row
// is written back byte for byte. Moving a row to the status it already has writes nothing.
export function moveTracked(repo: string, move: TrackerMove, today = localDate()): RowChange | null {
  return editRow(repo, move, (row, at, status) => {
    if (status === move.to) return null;
    refuseUnless(move, status);
    row[at.status] = move.to;
    row[at.notes] = withNote(row[at.notes]!, csvSafe(`${today} moved to ${move.to}`));
    if (status === "drafted") row[at.date] = today;
  });
}

// What the Tracker adds to a row's notes: a note in the user's words, a follow-up sent (in /outcome Step 2b's own
// spelling, so /outcome counts it), or the day an interview is on.
export type TrackerNote = { kind: "note"; text: string } | { kind: "followed_up" } | { kind: "interview"; on: string };

// A note in the user's words, made safe for the cell. No tracker field is quoted (/outcome Step 4), so the note holds
// no comma: each is written as NOTE_COMMA and read back as a comma, and the person sees what they typed. This app's
// entry separator becomes a full stop and a double quote a single one.
const noteSafe = (text: string) => csvSafe(text.replace(/,/g, NOTE_COMMA).replace(/;/g, ".").replace(/"/g, "'"));

export function noteTracked(repo: string, ref: RowRef, note: TrackerNote, today = localDate()): RowChange {
  const entry = note.kind === "followed_up" ? `followed up ${today}` : note.kind === "interview" ? `${today} interview on ${note.on}` : `${today} ${noteSafe(note.text)}`;
  return editRow(repo, ref, (row, at, status) => {
    refuseUnless(ref, status);
    row[at.notes] = withNote(row[at.notes]!, entry);
  })!;
}

// Takes a row out of the file: one whose application was never sent (`drafted`). Anything sent is a record, and ends
// with a final status instead.
export function removeDrafted(repo: string, ref: RowRef): RowChange {
  return editRow(repo, ref, (_row, _at, status) => {
    refuseUnless(ref, status);
    if (status !== "drafted") throw new MoveRefused("changed", `${ref.key} was sent; it ends with a status, it is not removed`);
    return "remove";
  })!;
}

// Undo: puts the file back as it was before `change`, when the row still reads as the change left it.
export function restoreRow(repo: string, change: RowChange): void {
  const path = trackerPath(repo);
  const text = readIfExists(path);
  if (text === null) throw new MoveRefused("gone", "job_search_tracker.csv does not exist");
  const table = parseTracker(text);
  const lines = text.slice(table.bom.length).split(table.eol);
  const ended = lines.at(-1) === "";
  if (ended) lines.pop();
  const at = change.index + 1;
  if (change.after === null) lines.splice(Math.min(at, lines.length), 0, change.before!);
  else if (lines[at] !== change.after) throw new MoveRefused("changed", `row-${change.index + 1} has changed since`);
  else if (change.before === null) lines.splice(at, 1);
  else lines[at] = change.before;
  writeAtomic(path, table.bom + lines.join(table.eol) + (ended ? table.eol : ""));
}

// The open row for a company and role, as writeDrafted finds or writes it: its key and its line.
export function openRow(repo: string, company: string, role: string): { key: string; index: number; line: string } | null {
  const text = readIfExists(trackerPath(repo));
  if (text === null) return null;
  const table = parseTracker(text);
  const [c, r, s] = [columnIndex(table, "company"), columnIndex(table, "role"), columnIndex(table, "status")];
  const same = (a: string | undefined, b: string) => (a ?? "").trim().toLowerCase() === csvSafe(b).toLowerCase();
  const index = table.rows.findIndex((row) => same(row[c], company) && same(row[r], role) && !FINAL_STATUSES.has((row[s] ?? "").trim().toLowerCase()));
  return index < 0 ? null : { key: `row-${index + 1}`, index, line: table.rows[index]!.join(",") };
}

// tools/rank_state.save_state: json.dump(indent=2, ensure_ascii=False) plus a
// newline, written in text mode, so the platform's line ending.
const pythonDump = (doc: unknown) => JSON.stringify(doc, null, 2) + "\n";
const PLATFORM_EOL = process.platform === "win32" ? "\r\n" : "\n";

function withSeenEntry(text: string | null, job: TrackedJob, fields: TrackerFields): string {
  const eol = text === null ? PLATFORM_EOL : text.includes("\r\n") ? "\r\n" : "\n";
  const doc = text === null ? { seen: {} } : JSON.parse(text);
  if (text !== null && pythonDump(doc) !== text.replace(/\r\n/g, "\n")) {
    throw new Error("seen_jobs.json is not in the format tools/rank_state.py writes; refusing to rewrite it");
  }
  const seen: Record<string, Record<string, unknown>> = doc && typeof doc === "object" && "seen" in doc ? doc.seen : doc;
  const url = job.url.replace(/\/+$/, "");
  const known = job.upstreamKey in seen || Object.values(seen).some((e) => typeof e.url === "string" && e.url.replace(/\/+$/, "") === url);
  if (known && text !== null) return text;
  // The job-scraper SKILL.md Step 4 entry shape. The DB holds no fit band.
  seen[job.upstreamKey] = {
    title: job.title,
    company: job.company,
    url: job.url,
    first_seen: job.firstSeen.slice(0, 10),
    posted_date: job.postedAt?.slice(0, 10) ?? null,
    deadline: fields.deadline || null,
    employment_type: null,
    fit: null,
    status: "new",
    portal: job.source,
    source: "cli",
  };
  return pythonDump(doc).replace(/\n/g, eol);
}

function readIfExists(path: string): string | null {
  return existsSync(path) ? readFileSync(path, "utf8") : null;
}

function writeAtomic(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = join(dirname(path), `.${basename(path)}.${process.pid}.tmp`);
  try {
    writeFileSync(tmp, text);
    renameSync(tmp, path);
  } catch (error) {
    rmSync(tmp, { force: true });
    throw error;
  }
}

function localDate(): string {
  const now = new Date();
  return new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      job: { type: "string" },
      status: { type: "string" },
      repo: { type: "string" },
      db: { type: "string" },
      ...Object.fromEntries(OPTIONAL_FIELDS.map((f) => [f.replace(/_/g, "-"), { type: "string" as const }])),
    },
  });
  if (!values.job || values.status !== "drafted") {
    console.error("usage: tracker_write.ts --job <id> --status drafted [--repo <dir>] [--db <path>]; later statuses are /outcome's");
    process.exit(2);
  }
  const repo = resolve(values.repo ?? join(import.meta.dir, "..", ".."));
  const fields: TrackerFields = {};
  for (const name of OPTIONAL_FIELDS) {
    const value = (values as Record<string, string | undefined>)[name.replace(/_/g, "-")];
    if (value !== undefined) fields[name] = value;
  }
  const { open, setStatus } = await import("../server/db/index.ts");
  try {
    setStatus(open(values.db ?? join(repo, "profile", "jobs.db"), repo), values.job, "drafted", fields);
  } catch (error) {
    console.error(`tracker_write: ${(error as Error).message}`);
    process.exit(1);
  }
}
