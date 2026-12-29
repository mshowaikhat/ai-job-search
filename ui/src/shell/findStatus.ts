// What the bar says about looking for jobs, from the server's one progression (Status.activity): the sources by name
// with a moving count, checking titles, reading postings, scoring k of n, then how it ended. Pure, so tests hold every line.
import { causeOf, lastLine, type Cause } from "../../server/scoring/cause.ts";
import type { Elsewhere, ScoringProblem, Status } from "../lib/api.ts";
import { formatList, formatRelative, type Lang } from "../lib/format.ts";
import type { Vars } from "../lib/i18n.tsx";
import type { MessageKey } from "../messages/index.ts";

export type Words = { lang: Lang; t: (key: MessageKey, vars?: Vars) => string; count: (key: MessageKey, n: number, vars?: Vars) => string };
// `text` is the line, `detail` a count that follows it, `busy` whether work is going on. `cause` is the AI program's
// last line when it failed by itself, for whoever wants the detail (the tooltip); the line already says why in plain words. `stop` is set while scoring
// runs: it can be stopped, or is stopping after the batch in flight. `more` is a quiet fact for whoever asks (the
// tooltip): where the new jobs that did not reach the person's list went. `problems` is set when the line is a failure
// that can be opened to see what failed (Status.failures).
export type FindView = {
  text: string; detail?: string; cause?: string; tone: "plain" | "error"; busy: boolean; stop?: "ready" | "stopping"; problems?: true;
};

// The steps of a check before its scoring: what the server lists as failing is then newer than the last run's own end.
export const beforeScoring = (status: Pick<Status, "activity"> | null | undefined): boolean =>
  status != null && ["checking", "titles", "reading"].includes(status.activity.phase);

// How long the bar keeps saying how the last look ended before it goes back to "Last looked ...".
export const ENDED_SHOWN_MS = 2 * 60_000;

// How long a check leaves out a LinkedIn search after its last run (server/run.ts RECENT_MS).
export const RECENT_MS = 60 * 60_000;

// Whether the app itself is looking or scoring.
const working = ({ activity }: Status) => activity.phase !== "idle" && activity.phase !== "done";

// "Read LinkedIn again" is offered once a check has ended that left LinkedIn searches out, until the hour they were left
// out for has passed: a check after that sends them anyway.
export function offersReadAgain(status: Status, now: Date): boolean {
  const run = status.refresh;
  return !working(status) && !status.elsewhere && run !== null && run.finished !== null && run.leftOut > 0 && now.getTime() - Date.parse(run.startedAt) < RECENT_MS;
}

const PORTALS: Record<string, string> = { "linkedin-search": "LinkedIn" };
// A job board's name as people know it; an unknown one keeps its own name without the "-search" ending.
export const portalName = (source: string) => PORTALS[source] ?? source.replace(/-search$/, "").replace(/^./, (c) => c.toUpperCase());

const STOPS: Record<Exclude<ScoringProblem, "failed">, MessageKey> = {
  limit: "find.stop.limit", timeout: "find.stop.timeout", not_installed: "find.stop.notInstalled", parse: "find.stop.parse",
};

// Causes the plain words tell in full: the program's own line would add only its code.
const TOLD: readonly Cause[] = ["signed_out", "offline", "busy"];

// Why a scoring run stopped, in plain words: a title with a sentence for a page with room, and `text`, both in one line.
// `detail` is the last line of the AI program itself, where the plain words leave something out.
export function stopWords(problem: ScoringProblem, error: string | null, { t }: Pick<Words, "t">): { text: string; title: string; body: string; detail?: string } {
  const cause = problem === "failed" ? causeOf(error ?? "") : null;
  // Said before a check has scored anything as well as after (Status.failures), so it says what is true of both.
  if (cause === "signed_out") return { text: t("find.stop.signedOut"), title: t("find.stop.signedOut"), body: t("find.stop.signIn") };
  const why = problem === "failed" ? t(`cause.${cause!}`) : t(STOPS[problem]);
  const said = cause && error && !TOLD.includes(cause) ? lastLine(error) : "";
  return { text: t("find.stop.cause", { cause: why }), title: t("find.stop.title"), body: why.replace(/^./u, (c) => c.toUpperCase()), ...(said && { detail: said }) };
}

function lastLooked(status: Status, now: Date, { lang, t }: Words): FindView {
  const last = status.lastRun;
  if (!last) return { text: t("find.never"), tone: "plain", busy: false };
  const at = new Date(last.at);
  if (!last.ok) return { text: t("find.lastFailed", { when: formatRelative(at, now, lang) }), tone: "error", busy: false };
  // The look worked, but scoring after it, or since, has not.
  const scoring = (status.failures ?? []).find((f) => f.kind === "scoring");
  if (scoring) return { text: t("find.scoringFailed", { when: formatRelative(new Date(scoring.at), now, lang) }), tone: "error", busy: false };
  if (now.getTime() - at.getTime() < 60_000) return { text: t("find.lastNow"), tone: "plain", busy: false };
  return { text: t("find.last", { when: formatRelative(at, now, lang) }), tone: "plain", busy: false };
}

function lookingAt(sources: readonly string[], of: number, { lang, t, count }: Words): string {
  const portals = sources.length ? formatList(sources.map(portalName), lang) : null;
  const companies = of > 0 ? count("find.companies", of) : null;
  return portals && companies ? t("find.on.both", { portals, companies })
    : portals ? t("find.on.portals", { portals })
    : companies ? t("find.on.companies", { companies })
    : t("find.looking");
}

// What another program is doing with the same jobs: the scheduled check, or an agent's command. The same words as the
// app's own work, with the counts it has: how many so far, never of how many.
function elsewhereView(e: Elsewhere, words: Words): FindView {
  const { t, count } = words;
  const going = (text: string, detail?: string): FindView => ({ text, detail, tone: "plain", busy: true });
  switch (e.phase) {
    case "checking":
      // One company alone is named by its count; a full check's grows as it goes, so only what is read is said.
      if (e.companies.begun <= 1) return going(lookingAt(e.portals, e.companies.begun, words));
      return going(lookingAt(e.portals, 0, words), count("find.readSoFar", e.companies.read));
    case "titles":
      return going(t("find.titlesStart"));
    case "reading":
      return going(t("find.readingStart"));
    case "scoring":
      return going(t("find.scoringStart"), e.scored > 0 ? count("find.scoredSoFar", e.scored) : undefined);
  }
}

// `reachable` is false once the app has stopped answering: whatever it was doing when the page last heard from it,
// nothing is going on now. An error line opens what failed whenever something is still failing.
export function findView(status: Status, now: Date, words: Words, reachable = true): FindView {
  const view = findViewOf(status, now, words, reachable);
  return reachable && view.tone === "error" && (status.failures?.length ?? 0) > 0 ? { ...view, problems: true } : view;
}

function findViewOf(status: Status, now: Date, words: Words, reachable: boolean): FindView {
  const { t, count } = words;
  if (!reachable) return { text: t("find.unreachable"), tone: "error", busy: false };
  if (status.elsewhere && !working(status)) return elsewhereView(status.elsewhere, words);
  const a = status.activity;
  switch (a.phase) {
    case "idle":
      return lastLooked(status, now, words);
    case "checking": {
      const text = lookingAt(a.portals, a.companies.of, words);
      // The search under way is the one after those finished.
      const detail = a.of > 1 ? t("find.search", { done: Math.min(a.done + 1, a.of), of: a.of }) : undefined;
      return { text, detail, tone: "plain", busy: true };
    }
    case "titles":
      return { text: t("find.titles", { done: a.done, of: a.of }), tone: "plain", busy: true };
    case "reading":
      return { text: a.of > 0 ? t("find.reading", { done: a.done, of: a.of }) : t("find.readingStart"), tone: "plain", busy: true };
    case "scoring":
      return {
        text: a.of > 0 ? t("find.scoring", { done: Math.min(a.done + 1, a.of), of: a.of }) : t("find.scoringStart"), tone: "plain", busy: true,
        stop: a.stopping ? "stopping" : "ready",
      };
    case "done": {
      if (now.getTime() - new Date(a.at).getTime() > ENDED_SHOWN_MS) return lastLooked(status, now, words);
      if (!a.ok) {
        if (a.problem) {
          const why = stopWords(a.problem, a.error, words);
          return {
            text: why.text, ...(a.remaining > 0 && { detail: count("find.left", a.remaining) }), ...(why.detail && { cause: why.detail }), tone: "error", busy: false,
          };
        }
        return { text: t(a.error === "every source failed" ? "find.stop.sources" : "find.stop.start"), tone: "error", busy: false };
      }
      if (a.stopped) return { text: count("find.done.stopped", a.scored), detail: a.remaining > 0 ? count("find.left", a.remaining) : undefined, tone: "plain", busy: false };
      if (a.found > 0) {
        // Only the jobs that reached the person's list are news, then the ones the AI has still to read; where the rest went is a line of the Inbox (LookLine).
        const { main, unscored } = a.landed;
        return {
          text: main > 0 ? count("find.done.forYou", main) : unscored > 0 ? count("find.done.unscored", unscored) : t("find.done.noneForYou"),
          ...(a.scored > 0 && { detail: count("find.done.scored", a.scored) }),
          tone: "plain", busy: false,
        };
      }
      if (a.scored > 0) return { text: count("find.done.scoredOnly", a.scored), tone: "plain", busy: false };
      return { text: t("find.done.none"), tone: "plain", busy: false };
    }
  }
}
