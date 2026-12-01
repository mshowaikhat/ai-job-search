// Checking and scoring as one progression for the status line: a check reading its sources, then scoring k of n, then
// done, with how many were scored, how many stay queued, and why scoring stopped early, if it did. Types only and one
// pure function, so the page can derive it from the refresh and scoring events it already gets.
import type { RefreshRun, ScoringRun } from "./api.ts";
import type { ScoringProblem } from "./scoring/score.ts";

export type Activity =
  | { phase: "idle" }
  | { phase: "checking"; done: number; of: number }
  | { phase: "scoring"; done: number; of: number }
  | { phase: "done"; scored: number; remaining: number; problem: ScoringProblem | null };

export function activityOf(refresh: RefreshRun | null, scoring: ScoringRun | null): Activity {
  if (refresh && !refresh.finished) return { phase: "checking", done: refresh.sources.filter((s) => s.state === "done").length, of: refresh.sources.length };
  if (scoring && !scoring.finished) return { phase: "scoring", done: scoring.read, of: scoring.jobs };
  if (scoring?.finished) {
    return { phase: "done", scored: scoring.scored, remaining: scoring.remaining, problem: scoring.finished.outcome === "error" ? scoring.finished.problem : null };
  }
  return { phase: "idle" };
}
