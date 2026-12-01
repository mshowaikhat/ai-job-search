import type { ScoringProblem, TranslateOutcome } from "./api.ts";

// What the job's posting section shows about translating it, from what the user asked and what the server answered.
// "same" offers nothing: the posting is already in the page's language. A failure keeps the server's reason, or
// "failed" when the server could not be reached at all.
export type TranslateView =
  | { kind: "same" }
  | { kind: "original" }
  | { kind: "running" }
  | { kind: "translated"; text: string }
  | { kind: "not_chosen" }
  | { kind: "failed"; problem: ScoringProblem };

export function translateView({ other, wanted, fetching, result, failed }: {
  // The posting is in the other language than the page's.
  other: boolean;
  // The user pressed Translate and has not gone back to the original.
  wanted: boolean;
  fetching: boolean;
  result: TranslateOutcome | undefined;
  // The request itself failed (the server was not reached).
  failed: boolean;
}): TranslateView {
  if (!other) return { kind: "same" };
  if (!wanted) return { kind: "original" };
  if (fetching) return { kind: "running" };
  if (failed) return { kind: "failed", problem: "failed" };
  switch (result?.outcome) {
    case "ok":
      return { kind: "translated", text: result.text };
    case "not_chosen":
      return { kind: "not_chosen" };
    case "error":
      return { kind: "failed", problem: result.problem };
    // No posting text to translate: nothing to offer.
    case "no_posting":
      return { kind: "same" };
    default:
      return { kind: "original" };
  }
}
