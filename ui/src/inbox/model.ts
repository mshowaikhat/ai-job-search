// The Inbox's rules, free of React and the DOM so tests can hold them: how the list is sectioned and searched, where
// each job's score stands, why a job was set aside, and which job opens after one leaves.
import type { FailReason, InboxEntry, InboxGroups, ScoringQueue, ScoringRun } from "../lib/api.ts";
import type { Vars } from "../lib/i18n.tsx";
import type { MessageKey } from "../messages/index.ts";
import { daysUntil } from "../tracker/model.ts";

export type Fit = NonNullable<InboxEntry["score"]>["fit"];
export type GroupKey = keyof InboxGroups;

const dayStart = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();

// The main group in two parts: jobs found today, and the rest. Each keeps the server's order.
export function sections(main: readonly InboxEntry[], now: Date): { today: InboxEntry[]; earlier: InboxEntry[] } {
  const start = dayStart(now);
  return { today: main.filter((j) => new Date(j.firstSeen).getTime() >= start), earlier: main.filter((j) => new Date(j.firstSeen).getTime() < start) };
}

// Letters as a search compares them: case, Arabic marks and the forms of alef, yeh and teh marbuta make no difference.
export const fold = (text: string) =>
  text
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ًͯ-ٰٟـ]/g, "")
    .replace(/[أإآٱ]/g, "ا")
    .replace(/ى/g, "ي")
    .replace(/ة/g, "ه")
    .trim();

// A job matches a search when every word of it is in the title or the company.
export function matches(job: Pick<InboxEntry, "title" | "company">, query: string): boolean {
  const words = fold(query).split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const hay = fold(`${job.title} ${job.company ?? ""}`);
  return words.every((w) => hay.includes(w));
}

// What the programmes filter shows: one kind of programme, or both.
export type ProgramOnly = NonNullable<InboxEntry["program"]> | "programs";
export const PROGRAM_ONLY: readonly ProgramOnly[] = ["graduate", "tamheer", "programs"];
const isOnly = (job: InboxEntry, only: ProgramOnly) => (only === "programs" ? job.program !== null : job.program === only);

// Only the programmes `only` names, in every group: the list while the filter is on.
export const programsOnly = (groups: InboxGroups, only: ProgramOnly): InboxGroups => ({
  main: groups.main.filter((j) => isOnly(j, only)), lower: groups.lower.filter((j) => isOnly(j, only)), setAside: groups.setAside.filter((j) => isOnly(j, only)),
});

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
  return { main: groups.main.filter((j) => matches(j, query)), lower: groups.lower.filter((j) => matches(j, query)), setAside: groups.setAside.filter((j) => matches(j, query)) };
}

// Where a job's score stands, shown in place on its row and in its pane.
export type ScoreState =
  | { kind: "scored"; fit: Fit; score: number }
  | { kind: "scoring" }
  | { kind: "queued" }
  | { kind: "waiting_text" }
  | { kind: "failed"; reason: FailReason }
  // No score and nothing under way: "Score now" starts one.
  | { kind: "none" };

// `kept` is a job in the Tracker: its posting is read whatever group the Inbox would give it.
export function scoreState(job: InboxEntry, queue: ScoringQueue | undefined, run: ScoringRun | null | undefined, kept = false): ScoreState {
  if (job.score) return { kind: "scored", fit: job.score.fit, score: job.score.score };
  const live = run && !run.finished ? run.states[job.id] : undefined;
  if (live === "scoring" || live === "queued") return { kind: live };
  const failed = queue?.failed.find((f) => f.id === job.id);
  if (failed) return { kind: "failed", reason: failed.reason };
  if (live === "failed") return { kind: "failed", reason: "failed" };
  if ((kept || job.group !== "set_aside") && job.text.state !== "ready") return { kind: "waiting_text" };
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
      return { key: `aside.rule.${aside.field}`, vars: { term: aside.term } };
    case "low_score":
      return { key: "aside.lowScore" };
    case "veto":
      return { key: `aside.veto.${aside.gates[0]!}` };
    case "removed":
      return { key: "aside.removed" };
    case "off_target":
      if (aside.why.code === "left_out" && aside.why.term) return { key: "aside.leftOut", vars: { term: aside.why.term } };
      if (aside.why.code === "stage" && aside.why.term) return { key: "aside.stage", vars: { term: aside.why.term } };
      if (aside.why.code === "other_field") return { key: "aside.otherField" };
      if (aside.why.code === "program_off") return { key: "aside.program" };
      if (aside.why.code === "tamheer_off") return { key: "aside.tamheer" };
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
    case "off_target":
      if (aside.why.code === "left_out" && aside.why.term) return { key: "aside.row.leftOut", vars: { term: aside.why.term } };
      if (aside.why.code === "stage" && aside.why.term) return { key: "aside.row.stage", vars: { term: aside.why.term } };
      if (aside.why.code === "program_off") return { key: "aside.row.program" };
      if (aside.why.code === "tamheer_off") return { key: "aside.row.tamheer" };
      return { key: aside.why.code === "other_field" ? "aside.row.otherField" : "aside.row.noMatch" };
  }
}

// Where a job was found, from its own link and the copies merged into it.
export function foundOn(job: Pick<InboxEntry, "url" | "copies">): "linkedin" | "company" | "both" {
  const isLinkedIn = (url: string) => {
    try {
      return /(^|\.)linkedin\.com$/.test(new URL(url).hostname);
    } catch {
      return false;
    }
  };
  const all = [job.url, ...job.copies.map((c) => c.url)].map(isLinkedIn);
  return all.every(Boolean) ? "linkedin" : all.some(Boolean) ? "both" : "company";
}

// The job to open after `id` leaves the visible list: the one after it, or the one before when it was last.
export function nextAfter(ids: readonly string[], id: string): string | null {
  const i = ids.indexOf(id);
  if (i === -1) return ids[0] ?? null;
  return ids[i + 1] ?? ids[i - 1] ?? null;
}

export const without = (groups: InboxGroups, id: string): InboxGroups => ({
  main: groups.main.filter((j) => j.id !== id),
  lower: groups.lower.filter((j) => j.id !== id),
  setAside: groups.setAside.filter((j) => j.id !== id),
});

// "Not for me": the job leaves where it was and heads Set aside, as removed by the user, where it can be found again.
export function removedTo(groups: InboxGroups, id: string): InboxGroups {
  const job = allJobs(groups).find((j) => j.id === id);
  const rest = without(groups, id);
  return job ? { ...rest, setAside: [{ ...job, group: "set_aside", setAside: { kind: "removed" }, seen: true }, ...rest.setAside] } : rest;
}

// Whether the user removed this job: it offers "Bring back" where other jobs offer Save and "Not for me".
export const isRemoved = (job: Pick<InboxEntry, "setAside">) => job.setAside?.kind === "removed";

export const withSeen = (groups: InboxGroups, id: string, seen: boolean): InboxGroups => {
  const mark = (list: InboxEntry[]) => list.map((j) => (j.id === id && j.seen !== seen ? { ...j, seen } : j));
  return { main: mark(groups.main), lower: mark(groups.lower), setAside: mark(groups.setAside) };
};

export const allJobs = (groups: InboxGroups): InboxEntry[] => [...groups.main, ...groups.lower, ...groups.setAside];
