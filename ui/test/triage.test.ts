// The Inbox's triage rules: keys, swipes in both reading directions, and what scoring says from the status.
import { expect, test } from "bun:test";
import { scoringView } from "../src/components/Scoring.tsx";
import type { ScoringRun } from "../src/lib/api.ts";
import { keyAction, nextAfter, rubberBand, swipeOutcome } from "../src/lib/triage.ts";

const key = (code: string, over: Partial<Parameters<typeof keyAction>[0]> = {}) =>
  keyAction({ code, altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, target: null, ...over });

test("triage keys are physical keys, so an Arabic layout triages the same, and never fire with a modifier", () => {
  expect([key("KeyJ"), key("ArrowDown"), key("KeyK"), key("ArrowUp"), key("KeyS"), key("KeyX"), key("Enter")]).toEqual([
    "next", "next", "previous", "previous", "save", "skip", "open",
  ]);
  expect(key("KeyS", { ctrlKey: true })).toBeNull();
  expect(key("KeyS", { metaKey: true })).toBeNull();
  expect(key("KeyQ")).toBeNull();
});

test("save is a swipe toward the inline end: right in English, left in Arabic; skip is the other way", () => {
  expect(swipeOutcome(200, 0, 400, "ltr")).toBe("save");
  expect(swipeOutcome(-200, 0, 400, "ltr")).toBe("skip");
  expect(swipeOutcome(-200, 0, 400, "rtl")).toBe("save");
  expect(swipeOutcome(200, 0, 400, "rtl")).toBe("skip");
});

test("a swipe lands past 40% of the row, or with a flick in the direction it travelled", () => {
  expect(swipeOutcome(150, 0, 400, "ltr")).toBeNull();
  expect(swipeOutcome(170, 0, 400, "ltr")).toBe("save");
  expect(swipeOutcome(40, 0.9, 400, "ltr")).toBe("save");
  // A flick back against the travel is a change of mind, not a skip.
  expect(swipeOutcome(40, -0.9, 400, "ltr")).toBeNull();
  expect(swipeOutcome(10, 2, 400, "ltr")).toBeNull();
});

test("past the row's edge a drag moves a fifth as far", () => {
  expect(rubberBand(100, 400)).toBe(100);
  expect(rubberBand(500, 400)).toBe(420);
  expect(rubberBand(-500, 400)).toBe(-420);
});

test("after a job leaves, the next one is selected, or the one before when it was last", () => {
  const jobs = ["a", "b", "c"].map((id) => ({ id }) as never);
  expect(nextAfter(jobs, "b")).toBe("c");
  expect(nextAfter(jobs, "c")).toBe("b");
  expect(nextAfter([{ id: "a" } as never], "a")).toBeNull();
});

test("the Inbox's scoring line follows the status: running, no AI chosen, a failure, or jobs waiting", () => {
  const run = (finished: ScoringRun["finished"], read = 0): ScoringRun => ({ id: 1, startedAt: "", jobs: 8, read, finished });
  expect(scoringView({ chosen: true, waiting: 8, run: run(null, 3) })).toEqual({ kind: "running", jobs: 8, read: 3 });
  expect(scoringView({ chosen: false, waiting: 3, run: null })).toEqual({ kind: "not_chosen" });
  expect(scoringView({ chosen: false, waiting: 0, run: null })).toEqual({ kind: "none" });
  expect(scoringView({ chosen: true, waiting: 20, run: null })).toEqual({ kind: "waiting", jobs: 20 });
  expect(scoringView({ chosen: true, waiting: 4, run: run({ at: "", outcome: "error", problem: "timeout", error: "x" }) })).toEqual({ kind: "problem", problem: "timeout", jobs: 4 });
  expect(scoringView({ chosen: true, waiting: 0, run: run({ at: "", outcome: "ok", scored: 8 }) })).toEqual({ kind: "none" });
});
