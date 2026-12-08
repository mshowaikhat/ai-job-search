// The Companies screen's rules, free of React and the DOM so tests can hold them: what a followed company's row
// says, which way out a problem offers, where a follow under way is shown, and how suggestions are grouped.
import { tagOf, type CompanySuggestion, type Followed, type RefreshRun, type Task } from "../lib/api.ts";
import { failureWhat } from "../../server/discover/failure.ts";
import type { MessageKey } from "../messages/index.ts";

type Health = Followed["health"];
export type FollowTask = Extract<Task, { kind: "follow" }>;
export type RelinkTask = Extract<Task, { kind: "relink" }>;

// Why a company's careers page gives the app no jobs: it keeps the app out (robots, captcha, refused), it checks for a
// real browser and the Browser window setting does not allow one the person can see (needs_visible), no list of jobs
// was found at the link, the list came back empty after it had jobs, or the page did not answer. A company with no
// careers page has one problem of its own: LinkedIn, the only place it is read, is off.
export type Problem = "robots" | "captcha" | "needs_visible" | "refused" | "no_page" | "found_none" | "no_answer" | "linkedin_off";
// The ways out of a problem: read it again, give the app another link, open the page and look by hand, or change a
// setting (the Browser window, or LinkedIn on in Settings).
export type Fix = "retry" | "relink" | "open" | "allow" | "settings";

// One row's state. A row is being read (`looking`: a look under way, or its new link), reads well, has not been
// looked at yet, or has a problem.
export type RowState =
  | { kind: "looking"; what: "look" | "relink" }
  | { kind: "ok"; checkedAt: string }
  // No job list, only a way to register interest by hand: calm, not a problem.
  | { kind: "interest" }
  | { kind: "new" }
  | { kind: "problem"; problem: Problem; lastReachedAt: string | null };

// What each problem offers, the first as the main way out, and whether "no jobs are found from it" is true of it:
// a page that listed no jobs was still read.
export const PROBLEMS: Record<Problem, { fixes: readonly [Fix, ...Fix[]]; unread: boolean }> = {
  robots: { fixes: ["allow", "relink", "open"], unread: true },
  captcha: { fixes: ["relink", "open"], unread: true },
  needs_visible: { fixes: ["settings", "retry", "open"], unread: true },
  refused: { fixes: ["retry", "relink"], unread: true },
  no_page: { fixes: ["relink"], unread: true },
  found_none: { fixes: ["relink", "retry"], unread: false },
  no_answer: { fixes: ["retry", "relink"], unread: true },
  linkedin_off: { fixes: ["settings", "relink"], unread: true },
};

function problemOf(health: Health): Extract<RowState, { kind: "problem" }> | null {
  switch (health.state) {
    case "blocked":
      return { kind: "problem", problem: health.why, lastReachedAt: health.lastReachedAt };
    case "needs_look":
      return { kind: "problem", problem: health.reason === "no_jobs_page" ? "no_page" : health.reason === "linkedin_off" ? "linkedin_off" : "found_none", lastReachedAt: null };
    case "cant_reach":
      return { kind: "problem", problem: "no_answer", lastReachedAt: health.lastReachedAt };
    default:
      return null;
  }
}

// A sentence under a row's name: a message, with the number that picks its plural form when it has one.
export type Note = { key: MessageKey; n?: number; vars?: Record<string, string | number> };

// How the last read got its list, in words, when that is worth saying: a plain request is what is expected, so only a
// read that needed more is told.
function howNote(read: NonNullable<Followed["read"]>): Note | null {
  switch (read.via) {
    case "reader":
      // Asked for the person's places only, it lists far fewer than the board holds: the row says why.
      return { key: read.places ? "companies.how.reader.places" : "companies.how.reader" };
    case "plain":
      return null;
    case "browser":
      return { key: read.why === "needs_js" ? "companies.how.browser.needs_js" : read.why === "refused" ? "companies.how.browser.refused" : "companies.how.browser.again" };
    case "window":
      return { key: "companies.how.window" };
  }
}

// The one line that says which sources a row is read from: the careers page and LinkedIn, the careers page only (LinkedIn
// is off, or the person turned it off for this company), or LinkedIn only (the company has no careers page).
export function sourceLine(company: Followed): MessageKey {
  if (company.careersUrl === null) return "companies.source.linkedin";
  return company.source.linkedin ? "companies.source.both" : "companies.source.careers";
}

// What a row says of its last read, beyond the line under the name: how many jobs it listed and what became of them,
// how it was read, whether the list may be longer than what was read, and that LinkedIn did not answer. Which sources are
// read is the source line's (sourceLine), not said again here. Problem rows say theirs in their own words, so they have
// none here.
export function readNotes(company: Followed): Note[] {
  const { health, read } = company;
  // A LinkedIn that failed while the careers page was read never hides the careers page's jobs; the row says so.
  const linkedin: Note[] = company.source.linkedin && company.linkedin?.error ? [{ key: "companies.read.linkedinFailed" }] : [];
  // A site that only takes a profile has no list to read: LinkedIn, when it is read, is where its jobs come from.
  if (health.state === "interest") return company.source.linkedin ? [{ key: "companies.cover.linkedin" }, ...linkedin] : [];
  // A company with no careers page is read on LinkedIn alone. When LinkedIn is off the problem line says it already.
  if (company.careersUrl === null) {
    if (health.state === "empty") return [{ key: "companies.read.empty.linkedin" }];
    if (health.state !== "working") return [];
    return [{ key: "companies.read.counts", n: health.onBoard, vars: { kept: health.openJobs, aside: health.setAside } }];
  }
  // A careers page that says it lists no jobs is calm: the row says so.
  if (health.state === "empty") return [{ key: "companies.read.empty" }, ...linkedin];
  if (health.state !== "working") return [];
  // A held page's jobs wait out of the Inbox: none is for the person yet, and the held line's waiting count says how many.
  const notes: Note[] = company.page?.state === "held" ? [] : [{ key: "companies.read.counts", n: health.onBoard, vars: { kept: health.openJobs, aside: health.setAside } }];
  const how = read && howNote(read);
  if (how) notes.push(how);
  // A careers page asked for the person's places through its own filter lists only theirs: the row says why.
  if (read?.places && read.via !== "reader") notes.push({ key: "companies.how.list.places" });
  if (read?.robots) notes.push({ key: read.robots === "company" ? "companies.robots.read.company" : "companies.robots.read.settings" });
  if (read?.capped === "partial") {
    notes.push(read.claimed != null ? { key: "companies.cap.claimed", n: read.claimed } : { key: "companies.cap.more" });
  } else if (read?.capped === "round") {
    notes.push({ key: "companies.cap.round", n: health.onBoard });
  }
  return [...notes, ...linkedin];
}

// What the last failed read adds to the row's own words for the problem, or null when those words are all there is. The
// engine writes its errors in its own English ("run /add-ats for X"), so a known one is never shown as it is: the row
// already says what it means, and a status from the site is told in a plain sentence. Only an error no sentence is
// true of is shown as it came, labelled as technical detail and not as what the page said.
export type Detail = { kind: "http"; status: number } | { kind: "slow" } | { kind: "raw"; text: string };
export function detailOf(company: Followed): Detail | null {
  const error = "error" in company.health ? company.health.error : null;
  if (!error) return null;
  const { kind, status } = failureWhat(error);
  if (kind === "http") return { kind, status: status! };
  if (kind === "slow") return { kind };
  return kind === "other" ? { kind: "raw", text: error } : null;
}

const running = (task: Task | undefined) => !!task && task.finished === null;

// The source a check reads a followed company as (server/discover/company.ts).
const sourceOf = (name: string) => `company:${name}`;

export const relinkKey = (name: string) => `relink:${name}`;

export function rowState(company: Followed, { refresh, tasks }: { refresh: RefreshRun | null | undefined; tasks: readonly Task[] }): RowState {
  if (running(tasks.find((t) => t.key === relinkKey(company.name)))) return { kind: "looking", what: "relink" };
  const source = refresh && !refresh.finished ? refresh.sources.find((s) => s.source === sourceOf(company.name)) : undefined;
  if (source && source.state !== "done") return { kind: "looking", what: "look" };
  const { health } = company;
  if (health.state === "working" || health.state === "empty") return { kind: "ok", checkedAt: health.checkedAt };
  if (health.state === "interest") return { kind: "interest" };
  return problemOf(health) ?? { kind: "new" };
}

// Companies that need the person first, then the ones not looked at yet, then the rest; each in the list's own order.
const RANK: Record<Health["state"], number> = { blocked: 0, needs_look: 0, cant_reach: 0, unchecked: 1, working: 2, empty: 2, interest: 2 };

export function inOrder(companies: readonly Followed[]): Followed[] {
  return companies.map((c, i) => ({ c, i })).sort((a, b) => RANK[a.c.health.state] - RANK[b.c.health.state] || a.i - b.i).map(({ c }) => c);
}

// The line beside the count, from what the rows say: how many companies need the person, how many were never
// looked at, or that all is well. Nothing while every row without a problem is still being read.
export function summary(rows: readonly RowState[]): { key: MessageKey; n?: number } | null {
  if (rows.length === 0) return null;
  const of = (kind: RowState["kind"]) => rows.filter((r) => r.kind === kind).length;
  if (of("problem")) return { key: "companies.summary.problems", n: of("problem") };
  if (of("new")) return { key: "companies.summary.new", n: of("new") };
  return of("looking") ? null : { key: "companies.summary.ok" };
}

// What a person typed into "Follow a company": a web address with or without its https://, or a name.
export function asQuery(typed: string): { query: string; link: boolean } {
  const text = typed.trim();
  if (/^https?:\/\//i.test(text)) return { query: text, link: true };
  if (/^[^\s/]+\.[a-z]{2,}(?:[/?#]\S*)?$/i.test(text)) return { query: `https://${text}`, link: true };
  return { query: text, link: false };
}

// The server keys a follow by what was asked for, in lower case, so a second press joins the first.
export const followKey = (query: string) => `follow:${query.toLowerCase()}`;
export const isLink = (task: FollowTask) => /^follow:https?:\/\//.test(task.key);
// What a suggestion is followed by: its careers link when the search found one, else its name.
export const suggestionQuery = (s: CompanySuggestion) => s.careersUrl ?? s.name;

// Why a task ended badly, as the page words it. `files`: the companies file is broken. `not_found`: no careers page
// was found for the name. `not_found_linkedin`: the same, and LinkedIn is on, so the company can be followed there
// instead. `only_linkedin`: the same, and its site links only to LinkedIn. `posting`: the link was one job's posting
// and led to no careers page. `no_fit`: the AI found no company for a description. `ai_failed`: the AI did not
// answer. `search_refused`: the web search turned the app away, so nothing is known yet. Anything else is `stopped`.
const FAILURES = ["not_found", "not_found_linkedin", "only_linkedin", "posting", "no_fit", "ai_failed", "search_refused"] as const;
export type Failure = (typeof FAILURES)[number] | "files" | "stopped";
export function failureOf(code: string | null): Failure {
  return (FAILURES as readonly (string | null)[]).includes(code) ? (code as Failure) : code === "bad_files" ? "files" : "stopped";
}

// The companies a description found, while the person has not picked from them yet.
export type FollowChoices = Extract<Extract<FollowTask["finished"], { ok: true }>["result"], { kind: "choices" }>;
export function choicesOf(task: FollowTask): FollowChoices | null {
  return task.finished?.ok && task.finished.result.kind === "choices" ? task.finished.result : null;
}

// Whether a failed follow offers to follow the company on LinkedIn instead.
export const offersLinkedIn = (failure: Failure): boolean => failure === "not_found_linkedin" || failure === "only_linkedin";

// The name a follow on LinkedIn alone is started with: what the person typed (a name, never a link).
export const linkedinOnlyName = (task: FollowTask) => task.subject ?? task.key.slice("follow:".length);

// The follows shown as rows of their own at the top of the list: under way, failed, or a description's companies to
// pick from, until dismissed. A follow started from a suggestion is shown on that suggestion instead, and one that
// worked is the company's own row.
export function pendingFollows(tasks: readonly Task[], { suggestions, dismissed }: { suggestions: readonly CompanySuggestion[]; dismissed: ReadonlySet<string> }): FollowTask[] {
  const onSuggestion = new Set(suggestions.map((s) => followKey(suggestionQuery(s))));
  return tasks
    .filter((t): t is FollowTask => t.kind === "follow" && !onSuggestion.has(t.key))
    .filter((t) => t.finished === null || ((!t.finished.ok || choicesOf(t)) && !dismissed.has(tagOf(t))))
    .sort((a, b) => b.id - a.id);
}

// Where a suggestion's own follow stands.
export type SuggestionState = { kind: "idle" } | { kind: "following" } | { kind: "failed"; failure: Failure; task: FollowTask };
export function suggestionState(s: CompanySuggestion, tasks: readonly Task[], dismissed: ReadonlySet<string>): SuggestionState {
  const task = tasks.find((t): t is FollowTask => t.kind === "follow" && t.key === followKey(suggestionQuery(s)));
  if (!task) return { kind: "idle" };
  if (task.finished === null) return { kind: "following" };
  // A follow that worked took the company off the suggestions. One listed again was unfollowed since (an Undo), so
  // it can be followed again.
  if (task.finished.ok || dismissed.has(tagOf(task))) return { kind: "idle" };
  return { kind: "failed", failure: failureOf(task.finished.code), task };
}

// A register-interest task in the person's words: what kind of door it is, and where it leads (the mailbox's address,
// or the host of the form's page). Several tasks of one followed company are told apart by these, not by its name.
export type InterestTask = Followed["interest"][number];
export type DoorKind = "email" | "form" | "talent" | "graduate" | "internship" | "tamheer";
const TALENT = /talent[\s_-]*(?:network|community|pool)|مجتمع المواهب|شبكة المواهب/i;
export function doorView(task: Pick<InterestTask, "how" | "url" | "label" | "program">): { kind: DoorKind; where: string } {
  if (task.how === "mailbox") return { kind: "email", where: task.url.replace(/^mailto:/i, "") };
  const where = URL.canParse(task.url) ? new URL(task.url).hostname.replace(/^www\./, "") : task.url;
  if (task.program !== "jobs") return { kind: task.program, where };
  return { kind: TALENT.test(`${task.label} ${task.url}`) ? "talent" : "form", where };
}

// What a change to a task sends: a task still to do is marked done or skipped, and one done or skipped is put back to do.
export function interestChange(task: InterestTask, next: InterestTask["state"]): { done: boolean } | { skipped: boolean } {
  if (next === "done") return { done: true };
  if (next === "skipped") return { skipped: true };
  return task.state === "done" ? { done: false } : { skipped: false };
}

// Suggestions in two parts: companies with open jobs in the roles the person looks for, and the rest.
export function suggestionGroups(suggestions: readonly CompanySuggestion[]): { matching: CompanySuggestion[]; others: CompanySuggestion[] } {
  return { matching: suggestions.filter((s) => s.matches > 0), others: suggestions.filter((s) => s.matches === 0) };
}

// The search for suggestions: never run, under way (with what the last one found, if any), done, or failed.
export type SearchTask = Extract<Task, { kind: "suggest" }>;
export type SearchState = { kind: "idle" } | { kind: "working"; startedAt: string } | { kind: "failed"; failure: Failure; error: string; task: SearchTask };
export function searchState(tasks: readonly Task[], dismissed: ReadonlySet<string>): SearchState {
  const task = tasks.find((t): t is SearchTask => t.kind === "suggest");
  if (!task) return { kind: "idle" };
  if (task.finished === null) return { kind: "working", startedAt: task.startedAt };
  if (task.finished.ok || dismissed.has(tagOf(task))) return { kind: "idle" };
  return { kind: "failed", failure: failureOf(task.finished.code), error: task.finished.error, task };
}
