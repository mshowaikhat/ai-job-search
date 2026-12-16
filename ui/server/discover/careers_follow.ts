// The careers finder at follow time (careers.ts): which page a company is followed at, how sure the app is of it, and
// the AI calls it made, each recorded as a run with its purpose, tokens and cost. Today's discovery still reads the
// chosen page for the way to read its jobs, its doors and its LinkedIn page; with no AI chosen, or a failed call, it
// also chooses the page, which is then unsure at best unless the script first confirmed one.
import type { CareersPage, Store } from "../db/index.ts";
import { finishScoreRun, startScoreRun } from "../db/index.ts";
import { batchRunnerFor, isInstalled, scoringProblem, type Runtime, type ScoringChoice } from "../scoring/runtimes.ts";
import { Stop, type BatchRunner } from "../scoring/score.ts";
import { CAREERS_SCHEMA, findCareersPage, judgePage, session, type Ask, type Finding, type Found, type Session } from "./careers.ts";
import type { Web } from "./careers_check.ts";
import type { AskWith, SourceWeb } from "./describe.ts";
import { EDITION } from "./country.ts";
import { interestPage, viaDoors, type DiscoverStart, type Discovery } from "./discover.ts";

// The finder's tools: the web it searches and fetches, and the AI program it asks. Fakes in tests, which must never
// reach a site or a model.
export type CareersDeps = { web: () => Web; runner: (choice: ScoringChoice) => BatchRunner; installed: (r: Runtime) => boolean };
export const liveCareers = (web: () => Web): CareersDeps => ({ web, runner: (c) => batchRunnerFor(c.runtime), installed: isInstalled });
// What a description is looked up with (describe.ts): its own web, read whole, and the same AI program.
export type DescribeDeps = { web: () => SourceWeb; runner: CareersDeps["runner"]; installed: CareersDeps["installed"] };
export const liveDescribe = (web: () => SourceWeb): DescribeDeps => ({ web, runner: (c) => batchRunnerFor(c.runtime), installed: isInstalled });

// The country the edition's users live in: a namesake elsewhere does not tie (careers_check.ts namesakeFilter).
export const COUNTRY = EDITION.name;

// The effort a finder step runs at: choosing a page needs no long thinking. OpenCode's variants are named per model, so
// there the user's own choice stands.
const effortOf = (choice: ScoringChoice): string | null => (choice.runtime === "opencode" ? choice.effort : "medium");

// One AI call, recorded as a run of its purpose before it starts and finished after it, failed or not: a careers finder
// step, or a description read (describe.ts).
export function recordedCall(store: Store, choice: ScoringChoice, deps: Pick<CareersDeps, "runner" | "installed">, purpose: "careers" | "describe"): AskWith {
  return async (system, input, schema) => {
    if (!deps.installed(choice.runtime)) throw new Stop("not_installed", `${choice.runtime} is not installed`);
    const effort = effortOf(choice);
    const runId = startScoreRun(store, { purpose, runtime: choice.runtime, model: choice.model, effort, lang: "en", jobs: 1 });
    const t0 = performance.now();
    try {
      const out = await deps.runner(choice)({ system, input, schema, model: choice.model, effort });
      finishScoreRun(store, runId, { outcome: "ok", durationMs: Math.round(performance.now() - t0), usage: out.usage });
      return out;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const problem = err instanceof Stop ? err.problem : scoringProblem(message);
      finishScoreRun(store, runId, { outcome: "error", error: `${problem}: ${message}`, durationMs: Math.round(performance.now() - t0), usage: null });
      throw err;
    }
  };
}

// One AI call of the finder.
export function recordedAsk(store: Store, choice: ScoringChoice, deps: CareersDeps): Ask {
  const call = recordedCall(store, choice, deps, "careers");
  return (system, input) => call(system, input, CAREERS_SCHEMA);
}

// The page a company followed by name is followed at, with the finder's verdict on it and today's discovery from it.
// `none`: no page; `refused` when a web search was turned away, which is not "nothing found".
export type Picked = { kind: "page"; url: string; found: Found; discovery: Discovery } | { kind: "none"; discovery: Discovery; refused: boolean };

export async function pickPage(
  name: string,
  { careers, discover, ask }: { careers: CareersDeps; discover: (start: DiscoverStart) => Promise<Discovery>; ask: Ask | null },
): Promise<Picked> {
  const finding: Finding = await findCareersPage(name, { web: careers.web(), country: COUNTRY, ask });
  if (finding.kind === "found") {
    const f = finding.found;
    if (!f.url) return { kind: "none", discovery: { method: { kind: "none" }, trail: [] }, refused: f.outcome === "search_refused" };
    return { kind: "page", url: f.url, found: f, discovery: await discover({ url: f.url }) };
  }
  const d = await discover({ name });
  const url = d.method.kind === "none" ? (viaDoors(d) ? interestPage(d) : null) : d.method.url;
  if (!url) return { kind: "none", discovery: d, refused: finding.session.ctx.ev.refused };
  return { kind: "page", url, found: await judgePage(finding.session, url, { cap: true, from: "discovery" }), discovery: d };
}

// The script's check on the link a company is followed at, with no AI: the user's own link (never held, never
// replaced), or the link a company followed before the finder already had.
export function judgeLink(name: string, url: string, careers: CareersDeps, { cap }: { cap: boolean }, from: Session = session(name, COUNTRY, careers.web())): Promise<Found> {
  return judgePage(from, url, { cap, from: "the company's link" });
}

// What is stored of a verdict on the page at `url`, the company's careers link. A page the app picked is held when nothing
// ties it to the company or the check doubts it for another reason (a sign-in page, a job board, a programme's site,
// another owner's job site). The user's word is never held: its jobs are theirs to see.
export function pageOf(url: string, found: Found, origin: CareersPage["origin"]): Omit<CareersPage, "judgedAt"> {
  const doubted = found.outcome === "held" || found.doubt !== null;
  const state = doubted ? (origin === "ai" ? "held" : "unsure") : found.outcome === "confirmed" ? "confirmed" : "unsure";
  return { url, state, origin, by: origin === "owner" ? "owner" : found.by, tie: found.tie, confirm: found.confirm, why: found.why, doubt: found.doubt };
}
