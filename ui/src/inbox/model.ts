// The Inbox's rules, free of React and the DOM so tests can hold them: how the list is sectioned and searched, where
// each job's score stands, why a job was set aside, and which job opens after one leaves.
import type { EmploymentType } from "../../server/choices.ts";
import { employmentTypeOf } from "../../server/filters.ts";
import { stageOf } from "../../server/relevance.ts";
import { fold, foundInLook, matches, newInLook } from "../../server/search.ts";
import { nameKey, placeOf, samePlaceName } from "../../server/text.ts";
import type { InfiniteData } from "@tanstack/react-query";
import type { Activity, Status, AsideCount, AsideFilter, AsidePage, FailReason, Filters, InboxEntry, InboxGroups, InboxView, LastLook, ScoringQueue, ScoringRun, SkipReason } from "../lib/api.ts";
import type { Vars } from "../lib/i18n.tsx";
import type { MessageKey } from "../messages/index.ts";
import { daysUntil } from "../tracker/model.ts";

export type Fit = NonNullable<InboxEntry["score"]>["fit"];

// What the line over the list calls the jobs still to score. A Find that scored up to its per-check limit and left some
// queued ended well, so the rest are more waiting to be scored; otherwise they are not scored yet.
export function toScoreKey(activity: Activity | undefined): "inbox.moreWaiting" | "inbox.notScored" {
  const limited = activity?.phase === "done" && activity.ok && !activity.stopped && activity.scored > 0 && activity.remaining > 0;
  return limited ? "inbox.moreWaiting" : "inbox.notScored";
}
export type GroupKey = keyof InboxGroups;

const dayStart = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();

// The main group in two parts: jobs found today, and the rest. Each keeps the server's order.
export function sections(main: readonly InboxEntry[], now: Date): { today: InboxEntry[]; earlier: InboxEntry[] } {
  const start = dayStart(now);
  return { today: main.filter((j) => new Date(j.firstSeen).getTime() >= start), earlier: main.filter((j) => new Date(j.firstSeen).getTime() < start) };
}

// Where each job stood in the list when its order was last decided: the server's order, flattened across the groups.
export type HeldOrder = ReadonlyMap<string, number>;
export const holdOf = (groups: InboxGroups): HeldOrder => new Map(allJobs(groups).map((j, i) => [j.id, i]));

// The list in the order it had when `held` was taken, so a row never moves under the person while they read: a score
// arriving, or a job being read, leaves every row where it was. A job the held order does not know (one just found,
// or one brought back) goes in after the job the server puts before it, so it still lands near its own place. A job
// that moved to another group keeps its place among that group's jobs.
export function holdOrder(groups: InboxGroups, held: HeldOrder | null): InboxGroups {
  if (!held) return groups;
  const keep = (list: InboxEntry[]) => {
    let after = -1;
    let step = 0;
    const placed = list.map((job) => {
      const at = held.get(job.id);
      if (at !== undefined) {
        after = at;
        step = 0;
        return { job, at, step: 0 };
      }
      return { job, at: after, step: ++step };
    });
    return placed.sort((a, b) => a.at - b.at || a.step - b.step).map((p) => p.job);
  };
  return { main: keep(groups.main), unscored: keep(groups.unscored), lower: keep(groups.lower), setAside: keep(groups.setAside) };
}

export { fold, matches };

// What the programmes filter shows: one kind of programme, or both.
export type ProgramOnly = NonNullable<InboxEntry["program"]> | "programs";
export const PROGRAM_ONLY: readonly ProgramOnly[] = ["graduate", "tamheer", "programs"];
const isOnly = (job: InboxEntry, only: ProgramOnly) => (only === "programs" ? job.program !== null : job.program === only);

// Only the programmes `only` names, in every group: the list while the filter is on.
export const programsOnly = (groups: InboxGroups, only: ProgramOnly): InboxGroups => ({
  main: groups.main.filter((j) => isOnly(j, only)), unscored: groups.unscored.filter((j) => isOnly(j, only)), lower: groups.lower.filter((j) => isOnly(j, only)), setAside: groups.setAside.filter((j) => isOnly(j, only)),
});

// Only what the last look found; the server has narrowed Set aside to it already.
export const lookOnly = (groups: InboxGroups, look: LastLook | null): InboxGroups => ({
  main: groups.main.filter((j) => foundInLook(j, look)), unscored: groups.unscored.filter((j) => foundInLook(j, look)), lower: groups.lower.filter((j) => foundInLook(j, look)), setAside: groups.setAside,
});

// Whether the rows are in the same order in both.
export const sameOrder = (a: readonly InboxEntry[], b: readonly InboxEntry[]) => a.length === b.length && a.every((j, i) => j.id === b[i]!.id);

// A closing date this close is worth a row's room.
export const CLOSES_SOON_DAYS = 14;

// What a row says of a job's closing date: the days left while it is CLOSES_SOON_DAYS away or nearer, or that it has
// passed. Null when the posting states none or it is further off.
export function closing(job: Pick<InboxEntry, "closesOn">, now: Date): { kind: "open"; days: number } | { kind: "closed" } | null {
  if (!job.closesOn) return null;
  const days = daysUntil(job.closesOn, now);
  if (days < 0) return { kind: "closed" };
  return days <= CLOSES_SOON_DAYS ? { kind: "open", days } : null;
}

export function search(groups: InboxGroups, query: string): InboxGroups {
  if (!fold(query)) return groups;
  return { main: groups.main.filter((j) => matches(j, query)), unscored: groups.unscored.filter((j) => matches(j, query)), lower: groups.lower.filter((j) => matches(j, query)), setAside: groups.setAside.filter((j) => matches(j, query)) };
}

// Where a job's score stands, shown in place on its row and in its pane.
export type ScoreState =
  | { kind: "scored"; fit: Fit; score: number }
  | { kind: "scoring" }
  | { kind: "queued" }
  // No posting text: the search under way still reads it ("now"), the next one does ("next"), or none will (null).
  | { kind: "waiting_text"; read: "now" | "next" | null }
  | { kind: "failed"; reason: FailReason }
  // No score and nothing under way: "Score now" starts one.
  | { kind: "none" };

// Whether a search is going, here or in another program, whose step that reads the posting texts is under way or still to come.
export const readsTexts = (status: Pick<Status, "activity" | "elsewhere"> | null | undefined): boolean =>
  [status?.activity.phase, status?.elsewhere?.phase].some((phase) => phase === "checking" || phase === "titles" || phase === "reading");

// `kept` is a job in the Tracker: its posting is read whatever group the Inbox would give it. A scored job asked to be
// scored again shows the run until its new score is in.
export function scoreState(job: InboxEntry, queue: ScoringQueue | undefined, run: ScoringRun | null | undefined, reading: boolean, kept = false): ScoreState {
  const live = run && !run.finished ? run.states[job.id] : undefined;
  if (live === "scoring" || live === "queued") return { kind: live };
  if (job.score) return { kind: "scored", fit: job.score.fit, score: job.score.score };
  const failed = queue?.failed.find((f) => f.id === job.id);
  if (failed) return { kind: "failed", reason: failed.reason };
  if (live === "failed") return { kind: "failed", reason: "failed" };
  if ((kept || job.group !== "set_aside") && job.text.state !== "ready") return { kind: "waiting_text", read: job.text.state !== "waiting" ? null : reading ? "now" : "next" };
  return { kind: "none" };
}

// Why a job was set aside, in plain words: the message and what fills it.
export function asideReason(job: Pick<InboxEntry, "setAside">): { key: MessageKey; vars?: Vars } | null {
  const aside = job.setAside;
  if (!aside) return null;
  switch (aside.kind) {
    case "filter":
      return { key: `aside.filter.${aside.filters[0]!}` };
    case "rule":
      if (aside.field === "type") return { key: `aside.rule.type.${aside.term as EmploymentType}` };
      return { key: `aside.rule.${aside.field}`, vars: { term: aside.term } };
    case "low_score":
      return { key: "aside.lowScore" };
    case "veto":
      return { key: `aside.veto.${aside.gates[0]!}` };
    case "removed":
      return { key: "aside.removed" };
    case "years":
      return { key: "aside.years" };
    case "off_target":
      if (aside.why.code === "left_out" && aside.why.term) return { key: "aside.leftOut", vars: { term: aside.why.term } };
      if (aside.why.code === "stage" && aside.why.term) return { key: "aside.stage", vars: { term: aside.why.term } };
      if (aside.why.code === "other_field" && aside.why.term) return { key: "aside.otherField", vars: { term: aside.why.term } };
      if (aside.why.code === "not_a_job") return { key: "aside.notJob" };
      if (aside.why.code === "student_only") return { key: "aside.student" };
      if (aside.why.code === "program_off") return { key: "aside.program" };
      if (aside.why.code === "tamheer_off") return { key: "aside.tamheer" };
      if (aside.why.code === "judged_drop") return { key: "aside.judged" };
      return { key: "aside.noMatch" };
  }
}

// The same reason in two or three words, for the end of a list row. Where the job says how or what it is ("Remote",
// "Contract"), that word is the reason.
export function asideLabel(job: InboxEntry): { key: MessageKey; vars?: Vars } | null {
  const aside = job.setAside;
  if (!aside) return null;
  switch (aside.kind) {
    case "filter": {
      const filter = aside.filters[0]!;
      if (filter === "work_mode" && job.workMode) return { key: `work.${job.workMode}` };
      if (filter === "employment_type" && job.employmentType) return { key: `type.${job.employmentType}` };
      return { key: `aside.row.${filter}` };
    }
    case "rule":
      return { key: "aside.row.rule" };
    case "low_score":
      return { key: "aside.lowScore" };
    case "veto":
      return { key: `aside.row.veto.${aside.gates[0]!}` };
    case "removed":
      return { key: "aside.removed" };
    case "years":
      return { key: "aside.row.years" };
    case "off_target":
      if (aside.why.code === "left_out" && aside.why.term) return { key: "aside.row.leftOut", vars: { term: aside.why.term } };
      if (aside.why.code === "stage" && aside.why.term) return { key: "aside.row.stage", vars: { term: aside.why.term } };
      if (aside.why.code === "other_field" && aside.why.term) return { key: "aside.row.otherField", vars: { term: aside.why.term } };
      if (aside.why.code === "not_a_job") return { key: "aside.row.notJob" };
      if (aside.why.code === "student_only") return { key: "aside.row.student" };
      if (aside.why.code === "program_off") return { key: "aside.row.program" };
      if (aside.why.code === "tamheer_off") return { key: "aside.row.tamheer" };
      if (aside.why.code === "judged_drop") return { key: "aside.row.judged" };
      return { key: "aside.row.noMatch" };
  }
}

// Where a job was found, from its own link and the copies merged into it. A job only Telegram channels gave says so;
// otherwise the channels' links are left out, and the rest says LinkedIn, the careers page, or both.
export function foundOn(job: Pick<InboxEntry, "url" | "source" | "copies">): "linkedin" | "company" | "both" | "telegram" {
  const isLinkedIn = (url: string) => {
    try {
      return /(^|\.)linkedin\.com$/.test(new URL(url).hostname);
    } catch {
      return false;
    }
  };
  const elsewhere = [job, ...job.copies].filter((c) => c.source !== "telegram-search");
  if (elsewhere.length === 0) return "telegram";
  const all = elsewhere.map((c) => isLinkedIn(c.url));
  return all.every(Boolean) ? "linkedin" : all.some(Boolean) ? "both" : "company";
}

// The job to open after `id` leaves the visible list: the one after it, or the one before when it was last.
export function nextAfter(ids: readonly string[], id: string): string | null {
  const i = ids.indexOf(id);
  if (i === -1) return ids[0] ?? null;
  return ids[i + 1] ?? ids[i - 1] ?? null;
}

// The list as the page shows it: the listed groups as first read, and the set-aside jobs loaded so far.
export const groupsOf = (view: Pick<InboxView, "main" | "unscored" | "lower">, setAside: InboxEntry[]): InboxGroups => ({ main: view.main, unscored: view.unscored, lower: view.lower, setAside });

// The loaded pages of Set aside, under the filter they were read with.
export type AsidePages = InfiniteData<AsidePage, number>;

const dropped = (list: InboxEntry[], id: string) => list.filter((j) => j.id !== id);
const marked = (list: InboxEntry[], id: string, seen: boolean) => list.map((j) => (j.id === id && j.seen !== seen ? { ...j, seen } : j));
// Set aside counted with `job` in it (`by` 1) or out of it (-1).
const counted = (aside: AsideCount, job: Pick<InboxEntry, "program">, by: 1 | -1): AsideCount => ({
  count: aside.count + by,
  programs: job.program ? { ...aside.programs, [job.program]: aside.programs[job.program] + by } : aside.programs,
});
const removed = (job: InboxEntry): InboxEntry => ({ ...job, group: "set_aside", setAside: { kind: "removed" }, seen: true });

const GROUP_OF = { main: "main", unscored: "unscored", lower: "lower", set_aside: "setAside" } as const;
// What the last look found, with `job` in another group, or in none.
function moved({ last }: InboxView, job: InboxEntry, to: "setAside" | null): LastLook | null {
  if (!last || !newInLook(job, last)) return last;
  const from = GROUP_OF[job.group];
  const left = { ...last, [from]: last[from] - 1 };
  return to ? { ...left, [to]: left[to] + 1 } : left;
}

// A job saved out of the list leaves whichever group held it.
export const viewWithout = (view: InboxView, job: InboxEntry): InboxView => ({
  ...view, last: moved(view, job, null),
  main: dropped(view.main, job.id), unscored: dropped(view.unscored, job.id), lower: dropped(view.lower, job.id), setAside: job.group === "set_aside" ? counted(view.setAside, job, -1) : view.setAside,
});
export function pagesWithout(pages: AsidePages, id: string): AsidePages {
  const had = pages.pages.some((p) => p.jobs.some((j) => j.id === id));
  return had ? { ...pages, pages: pages.pages.map((p) => ({ total: p.total - 1, jobs: dropped(p.jobs, id) })) } : pages;
}

// "Not for me": the job leaves where it was and heads Set aside, as removed by the user, where it can be found again.
export const viewRemoved = (view: InboxView, job: InboxEntry): InboxView => ({
  ...view, last: moved(view, job, "setAside"),
  main: dropped(view.main, job.id), unscored: dropped(view.unscored, job.id), lower: dropped(view.lower, job.id), setAside: job.group === "set_aside" ? view.setAside : counted(view.setAside, job, 1),
});
export function pagesRemoved(pages: AsidePages, job: InboxEntry, { query, only, look }: AsideFilter, last: LastLook | null): AsidePages {
  const rest = pagesWithout(pages, job.id);
  const [first, ...later] = rest.pages;
  const found = matches(job, query) && (only === null || isOnly(job, only)) && (!look || foundInLook(job, last));
  if (!first || !found) return rest;
  return { ...rest, pages: [{ total: first.total + 1, jobs: [removed(job), ...first.jobs] }, ...later.map((p) => ({ ...p, total: p.total + 1 }))] };
}

export const viewSeen = (view: InboxView, id: string, seen: boolean): InboxView => ({ ...view, main: marked(view.main, id, seen), unscored: marked(view.unscored, id, seen), lower: marked(view.lower, id, seen) });
export const pagesSeen = (pages: AsidePages, id: string, seen: boolean): AsidePages => ({ ...pages, pages: pages.pages.map((p) => ({ ...p, jobs: marked(p.jobs, id, seen) })) });

// Whether the user removed this job: it offers "Bring back" where other jobs offer Save and "Not for me".
export const isRemoved = (job: Pick<InboxEntry, "setAside">) => job.setAside?.kind === "removed";

export const allJobs = (groups: InboxGroups): InboxEntry[] => [...groups.main, ...groups.unscored, ...groups.lower, ...groups.setAside];

// How many jobs the person has not opened: the main group's and the unscored ones', whose rows the list always shows.
export const unreadOf = (groups: Pick<InboxGroups, "main" | "unscored">): number => [...groups.main, ...groups.unscored].filter((j) => !j.seen).length;

// The reasons offered under "Not for me" for one job: two or three things true of it that the person did not ask for.
// Not "not this kind of role" for a title that is one of their roles, a level they chose, a company they follow, a
// place they listed, or a job type they chose. One press records it; the app learns more from it than from a silent
// removal (server/learn.ts).
export type RemoveReason = { reason: Exclude<SkipReason, "other" | "salary">; key: MessageKey };
export const MAX_REASONS = 3;

export function removeReasons(
  job: Pick<InboxEntry, "title" | "company" | "location" | "tier" | "workMode" | "employmentType"> & Partial<Pick<InboxEntry, "door">>,
  filters: Pick<Filters, "experience" | "places" | "employmentTypes"> | null,
  followed: readonly string[],
): RemoveReason[] {
  const out: RemoveReason[] = [];
  if (job.tier !== "on_target") out.push({ reason: "role_type", key: "reason.role_type" });
  const stage = stageOf(job.title)?.stage ?? (job.door === "internship" ? "intern" : undefined);
  if (stage && stage !== "mid" && !(filters?.experience ?? []).includes(stage)) out.push({ reason: "seniority", key: stage === "senior" ? "reason.senior" : "reason.junior" });
  const company = job.company;
  if (company && !followed.some((name) => nameKey(name) === nameKey(company))) out.push({ reason: "company", key: "reason.company" });
  const place = placeOf(job.location);
  if (place && job.workMode !== "remote" && !(filters?.places ?? []).some((want) => samePlaceName(want, place))) out.push({ reason: "location", key: "reason.location" });
  const type = employmentTypeOf(job);
  if (type && type !== "full_time" && !(filters?.employmentTypes ?? []).includes(type)) out.push({ reason: "job_type", key: "reason.job_type" });
  return out.slice(0, MAX_REASONS);
}
