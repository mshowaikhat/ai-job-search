// A check as one progression for the status line: checking the sources, putting the titles no rule decided to the AI,
// reading the postings the lists left out, scoring (when scoring.auto is on, or the user asked), then done. The server holds the stage; the counts come from the
// refresh, text and scoring runs it already publishes. Types and pure functions only, so the page can import them.
import type { RefreshRun, ScoringRun, TextRun } from "./api.ts";
import type { ScoringProblem } from "./scoring/score.ts";

export const STAGES = ["idle", "checking", "titles", "reading", "scoring", "done"] as const;
export type Stage = (typeof STAGES)[number];

export type Count = { done: number; of: number };

// How the last progression ended. `found` is the new jobs the check stored (0 when it was scoring alone), `read` the
// posting texts fetched, `scored` the jobs scored, `stopped` whether the user stopped its scoring.
export type Ending = {
  at: string; ok: boolean; error: string | null; found: number; read: number; scored: number; problem: ScoringProblem | null; stopped: boolean;
};

export type Activity =
  | { phase: "idle" }
  // `portals` names each job board searched ("linkedin-search"), `companies` counts the followed companies' own boards
  // read. `searches` counts every search across both, and moves while LinkedIn's long sweep runs; `done`/`of` repeat
  // it. `found` is the new jobs stored so far.
  | { phase: "checking"; done: number; of: number; portals: string[]; companies: Count; searches: Count; found: number }
  // Job titles the AI is deciding on, before their postings are read.
  | { phase: "titles"; done: number; of: number }
  // `fetched` of the `done` postings tried had text.
  | { phase: "reading"; done: number; of: number; fetched: number }
  // `stopping` once the user asked it to stop: it ends after the batch in flight.
  | { phase: "scoring"; done: number; of: number; scored: number; stopping: boolean }
  // `remaining` jobs stay queued for a score, `waitingText` still wait for their posting text. `landed` is where the
  // `found` jobs are now: in the person's list, waiting for a score, among the lower matches, set aside, or not listed at all (merged into a
  // job already listed, or left out by a hard filter).
  | ({ phase: "done"; remaining: number; waitingText: number; landed: Landed } & Ending);

export type Landed = { main: number; unscored: number; lower: number; setAside: number; notListed: number };

const isCompany = (source: string) => source.startsWith("company:");

export function checking(refresh: RefreshRun): Extract<Activity, { phase: "checking" }> {
  const sum = (sources: RefreshRun["sources"]) =>
    sources.reduce((n, s) => ({ done: n.done + s.searches.done, of: n.of + s.searches.of }), { done: 0, of: 0 });
  const companies = refresh.sources.filter((s) => isCompany(s.source));
  const searches = sum(refresh.sources);
  return {
    phase: "checking",
    ...searches,
    portals: refresh.sources.filter((s) => !isCompany(s.source)).map((s) => s.source),
    companies: { done: companies.filter((s) => s.state === "done").length, of: companies.length },
    searches,
    found: foundBy(refresh),
  };
}

// New jobs the check's finished sources stored.
export const foundBy = (refresh: RefreshRun): number =>
  refresh.sources.reduce((n, s) => n + (s.state === "done" && s.report.outcome === "ok" ? s.report.new : 0), 0);

export function activityOf(
  stage: Stage,
  { refresh, titles, texts, scoring, ending, queue }: {
    refresh: RefreshRun | null; titles: Count; texts: TextRun | null; scoring: ScoringRun | null; ending: Ending | null;
    queue: () => { remaining: number; waitingText: number; landed: Landed };
  },
): Activity {
  switch (stage) {
    case "idle":
      return { phase: "idle" };
    case "checking":
      return refresh ? checking(refresh) : { phase: "idle" };
    case "titles":
      return { phase: "titles", ...titles };
    case "reading":
      return { phase: "reading", done: texts?.done ?? 0, of: texts?.jobs ?? 0, fetched: texts?.fetched ?? 0 };
    case "scoring":
      return { phase: "scoring", done: scoring?.read ?? 0, of: scoring?.jobs ?? 0, scored: scoring?.scored ?? 0, stopping: scoring?.stopping ?? false };
    case "done":
      return ending ? { phase: "done", ...ending, ...queue() } : { phase: "idle" };
  }
}
