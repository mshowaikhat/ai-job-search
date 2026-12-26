// "Check again": what an earlier version hid or lost for this person, shown once after the update. The Inbox's card and
// `bun run app recheck` read the same view and write the same row (db/index.ts recheckNotice), so an answer on one side
// holds on the other. The groups are worked out from the stored jobs and runs at every read, never copied: a group
// shrinks as its jobs are scored or its companies read, by whatever way, and a run that stopped half way is what is left.
import { yearsLimit } from "./choices.ts";
import type { Company } from "./companies.ts";
import { listedSince, recheckJobs, recheckNotice, savedThenRemoved, scoringPace, type RecheckAnswer, type RecheckNotice, type Store } from "./db/index.ts";
import { sourceName } from "./discover/company.ts";
import type { Preferences } from "./prefs.ts";
import { AT_ONCE } from "./refresh.ts";
import { autoScoring, BATCH_SIZE, PARALLEL_BATCHES } from "./scoring/score.ts";

export const RECHECK_IDS = ["moved", "cities", "years"] as const;
export type RecheckId = (typeof RECHECK_IDS)[number];

type Work = {
  // How many there were when it was first asked for, and how many still wait.
  count: number;
  left: number;
  // "stopped" was asked for and did not finish: asking again goes on with what is left.
  state: "open" | "running" | "stopped" | "done";
  // About how long what is left takes; null when nothing stored says.
  minutes: number | null;
};
export type RecheckGroup =
  // Jobs that were set aside as needing a move and are listed again: `jobs` are their ids. Checking again scores them.
  | ({ id: "moved"; jobs: string[] } & Work & Ai)
  // Followed companies whose last reads saved jobs and then removed some. Checking again reads them now. `found` is how
  // many jobs of theirs the list gained since that began, and `scores` whether the new ones are scored by the AI after.
  | ({ id: "cities"; companies: string[]; found: number; scores: boolean } & Work)
  // Listed jobs scored before the years a posting asks for were read. Checking again scores them.
  | ({ id: "years" } & Work & Ai);
// Scoring uses the person's AI. `usd` is about what it costs, null when the AI reports no price; `chosen` whether there
// is one to score with.
type Ai = { usd: number | null; chosen: boolean };
export type Recheck = { answer: "later" | null; groups: RecheckGroup[] };
export type { RecheckAnswer };

export type RecheckNow = {
  followed: readonly Company[];
  // The AI chosen for scoring, whether it scores after each check, and whether there is a limit on years.
  chosen: boolean;
  auto: boolean;
  years: boolean;
  // Whether this job is being scored, or this source read, now.
  scoring: (id: string) => boolean;
  reading: (source: string) => boolean;
};

// The person's settings as they are, with nothing running.
export const atRest = (prefs: Preferences, followed: readonly Company[]): RecheckNow => ({
  followed, chosen: prefs.scoring !== null, auto: autoScoring(prefs.scoring).on, years: yearsLimit(prefs) !== null, scoring: () => false, reading: () => false,
});

const MINUTE = 60_000;
const minutesOf = (ms: number) => Math.max(1, Math.ceil(ms / MINUTE));
const stateOf = (asked: boolean, left: number, running: boolean): Work["state"] => (running ? "running" : left === 0 ? "done" : asked ? "stopped" : "open");

// The work of a group and what is left of it: job ids for the scored ones, company names for the read ones.
export type Planned = { group: RecheckGroup; left: string[] };

export function planRecheck(store: Store, now: RecheckNow): Planned[] {
  const { asked } = recheckNotice(store);
  const { moved, years } = recheckJobs(store);
  // A group with nothing in it, and one that emptied without being asked for, is not shown.
  return [scored(store, "moved", moved, asked, now), cities(store, asked, now), ...(now.years && now.chosen ? [scored(store, "years", years, asked, now)] : [])]
    .filter((p): p is Planned => p !== null);
}

function scored(store: Store, id: "moved" | "years", jobs: ReturnType<typeof recheckJobs>["moved"], asked: RecheckNotice["asked"], { chosen, scoring }: RecheckNow): Planned | null {
  const before = asked[id];
  const left = jobs.filter((j) => j.hasText).map((j) => j.id);
  const listed = id === "moved" ? jobs.length : left.length;
  if (!before && listed === 0) return null;
  const { callMs, jobUsd } = scoringPace(store);
  const work = {
    count: before?.total ?? listed,
    left: left.length,
    state: stateOf(before !== undefined, left.length, left.some(scoring)),
    minutes: callMs === null ? null : minutesOf((Math.ceil(left.length / BATCH_SIZE) * callMs) / PARALLEL_BATCHES),
    usd: jobUsd === null ? null : jobUsd * left.length,
    chosen,
  };
  return { group: id === "moved" ? { id, jobs: jobs.map((j) => j.id), ...work } : { id, ...work }, left };
}

function cities(store: Store, asked: RecheckNotice["asked"], { followed, chosen, auto, reading }: RecheckNow): Planned | null {
  const found = followed.flatMap(({ name }) => {
    const reads = savedThenRemoved(store, sourceName(name));
    return reads ? [{ name, ...reads }] : [];
  });
  const before = asked.cities;
  const waiting = found.filter((c) => !c.again);
  if (before ? found.length === 0 : waiting.length === 0) return null;
  const shown = before ? found : waiting;
  const left = waiting.map((c) => c.name);
  const times = waiting.map((c) => c.lastMs);
  return {
    group: {
      id: "cities", companies: shown.map((c) => c.name), count: shown.length, left: left.length,
      state: stateOf(before !== undefined, left.length, left.some((name) => reading(sourceName(name)))),
      minutes: left.length ? minutesOf(Math.max(...times, times.reduce((a, b) => a + b, 0) / AT_ONCE.browser)) : null,
      found: before ? listedSince(store, shown.map((c) => sourceName(c.name)), before.at) : 0,
      scores: chosen && auto,
    },
    left,
  };
}

// What the card and the command show: null when the person ended it or it has nothing for them.
export function recheckOf(store: Store, now: RecheckNow): Recheck | null {
  const { answer } = recheckNotice(store);
  if (answer === "never") return null;
  const groups = planRecheck(store, now).map((p) => p.group);
  return groups.length ? { answer, groups } : null;
}
