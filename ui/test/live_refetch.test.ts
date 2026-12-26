// What each live event makes the page read again. A check that ends, or the whole action reaching done, must bring the
// new jobs into the Inbox on its own: the file watcher's event can be missed, and nothing else refetches.
import { describe, expect, test } from "bun:test";
import { COMPANIES_KEY, HEARD_NOTHING, INBOX_KEY, RECHECK_KEY, SCORE_KEY, STATUS_KEY, staleAfter, type Heard, type RefreshRun } from "../src/lib/api.ts";
import type { LiveEvent } from "../server/api.ts";

const AT = "2026-12-11T08:00:00.000Z";
const source = (name: string, state: "waiting" | "running" | "done") =>
  ({ source: name, searches: { done: 0, of: 1 }, state, ...(state === "done" ? { report: {} } : {}) }) as RefreshRun["sources"][number];
const refresh = (states: ("waiting" | "running" | "done")[], finished = false): LiveEvent => ({
  type: "refresh",
  run: { id: 1, startedAt: AT, leftOut: 0, held: [], sources: states.map((s, i) => source(`company:C${i}`, s)), finished: finished ? { at: AT, ok: true, error: null } : null },
});
const activity = (phase: "idle" | "checking" | "reading" | "scoring" | "done") => ({ type: "activity", activity: { phase } }) as LiveEvent;

// Plays events in order, as the stream delivers them, and says what each made stale.
function play(events: LiveEvent[], heard: Heard = HEARD_NOTHING) {
  return events.map((e) => {
    const next = staleAfter(e, heard);
    heard = next.heard;
    return next.stale;
  });
}

describe("what a live event makes stale", () => {
  test("a check that ends refetches the Inbox, the status, the scoring queue and the companies", () => {
    const [, end] = play([refresh(["done", "running"]), refresh(["done", "done"], true)]);
    expect(end).toContainEqual(INBOX_KEY);
    expect(end).toContainEqual(STATUS_KEY);
    expect(end).toContainEqual(SCORE_KEY);
    expect(end).toContainEqual(RECHECK_KEY);
    expect(end).toContainEqual(COMPANIES_KEY);
  });

  test("while a check runs, only a newly read source refetches, and only the companies", () => {
    expect(play([refresh(["running", "running"]), refresh(["done", "running"]), refresh(["done", "running"])])).toEqual([[], [COMPANIES_KEY], []]);
  });

  test("the action reaching done refetches the Inbox once, and again only after a new action", () => {
    const stale = play([activity("checking"), activity("reading"), activity("done"), activity("done"), activity("idle"), activity("checking"), activity("done")]);
    expect(stale.map((s) => s.length > 0)).toEqual([false, false, true, false, false, false, true]);
    expect(stale[2]).toEqual([INBOX_KEY, STATUS_KEY, SCORE_KEY, RECHECK_KEY]);
  });

  test("a file change, or a scoring run's end, refetches everything; progress alone refetches nothing", () => {
    const run = { id: 1, startedAt: AT, jobs: 2, read: 1, scored: 1, failed: 0, states: {}, remaining: 0, stopping: false, finished: null };
    expect(play([{ type: "changed", what: [] }])).toEqual(["all"]);
    expect(play([{ type: "scoring", run }])).toEqual([[]]);
    expect(play([{ type: "scoring", run: { ...run, finished: { at: AT, outcome: "ok", scored: 2 } } }])).toEqual(["all"]);
    expect(play([{ type: "texts", run: {} } as LiveEvent])).toEqual([[]]);
  });
});
