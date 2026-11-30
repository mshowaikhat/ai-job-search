// The only writer of upstream's job_search_tracker.csv and seen_jobs.json for
// this edition. It copies a job across when it reaches `drafted`, in the
// formats /apply Step 6b and tools/rank_state.py write.
//
//   bun ui/scripts/tracker_write.ts --job <id> --status drafted [--repo <dir>] [--db <path>]
//     [--sector ..] [--role-type ..] [--channel ..] [--contact-person ..]
//     [--fit-rating ..] [--cv-file ..] [--cover-letter-file ..] [--deadline YYYY-MM-DD]
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";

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
