// A check or scoring that another program runs on the same jobs file: the scheduled check (scripts/refresh.ts), or an
// agent's `bun run app check` or `recheck`. It is read from the runs every program already records, each with the
// process that made it. A program that died is told by its process being gone, so it never shows as running for ever.
import { otherRuns, scoringQueue, textsReadSince, type OtherRun, type Store } from "./db/index.ts";

export type Elsewhere =
  // `portals` as Activity has them; `companies` counts the followed companies begun and read so far. How many there are
  // to come is not recorded, so nothing here says it.
  | { phase: "checking"; portals: string[]; companies: { read: number; begun: number } }
  | { phase: "titles" }
  | { phase: "reading" }
  | { phase: "scoring"; scored: number };

const MINUTE = 60_000;
// No check goes on this long: a run older than that is a dead program's, whose process number another one has now.
const LONGEST_MS = 3 * 60 * MINUTE;
// Between two recorded runs a check writes the jobs it found and reads their postings, one of which may take minutes.
const STEP_GAP_MS = 5 * MINUTE;
// Between two calls to the AI each posting goes through the integrity check.
const SCORING_GAP_MS = 15_000;

// Signal 0 only asks. A process of another user (the system took the number over) is refused, and is not the app's.
export function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export function workElsewhere(store: Store, { running = isRunning, now = Date.now() }: { running?: (pid: number) => boolean; now?: number } = {}): Elsewhere | null {
  const runs = otherRuns(store, process.pid, new Date(now - LONGEST_MS).toISOString());
  for (const [pid, mine] of Map.groupBy(runs, (r) => r.pid)) {
    if (!running(pid)) continue;
    const at = stepOf(store, mine, now);
    if (at) return at;
  }
  return null;
}

// Where one program is, from its runs, the newest first.
function stepOf(store: Store, runs: readonly OtherRun[], now: number): Elsewhere | null {
  const sources = runs.filter((r) => r.kind === "source");
  const checking = (): Elsewhere => {
    const companies = Map.groupBy(sources.filter((r) => r.name.startsWith("company:")), (r) => r.name);
    return {
      phase: "checking",
      portals: [...new Set(sources.filter((r) => !r.name.startsWith("company:")).map((r) => r.name))].sort(),
      companies: { begun: companies.size, read: [...companies.values()].filter((reads) => reads.every((r) => r.finishedAt !== null)).length },
    };
  };
  const scoring = (): Elsewhere => ({ phase: "scoring", scored: runs.reduce((n, r) => n + (r.kind === "score" ? r.scored : 0), 0) });
  const open = (kind: OtherRun["kind"]) => runs.some((r) => r.kind === kind && r.finishedAt === null);
  if (open("source")) return checking();
  if (open("titles")) return { phase: "titles" };
  if (open("score")) return scoring();
  // Nothing recorded is going, and the program still is: it is between two steps, or has only quiet work left.
  const last = runs.reduce((a, b) => (b.finishedAt! > a.finishedAt! ? b : a));
  const quietFor = (since: string) => now - Date.parse(since);
  if (last.kind === "score") return quietFor(last.finishedAt!) < SCORING_GAP_MS && scoringQueue(store).length > 0 ? scoring() : null;
  const text = textsReadSince(store, last.finishedAt!);
  if (quietFor(text ?? last.finishedAt!) > STEP_GAP_MS) return null;
  return text !== null || last.kind === "titles" ? { phase: "reading" } : checking();
}
