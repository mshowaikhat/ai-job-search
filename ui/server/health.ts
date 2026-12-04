// How well each followed company is being read, from what the store already records: how discovery last found it
// (company_sources) and the company's refresh runs (source_runs). Read-only.
import { companyMatcher, type Company } from "./companies.ts";
import { getCompanySource, matchingJobs, sourceRuns, type CompanySource, type SourceRun, type Store } from "./db/index.ts";
import { blockOf, blockOfTrail, sourceName, type Block } from "./discover/company.ts";
import { nameDoubt } from "./discover/discover.ts";
import { isInterest, type Program } from "./discover/doors.ts";
import { howOf, type Via, type ViaWhy } from "./fetch/read.ts";
import { chooseSource, type CareersState, type SourceChoice } from "./source_choice.ts";

// `unchecked`: followed, not read yet. `working`: the last read listed jobs. `empty`: the page loaded and says it lists no
// jobs right now, which is no problem, only a list with nothing on it. `needs_look`: the page answers but lists
// no jobs, or no list of jobs was found at it, and a better careers link fixes it. `blocked`: the careers page turned
// the app away (`why`), which trying again does not fix. `cant_reach`: the last read failed some other way; trying
// again may be enough. Times are ISO strings: when that read started. `error` is what the last read said when it
// failed, so the page can show it.
//
// A read is counted three ways. `onBoard` is every posting it read, and is what health is judged on: boards are read
// whole, with no date window, so a zero means the page listed nothing, which on the first read or the tenth is a page
// the app cannot use. `openJobs` is the ones that pass the user's hard filters and the title gate: what the user would
// see. `setAside` is the rest, which are stored and listed in the Inbox's set-aside list with their reason.
export type CompanyHealth =
  | { state: "unchecked" }
  | { state: "working"; openJobs: number; onBoard: number; setAside: number; checkedAt: string }
  | { state: "empty"; checkedAt: string }
  // The site has no job list, only a form or a mailbox to register interest: no problem, a task for the person (`interest`).
  | { state: "interest" }
  | { state: "needs_look"; reason: "no_jobs_page" | "found_none"; checkedAt: string | null; error: string | null }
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
  if (last.fetched === 0 && last.how?.empty) return { state: "empty", checkedAt: last.startedAt };
  if (last.fetched === 0) {
    const said = last.how?.linkedin?.error;
    return { state: "needs_look", reason: "found_none", checkedAt: last.startedAt, error: said ? shown(said) : null };
  }
  const openJobs = Math.min(last.fetched, matching ? matching(last.startedAt) : last.fetched);
  return { state: "working", openJobs, onBoard: last.fetched, setAside: last.fetched - openJobs, checkedAt: last.startedAt };
}

export function companyHealth(store: Store, company: Pick<Company, "name">): CompanyHealth {
  const name = sourceName(company.name);
  return healthOf(getCompanySource(store, company.name), sourceRuns(store, name), (since) => matchingJobs(store, name, since));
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
};

function readOf(runs: readonly SourceRun[]): ReadView | null {
  const how = runs.findLast((r) => r.outcome !== null)?.how;
  const found = how && howOf(how);
  return how && found ? { ...found, pages: how.pages ?? null, claimed: how.claimed ?? null, capped: how.capped ?? null, robots: how.robots?.by ?? null } : null;
}

// A followed company as the Companies screen lists it. `inbox` counts the Inbox jobs that name it, whichever source
// found them: what a search for the company in the Inbox lists. `source` is which source is read for it and why
// (source_choice.ts): the careers page, and LinkedIn too when the page cannot be listed. `read` is how the last read
// got the list. `doubt` holds what the careers site called itself when it was found by the company's name and
// discovery was not sure it is that company's.
export type FollowedView = {
  name: string;
  careersUrl: string;
  health: CompanyHealth;
  inbox: number;
  source: SourceChoice;
  read: ReadView | null;
  doubt: string[] | null;
  // True when the person allowed reading this company despite its robots.txt (its own allowance, not the Settings switch).
  robotsAllowed: boolean;
  // The ways to register interest by hand that its careers site showed (a form or a mailbox), each done once.
  interest: InterestTask[];
};

// `url` is the form's page, or `mailto:<address>` for a mailbox. `done`: the person marked it done.
export type InterestTask = { url: string; how: "form" | "mailbox"; label: string; program: Program; done: boolean };

const interestTasks = (source: CompanySource | null): InterestTask[] =>
  (source?.doors ?? []).flatMap((d) => (d.how === "form" || d.how === "mailbox" ? [{ url: d.url, how: d.how, label: d.label, program: d.program, done: d.doneAt !== null }] : []));

export function followedViews(
  store: Store,
  followed: readonly Company[],
  { inbox, linkedinOn }: { inbox: readonly { company: string | null }[]; linkedinOn: boolean },
): FollowedView[] {
  const match = companyMatcher(followed);
  const counts = new Map<string, number>();
  for (const job of inbox) {
    const company = match(job.company);
    if (company) counts.set(company.name, (counts.get(company.name) ?? 0) + 1);
  }
  return followed.map(({ name, careersUrl, robotsOverride }) => {
    const source = getCompanySource(store, name);
    const health = companyHealth(store, { name });
    return {
      name,
      careersUrl,
      health,
      inbox: counts.get(name) ?? 0,
      source: chooseSource(careersStateOf(health), linkedinOn),
      read: readOf(sourceRuns(store, sourceName(name))),
      doubt: source ? nameDoubt(source.trail) : null,
      robotsAllowed: robotsOverride !== null,
      interest: interestTasks(source),
    };
  });
}
