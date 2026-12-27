// The careers finder at follow time (careers.ts): which page a company is followed at, how sure the app is of it, and
// the AI calls it made, each recorded as a run with its purpose, tokens and cost. Today's discovery still reads the
// chosen page for the way to read its jobs, its doors and its LinkedIn page; with no AI chosen, or a failed call, it
// also chooses the page, which is then unsure at best unless the script first confirmed one.
import type { Company } from "../companies.ts";
import type { CareersPage, Store } from "../db/index.ts";
import { finishScoreRun, getCareersPage, setCareersPage, startScoreRun } from "../db/index.ts";
import { batchRunnerFor, isInstalled, scoringProblem, type Runtime, type ScoringChoice } from "../scoring/runtimes.ts";
import { Stop, type BatchRunner } from "../scoring/score.ts";
import { CAREERS_SCHEMA, findCareersPage, judgePage, session, type Ask, type Finding, type Found, type Session } from "./careers.ts";
import { linkedinOnlyOf, type Web } from "./careers_check.ts";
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
// A company whose own site sends job seekers to LinkedIn, or has no careers link and links its LinkedIn page, ends with no
// page when the finder found none of its own: none, or one held as possibly another organisation's. Its `discovery`
// then carries that LinkedIn page, which the follow offers (careers_check.ts linkedinOnlyOf).
export type Picked = { kind: "page"; url: string; found: Found; discovery: Discovery } | { kind: "none"; discovery: Discovery; refused: boolean };

export async function pickPage(
  name: string,
  { careers, discover, ask }: { careers: CareersDeps; discover: (start: DiscoverStart) => Promise<Discovery>; ask: Ask | null },
): Promise<Picked> {
  const s = session(name, COUNTRY, careers.web());
  const finding: Finding = await findCareersPage(name, { web: s.ctx.web, country: COUNTRY, ask }, s);
  const onLinkedIn = (f: Found | null, d: Discovery): Picked | null => {
    if (f && f.outcome !== "held" && f.outcome !== "none") return null;
    const linkedin = linkedinOnlyOf(s.ctx.ev, name, COUNTRY);
    return linkedin ? { kind: "none", discovery: { method: { kind: "none" }, trail: d.trail, linkedin }, refused: false } : null;
  };
  const none: Discovery = { method: { kind: "none" }, trail: [] };
  if (finding.kind === "found") {
    const f = finding.found;
    const alone = onLinkedIn(f, none);
    if (alone) return alone;
    if (!f.url) return { kind: "none", discovery: none, refused: f.outcome === "search_refused" };
    return { kind: "page", url: f.url, found: f, discovery: await discover({ url: f.url }) };
  }
  const d = await discover({ name });
  const url = d.method.kind === "none" ? (viaDoors(d) ? interestPage(d) : null) : d.method.url;
  if (!url) return onLinkedIn(null, d) ?? { kind: "none", discovery: d, refused: s.ctx.ev.refused };
  const found = await judgePage(s, url, { cap: true, from: "discovery" });
  return onLinkedIn(found, d) ?? { kind: "page", url, found, discovery: d };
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

// A followed company's careers link that has no verdict: stored before the finder existed, or changed in the follow list
// by hand. A check judges up to PASS_PER_CHECK of them in list order, with the script's check alone, the same check a
// follow by name runs on the finder's pick: it needs no AI, only the web search for the company's name and the pages it
// opens. The verdict is stored as the app's, but a doubted page is kept unsure, never held: an update never holds back
// jobs it already showed (health.ts PageMark). Its row says what the check doubts. The page is not judged again until
// its link changes. A check that fails, or whose web search was turned away (the tie to the
// company's site cannot be known then), stores nothing: the page is judged at a later check.
export const PASS_PER_CHECK = 3;

export type Pass = { judged: { name: string; state: CareersPage["state"] }[]; left: number; fetches: number; searches: number; ms: number };

export async function judgeStoredPages(store: Store, followed: readonly Company[], careers: CareersDeps, limit = PASS_PER_CHECK, go: () => boolean = () => true): Promise<Pass> {
  const pending = followed.filter((c): c is Company & { careersUrl: string } => c.careersUrl !== null && getCareersPage(store, c.name)?.url !== c.careersUrl);
  const pass: Pass = { judged: [], left: pending.length, fetches: 0, searches: 0, ms: 0 };
  for (const c of pending.slice(0, limit)) {
    if (!go()) break;
    const s = session(c.name, COUNTRY, careers.web());
    const found = await judgePage(s, c.careersUrl, { cap: false, from: "the company's link" }).catch((err: unknown) => {
      console.error(`careers page of ${c.name}: ${err instanceof Error ? err.message : String(err)}`);
      return null;
    });
    pass.fetches += s.budget.fetches;
    pass.searches += s.searches;
    pass.ms += Date.now() - s.started;
    if (!found || s.ctx.ev.refused) continue;
    const judged = pageOf(c.careersUrl, found, "ai");
    const page = judged.state === "held" ? { ...judged, state: "unsure" as const } : judged;
    setCareersPage(store, c.name, page);
    pass.judged.push({ name: c.name, state: page.state });
    pass.left--;
  }
  return pass;
}

export const describePass = (p: Pass): string =>
  `${p.judged.length} judged (${p.judged.map((j) => `${j.name}: ${j.state}`).join(", ") || "none"}), ${p.left} left, ${p.fetches} fetches, ${p.searches} searches, ${Math.round(p.ms / 1000)} s`;
