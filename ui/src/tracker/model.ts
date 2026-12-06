// The Tracker's rules, free of React and the DOM so tests can hold them: how the list is sectioned, what a row says,
// what the next step is at each stage, and which moves a job can make.
import type { Ending, HistoryEntry, Stage, Tracked, TrackerStatus } from "../lib/api.ts";
import { formatDate, formatDay, formatDayAgo, type Lang } from "../lib/format.ts";
import type { Vars } from "../lib/i18n.tsx";
import type { MessageKey } from "../messages/index.ts";

export type Words = { lang: Lang; t: (key: MessageKey, vars?: Vars) => string; count: (key: MessageKey, n: number, vars?: Vars) => string };

// An application with no reply for this long is worth a follow-up, or closing.
export const NUDGE_DAYS = 30;
// /outcome drafts at most two follow-ups for one application; after that the honest step is to close it.
export const MAX_FOLLOW_UPS = 2;

// The steps a job takes before its application ends, in order. Each is the status a move to it writes.
export const PATH = ["saved", "drafted", "applied", "interview", "offer"] as const satisfies readonly Stage[];
export type Step = (typeof PATH)[number];
const ENDINGS: readonly Ending[] = ["rejected", "no_response", "withdrawn", "offer_declined", "hired"];
const isEnding = (status: string): status is Ending => (ENDINGS as readonly string[]).includes(status);

const DAY_MS = 86_400_000;
// A "YYYY-MM-DD" day as local noon, so no time zone moves it to the day before.
export const dayOf = (day: string) => {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  return new Date(y, m - 1, d, 12);
};
const dayStart = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
// Whole days from `now` to the day: negative once it has passed.
export const daysUntil = (day: string, now: Date) => Math.round((dayStart(dayOf(day)) - dayStart(now)) / DAY_MS);

// The list in the order it is drawn: each stage that holds something, then what has ended.
export function sections(list: readonly Tracked[]): { open: { stage: Step; items: Tracked[] }[]; ended: Tracked[] } {
  const open = PATH.map((stage) => ({ stage, items: list.filter((t) => t.stage === stage) })).filter((s) => s.items.length > 0);
  return { open, ended: list.filter((t) => t.stage === "ended") };
}

// Days without a reply, once an application has waited NUDGE_DAYS for one; null otherwise. Only an application that
// was sent and has not moved on is waiting for a reply.
export function quietDays(item: Tracked, now: Date): number | null {
  if (item.stage !== "applied" || !item.lastActivity) return null;
  const days = -daysUntil(item.lastActivity, now);
  return days >= NUDGE_DAYS ? days : null;
}

// How an ended application ended, as a message; a status outside /outcome's own is shown as plainly closed.
export const endingKey = (status: string): MessageKey => (isEnding(status) ? `tracker.ending.${status}` : "tracker.ending.other");

// A day as a person says it after a word: "today", "tomorrow", then the date. A day ahead is said in full where there
// is room ("Thursday 10 December"), and short in a row ("10 Dec").
function dayWord(day: string, now: Date, { lang, t }: Words, short = false): string {
  const until = daysUntil(day, now);
  if (until === 0) return t("tracker.day.today");
  if (until === 1) return t("tracker.day.tomorrow");
  return until > 1 && !short ? formatDay(day, lang, now) : formatDate(dayOf(day), lang, now);
}

// What the end of a row's second line says: the one fact that matters at its stage. Null leaves the row's fit, or
// nothing, to show.
export function rowNote(item: Tracked, now: Date, words: Words): { text: string; strong: boolean } | null {
  const { t, count } = words;
  const closes = item.deadline !== null && (item.stage === "saved" || item.stage === "drafted") ? daysUntil(item.deadline, now) : null;
  if (closes !== null && closes >= 0) return { text: t("tracker.row.closes", { day: dayWord(item.deadline!, now, words, true) }), strong: closes <= 3 };
  switch (item.stage) {
    case "applied": {
      const quiet = quietDays(item, now);
      return quiet === null ? null : { text: count("tracker.row.quiet", quiet), strong: true };
    }
    case "interview":
      if (!item.interviewOn) return { text: t("tracker.row.noDay"), strong: false };
      return daysUntil(item.interviewOn, now) >= 0
        ? { text: t("tracker.row.interview", { day: dayWord(item.interviewOn, now, words, true) }), strong: true }
        : { text: t("tracker.row.interviewed", { day: dayWord(item.interviewOn, now, words, true) }), strong: false };
    case "ended":
      return { text: t(endingKey(item.status)), strong: false };
    default:
      return null;
  }
}

// The day the item reached where it is, as far as its record says: the day it was saved or applied, then its last
// update.
export const sinceDay = (item: Tracked) => (item.stage === "saved" || item.stage === "drafted" || item.stage === "applied" ? item.date : item.lastActivity);

// The same, in words for the pane: "Saved yesterday", "Applied 12 Nov".
export function sinceWord(item: Tracked, now: Date, { lang, t }: Words): string | null {
  const day = sinceDay(item);
  return day ? t(`tracker.since.${item.stage}`, { when: formatDayAgo(dayOf(day), now, lang) }) : null;
}

// How far along the path an item is: its own step, or for an ended one the last step it reached.
export function reached(item: Tracked): number {
  if (item.stage !== "ended") return PATH.indexOf(item.stage);
  return item.status === "hired" ? PATH.length - 1 : PATH.indexOf(reopenTo(item) as Step);
}

// The next step, in words: a title that says where things stand or what to do, and one sentence under it.
export type Next = { title: string; body: string | null; tone: "plain" | "nudge" };

export function nextStep(item: Tracked, now: Date, words: Words): Next {
  const { t, count } = words;
  const plain = (title: string, body: string | null = null): Next => ({ title, body, tone: "plain" });
  const closes = item.deadline !== null ? daysUntil(item.deadline, now) : null;
  switch (item.stage) {
    case "saved":
      if (closes !== null && closes >= 0) return { title: t("tracker.next.closes", { day: dayWord(item.deadline!, now, words) }), body: t("tracker.next.saved.body"), tone: closes <= 3 ? "nudge" : "plain" };
      return plain(t("tracker.next.saved.title"), t("tracker.next.saved.body"));
    case "drafted":
      if (closes !== null && closes >= 0) return { title: t("tracker.next.closes", { day: dayWord(item.deadline!, now, words) }), body: t("tracker.next.drafted.body"), tone: closes <= 3 ? "nudge" : "plain" };
      return plain(t("tracker.next.drafted.title"), t("tracker.next.drafted.body"));
    case "applied": {
      const quiet = quietDays(item, now);
      if (quiet !== null) {
        return { title: count("tracker.next.applied.quiet", quiet), body: t(item.followUps < MAX_FOLLOW_UPS ? "tracker.next.applied.followUp" : "tracker.next.applied.close"), tone: "nudge" };
      }
      return plain(t("tracker.next.applied.title"), item.followUps > 0 ? count("tracker.next.applied.followedUp", item.followUps) : t("tracker.next.applied.body"));
    }
    case "interview": {
      if (!item.interviewOn) return plain(t("tracker.next.interview.when"), t("tracker.next.interview.whenBody"));
      const day = dayWord(item.interviewOn, now, words);
      return daysUntil(item.interviewOn, now) >= 0
        ? { title: t("tracker.next.interview.on", { day }), body: t("tracker.next.interview.prepare"), tone: "plain" }
        : plain(t("tracker.next.interview.was", { day }), t("tracker.next.interview.after"));
    }
    case "offer":
      return plain(t("tracker.next.offer.title"), t("tracker.next.offer.body"));
    case "ended":
      return plain(t(endingKey(item.status)), item.status === "hired" ? t("tracker.next.ended.hired") : t("tracker.next.ended.body"));
  }
}

// The one main action of a stage, and where it moves the job. A follow-up is the main action only while a reply is
// overdue and a follow-up is still worth sending.
export type MainAction = { kind: "move"; to: TrackerStatus; label: MessageKey } | { kind: "followUp"; label: MessageKey } | null;

export function mainAction(item: Tracked, now: Date): MainAction {
  switch (item.stage) {
    case "saved":
      return { kind: "move", to: "drafted", label: "tracker.do.apply" };
    case "drafted":
      return { kind: "move", to: "applied", label: "tracker.do.applied" };
    case "applied":
      return quietDays(item, now) !== null && item.followUps < MAX_FOLLOW_UPS ? { kind: "followUp", label: "tracker.do.followedUp" } : { kind: "move", to: "interview", label: "tracker.do.interview" };
    case "interview":
      return { kind: "move", to: "offer", label: "tracker.do.offer" };
    case "offer":
      return { kind: "move", to: "hired", label: "tracker.do.accepted" };
    case "ended":
      return null;
  }
}

// The ways an application at this stage can end, most likely first. Nothing that was never sent "ends": it is removed.
export function endings(item: Tracked): Ending[] {
  if (item.stage === "applied" || item.stage === "interview") return ["rejected", "no_response", "withdrawn"];
  if (item.stage === "offer") return ["offer_declined", "withdrawn"];
  return [];
}

// What a person calls the item: the stored job's own title and company when the app holds the job, else the tracker
// row's. The tracker file cannot hold a comma, so its copy of a title can be shorter than the posting's.
export const titleOf = (item: Tracked) => item.job?.title ?? item.role;
export const companyOf = (item: Tracked) => item.job?.company ?? item.company;

// The posting's link: the stored job's, else the one the tracker row carries when it is a web address.
export const linkOf = (item: Tracked) => item.job?.url ?? (item.source && /^https?:\/\//i.test(item.source) ? item.source : null);

// What was never sent can be taken out of the Tracker; anything sent ends with a reason instead.
export const removable = (item: Tracked) => item.stage === "saved" || item.stage === "drafted";

// Whether the job can move to a step of the path from where it is. Back to "To review" only while nothing was sent,
// and only for a job the app holds.
export function canMoveTo(item: Tracked, step: Step): boolean {
  if (item.stage === step) return false;
  if (step === "saved") return item.stage === "drafted" && item.job !== null;
  return true;
}

// Where "Reopen" puts an ended application: the last open stage its history names, else back to waiting for a reply.
export function reopenTo(item: Tracked): TrackerStatus {
  const open: readonly string[] = ["drafted", "applied", "interview", "offer"];
  const last = item.history.findLast((h): h is Extract<HistoryEntry, { kind: "moved" }> => h.kind === "moved" && open.includes(h.to));
  return (last?.to as TrackerStatus | undefined) ?? "applied";
}

// A history entry in words, newest first in the pane.
export function historyText(entry: HistoryEntry, now: Date, words: Words): string {
  const { t } = words;
  switch (entry.kind) {
    case "moved":
      return (PATH as readonly string[]).includes(entry.to) ? t("tracker.history.moved", { stage: t(`tracker.stage.${entry.to as Step}`) }) : t("tracker.history.ended", { how: t(endingKey(entry.to)) });
    case "followed_up":
      return t("tracker.history.followedUp");
    case "interview":
      return t("tracker.history.interview", { day: dayWord(entry.on, now, words) });
    case "note":
      return entry.text;
  }
}

// What an empty Tracker offers to save: the Inbox's best-scoring jobs, or its first few while nothing is scored.
export function picks<T extends { score: { score: number } | null }>(main: readonly T[], n = 3): T[] {
  const scored = main.filter((job) => job.score !== null).sort((a, b) => b.score!.score - a.score!.score);
  return (scored.length ? scored : main).slice(0, n);
}

// The item about a stored job (`/tracker?job=<id>`, as the Inbox's "Open Tracker" sends it): the saved job itself, or
// the application it has since become.
export const keyOfJob = (list: readonly Tracked[], jobId: string): string | null =>
  list.find((t) => t.key === `job:${jobId}` || t.job?.id === jobId)?.key ?? null;

// The item to open after `key` leaves the list: the one after it, or the one before when it was last.
export function nextAfter(keys: readonly string[], key: string): string | null {
  const i = keys.indexOf(key);
  if (i === -1) return keys[0] ?? null;
  return keys[i + 1] ?? keys[i - 1] ?? null;
}

// The list with one item replaced by how it is now (or taken out), kept in stage order.
export function withItem(list: readonly Tracked[], key: string, next: Tracked | null): Tracked[] {
  const rest = list.filter((t) => t.key !== key && t.key !== next?.key);
  if (!next) return rest;
  const order = (stage: Stage) => (stage === "ended" ? PATH.length : PATH.indexOf(stage));
  const at = rest.findIndex((t) => order(t.stage) >= order(next.stage));
  return at === -1 ? [...rest, next] : [...rest.slice(0, at), next, ...rest.slice(at)];
}
