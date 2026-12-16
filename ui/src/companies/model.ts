// The Companies screen's rules, free of React and the DOM so tests can hold them: what a followed company's row
// says, which way out a problem offers, where a follow under way is shown, and how suggestions are grouped.
import { tagOf, type CompanySuggestion, type Followed, type RefreshRun, type Task } from "../lib/api.ts";
import { failureWhat } from "../../server/discover/failure.ts";
import { compareNames, type Lang } from "../lib/format.ts";
import type { MessageKey } from "../messages/index.ts";
import type { Doubt } from "../../server/discover/careers_check.ts";

type Health = Followed["health"];
type Hold = Followed["held"];
export type FollowTask = Extract<Task, { kind: "follow" }>;
export type RelinkTask = Extract<Task, { kind: "relink" }>;

// Why a company's careers page gives the app no jobs: it keeps the app out (robots, captcha, refused), it checks for a
// real browser and the Browser window setting does not allow one the person can see (needs_visible), no list of jobs
// was found at the link, the list came back empty after it had jobs, or the page did not answer. A company with no
// careers page has one problem of its own: LinkedIn, the only place it is read, is off. A read that ran out of time is
// `slow` when the app read it alone, and `busy` when it read other companies beside it, which may have been what was slow.
// The next check reads either again.
// A company read on LinkedIn alone whose search the check did not send, after the ones before it failed, is `not_sent`.
export type Problem = "robots" | "captcha" | "needs_visible" | "refused" | "no_page" | "found_none" | "no_answer" | "slow" | "busy" | "linkedin_off" | "not_sent";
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
  slow: { fixes: ["retry", "relink"], unread: false },
  busy: { fixes: ["retry"], unread: false },
  linkedin_off: { fixes: ["settings", "relink"], unread: true },
  not_sent: { fixes: ["retry"], unread: true },
};

// The problems of a careers page that turns the app's browser away, or never answers it, which the person's AI agent can
// still read in its own browser and hand over (bun run app import). Not robots.txt: reading against it is the person's
// own choice, which the row asks for first.
export const AGENT_CAN_READ: ReadonlySet<Problem> = new Set(["captcha", "refused", "no_answer"]);

function problemOf(health: Health): Extract<RowState, { kind: "problem" }> | null {
  switch (health.state) {
    case "blocked":
      return { kind: "problem", problem: health.why, lastReachedAt: health.lastReachedAt };
    case "needs_look":
      return { kind: "problem", problem: health.reason === "no_jobs_page" ? "no_page" : health.reason === "linkedin_off" ? "linkedin_off" : "found_none", lastReachedAt: null };
    case "cant_reach": {
      const what = failureWhat(health.error);
      const problem = what.kind === "not_sent" ? "not_sent" : what.kind !== "slow" ? "no_answer" : what.busy ? "busy" : "slow";
      return { kind: "problem", problem, lastReachedAt: health.lastReachedAt };
    }
    default:
      return null;
  }
}

// A sentence under a row's name: a message, with the number that picks its plural form when it has one.
export type Note = { key: MessageKey; n?: number; vars?: Record<string, string | number> };

// How the last read got its list, in words, when that changes what the person sees: a list asked for their places only,
// or a window they can see opening. How a page is read otherwise (a job system, a hidden browser) decides nothing for them.
function howNote(read: NonNullable<Followed["read"]>): Note | null {
  if (read.via === "reader" && read.places) return { key: "companies.how.reader.places" };
  return read.via === "window" ? { key: "companies.how.window" } : null;
}

// Which sources a company is read from, when it is not the usual careers page and LinkedIn: the careers page only
// (LinkedIn is off, or the person turned it off for this company), or LinkedIn only (it has no careers page).
export function sourceLine(company: Followed): MessageKey | null {
  if (company.careersUrl === null) return "companies.source.linkedin";
  return company.source.linkedin ? null : "companies.source.careers";
}

// How many jobs a read found and what became of them. With places chosen, only the jobs in them are kept: the row
// gives the board's own count beside them when it is known, and a board with jobs, none in the places, says just that.
// LinkedIn has no board: it gives the jobs in the places only.
function countsNote(health: Extract<Health, { state: "working" }>, onLinkedIn: boolean): Note {
  const vars = { kept: health.openJobs, aside: health.setAside };
  if (health.inPlaces === null) return { key: "companies.read.counts", n: health.onBoard, vars };
  if (onLinkedIn) return health.inPlaces === 0 ? { key: "companies.read.empty.linkedin" } : { key: "companies.read.places", n: health.inPlaces, vars };
  if (health.inPlaces === 0) return { key: "companies.read.nonePlaces", n: health.board ?? health.onBoard };
  if (health.board === null) return { key: "companies.read.places", n: health.inPlaces, vars };
  return { key: "companies.read.board", n: health.board, vars: { ...vars, places: health.inPlaces } };
}

// What a row can tell of its last read, for whoever asks (the status line's tooltip): how many jobs it listed and what
// became of them, how it was read when that matters, whether the list may be longer than what was read, and that
// LinkedIn did not answer. Problem rows say theirs in their own words, so they have none here.
export function readNotes(company: Followed): Note[] {
  const { health, read } = company;
  // A LinkedIn that failed while the careers page was read never hides the careers page's jobs; the row says so.
  // A search the check did not send says so: LinkedIn was never asked.
  const error = company.source.linkedin ? company.linkedin?.error : null;
  const linkedin: Note[] = error ? [{ key: failureWhat(error).kind === "not_sent" ? "companies.read.linkedinNotSent" : "companies.read.linkedinFailed" }] : [];
  if (health.state === "interest") return linkedin;
  // A company with no careers page is read on LinkedIn alone. When LinkedIn is off the problem line says it already.
  if (company.careersUrl === null) {
    if (health.state === "empty") return [{ key: "companies.read.empty.linkedin" }];
    if (health.state !== "working") return [];
    return [countsNote(health, true)];
  }
  // A careers page that says it lists no jobs is calm: the row says so.
  if (health.state === "empty") return [{ key: "companies.read.empty" }, ...linkedin];
  if (health.state !== "working") return [];
  // A held page's jobs wait out of the Inbox: none is for the person yet.
  const notes: Note[] = company.page?.state === "held" ? [] : [countsNote(health, false)];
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
export type Detail = { kind: "http"; status: number } | { kind: "raw"; text: string };
export function detailOf(company: Followed): Detail | null {
  const error = "error" in company.health ? company.health.error : null;
  if (!error) return null;
  const { kind, status } = failureWhat(error);
  if (kind === "http") return { kind, status: status! };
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

// ---- A to Z ----
// The list is in one order only, by name, so a row never moves when its state changes. Names group under their first
// letter: an Arabic name under its letter with the hamza forms of alif folded into alif, a Latin name under its base
// letter (accents folded), a name that starts with a digit under "#". The page's own script comes first: Arabic names
// then Latin ones in Arabic, Latin then Arabic in English; any other script, then "#", after them.
export const DIGITS = "#";
const ARABIC = /[؀-ۿݐ-ݿࢠ-ࣿﭐ-﷿ﹰ-﻿]/;
export type Script = "arab" | "latn" | "other";

export function letterOf(name: string): string {
  const first = [...name.trim()].find((c) => /[\p{L}\p{N}]/u.test(c));
  if (!first || /\p{N}/u.test(first)) return DIGITS;
  if (ARABIC.test(first)) return first.replace(/[أإآٱ]/, "ا");
  return first.normalize("NFD")[0]!.toUpperCase();
}

export const scriptOf = (letter: string): Script => (letter === DIGITS ? "other" : ARABIC.test(letter) ? "arab" : /^[A-Z]$/.test(letter) ? "latn" : "other");

const SCRIPTS: Record<Lang, Record<Script, number>> = { ar: { arab: 0, latn: 1, other: 2 }, en: { latn: 0, arab: 1, other: 2 } };

// Sorts by script, then by letter, then by the whole name, so each letter's names sit together whatever the collator
// makes of the forms a letter folds.
export function byName(lang: Lang): (a: string, b: string) => number {
  const compare = compareNames(lang);
  const rank = (letter: string) => (letter === DIGITS ? 3 : SCRIPTS[lang][scriptOf(letter)]);
  return (a, b) => {
    const [la, lb] = [letterOf(a), letterOf(b)];
    return rank(la) - rank(lb) || compare(la, lb) || compare(a, b) || (a < b ? -1 : a > b ? 1 : 0);
  };
}

export function aToZ<T extends { name: string }>(items: readonly T[], lang: Lang): T[] {
  const order = byName(lang);
  return [...items].sort((a, b) => order(a.name, b.name));
}

// Rows in A to Z order, cut where the first letter changes.
export function byLetter<T extends { company: Followed }>(rows: readonly T[]): { letter: string; script: Script; rows: T[] }[] {
  const groups: { letter: string; script: Script; rows: T[] }[] = [];
  for (const row of rows) {
    const letter = letterOf(row.company.name);
    const last = groups.at(-1);
    if (last?.letter === letter) last.rows.push(row);
    else groups.push({ letter, script: scriptOf(letter), rows: [row] });
  }
  return groups;
}

// ---- One row: two lines, one height ----
// Line two says one thing: the company being read, what went wrong with the action that fixes it, a careers page the
// app is not sure of, or when it was last looked at. The order below is which wins when several are true: a read under
// way, a new link that could not be read, a problem, a held page, a page from another site, then the calm states.
export type Line =
  | { kind: "looking"; what: "look" | "relink" }
  | { kind: "relinkFailed" }
  | { kind: "problem"; problem: Problem; fix: Fix; lastReachedAt: string | null }
  // `doubt`: what the check doubts of the page, said on line two; null for a verdict from before doubts were kept.
  | { kind: "held"; host: string; doubt: Doubt | null }
  // A page from another site, its jobs shown. `doubt`: what the check doubts of a page judged after it was followed,
  // said on line two like a held page's; null when nothing is doubted.
  | { kind: "from"; host: string; doubt: Doubt | null }
  | { kind: "interest" }
  // `held`: why the last full check left it out (server/rotation.ts). "later" waits for the next check; "failing" is read
  // once a day.
  | { kind: "new"; held: Hold }
  | { kind: "ok"; checkedAt: string; held: Hold };

export function lineOf(company: Followed, state: RowState, relinkFailed: boolean): Line {
  if (state.kind === "looking") return state;
  if (relinkFailed) return { kind: "relinkFailed" };
  if (state.kind === "problem") {
    const fixes = PROBLEMS[state.problem].fixes.filter((f) => f !== "allow" || !company.robotsAllowed);
    return { kind: "problem", problem: state.problem, fix: fixes[0] ?? "relink", lastReachedAt: state.lastReachedAt };
  }
  if (company.page?.state === "held") return { kind: "held", host: company.page.host, doubt: company.page.doubt };
  if (company.page?.state === "unsure") return { kind: "from", host: company.page.host, doubt: company.page.doubt };
  if (state.kind === "interest") return { kind: "interest" };
  if (state.kind === "new") return { kind: "new", held: company.held };
  return { kind: "ok", checkedAt: state.checkedAt, held: company.held };
}

// The rows that ask the person for something: a problem, a page held back, a new link that failed. A company the app was
// too busy to read asks nothing of them: the next check reads it.
// What a held page's row says, which site it doubts and why: line two's sentence and the fuller one behind it (`why`),
// and the names they carry (`site` the company's own site, `owner` the name a job site gives itself).
type DoubtKey = "untied" | "noSite" | "linkedin" | "owner" | "language" | "signin" | "board" | "programme";
export function doubtSaid(doubt: Doubt | null): { key: MessageKey; why: MessageKey | null; vars: { site?: string; owner?: string } } {
  const said = (k: DoubtKey, vars: { site?: string; owner?: string } = {}) => ({ key: `companies.page.doubt.${k}` as const, why: `companies.page.why.${k}` as const, vars });
  if (!doubt) return { key: "companies.page.held", why: null, vars: {} };
  switch (doubt.kind) {
    case "untied":
      return doubt.site ? said("untied", { site: doubt.site }) : said("noSite");
    case "linkedin":
      return said("linkedin", { site: doubt.site });
    case "owner":
      return doubt.owner ? said("owner", { owner: doubt.owner }) : said("language");
    case "signin":
    case "board":
    case "programme":
      return said(doubt.kind);
  }
}

export const needsAttention = (line: Line): boolean => (line.kind === "problem" && line.problem !== "busy") || line.kind === "held" || line.kind === "relinkFailed";

// The rows the next check reads with nothing asked of the person: left out of the last check, or one it had no time for.
const waits = (line: Line): boolean => ((line.kind === "new" || line.kind === "ok") && line.held === "later") || (line.kind === "problem" && line.problem === "busy");

// What sits at the end of line one, before the "..." menu: the company's jobs in the Inbox, "nothing for you" for one read
// well with none, or Look now for one never looked at. A held page's jobs are kept out of the Inbox, so it says nothing
// there, and a row being read keeps its count.
export type End = { kind: "jobs"; n: number } | { kind: "nothing" } | { kind: "look" } | { kind: "none" };
export function endOf(company: Followed, state: RowState): End {
  if (company.inbox > 0) return { kind: "jobs", n: company.inbox };
  if (state.kind === "ok" && company.page?.state !== "held") return { kind: "nothing" };
  return state.kind === "new" ? { kind: "look" } : { kind: "none" };
}

// The line beside the count, from what the rows say: how many companies need the person (it can be pressed to show only
// them), how many wait for the next check, how many were never looked at, or that all is well. Nothing while every other
// row is still being read.
export function summary(lines: readonly Line[]): { key: MessageKey; n?: number; attention?: true } | null {
  if (lines.length === 0) return null;
  const attention = lines.filter(needsAttention).length;
  if (attention) return { key: "companies.summary.problems", n: attention, attention: true };
  const later = lines.filter(waits).length;
  if (later) return { key: "companies.summary.later", n: later };
  const fresh = lines.filter((l) => l.kind === "new").length;
  if (fresh) return { key: "companies.summary.new", n: fresh };
  return lines.some((l) => l.kind === "looking") ? null : { key: "companies.summary.ok" };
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
// and led to no careers page. `no_fit`: the pages a description's search found name no company that fits. `ai_failed`:
// the AI did not answer. `search_refused`: the web search turned the app away, so nothing is known yet.
// `describe_refused`: the same for a description. `page_unread`: no page could be read for a description. Anything
// else is `stopped`.
const FAILURES = ["not_found", "not_found_linkedin", "only_linkedin", "posting", "no_fit", "ai_failed", "search_refused", "describe_refused", "page_unread"] as const;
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
