// The work behind `bun run refresh` and `bun scripts/suggest.ts`, shared with
// the UI server so a button and a script do the same thing.
import { existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { yearsLimit } from "./choices.ts";
import { companyMatcher, fillLinkedInUrl, isFollowed, linkedinCompanySlug, loadCompanies, replaceLinkedInUrl, type Company, type CompanyList } from "./companies.ts";
import {
  addProposals, checkRecord, companyJobs, doorsDue, finishScoreRun, lastSearched, leftOutCompanies, linkedinCompanyId, listRules, open, scoringQueue, setHeldBack, startScoreRun, syncVerdicts, unreviewedSkips, type Store,
} from "./db/index.ts";
import { certainKey } from "./dedup.ts";
import { followedSource, type CompanyDeps } from "./discover/company.ts";
import { COUNTRY } from "./discover/careers_follow.ts";
import { discover, type DiscoverStart, type Discovery } from "./discover/discover.ts";
import { skippedBy } from "./discover/doors.ts";
import { readJobPage } from "./enrich.ts";
import { systemRunner, type ClimbOptions, type ReadTime, type RobotsOverride, type Rung, type Runner } from "./fetch/ladder.ts";
import { readList } from "./fetch/list.ts";
import { findPlaceFilter } from "./fetch/place_filter.ts";
import { readPage } from "./fetch/read.ts";
import { sameRuleKey } from "./learn.ts";
import { checkProposals, type Proposer, type Rule } from "./less.ts";
import {
  betterLinkedInPage, companySearches, LINKEDIN, linkedinQueue, linkedinSource, readCompanyOnLinkedIn, searchKey, type LeaveOut, type Pace, type PageEvidence, type Streak,
} from "./linkedin.ts";
import { loadPreferences, type BrowserSettings, type Preferences } from "./prefs.ts";
import { step, type Source, type Window } from "./refresh.ts";
import { kept, searchRoles, studentOf, titleGate } from "./relevance.ts";
import { placeTerms } from "./text.ts";
import { planPress, type PressPlan } from "./rotation.ts";
import { buildRubric } from "./scoring/rubric.ts";
import { batchRunnerFor, isInstalled, postingGuard, scoringProblem, type Runtime, type ScoringChoice } from "./scoring/runtimes.ts";
import { autoScoring, scoreJobs, Stop, tallyOf, type Lang, type ScoreOptions, type ScoreReport, type Usage } from "./scoring/score.ts";
import { rankedEntries, shareWithRank, type RankResult } from "./scoring/shared.ts";
import { DEFAULT_TIMEOUT_S, discoverSources, runSearch } from "./sources.ts";
import { loadSkipped } from "./skipped.ts";
import { linkedinFor } from "./source_choice.ts";
import { MAX_AGE_DAYS, seenCandidates, suggest, worthSuggesting, type Candidate, type SeenPosting, type Suggestion } from "./suggest.ts";
import type { Workspace } from "./workspace.ts";

// The visible rung's dedicated persistent profile: one per user, outside the
// repo so its cookies never reach git, and never the user's normal profile.
export const BROWSER_PROFILE = join(process.env.LOCALAPPDATA ?? join(homedir(), ".local", "share"), "ksa-jobs", "browser-profile");

// How far the ladder climbs: the user's answer to "may I open a window you can see?".
// The Settings switch "read despite robots.txt" rides on it, so every read and every discovery obeys it.
export function ladderFor(browser: BrowserSettings, runner: Runner = systemRunner): ClimbOptions {
  const allow = browser.readDespiteRobots ? { robotsOverride: { covers: "all" } as const } : {};
  return browser.maxRung === "visible" ? { runner, maxRung: "visible", profileDir: BROWSER_PROFILE, ...allow } : { runner, maxRung: "headless", ...allow };
}

const atsCli = (repo: string) => join(repo, ".agents", "skills", "ats-search", "cli", "src", "cli.ts");

export function discoverCompany(start: DiscoverStart, browser: BrowserSettings, minRung?: Rung, answers?: Pick<Preferences, "graduatePrograms" | "tamheer">): Promise<Discovery> {
  return discover(start, { ...ladderFor(browser), sessionPrefix: "discover", minRung, ...(answers && { skip: skippedBy(answers) }) });
}

// Every installed source, with each followed company as its own source
// `company:<name>`, read the way discovery found. These replace the ats-search
// portal's own pass over the follow list.
//
// How a followed company's board is read by ats-search. The CLI's own place filter (its default keeps only Saudi
// Arabia, remote and unplaced jobs) is turned off with `--location any`: one rule decides where a job is, the app's
// (filters.ts placeVerdict), and a second one in the CLI dropped a job before the app could count it.
//
// With places (text.ts placeTerms), a board that can be asked for them is: asked for the places themselves (Workday),
// it lists only their jobs, and a job of it that states no place is in place by that fact; asked for their country
// (Oracle, SuccessFactors, Eightfold), it may list a few elsewhere. A board that cannot be asked is read whole. Either
// way the check stores only the jobs the app's rule puts in the places (refresh.ts storePostings): a global board's
// thousands of jobs abroad are never stored, listed or scored. The company keeps two true numbers per read: the jobs on
// the board (the count the board states when it was asked, else what was read) and the jobs in the places, so a board
// with jobs, none in the places, reads as that and not as a board that lists none. A job never stored is read again at
// every look, so a change of places brings it in at the company's next look. With no places (the user allows every
// place) every board is read whole and every job stored.
export const readerArgs = (boardUrl: string, places: readonly string[] = []): string[] => [
  "--company", boardUrl, "-q", "", "--location", "any", "--with-description", ...places.flatMap((p) => ["--place", p]),
];

// A board is read whole, with no date window: "new" is decided by when a job was first seen, and the count of what
// the board lists stays a true count. Every posting in the user's places is stored; the title gate sets the ones it
// does not keep aside, with its reason, where the person can look at them. The jobs the gate keeps get their own page
// read, for their text, place and date. LinkedIn is searched for every followed company beside its careers page when the person allows it
// (source_choice.ts), in the person's places, its requests waiting their turn in LinkedIn's queue (linkedin.ts
// linkedinQueue) after its careers read has ended, if need be.
//
// A company's careers read in a check, its second look included, may take COMPANY_CAP_MS of its own time: the time it
// waits for one of the hidden browsers does not count (refresh.ts readClock). Past it the read is stopped and keeps the
// list it has read; with none, the check goes on without it. Its LinkedIn part does not count against the minute.
// Measured on the owner's 12 companies: 10 took 8 to 34 s, Mobily 51 s (it climbs to the headless browser and lists
// jobs) and Arab National Bank 82 s for no jobs. A minute keeps Mobily's jobs and stops waiting on a read like the
// bank's.
export const COMPANY_CAP_MS = 60_000;

// A check looks again at the ways to register interest on a few companies' sites (discover/company.ts lookDoors): those
// last looked at a week or more ago, longest ago first, at most DOOR_LOOKS of them. The look is a discovery from the
// careers link after the read, inside the company's minute; a look the minute cuts short changes nothing. Three a check
// goes round 43 companies in about 15 checks.
export const DOOR_LOOKS = 3;
export const DOOR_LOOK_AGE_MS = 7 * 24 * 60 * 60_000;

// Companies are read side by side (refresh.ts refreshAll), so each one's browser pages run under session names of its
// own (`check-<n>-<host>`): two companies on one host (two boards on one job system) never share a browser daemon. The
// visible window stays one page at a time whoever asks (ladder.ts exclusive): its profile is one Chrome user folder.
//
// `io` replaces the reads that run a program of their own (a job system's board through ats-search, a company's jobs on
// LinkedIn), for the press's replay (scripts/measure_check.ts); everything else reads through `runner`. `gap` replaces
// the time between LinkedIn's requests, in ms, for a replay that counts requests and need not wait them out.
export type CheckIo = Partial<Pick<CompanyDeps, "readReader" | "readLinkedIn"> & { gap: number }>;

// The runner one company's read runs on: `base`, carrying the read's time (ladder.ts ReadTime).
const readOn = (base: Runner, read: ReadTime): Runner => ({
  exec: (cmd, timeoutMs, signal) => base.exec(cmd, timeoutMs, signal),
  http: (url, init) => base.http(url, init),
  daemonPid: (session) => base.daemonPid(session),
  read,
});
// `leaveOut` names the LinkedIn searches this check does not send (ranSince). A company whose every LinkedIn search is
// left out is read on its careers page alone, or, with none, not read: its source says it makes no search.
export function refreshSources(
  ws: Workspace, store: Store, prefs: Preferences, followed: readonly Company[], timeoutS = DEFAULT_TIMEOUT_S, runner: Runner = systemRunner, io: CheckIo = {},
  leaveOut?: LeaveOut, evidence?: PageEvidence,
): Source[] {
  const shared = ladderFor(prefs.browser, runner);
  const gate = titleGate(prefs);
  const places = placeTerms(prefs.locations.allowed, COUNTRY);
  const linkedinCli = join(ws.repo, ".agents", "skills", LINKEDIN, "cli", "src", "cli.ts");
  const fallback = linkedinFor(prefs.linkedin) && (io.readLinkedIn !== undefined || existsSync(linkedinCli));
  // One queue for every LinkedIn request: the role searches, every company's, and those of any other check or process.
  const pace = linkedinQueue(store, io.gap === undefined ? {} : { gap: io.gap });
  // The check's failed searches in a row, role and company searches alike: enough of them stop LinkedIn for the check.
  const streak: Streak = { failed: 0 };
  // The Settings switch covers every page; without it, the company's own allowance does.
  const allowance = (company: RobotsOverride | null) => shared.robotsOverride ?? company ?? undefined;
  // How many of a company's LinkedIn searches this check leaves out, of how many it would make: by its LinkedIn id when
  // that is kept, else by name (linkedin.ts readCompanyOnLinkedIn).
  const leftOf = (c: Company) => {
    const slug = c.linkedinUrl ? linkedinCompanySlug(c.linkedinUrl) : null;
    const id = slug ? (linkedinCompanyId(store, slug)?.id ?? null) : null;
    const all = fallback && (c.careersUrl === null || !c.linkedinOff) ? companySearches(prefs.linkedin, c, id) : [];
    return { all: all.length, left: leaveOut ? all.filter(leaveOut).length : 0 };
  };
  const looks = new Set(doorsDue(store, followed.filter((c) => c.careersUrl !== null).map((c) => c.name), DOOR_LOOKS, new Date(Date.now() - DOOR_LOOK_AGE_MS)));
  const skippedTasks = new Set(loadSkipped(ws.skipped).interest);
  // `read`: the time of the one read these deps serve (refresh.ts refreshSource). Every page it opens runs on a runner
  // that carries it, so the read stops when its time is up and its time stops while it waits for a browser.
  const depsFor = (n: number, linkedin: boolean, read?: ReadTime): CompanyDeps => {
    const ladder = read ? { ...shared, runner: readOn(shared.runner, read) } : shared;
    return {
      discover: (start, robotsOverride) => discover(start, { ...ladder, sessionPrefix: `check-${n}-discover`, robotsOverride: allowance(robotsOverride), skip: skippedBy(prefs) }),
      lookAgain: async (url, robotsOverride) => {
        const d = await discover({ url }, { ...ladder, sessionPrefix: `check-${n}-discover`, robotsOverride: allowance(robotsOverride), skip: skippedBy(prefs), minRung: "headless" });
        return read?.signal.aborted ? null : d;
      },
      skip: skippedBy(prefs),
      readReader: io.readReader ?? ((method) => runSearch("ats-search", atsCli(ws.repo), readerArgs(method.url, places), ws.repo, timeoutS)),
      readList: (url, robotsOverride, start, keepQuery) => readList(url, { ...ladder, sessionPrefix: `check-${n}`, robotsOverride: allowance(robotsOverride), start, keepQuery }),
      placeTerms: places,
      findPlaceFilter: (url, robotsOverride, start) => {
        const climb = { ...ladder, sessionPrefix: `check-${n}`, robotsOverride: allowance(robotsOverride) };
        return findPlaceFilter(url, places, {
          page: (u) => readPage(u, { ...climb, start, worth: () => true }),
          list: (u) => readList(u, { ...climb, start, keepQuery: true }),
          place: async (u) => {
            const job = await readJobPage(u, climb, start);
            return "missing" in job ? null : job.location;
          },
        });
      },
      places: prefs.linkedin.locations,
      allowed: prefs.locations.allowed,
      ...(looks.has(followed[n]!.name) && { lookDoors: { keep: (url: string) => skippedTasks.has(url) } }),
      worth: (title, door) => kept(gate(title, door)),
      // A job page is not opened once the read is out of time: the fill ends there (fill.ts).
      readPosting: async (url, robotsOverride, start) => {
        read?.signal.throwIfAborted();
        return readJobPage(url, { ...ladder, sessionPrefix: `check-${n}`, robotsOverride: allowance(robotsOverride) }, start);
      },
      ...(fallback && linkedin && {
        readLinkedIn: io.readLinkedIn ?? ((name: string, window: Window) => {
          const company = followed.find((c) => c.name === name)!;
          // A page its cards taught joins the follow list, where discovery puts the one it finds.
          const learnPage = (url: string) => void fillLinkedInUrl(ws.companies, company.name, url);
          return readCompanyOnLinkedIn(linkedinCli, ws.repo, timeoutS, { settings: prefs.linkedin, company, followed, store, pace, streak, leaveOut, learnPage, evidence }, window);
        }),
      }),
    };
  };
  // The followed companies' boards first, then the portals; the check reads the portals beside the companies
  // (refresh.ts refreshAll), so this is the order the progress lists them in.
  return [
    // A company read on LinkedIn alone has no careers read for the minute to bound: its time is LinkedIn's turns.
    ...followed.map((c, n): Source => {
      const { all, left } = leftOf(c);
      const none = all > 0 && left === all;
      const source = followedSource(store, c, depsFor(n, !none));
      // A read with a time runs on deps of its own, so one stopped at its time reaches nothing of the read after it.
      let current = source;
      return {
        ...source,
        run(window, onSearch, read) {
          current = read ? followedSource(store, c, depsFor(n, !none, read)) : source;
          return current.run(window, onSearch);
        },
        ...(source.rediscover && { rediscover: () => current.rediscover!() }),
        ...(c.careersUrl !== null && { capMs: COMPANY_CAP_MS }),
        ...(left > 0 && { leftOut: left }),
        ...(none && c.careersUrl === null && { searches: 0 }),
      };
    }),
    ...discoverSources(ws.repo, { linkedin: prefs.linkedin, telegram: prefs.telegram, roles: searchRoles(prefs), followed, gate, timeoutS, pace, streak, leaveOut, pages: evidence })
      .filter((s) => !(followed.length && s.name === "ats-search")),
  ];
}

// Find new jobs leaves out a LinkedIn search that ran within the last hour and has not changed since (owner, 2026-12-08):
// a search is known by its kind, keywords and place (linkedin.ts searchKey), so a changed one is new and is sent, and so
// is one that failed or was not sent, which keeps its older time. Look now leaves out nothing.
export const RECENT_MS = 60 * 60_000;

// The searches whose last run began at or after `since`, decided once for each, as the check is planned.
export function ranSince(store: Store, since: Date): LeaveOut {
  const decided = new Map<string, boolean>();
  return (search) => {
    const key = searchKey(search);
    if (!decided.has(key)) decided.set(key, (lastSearched(store, key)?.getTime() ?? -Infinity) >= since.getTime());
    return decided.get(key)!;
  };
}

// Why LinkedIn is left out of a refresh, when it is installed but off.
function linkedinOffNote(ws: Workspace, prefs: Preferences): string | null {
  return !prefs.linkedin.enabled && existsSync(join(ws.repo, ".agents", "skills", LINKEDIN))
    ? `${LINKEDIN} is installed but off: LinkedIn's terms and robots.txt disallow the pages it reads. To use it anyway, set "linkedin": { "enabled": true } in ${ws.prefs}.`
    : null;
}

export class RunError extends Error {}

// `leftOut` counts the LinkedIn searches the check leaves out (RECENT_MS). `held` names the followed companies a full
// check does not read, and why (rotation.ts planPress).
// `linkedinPages`: what the check's LinkedIn cards say of followed companies' pages, filled while it runs and acted on
// once it ends (learnLinkedInPages).
export type Planned = { store: Store; prefs: Preferences; sources: Source[]; leftOut: number; held: PressPlan<Source>["held"]; linkedinPages?: PageEvidence };

// After a check: a followed company's stored LinkedIn page that its cards show is another company's is replaced by the
// one they all link (linkedin.ts betterLinkedInPage); the old page stays in the company's entry (companies.ts
// replaceLinkedInUrl). Returns a line per page replaced.
export function learnLinkedInPages(ws: Workspace, pages: PageEvidence): string[] {
  const list = loadCompanies(ws.companies, "followed");
  if (!list.ok) return [];
  return list.companies.flatMap((c) => {
    const better = betterLinkedInPage(c, pages);
    if (!better || !replaceLinkedInUrl(ws.companies, c.name, better).ok) return [];
    return [`linkedin page of ${c.name}: ${c.linkedinUrl} replaced by ${better}, which every card under its name links`];
  });
}

// Everything a refresh needs: the user's files read and checked, the DB open,
// and the sources to run (only the one or ones `only` names, when given). Throws RunError with the
// fix when a file is broken or there is nothing to run. A full check leaves out the LinkedIn searches whose last run
// began at or after `since` (by default an hour before `now`; null leaves none out). A source left with nothing to read
// is not run. `scheduled` is the check the scheduled task runs (scripts/refresh.ts --notify): only it leaves browser
// companies for a later check.
export function planRefresh(
  ws: Workspace,
  { only, timeoutS = DEFAULT_TIMEOUT_S, runner = systemRunner, io, now = new Date(), since = new Date(now.getTime() - RECENT_MS), scheduled = false }: {
    only?: string | readonly string[]; timeoutS?: number; runner?: Runner; io?: CheckIo; now?: Date; since?: Date | null; scheduled?: boolean;
  } = {},
): Planned {
  const prefs = loadPreferences(ws.prefs);
  if (!prefs.ok) throw new RunError(`cannot use ${ws.prefs}:\n${prefs.errors.map((e) => `  ${e}`).join("\n")}`);
  const loaded = loadCompanies(ws.companies, "followed");
  if (!loaded.ok) throw new RunError(`cannot use ${ws.companies}:\n${loaded.errors.map((e) => `  ${e}`).join("\n")}`);
  const off = linkedinOffNote(ws, prefs.prefs);
  const named = [only ?? []].flat();
  if (only === LINKEDIN && off) throw new RunError(off);

  mkdirSync(dirname(ws.db), { recursive: true });
  const store = open(ws.db, ws.repo);
  syncVerdicts(store, prefs.prefs);
  const linkedinPages: PageEvidence = new Map();
  const all = refreshSources(ws, store, prefs.prefs, loaded.companies, timeoutS, runner, io, only || !since ? undefined : ranSince(store, since), linkedinPages);
  // A check of one source (a company's "Look now") reads it whatever the rotation says; a full check reads what it picks.
  const plan = only ? null : planPress(all, (source) => checkRecord(store, source), now, { scheduled });
  if (plan) setHeldBack(store, plan.held, now.toISOString());
  const check = plan ? plan.check : all.filter((s) => named.includes(s.name));
  if (plan && check.length === 0 && all.length > 0) {
    store.db.close();
    throw new RunError("nothing to check now: every followed company failed its last two checks, and each is checked again a day after its last");
  }
  const leftOut = check.reduce((n, s) => n + (s.leftOut ?? 0), 0);
  const sources = check.filter((s) => !(s.leftOut && s.searches === 0));
  if (sources.length === 0 && leftOut === 0) {
    store.db.close();
    const found = all.length ? `installed: ${all.map((s) => s.name).join(", ")}` : "none installed under .agents/skills/*/cli";
    throw new RunError([only ? `no source named ${named.join(" or ")} (${found})` : `no job sources: ${found}`, off].filter(Boolean).join("\n"));
  }
  return { store, prefs: prefs.prefs, sources, leftOut, held: plan?.held ?? [], linkedinPages };
}

export type ScoreOutcome = { runtime: Runtime | null; report: ScoreReport | { outcome: "not_chosen" } };

export type ScoreRequest = Pick<ScoreOptions, "lang" | "ids" | "asked" | "onJob" | "limit" | "stopped" | "student" | "yearsLimit" | "places"> & { installed?: (r: Runtime) => boolean };

// Scores the queued jobs (or `ids`) with the AI the user chose, against the rubric built from the store's repo, and
// shares the results with /rank's record in that repo. With no choice it does nothing; no CLI is ever picked for the
// user.
export async function score(store: Store, choice: ScoringChoice | null, { installed = isInstalled, ...opts }: ScoreRequest): Promise<ScoreOutcome> {
  if (choice === null) return { runtime: null, report: { outcome: "not_chosen" } };
  const { runtime } = choice;
  if (!installed(runtime)) {
    const report = { outcome: "stopped", problem: "not_installed", error: `${runtime} is not installed`, ...tallyOf({ remaining: scoringQueue(store).length }) } as const;
    return { runtime, report };
  }
  const { text: rubric } = buildRubric(store.repo);
  const shared = { ranked: () => rankedEntries(store.repo), write: (results: RankResult[]) => shareWithRank(store.repo, results) };
  return { runtime, report: await scoreJobs(store, { choice, runner: batchRunnerFor(runtime), gate: postingGuard, rubric, shared, ...opts }) };
}

export function describeScoring(runtime: Runtime | null, r: ScoreOutcome["report"]): string[] {
  if (r.outcome === "not_chosen") return ["scoring: no AI is chosen for scoring yet. Choose one in Settings, or run /setup."];
  const waiting = r.waitingText.length ? [`  ${r.waitingText.length} waiting for posting text`] : [];
  if (r.outcome === "nothing") return ["scoring: no jobs wait for a score", ...waiting];
  const head = `scoring with ${runtime ?? "no runtime"}: ${r.scored} scored in ${r.batches} call(s)`;
  return [
    r.outcome === "stopped" ? `${head}, then stopped (${r.problem}): ${r.error}` : r.outcome === "cancelled" ? `${head}, then stopped as asked` : head,
    ...(r.fromRank ? [`  ${r.fromRank} taken from /rank's scores`] : []),
    ...r.failed.map((f) => `  ${f.id}: failed (${f.reason})${f.detail ? `: ${f.detail}` : ""}`),
    ...waiting,
    ...(r.remaining ? [`  ${r.remaining} still queued: bun run score`] : []),
    ...(r.notShared ? [`  not written to seen_jobs.json: ${r.notShared}`] : []),
  ];
}

export { scoringProblem };

export type ProposeOutcome =
  | { outcome: "not_chosen" }
  | { outcome: "nothing" }
  | { outcome: "error"; error: string }
  // `dropped` names the AI's proposals that failed checkProposals, and why.
  | { outcome: "ok"; proposed: Rule[]; reviewed: number; dropped: string[] };

// Turns the skips the AI has not reviewed yet into proposed "Less of this" rules, with the AI the user chose for
// scoring. With no choice it does nothing; no AI is ever picked for the user. The skips count as reviewed only when
// the proposals are stored, so a failed run leaves the nudge in place.
export async function proposeRules(store: Store, choice: ScoringChoice | null, propose: Proposer, roles: readonly string[] = []): Promise<ProposeOutcome> {
  if (choice === null) return { outcome: "not_chosen" };
  const skips = unreviewedSkips(store);
  if (skips.length === 0) return { outcome: "nothing" };
  const rules = listRules(store);
  const existing = rules.map(({ phrase, state }) => ({ phrase, state }));
  // Recorded as scoring records its calls, so the spend is in one place.
  const runId = startScoreRun(store, { purpose: "propose", runtime: choice.runtime, model: choice.model, effort: choice.effort, lang: "en", jobs: skips.length });
  const started = performance.now();
  let usage: Usage | null = null;
  let answered = false;
  try {
    const checked = checkProposals(await propose({ skips, roles: [...roles], existing }, choice, (u) => (usage = u)), skips, roles);
    finishScoreRun(store, runId, { outcome: "ok", durationMs: Math.round(performance.now() - started), usage });
    answered = true;
    // One list: a proposal for a pattern the user already has a rule or a proposal for (the app's own included), or
    // dismissed, is not added again.
    const had = new Set(rules.map((r) => sameRuleKey(r.match)));
    const proposals = checked.proposals.filter((p) => !had.has(sameRuleKey(p.match)));
    const repeats = checked.proposals.filter((p) => had.has(sameRuleKey(p.match))).map((p) => `"${p.phrase}": the same as a rule you have`);
    return { outcome: "ok", proposed: addProposals(store, proposals, skips.map((s) => s.jobId)), reviewed: skips.length, dropped: [...checked.dropped, ...repeats] };
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    const problem = err instanceof Stop ? err.problem : scoringProblem(error);
    if (!answered) finishScoreRun(store, runId, { outcome: "error", error: `${problem}: ${error}`, durationMs: Math.round(performance.now() - started), usage });
    return { outcome: "error", error };
  }
}

// After a check, by the same rule for the CLI and the UI: with `scoring.auto` on, the AI scores the
// queue, or `scoring.perCheck` jobs from its head when the user set a limit; the rest then stay queued. `score` is injected so tests never call a
// paid runtime.
export async function scoreAfterRefresh(
  store: Store,
  prefs: Preferences,
  { lang, skip = false, run = score }: { lang: Lang; skip?: boolean; run?: typeof score },
): Promise<string[]> {
  const queued = scoringQueue(store).length;
  if (queued === 0) return [];
  // With no choice, the run below says so; "bun run score" would only say the same.
  const auto = autoScoring(prefs.scoring);
  if (prefs.scoring !== null && (!auto.on || skip)) return [`${queued} jobs queued for scoring: bun run score`];
  const { runtime, report } = await run(store, prefs.scoring, { lang, limit: auto.perCheck ?? undefined, student: studentOf(prefs), yearsLimit: yearsLimit(prefs), places: prefs.locations.allowed });
  return describeScoring(runtime, report);
}

// The companies the person left out (db leftOutCompanies), each with every name `known` gives it, so a company left
// out under one of its names is not suggested under another.
export function leftOutNames(store: Store, known: readonly Company[]): string[] {
  const match = companyMatcher(known);
  return leftOutCompanies(store).flatMap((name) => {
    const company = match(name);
    return company ? [name, company.name, ...company.aliases] : [name];
  });
}

function companies(path: string, list: CompanyList): Company[] {
  const loaded = loadCompanies(path, list);
  if (!loaded.ok) throw new RunError(loaded.errors.join("\n"));
  return loaded.companies;
}

async function readBoards(cli: string, seed: readonly Company[], root: string, timeout: number, checkedAt: string, warn: (line: string) => void): Promise<Candidate[]> {
  // Every seed company has a careers link: parseCompanies refuses linkedin_only in the seed.
  const results = await Promise.all(
    seed.map((c) => runSearch("ats-search", cli, ["-q", "", "--company", c.careersUrl!, "--location", "any"], root, timeout)),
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
  const linkedinCli = join(ws.repo, ".agents", "skills", LINKEDIN, "cli", "src", "cli.ts");
  if (prefs.linkedin.enabled && !existsSync(linkedinCli)) throw new RunError(`LinkedIn is on in preferences but ${LINKEDIN} is not installed: no ${linkedinCli}.`);

  // The seed boards and LinkedIn share nothing, so they are read side by side: the list is ready when the slower is.
  const readSeed = async (): Promise<Candidate[]> => {
    if (!existsSync(ats)) {
      warn(`ats-search is not installed (no ${ats}): seed companies are judged only by what LinkedIn and the jobs DB saw.`);
      return [];
    }
    const read = step("suggestions: seed boards");
    const boards = await readBoards(ats, toRead, ws.repo, timeoutS, checkedAt, warn);
    read(`${boards.length} of ${toRead.length} read`);
    return boards;
  };
  const readLinkedIn = async (): Promise<SeenPosting[]> => {
    if (!prefs.linkedin.enabled) return [];
    // Location searches only: followed companies are not suggestions. They wait in the one queue, counted as this run's.
    const searched = step("suggestions: LinkedIn");
    mkdirSync(dirname(ws.db), { recursive: true });
    const store = open(ws.db, ws.repo);
    const queue = linkedinQueue(store);
    const pace: Pace = (request, send, refused) => queue({ ...request, kind: "suggest" }, send, refused);
    const result = await linkedinSource(linkedinCli, ws.repo, timeoutS, { settings: prefs.linkedin, roles: prefs.roles, followed: [], pace })
      .run({ days: MAX_AGE_DAYS })
      .finally(() => store.db.close());
    searched(result.kind === "error" ? `error: ${result.message}` : `${result.postings.length} cards`);
    if (result.kind === "error") {
      warn(`${LINKEDIN}: error: ${result.message}`);
      return [];
    }
    for (const w of result.warnings ?? []) warn(`${LINKEDIN}: ! ${w}`);
    return result.postings.flatMap((p) => (p.company
      ? [{ key: p.vendorKey ?? certainKey(p), company: p.company, title: p.title, location: p.location ?? null, remote: p.remote ?? null, postedAt: p.postedAt ?? null, firstSeen: checkedAt, seenAt: checkedAt }]
      : []));
  };

  const seen: SeenPosting[] = [];
  let leftOut: string[] = [];
  if (existsSync(ws.db)) {
    const store = open(ws.db, ws.repo);
    seen.push(...companyJobs(store));
    leftOut = leftOutNames(store, seed);
    store.db.close();
  }
  const [boards, onLinkedIn] = await Promise.all([readSeed(), readLinkedIn()]);
  seen.push(...onLinkedIn);

  let candidates = [...boards, ...seenCandidates(seen, [...seed, ...followed], boards)];
  if (excludeFollowed) candidates = candidates.filter((c) => !isFollowed(c, followed));
  const profile = companyMatcher(seed);
  const remoteAllowed = prefs.workModes.length === 0 || prefs.workModes.includes("remote");
  const found = suggest(candidates, { targetRoles: roles, remoteAllowed, now: new Date() });
  const suggestions = worthSuggesting(found, leftOut).map((s) => {
    const known = profile(s.name);
    return { ...s, ...(known?.sector && { sector: known.sector }), ...(known?.city && { city: known.city }) };
  });
  const notSuggested = boards.filter((c) => !suggestions.some((s) => s.name === c.name)).map((c) => c.name);
  return { suggestions, notSuggested, candidates: candidates.length };
}
