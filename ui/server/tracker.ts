// Upstream's job_search_tracker.csv as the Tracker board reads it. The CSV is the source of truth; nothing here is
// cached. Its one writer is scripts/tracker_write.ts.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

// The board's columns, in pipeline order from the inline-start edge.
export const STAGES = ["drafted", "applied", "interview", "offer", "ended"] as const;
export type Stage = (typeof STAGES)[number];
// /outcome's final statuses, the ways an application ends.
export const ENDINGS = ["rejected", "no_response", "withdrawn", "offer_declined", "hired"] as const;
export type Ending = (typeof ENDINGS)[number];
// Every status the board writes: each open stage by its own name, and the ended column by how it ended.
export type TrackerStatus = Exclude<Stage, "ended"> | Ending;
export const TRACKER_STATUSES: readonly TrackerStatus[] = ["drafted", "applied", "interview", "offer", ...ENDINGS];

// SPEC §9b: an application with no reply for this long gets a nudge.
export const NUDGE_DAYS = 30;

export type Application = {
  // "row-<n>", n counting data rows from 1 under the header. Rows are only ever appended (/outcome never reorders
  // them), so a key keeps naming its row; a move also sends company and role, so a stale key is refused.
  key: string;
  company: string;
  role: string;
  // The row's status in its canonical spelling (legacy spaces read as underscores); a status outside /outcome's
  // vocabulary is kept as written and shown in the ended column, as /html-report buckets it.
  status: string;
  stage: Stage;
  // YYYY-MM-DD, or null when the cell is empty or unreadable.
  date: string | null;
  deadline: string | null;
  // The last sign of life: the later of `date` and the newest dated note. /outcome's days-quiet clock.
  lastActivity: string | null;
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

const canonical = (status: string) => status.trim().toLowerCase().replace(/\s+/g, "_");

export function stageOf(status: string): Stage {
  const s = canonical(status);
  return (STAGES as readonly string[]).includes(s) && s !== "ended" ? (s as Stage) : "ended";
}

const DAY = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/;
function isoDay(text: string | undefined): string | null {
  const m = DAY.exec((text ?? "").trim());
  if (!m) return null;
  const iso = `${m[1]}-${m[2]!.padStart(2, "0")}-${m[3]!.padStart(2, "0")}`;
  return Number.isNaN(Date.parse(iso)) ? null : iso;
}

const latest = (days: (string | null)[]) => days.filter((d): d is string => d !== null).sort().at(-1) ?? null;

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
    const noted = [...cell(row, "notes").matchAll(/\b(\d{4}-\d{2}-\d{2})\b/g)].map((m) => isoDay(m[1]));
    out.push({
      key: `row-${i + 1}`,
      company: (row[company] ?? "").trim(),
      role: (row[role] ?? "").trim(),
      status: canonical(row[status] ?? ""),
      stage: stageOf(row[status] ?? ""),
      date,
      deadline: isoDay(cell(row, "deadline")),
      lastActivity: latest([date, ...noted]),
    });
  });
  return out;
}
