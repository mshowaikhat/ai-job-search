// Upstream's job_search_tracker.csv as the Tracker reads it. The CSV is the source of truth; nothing here is
// cached. Its one writer is scripts/tracker_write.ts.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

// The Tracker's stages, in the order a job goes through them. `saved` is a job kept from the Inbox with no application
// started (it lives in the jobs DB); the rest are the tracker CSV's statuses, `ended` standing for every way one ends.
export const STAGES = ["saved", "drafted", "applied", "interview", "offer", "ended"] as const;
export type Stage = (typeof STAGES)[number];
// /outcome's final statuses, the ways an application ends.
export const ENDINGS = ["rejected", "no_response", "withdrawn", "offer_declined", "hired"] as const;
export type Ending = (typeof ENDINGS)[number];
// Every status the Tracker writes to the CSV: each open stage by its own name, and an ended one by how it ended.
export type TrackerStatus = Exclude<Stage, "saved" | "ended"> | Ending;
const OPEN_STATUSES = ["drafted", "applied", "interview", "offer"] as const;
export const TRACKER_STATUSES: readonly TrackerStatus[] = [...OPEN_STATUSES, ...ENDINGS];

// One entry of a row's `notes`, as the Tracker shows its history. `date` is the day the entry was written, when it
// says one.
export type HistoryEntry = { date: string | null } & (
  | { kind: "moved"; to: string }
  // /outcome Step 2b's marker, `followed up YYYY-MM-DD`.
  | { kind: "followed_up" }
  | { kind: "interview"; on: string }
  | { kind: "note"; text: string }
);

export type Application = {
  // "row-<n>", n counting data rows from 1 under the header. Rows are only ever appended (/outcome never reorders
  // them), so a key keeps naming its row; a change also sends company and role, so a stale key is refused.
  key: string;
  company: string;
  role: string;
  // The row's status in its canonical spelling (legacy spaces read as underscores); a status outside /outcome's
  // vocabulary is kept as written and shown as ended, as /html-report buckets it.
  status: string;
  stage: Stage;
  // YYYY-MM-DD, or null when the cell is empty or unreadable.
  date: string | null;
  deadline: string | null;
  // The last sign of life: the later of `date` and the newest dated note. /outcome's days-quiet clock.
  lastActivity: string | null;
  // The posting's link, when the row has one.
  source: string | null;
  // How many follow-ups /outcome would count, the interview day last written, and every note, oldest first.
  followUps: number;
  interviewOn: string | null;
  history: HistoryEntry[];
};

export type TrackerTable = { bom: string; eol: string; header: string[]; rows: string[][] };

export const trackerPath = (repo: string) => join(repo, "job_search_tracker.csv");

// No tracker writer quotes a field and no reader unquotes one (gmail-sync.md Step 7a), so a row splits on commas.
export function parseTracker(text: string): TrackerTable {
  const bom = text.startsWith("﻿") ? "﻿" : "";
  const body = text.slice(bom.length);
  const eol = body.includes("\r\n") ? "\r\n" : "\n";
  const lines = body.split(eol);
  if (lines.at(-1) === "") lines.pop();
  const header = (lines[0] ?? "").split(",").map((h) => h.trim().toLowerCase());
  return { bom, eol, header, rows: lines.slice(1).map((line) => line.split(",")) };
}

export class BadTracker extends Error {}

export function columnIndex(table: TrackerTable, name: string): number {
  const i = table.header.indexOf(name);
  if (i < 0) throw new BadTracker(`job_search_tracker.csv has no ${name} column; re-save it as comma-separated CSV UTF-8`);
  return i;
}

export const canonicalStatus = (status: string) => status.trim().toLowerCase().replace(/\s+/g, "_");

export function stageOf(status: string): Stage {
  const s = canonicalStatus(status);
  return (OPEN_STATUSES as readonly string[]).includes(s) ? (s as Stage) : "ended";
}

// The comma of a note the user typed, as the file holds it: the low quotation mark, which looks like one and splits
// no row. Read back as a comma.
export const NOTE_COMMA = "\u201A";

const DAY = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/;
function isoDay(text: string | undefined): string | null {
  const m = DAY.exec((text ?? "").trim());
  if (!m) return null;
  const iso = `${m[1]}-${m[2]!.padStart(2, "0")}-${m[3]!.padStart(2, "0")}`;
  return Number.isNaN(Date.parse(iso)) ? null : iso;
}

const latest = (days: (string | null)[]) => days.filter((d): d is string => d !== null).sort().at(-1) ?? null;

const ISO = "(\\d{4}-\\d{2}-\\d{2})";
const MOVED = new RegExp(`^${ISO} moved to (\\w+)$`);
const FOLLOWED_UP = new RegExp(`^followed up ${ISO}$`);
const INTERVIEW = new RegExp(`^${ISO} interview on ${ISO}$`);
const DATED = new RegExp(`^${ISO} (.+)$`);

// The notes cell as entries. Every writer appends, so they read oldest first; this app's own are split by ";".
export function historyOf(notes: string): HistoryEntry[] {
  return notes
    .split(";")
    .map((n) => n.trim())
    .filter(Boolean)
    .map((n): HistoryEntry => {
      let m: RegExpExecArray | null;
      if ((m = MOVED.exec(n))) return { date: m[1]!, kind: "moved", to: m[2]! };
      if ((m = FOLLOWED_UP.exec(n))) return { date: m[1]!, kind: "followed_up" };
      if ((m = INTERVIEW.exec(n))) return { date: m[1]!, kind: "interview", on: m[2]! };
      const typed = (text: string) => text.replaceAll(NOTE_COMMA, ",");
      if ((m = DATED.exec(n))) return { date: m[1]!, kind: "note", text: typed(m[2]!) };
      return { date: null, kind: "note", text: typed(n) };
    });
}

export function readApplications(repo: string): Application[] {
  const path = trackerPath(repo);
  if (!existsSync(path)) return [];
  const table = parseTracker(readFileSync(path, "utf8"));
  if (table.rows.length === 0) return [];
  const [company, role, status] = [columnIndex(table, "company"), columnIndex(table, "role"), columnIndex(table, "status")];
  const cell = (row: string[], name: string) => {
    const i = table.header.indexOf(name);
    return i < 0 ? "" : (row[i] ?? "").trim();
  };
  const out: Application[] = [];
  table.rows.forEach((row, i) => {
    // A row of bare commas is not an application.
    if (row.every((c) => !c.trim())) return;
    const date = isoDay(cell(row, "date"));
    const notes = cell(row, "notes");
    const history = historyOf(notes);
    // The day an interview is on is a plan, not a sign of life.
    const noted = [...notes.replace(/interview on \d{4}-\d{2}-\d{2}/g, "").matchAll(/\b(\d{4}-\d{2}-\d{2})\b/g)].map((m) => isoDay(m[1]));
    const source = cell(row, "source");
    out.push({
      key: `row-${i + 1}`,
      company: (row[company] ?? "").trim(),
      role: (row[role] ?? "").trim(),
      status: canonicalStatus(row[status] ?? ""),
      stage: stageOf(row[status] ?? ""),
      date,
      deadline: isoDay(cell(row, "deadline")),
      lastActivity: latest([date, ...noted]),
      source: /^https?:\/\//i.test(source) ? source : null,
      followUps: history.filter((h) => h.kind === "followed_up").length,
      interviewOn: history.findLast((h) => h.kind === "interview")?.on ?? null,
      history,
    });
  });
  return out;
}
