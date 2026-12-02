// The Inbox's triage rules: keys, what comes next, and what scoring says from the status.
import { expect, test } from "bun:test";
import { scoringView } from "../src/components/Scoring.tsx";
import type { ScoringRun } from "../src/lib/api.ts";
import { keyAction, nextAfter } from "../src/lib/triage.ts";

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

test("after a job leaves, the next one is selected, or the one before when it was last", () => {
  const jobs = ["a", "b", "c"].map((id) => ({ id }) as never);
  expect(nextAfter(jobs, "b")).toBe("c");
  expect(nextAfter(jobs, "c")).toBe("b");
  expect(nextAfter([{ id: "a" } as never], "a")).toBeNull();
});

test("the Inbox's scoring line follows the status: running, no AI chosen, a failure, or jobs waiting", () => {
  const run = (finished: ScoringRun["finished"], read = 0): ScoringRun => ({ id: 1, startedAt: "", jobs: 8, read, scored: read, failed: 0, states: {}, remaining: 0, finished });
  expect(scoringView({ chosen: true, waiting: 8, waitingText: 0, failed: 0, run: run(null, 3) })).toEqual({ kind: "running", jobs: 8, read: 3 });
  expect(scoringView({ chosen: false, waiting: 3, waitingText: 0, failed: 0, run: null })).toEqual({ kind: "not_chosen" });
  expect(scoringView({ chosen: false, waiting: 0, waitingText: 0, failed: 0, run: null })).toEqual({ kind: "none" });
  expect(scoringView({ chosen: true, waiting: 20, waitingText: 0, failed: 0, run: null })).toEqual({ kind: "waiting", jobs: 20 });
  expect(scoringView({ chosen: true, waiting: 4, waitingText: 0, failed: 0, run: run({ at: "", outcome: "error", problem: "timeout", error: "x" }) })).toEqual({ kind: "problem", problem: "timeout", jobs: 4 });
  expect(scoringView({ chosen: true, waiting: 0, waitingText: 0, failed: 0, run: run({ at: "", outcome: "ok", scored: 8 }) })).toEqual({ kind: "none" });
});
