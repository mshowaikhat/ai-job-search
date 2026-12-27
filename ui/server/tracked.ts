// What the Tracker lists and does. A tracked thing is either a job saved from the Inbox with no application started
// (it lives in the jobs DB) or a row of upstream's tracker CSV; nothing is stored anywhere else. Every change is kept
// for a while as the exact difference it made, so Undo puts the file and the job back as they were.
import { randomUUID } from "node:crypto";
import { moveTracked, MoveRefused, noteTracked, removeDrafted, restoreRow, trackerLines, type RowChange, type RowRef, type TrackerNote } from "../scripts/tracker_write.ts";
import { getStatus, jobDetailOf, jobRefs, putStatus, savedJobs, setStatus, type InboxDetail, type InboxEntry, type JobRef, type PreStatus, type Store } from "./db/index.ts";
import { csvSafe, isOpen, jobsOfLines, linkKeys, readApplications, STAGES, type Application, type TrackerStatus } from "./tracker.ts";

// `job` is the stored job a tracked thing is about (its facts, score and posting), or null for an application the
// app never saw as a job. A saved job's key is "job:<id>"; a row keeps its "row-<n>".
export type Tracked = Application & { job: InboxEntry | null };
export type TrackedDetail = Application & { job: InboxDetail | null };
export type { RowRef, TrackerNote };

const SAVED_KEY = /^job:(.+)$/;
const isDay = (text: string | null | undefined): text is string => /^\d{4}-\d{2}-\d{2}$/.test(text ?? "");
const localDay = (iso: string) => {
  const at = new Date(iso);
  return new Date(at.getTime() - at.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
};

function savedItem({ job, savedAt }: { job: InboxEntry; savedAt: string }): Tracked {
  const day = localDay(savedAt);
  const deadline = job.closesOn;
  return {
    key: `job:${job.id}`, company: job.company ?? "", role: job.title, status: "saved", stage: "saved", date: day,
    deadline: isDay(deadline) ? deadline : null, lastActivity: day, source: job.url, followUps: 0, interviewOn: null, history: [], job,
  };
}

// The stored job each row is about. A tracked job no row is about takes a row of its company and title whose link names
// no stored job: its line was given another link in the terminal (/apply rewrites `source`).
function matchJobs(refs: readonly JobRef[], rows: readonly Application[]): Map<string, JobRef> {
  const about = jobsOfLines(rows, refs);
  const matched = new Set(about.values());
  const lost = refs.filter((r) => r.status === null && !matched.has(r));
  const left = rows.filter((row) => !about.has(row.key)).map((row) => ({ ...row, source: null }));
  return new Map([...about, ...jobsOfLines(left, lost)]);
}

function entryOf(store: Store, id: string): InboxEntry | null {
  const detail = jobDetailOf(store, id);
  if (!detail) return null;
  const { description: _, ...entry } = detail;
  return entry;
}

// Everything tracked, in stage order: saved jobs (the latest saved first), then each stage's rows, newest news first.
export function trackedList(store: Store): Tracked[] {
  const rows = readApplications(store.repo);
  const refs = rows.length ? jobRefs(store) : [];
  const about = matchJobs(refs, rows);
  const fromRows = rows.map((row): Tracked => {
    const ref = about.get(row.key);
    return { ...row, job: ref ? entryOf(store, ref.id) : null };
  });
  // A saved job with an open row is the same application: the row is what shows.
  const open = new Set(fromRows.filter((t) => t.stage !== "ended" && t.job).map((t) => t.job!.id));
  const fromSaved = savedJobs(store).filter((s) => !open.has(s.job.id)).map(savedItem);
  const newest = (a: Tracked, b: Tracked) => (b.lastActivity ?? "").localeCompare(a.lastActivity ?? "") || a.key.localeCompare(b.key, undefined, { numeric: true });
  return [...fromSaved, ...fromRows.sort((a, b) => STAGES.indexOf(a.stage) - STAGES.indexOf(b.stage) || newest(a, b))];
}

// One tracked thing with its job's posting text, or null when the key names nothing.
export function trackedDetail(store: Store, key: string): TrackedDetail | null {
  const item = trackedList(store).find((t) => t.key === key);
  return item ? { ...item, job: item.job && jobDetailOf(store, item.job.id) } : null;
}

export class TrackRefused extends Error {
  constructor(readonly why: "gone" | "changed" | "bad", message: string) {
    super(message);
  }
}

// What Undo puts back: the file's row, and the job's status in the DB (`null` is tracked upstream).
type Undo = { row: RowChange | null; job: { id: string; back: PreStatus | null } | null };
// The item as it is after a change (null when it left the Tracker), and the token that takes the change back.
export type TrackChange = { item: Tracked | null; undo: string | null };

const UNDOS_KEPT = 50;

// `open` gives the store; it is called when a request needs it, never before, as the API opens its store.
export function trackerActions(open: () => Store) {
  const store: Store = {
    get db() {
      return open().db;
    },
    get repo() {
      return open().repo;
    },
  };
  const undos = new Map<string, Undo>();
  const remember = (undo: Undo): string => {
    const token = randomUUID();
    undos.set(token, undo);
    if (undos.size > UNDOS_KEPT) undos.delete(undos.keys().next().value!);
    return token;
  };
  const refuse = <T>(work: () => T): T => {
    try {
      return work();
    } catch (err) {
      if (err instanceof MoveRefused) throw new TrackRefused(err.why, err.message);
      throw err;
    }
  };
  const itemAt = (key: string) => trackedList(store).find((t) => t.key === key) ?? null;
  // The item the request names, as it is now. One that changed since the page read it is refused.
  const named = (ref: RowRef): Tracked => {
    const item = itemAt(ref.key);
    const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
    if (!item || !same(item.company, ref.company) || !same(item.role, ref.role) || (ref.source !== undefined && ref.source !== item.source)) throw new TrackRefused("gone", `${ref.key} is no longer ${ref.company} ${ref.role}`);
    if (item.status !== ref.from) throw new TrackRefused("changed", `${ref.key} is ${item.status} now, not ${ref.from}`);
    return item;
  };
  const rowRef = (item: Tracked): RowRef => ({ key: item.key, company: item.company, role: item.role, from: item.status, source: item.source });

  return {
    // Moves an item to a stage. A saved job gets its row in the tracker CSV (as `drafted`, then on to `to`); a row
    // changes its status; a `drafted` row goes back to `saved` by leaving the file, its job saved again.
    move(ref: RowRef, to: "saved" | TrackerStatus): TrackChange {
      const item = named(ref);
      if (item.status === to) return { item, undo: null };
      const saved = SAVED_KEY.exec(item.key)?.[1];
      if (saved) {
        const had = trackerLines(store.repo).length;
        // The closing date goes with it, so the application keeps its "Apply by".
        refuse(() => setStatus(store, saved, "drafted", item.deadline ? { deadline: item.deadline } : undefined));
        let at = trackedList(store).find((t) => t.job?.id === saved && isOpen(t))!;
        const lines = trackerLines(store.repo);
        const index = Number(at.key.slice("row-".length)) - 1;
        const moved = at.status === to ? null : refuse(() => moveTracked(store.repo, { ...rowRef(at), to: to as TrackerStatus }));
        at = itemAt(at.key)!;
        const change: RowChange | null = index < had ? moved : { index, before: null, after: moved?.after ?? lines[index]! };
        return { item: at, undo: remember({ row: change, job: { id: saved, back: "saved" } }) };
      }
      if (to === "saved") {
        if (item.status !== "drafted" || !item.job) throw new TrackRefused("bad", `${item.key} cannot go back to saved`);
        const back = getStatus(store, item.job.id);
        const change = refuse(() => removeDrafted(store.repo, rowRef(item)));
        putStatus(store, item.job.id, "saved");
        return { item: itemAt(`job:${item.job.id}`), undo: remember({ row: change, job: { id: item.job.id, back } }) };
      }
      const change = refuse(() => moveTracked(store.repo, { ...rowRef(item), to }));
      return { item: itemAt(item.key), undo: change && remember({ row: change, job: null }) };
    },

    // "Remove from Tracker", for what was never sent: a saved job, or a `drafted` row. The job is set aside in the
    // Inbox as removed by the user, where "Bring back" finds it; nothing is deleted from the jobs DB.
    remove(ref: RowRef): TrackChange {
      const item = named(ref);
      const saved = SAVED_KEY.exec(item.key)?.[1];
      if (saved) {
        putStatus(store, saved, "skipped");
        return { item: null, undo: remember({ row: null, job: { id: saved, back: "saved" } }) };
      }
      const back = item.job ? getStatus(store, item.job.id) : null;
      const change = refuse(() => removeDrafted(store.repo, rowRef(item)));
      if (item.job) putStatus(store, item.job.id, "skipped");
      return { item: null, undo: remember({ row: change, job: item.job ? { id: item.job.id, back } : null }) };
    },

    // Adds to a row's notes: the user's words, a follow-up sent, or the day of an interview.
    note(ref: RowRef, note: TrackerNote): TrackChange {
      const item = named(ref);
      if (SAVED_KEY.test(item.key)) throw new TrackRefused("bad", "a saved job has no notes until an application starts");
      const change = refuse(() => noteTracked(store.repo, rowRef(item), note));
      return { item: itemAt(item.key), undo: remember({ row: change, job: null }) };
    },

    // Takes one change back, exactly. A row someone has changed since is refused and left as it is.
    undo(token: string): Tracked | null {
      const undo = undos.get(token);
      if (!undo) throw new TrackRefused("gone", "nothing to undo");
      const row = undo.row && refuse(() => restoreRow(store.repo, undo.row!));
      if (undo.job) putStatus(store, undo.job.id, undo.job.back);
      undos.delete(token);
      return (undo.job && itemAt(`job:${undo.job.id}`)) ?? (row ? itemAt(row) : (trackedList(store).find((t) => t.job?.id === undo.job?.id) ?? null));
    },
  };
}
