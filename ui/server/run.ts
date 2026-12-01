// The work behind `bun run refresh` and `bun scripts/suggest.ts`, shared with
// the UI server so a button and a script do the same thing.
import { existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { companyMatcher, isFollowed, loadCompanies, type Company, type CompanyList } from "./companies.ts";
import { addProposals, companyJobs, getCompanySource, listRules, open, syncVerdicts, unreviewedSkips, unscoredJobs, type Store } from "./db/index.ts";
import { certainKey } from "./dedup.ts";
import { followedSource, type CompanyDeps } from "./discover/company.ts";
import { discover, type DiscoverStart, type Discovery } from "./discover/discover.ts";
import { climb, systemRunner, type ClimbOptions, type Runner } from "./fetch/ladder.ts";
import { checkProposals, type Proposer, type Rule } from "./less.ts";
import { LINKEDIN, linkedinSource } from "./linkedin.ts";
import { loadPreferences, type BrowserSettings, type Preferences } from "./prefs.ts";
import type { Source } from "./refresh.ts";
import { kept, titleGate, type Relevance } from "./relevance.ts";
import { isInstalled, postingGuard, runnerFor, type Runtime, type ScoringChoice } from "./scoring/runtimes.ts";
import { scoreJobs, trigger, type Lang, type ScoreReport } from "./scoring/score.ts";
import { DEFAULT_TIMEOUT_S, discoverSources, runSearch } from "./sources.ts";
import { MAX_AGE_DAYS, seenCandidates, suggest, type Candidate, type SeenPosting, type Suggestion } from "./suggest.ts";
import type { Workspace } from "./workspace.ts";

// The visible rung's dedicated persistent profile: one per user, outside the
// repo so its cookies never reach git, and never the user's normal profile.
export const BROWSER_PROFILE = join(process.env.LOCALAPPDATA ?? join(homedir(), ".local", "share"), "ksa-jobs", "browser-profile");

// How far the ladder climbs: the user's answer to "may I open a window you can see?".
export function ladderFor(browser: BrowserSettings, runner: Runner = systemRunner): ClimbOptions {
  return browser.maxRung === "visible" ? { runner, maxRung: "visible", profileDir: BROWSER_PROFILE } : { runner, maxRung: "headless" };
}

const atsCli = (repo: string) => join(repo, ".agents", "skills", "ats-search", "cli", "src", "cli.ts");

export function discoverCompany(start: DiscoverStart, browser: BrowserSettings): Promise<Discovery> {
  return discover(start, { ...ladderFor(browser), sessionPrefix: "discover" });
}

// Every installed source, with each followed company as its own source
// `company:<name>`, read the way discovery found. These replace the ats-search
// portal's own pass over the follow list.
//
// A board is read whole, with no date window: "new" is decided by when a job was first seen, and the count of what
// the board lists stays a true count. Only the postings the title gate keeps are stored. LinkedIn searches a followed
// company by name only when its own board is not read.
export function refreshSources(ws: Workspace, store: Store, prefs: Preferences, followed: readonly Company[], timeoutS = DEFAULT_TIMEOUT_S): Source[] {
  const ladder = ladderFor(prefs.browser);
  const gate = titleGate(prefs);
  const deps: CompanyDeps = {
    discover: (start, robotsOverride) => discover(start, { ...ladder, sessionPrefix: "discover", robotsOverride: robotsOverride ?? undefined }),
    readReader: (method) => runSearch("ats-search", atsCli(ws.repo), ["--company", method.url, "-q", "", "--with-description"], ws.repo, timeoutS),
    readList: (url, robotsOverride) => climb(url, { ...ladder, robotsOverride: robotsOverride ?? undefined }),
  };
  const byName = followed.filter((c) => getCompanySource(store, c.name)?.method.kind !== "reader");
  return [
    ...discoverSources(ws.repo, { linkedin: prefs.linkedin, roles: prefs.roles, followed, byName, gate, timeoutS })
      .filter((s) => !(followed.length && s.name === "ats-search")),
    ...followed.map((c) => keepRelevant(followedSource(store, c, deps), gate)),
  ];
}

// A source that stores only the postings the gate keeps, and still reports how many it read.
export function keepRelevant(source: Source, gate: (title: string) => Relevance): Source {
  return {
    ...source,
    async run(window) {
      const result = await source.run(window);
      if (result.kind === "error") return result;
      return { ...result, postings: result.postings.filter((p) => kept(gate(p.title))), read: result.read ?? result.postings.length };
    },
  };
}

// Why LinkedIn is left out of a refresh, when it is installed but off.
function linkedinOffNote(ws: Workspace, prefs: Preferences): string | null {
  return !prefs.linkedin.enabled && existsSync(join(ws.repo, ".agents", "skills", LINKEDIN))
    ? `${LINKEDIN} is installed but off: LinkedIn's terms and robots.txt disallow the pages it reads. To use it anyway, set "linkedin": { "enabled": true } in ${ws.prefs}.`
    : null;
}

export class RunError extends Error {}

export type Planned = { store: Store; prefs: Preferences; sources: Source[] };

// Everything a refresh needs: the user's files read and checked, the DB open,
// and the sources to run (only `only` when given). Throws RunError with the
// fix when a file is broken or there is nothing to run.
export function planRefresh(ws: Workspace, { only, timeoutS = DEFAULT_TIMEOUT_S }: { only?: string; timeoutS?: number } = {}): Planned {
  const prefs = loadPreferences(ws.prefs);
  if (!prefs.ok) throw new RunError(`cannot use ${ws.prefs}:\n${prefs.errors.map((e) => `  ${e}`).join("\n")}`);
  const loaded = loadCompanies(ws.companies, "followed");
  if (!loaded.ok) throw new RunError(`cannot use ${ws.companies}:\n${loaded.errors.map((e) => `  ${e}`).join("\n")}`);
  const off = linkedinOffNote(ws, prefs.prefs);
  if (only === LINKEDIN && off) throw new RunError(off);

  mkdirSync(dirname(ws.db), { recursive: true });
  const store = open(ws.db, ws.repo);
  syncVerdicts(store, prefs.prefs);
  const all = refreshSources(ws, store, prefs.prefs, loaded.companies, timeoutS);
  const sources = only ? all.filter((s) => s.name === only) : all;
  if (sources.length === 0) {
    store.db.close();
    const found = all.length ? `installed: ${all.map((s) => s.name).join(", ")}` : "none installed under .agents/skills/*/cli";
    throw new RunError([only ? `no source named ${only} (${found})` : `no job sources: ${found}`, off].filter(Boolean).join("\n"));
  }
  return { store, prefs: prefs.prefs, sources };
}

export type ScoreOutcome = {
  runtime: Runtime | null;
  report: ScoreReport | { outcome: "error"; error: string } | { outcome: "not_chosen" };
};

// Scores the stored jobs that wait for a score (or `ids`) with the AI the user
// chose. With no choice it does nothing; no CLI is ever picked for the user.
export async function score(
  store: Store,
  choice: ScoringChoice | null,
  { installed = isInstalled, ...opts }: { lang: Lang; ids?: string[]; onEvent?: (line: string) => void; installed?: (r: Runtime) => boolean },
): Promise<ScoreOutcome> {
  if (choice === null) return { runtime: null, report: { outcome: "not_chosen" } };
  const { runtime } = choice;
  if (!installed(runtime)) return { runtime, report: { outcome: "error", error: `${runtime} is not installed` } };
  return { runtime, report: await scoreJobs(store, { choice, runner: runnerFor(runtime), gate: postingGuard, ...opts }) };
}

export function describeScoring(runtime: Runtime | null, r: ScoreOutcome["report"]): string[] {
  if (r.outcome === "not_chosen") return ["scoring: no AI is chosen for scoring yet. Choose one in Settings, or run /setup."];
  if (r.outcome === "nothing") return ["scoring: no jobs wait for a score"];
  const head = `scoring with ${runtime ?? "no runtime"}`;
  if (r.outcome === "error") return [`${head}: error: ${r.error}${"runId" in r ? ` (run ${r.runId})` : ""}`];
  return [
    `${head}: ${r.scored} of ${r.jobs} scored (run ${r.runId})`,
    ...r.unscored.map((u) => `  ${u.id}: ${u.status}${u.reason ? `: ${u.reason}` : ""}`),
  ];
}

// What a failed scoring run's error means for the user, so the UI can name a next step: the provider refused for
// its usage limit, the run outlived its time limit, the CLI is missing, or anything else.
export type ScoringProblem = "limit" | "timeout" | "not_installed" | "failed";
export function scoringProblem(error: string): ScoringProblem {
  if (/did not finish within/.test(error)) return "timeout";
  if (/is not installed/.test(error)) return "not_installed";
  if (/to retry the model provider|\b429\b|rate.?limit|quota|usage limit|free usage|insufficient|credit balance|max.?budget/i.test(error)) return "limit";
  return "failed";
}

export type ProposeOutcome =
  | { outcome: "not_chosen" }
  | { outcome: "nothing" }
  | { outcome: "error"; error: string }
  // `dropped` names the AI's proposals that failed checkProposals, and why.
  | { outcome: "ok"; proposed: Rule[]; reviewed: number; dropped: string[] };

// Turns the skips the AI has not reviewed yet into proposed "Less of this" rules, with the AI the user chose for
// scoring. With no choice it does nothing; no AI is ever picked for the user. The skips count as reviewed only when
// the proposals are stored, so a failed run leaves the nudge in place.
export async function proposeRules(store: Store, choice: ScoringChoice | null, propose: Proposer): Promise<ProposeOutcome> {
  if (choice === null) return { outcome: "not_chosen" };
  const skips = unreviewedSkips(store);
  if (skips.length === 0) return { outcome: "nothing" };
  const existing = listRules(store).map(({ phrase, state }) => ({ phrase, state }));
  try {
    const { proposals, dropped } = checkProposals(await propose({ skips, existing }, choice), skips);
    return { outcome: "ok", proposed: addProposals(store, proposals, skips.map((s) => s.jobId)), reviewed: skips.length, dropped };
  } catch (err) {
    return { outcome: "error", error: err instanceof Error ? err.message : String(err) };
  }
}

// After a refresh, by the same rule for the CLI and the UI: the AI scores the
// waiting jobs when fewer than 15 wait; with more, the user starts the run.
// `score` is injected so tests never call a paid runtime.
export async function scoreAfterRefresh(
  store: Store,
  prefs: Preferences,
  { lang, skip = false, run = score }: { lang: Lang; skip?: boolean; run?: typeof score },
): Promise<string[]> {
  const next = trigger(unscoredJobs(store).length);
  if (next.kind === "none") return [];
  // With no choice, the run below says so; "bun run score" would only say the same.
  if (prefs.scoring !== null && (next.kind === "button" || skip)) return [`Score ${next.pending} jobs pending: bun run score`];
  const { runtime, report } = await run(store, prefs.scoring, { lang });
  return describeScoring(runtime, report);
}

function companies(path: string, list: CompanyList): Company[] {
  const loaded = loadCompanies(path, list);
  if (!loaded.ok) throw new RunError(loaded.errors.join("\n"));
  return loaded.companies;
}

async function readBoards(cli: string, seed: readonly Company[], root: string, timeout: number, checkedAt: string, warn: (line: string) => void): Promise<Candidate[]> {
  const results = await Promise.all(
    seed.map((c) => runSearch("ats-search", cli, ["-q", "", "--company", c.careersUrl, "--location", "any"], root, timeout)),
  );
  const boards: Candidate[] = [];
  results.forEach((result, i) => {
    const c = seed[i]!;
    if (result.kind === "error") return warn(`${c.name}: error: ${result.message}`);
    for (const w of result.warnings ?? []) warn(`${c.name}: ! ${w}`);
    // ats-search has no first-seen date; an undated posting is first seen now.
    const postings = result.postings.map((p) => ({ title: p.title, location: p.location ?? null, remote: p.remote ?? null, postedAt: p.postedAt ?? null, firstSeen: checkedAt }));
    boards.push({ ...c, postings, checkedAt });
  });
  return boards;
}

export type SuggestRun = {
  suggestions: Suggestion[];
  // Seed companies read without a qualifying posting.
  notSuggested: string[];
  candidates: number;
};

// Companies worth following, best first. Candidates come from every seed
// company's board (read with the installed ats-search CLI), every company with
// a job in the jobs DB, and, when LinkedIn is on, every company in LinkedIn's
// Saudi results. A company known from the seed or follow list shows its board.
export async function findSuggestions(
  ws: Workspace,
  prefs: Preferences,
  { roles, excludeFollowed, timeoutS = DEFAULT_TIMEOUT_S, warn = () => {} }: { roles: string[]; excludeFollowed: boolean; timeoutS?: number; warn?: (line: string) => void },
): Promise<SuggestRun> {
  const followed = companies(ws.companies, "followed");
  const seed = companies(ws.seed, "seed");
  const checkedAt = new Date().toISOString();

  const ats = atsCli(ws.repo);
  const toRead = excludeFollowed ? seed.filter((c) => !isFollowed(c, followed)) : seed;
  let boards: Candidate[] = [];
  if (existsSync(ats)) boards = await readBoards(ats, toRead, ws.repo, timeoutS, checkedAt, warn);
  else warn(`ats-search is not installed (no ${ats}): seed companies are judged only by what LinkedIn and the jobs DB saw.`);

  const seen: SeenPosting[] = [];
  if (existsSync(ws.db)) {
    const store = open(ws.db, ws.repo);
    seen.push(...companyJobs(store));
    store.db.close();
  }
  if (prefs.linkedin.enabled) {
    const cli = join(ws.repo, ".agents", "skills", LINKEDIN, "cli", "src", "cli.ts");
    if (!existsSync(cli)) throw new RunError(`LinkedIn is on in preferences but ${LINKEDIN} is not installed: no ${cli}.`);
    // Location searches only: followed companies are not suggestions.
    const settings = { ...prefs.linkedin, followedCompanies: false };
    const result = await linkedinSource(cli, ws.repo, timeoutS, { settings, roles: prefs.roles, followed: [] }).run({ days: MAX_AGE_DAYS });
    if (result.kind === "error") warn(`${LINKEDIN}: error: ${result.message}`);
    else {
      for (const w of result.warnings ?? []) warn(`${LINKEDIN}: ! ${w}`);
      for (const p of result.postings) {
        if (!p.company) continue;
        const key = p.vendorKey ?? certainKey(p);
        seen.push({ key, company: p.company, title: p.title, location: p.location ?? null, remote: p.remote ?? null, postedAt: p.postedAt ?? null, firstSeen: checkedAt, seenAt: checkedAt });
      }
    }
  }

  let candidates = [...boards, ...seenCandidates(seen, [...seed, ...followed], boards)];
  if (excludeFollowed) candidates = candidates.filter((c) => !isFollowed(c, followed));
  const profile = companyMatcher(seed);
  const remoteAllowed = prefs.workModes.length === 0 || prefs.workModes.includes("remote");
  const suggestions = suggest(candidates, { targetRoles: roles, remoteAllowed, now: new Date() }).map((s) => {
    const known = profile(s.name);
    return { ...s, ...(known?.sector && { sector: known.sector }), ...(known?.city && { city: known.city }) };
  });
  const notSuggested = boards.filter((c) => !suggestions.some((s) => s.name === c.name)).map((c) => c.name);
  return { suggestions, notSuggested, candidates: candidates.length };
}
