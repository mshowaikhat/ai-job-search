// How well each followed company is being read, from what the store already records: how discovery last found it
// (company_sources) and the company's refresh runs (source_runs). Read-only.
import { companyMatcher, type Company } from "./companies.ts";
import {
  boardSize, getCareersPage, getCompanySource, heldBack, heldJobs, matchingJobs, sourceRuns, type CompanySource, type Hold, type SourceRun, type Store,
} from "./db/index.ts";
import { blockOf, blockOfTrail, sourceName, type Block } from "./discover/company.ts";
import { nameDoubt } from "./discover/discover.ts";
import type { Doubt } from "./discover/careers_check.ts";
import { formKey, isInterest, type Program } from "./discover/doors.ts";
import { howOf, type Via, type ViaWhy } from "./fetch/read.ts";
import { chooseSource, type CareersState, type SourceChoice } from "./source_choice.ts";

// `unchecked`: followed, not read yet. `working`: the last read listed jobs. `empty`: the page loaded and says it lists no
// jobs right now, which is no problem, only a list with nothing on it. `needs_look`: the page answers but lists
// no jobs, or no list of jobs was found at it, and a better careers link fixes it. `blocked`: the careers page turned
// the app away (`why`), which trying again does not fix. `cant_reach`: the last read failed some other way; trying
// again may be enough. A company followed on LinkedIn alone (no careers page) that is not read because LinkedIn, or its
// search of followed companies, is off is `needs_look` with the reason `linkedin_off`. Times are ISO strings: when that read started. `error` is what the last read said when it
// failed, so the page can show it.
//
// A read is counted these ways. `onBoard` is every posting it read. `board` is how many jobs the board lists in all
// (db boardSize's own figure: the read's count for a board read whole, the count a board asked for the places states),
// null when that is not known. Health is judged on the larger of the two: boards are read with no date window, so a zero
// means the page listed nothing, which on the first read or the tenth is a page the app cannot use, while a board with
// jobs, none in the user's places, is a page that works. `inPlaces` is how many of the postings read are in the user's
// places (db RunCounts); null when the user chose none, or the read is from before it was counted, and then it is every
// posting read. `openJobs` is the ones of those that pass the user's hard filters and the title gate: what the user
// would see. `setAside` is the rest, listed in the Inbox's set-aside list with their reason.
export type CompanyHealth =
  | { state: "unchecked" }
  | { state: "working"; openJobs: number; onBoard: number; board: number | null; inPlaces: number | null; setAside: number; checkedAt: string }
  | { state: "empty"; checkedAt: string }
  // The site has no job list, only a form or a mailbox to register interest: no problem, a task for the person (`interest`).
  | { state: "interest" }
  | { state: "needs_look"; reason: "no_jobs_page" | "found_none" | "linkedin_off"; checkedAt: string | null; error: string | null }
  | { state: "blocked"; why: Block; checkedAt: string | null; lastReachedAt: string | null; error: string | null }
  | { state: "cant_reach"; checkedAt: string; lastReachedAt: string | null; error: string };

type Finished = Extract<SourceRun, { outcome: "ok" | "error" }>;

// An error is shown to the person, so it is cut to what fits a line or two.
const ERROR_CHARS = 240;
const shown = (error: string) => (error.length > ERROR_CHARS ? `${error.slice(0, ERROR_CHARS - 1)}…` : error);

// `runs` oldest first, as sourceRuns returns them. `matching` counts the jobs a read starting at `since` listed that
// the user would see; without it, every posting read counts.
export function healthOf(source: CompanySource | null, runs: readonly SourceRun[], matching?: (since: string) => number): CompanyHealth {
  const finished = runs.filter((r): r is Finished => r.outcome !== null);
  const last = finished.at(-1);
  // A read that took LinkedIn in the careers page's place is a read of the page that failed, when the page said so.
  const pageError = (r: Finished): string | null => (r.outcome === "error" ? r.error : (r.how?.linkedin?.careers ?? null));
  const lastReachedAt = finished.findLast((r) => !pageError(r))?.startedAt ?? null;
  // A site with no main list but a door with jobs is read like any other, through that door (company.ts).
  if (source?.method.kind === "none" && !source.doors?.some((d) => d.how === "list")) {
    const why = blockOfTrail(source.trail);
    const checkedAt = last ? last.startedAt : null;
    const error = last?.outcome === "error" ? shown(last.error) : null;
    if (why) return { state: "blocked", why, checkedAt, lastReachedAt, error };
    return source.doors?.some(isInterest) ? { state: "interest" } : { state: "needs_look", reason: "no_jobs_page", checkedAt, error };
  }
  if (!last) return { state: "unchecked" };
  const failure = pageError(last);
  if (last.outcome === "error" || failure !== null) {
    const why = blockOf(failure ?? "");
    const error = shown(failure ?? "");
    return why
      ? { state: "blocked", why, checkedAt: last.startedAt, lastReachedAt, error }
      : { state: "cant_reach", checkedAt: last.startedAt, lastReachedAt, error };
  }
  // A page the app was pointed at that lists nothing is not a company with nothing for you: it is a page the app cannot
  // use (a vendor's front page, a list that fills in some way the app cannot follow). Nothing on the board is a problem
  // on the first read as much as on the tenth.
  // The page itself says it lists no jobs (a "no posted jobs yet" line): an empty list, which is not a page the app
  // cannot use.
  if (boardSize(last) === 0 && last.how?.empty) return { state: "empty", checkedAt: last.startedAt };
  if (boardSize(last) === 0) {
    const said = last.how?.linkedin?.error;
    return { state: "needs_look", reason: "found_none", checkedAt: last.startedAt, error: said ? shown(said) : null };
  }
  const inPlaces = last.inPlaces ?? null;
  const stored = inPlaces ?? last.fetched;
  const openJobs = Math.min(stored, matching ? matching(last.startedAt) : stored);
  return { state: "working", openJobs, onBoard: last.fetched, board: last.board ?? null, inPlaces, setAside: stored - openJobs, checkedAt: last.startedAt };
}

// A company with no careers page has no discovery to speak of: whatever the store holds under its name is from an
// earlier follow of it, so its health comes from its runs alone.
export function companyHealth(store: Store, company: Pick<Company, "name"> & { careersUrl?: string | null }): CompanyHealth {
  const name = sourceName(company.name);
  const source = company.careersUrl === null ? null : getCompanySource(store, company.name);
  return healthOf(source, sourceRuns(store, name), (since) => matchingJobs(store, name, since));
}

// What is known of the careers page, for the rule that picks the source (source_choice.ts).
export function careersStateOf(health: CompanyHealth): CareersState {
  switch (health.state) {
    case "unchecked":
      return "unread";
    case "working":
      return "listed";
    case "empty":
      return "empty";
    case "interest":
      return "no_list";
    case "needs_look":
      return health.reason === "no_jobs_page" ? "no_list" : "empty";
    case "blocked":
    case "cant_reach":
      return "failed";
  }
}

// How the last read got its list, for the row: through which kind of rung and why, and whether the list may be longer
// than what was read. Null when the last read left no record (a reader, or a read from before the record).
export type ReadView = {
  via: Via; why: ViaWhy; pages: number | null; claimed: number | null; capped: "partial" | "round" | null;
  // Set when robots.txt asked tools to stay out and the page was read anyway, as the person allowed (where).
  robots: "settings" | "company" | null;
  // The list was asked for the person's places only (ReadHow.places): it holds no job of another place.
  places: boolean;
};

// What the last finished read says of LinkedIn, when it read it beside the careers page.
function linkedinOf(runs: readonly SourceRun[]): FollowedView["linkedin"] {
  const said = runs.findLast((r) => r.outcome !== null)?.how?.linkedin;
  return said ? { found: said.found, error: said.error } : null;
}

function readOf(runs: readonly SourceRun[]): ReadView | null {
  const how = runs.findLast((r) => r.outcome !== null)?.how;
  const found = how && howOf(how);
  return how && found
    ? { ...found, pages: how.pages ?? null, claimed: how.claimed ?? null, capped: how.capped ?? null, robots: how.robots?.by ?? null, places: how.places === "asked" }
    : null;
}

// A followed company as the Companies screen lists it. `inbox` counts the Inbox jobs that name it, whichever source
// found them: what a search for the company in the Inbox lists. `source` is which source is read for it and why
// (source_choice.ts): the careers page, and LinkedIn too when LinkedIn is on for it. `read` is how the last read
// got the list. `page` marks a careers page the app is not sure of (PageMark).
export type FollowedView = {
  name: string;
  // Null for a company followed on LinkedIn alone: it has no careers page, and LinkedIn is all it is read on.
  careersUrl: string | null;
  health: CompanyHealth;
  inbox: number;
  source: SourceChoice;
  read: ReadView | null;
  page: PageMark | null;
  // True when the person allowed reading this company despite its robots.txt (its own allowance, not the Settings switch).
  robotsAllowed: boolean;
  // The ways to register interest by hand that its careers site showed (a form or a mailbox), each done once or skipped.
  interest: InterestTask[];
  // The company's LinkedIn page, when it is known.
  linkedinUrl: string | null;
  // What LinkedIn gave in the last read when it was read beside the careers page: how many jobs, and what it said when
  // it failed (null when it answered). Null when that read did not include LinkedIn.
  linkedin: { found: number; error: string | null } | null;
  // Why the last full check held it back (rotation.ts), null when it read it or the company was read since.
  held: Hold | null;
};

// A careers page the app is not sure of, as the row marks it. `unsure`: tied to the company's own site, but no job list
// on it was confirmed; its jobs are shown. `held`: nothing ties it to the company, so it may be a namesake's; its new
// jobs (`waiting`) stay out of the Inbox until the user confirms the page or changes it. A page the finder confirmed, or
// the user's own link, has no mark. A company followed before the finder whose page discovery doubted by its name is
// marked unsure: an update never holds back jobs it already showed, so a page judged after it was followed is unsure
// even when the check doubts it. `doubt` is what the check doubts of the page, which its row says in words; null when
// nothing is doubted, and for a verdict from before doubts were kept.
export type PageMark = { state: "unsure" | "held"; host: string; waiting: number; doubt: Doubt | null };

export function pageMark(store: Store, name: string, careersUrl: string, source: CompanySource | null): PageMark | null {
  const host = new URL(careersUrl).host.replace(/^www\./, "");
  const page = getCareersPage(store, name);
  if (page && page.url === careersUrl) {
    if (page.origin === "owner" || page.state === "confirmed") return null;
    return page.state === "held" ? { state: "held", host, waiting: heldJobs(store, name), doubt: page.doubt } : { state: "unsure", host, waiting: 0, doubt: page.doubt };
  }
  return source && nameDoubt(source.trail) ? { state: "unsure", host, waiting: 0, doubt: null } : null;
}

// `url` is the form's page, or `mailto:<address>` for a mailbox. `state`: still to do, marked done, or skipped (the
// person will not act on it). Done wins over skipped.
export type InterestState = "todo" | "done" | "skipped";
export type InterestTask = { url: string; how: "form" | "mailbox"; label: string; program: Program; state: InterestState };

// One task per form (doors.ts formKey): a site's form found in two languages, or with and without its apply step, was
// stored as two doors before doors were kept once per form. The first is the task; a mark on either counts.
const interestTasks = (source: CompanySource | null, skipped: ReadonlySet<string>): InterestTask[] => {
  const doors = (source?.doors ?? []).flatMap((d) => (d.how === "form" || d.how === "mailbox" ? [{ ...d, how: d.how }] : []));
  const same = (url: string) => doors.filter((d) => formKey(d.url) === formKey(url));
  return doors
    .filter((d, i) => doors.findIndex((x) => formKey(x.url) === formKey(d.url)) === i)
    .map((d) => ({
      url: d.url, how: d.how, label: d.label, program: d.program,
      state: same(d.url).some((x) => x.doneAt !== null) ? "done" as const : same(d.url).some((x) => skipped.has(x.url)) ? "skipped" as const : "todo" as const,
    }));
};

export function followedViews(
  store: Store,
  followed: readonly Company[],
  { inbox, linkedinOn, skipped = new Set() }: { inbox: readonly { company: string | null }[]; linkedinOn: boolean; skipped?: ReadonlySet<string> },
): FollowedView[] {
  const match = companyMatcher(followed);
  const counts = new Map<string, number>();
  for (const job of inbox) {
    const company = match(job.company);
    if (company) counts.set(company.name, (counts.get(company.name) ?? 0) + 1);
  }
  return followed.map(({ name, careersUrl, robotsOverride, linkedinUrl, linkedinOff }) => {
    const source = careersUrl === null ? null : getCompanySource(store, name);
    // A company with no careers page is read on LinkedIn or not at all: with LinkedIn off, that is the row's problem.
    const health: CompanyHealth = careersUrl === null && !linkedinOn
      ? { state: "needs_look", reason: "linkedin_off", checkedAt: null, error: null }
      : companyHealth(store, { name, careersUrl });
    return {
      name,
      careersUrl,
      health,
      inbox: counts.get(name) ?? 0,
      source: chooseSource({ page: careersUrl !== null, careers: careersUrl === null ? "no_list" : careersStateOf(health), linkedinOn, linkedinOff: linkedinOff === true }),
      read: readOf(sourceRuns(store, sourceName(name))),
      page: careersUrl === null ? null : pageMark(store, name, careersUrl, source),
      robotsAllowed: robotsOverride !== null,
      interest: interestTasks(source, skipped),
      linkedinUrl: linkedinUrl ?? null,
      linkedin: linkedinOf(sourceRuns(store, sourceName(name))),
      held: heldBack(store, sourceName(name)),
    };
  });
}
