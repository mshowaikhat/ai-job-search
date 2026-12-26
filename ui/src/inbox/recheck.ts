// What the "check again" card says and offers, worked out from the server's view (server/recheck.ts).
import type { Recheck, RecheckGroup, RecheckId } from "../lib/api.ts";
import type { MessageKey } from "../messages/index.ts";
import { formatList, type Lang } from "../lib/format.ts";

type Said = { t: (key: MessageKey, vars?: Record<string, string | number>) => string; count: (key: MessageKey, n: number, vars?: Record<string, string | number>) => string; lang: Lang };

// Whether the person can ask for the group now: something is left, it is not under way, and there is an AI for it when it
// needs one.
export const canRun = (g: RecheckGroup): boolean => (g.state === "open" || g.state === "stopped") && (g.id === "cities" || g.chosen);

// The free group starts ticked and one that uses the person's AI does not, unless they already asked for it and it
// stopped half way. `ticks` holds what the person changed.
export type Ticks = Partial<Record<RecheckId, boolean>>;
export const ticked = (g: RecheckGroup, ticks: Ticks): boolean => canRun(g) && (ticks[g.id] ?? (g.id === "cities" || g.state === "stopped"));

// What the card's buttons do: check what is ticked, wait for what is under way, or close a card with nothing left to do.
export const cardStage = (groups: readonly RecheckGroup[]): "pick" | "running" | "over" =>
  groups.some(canRun) ? "pick" : groups.some((g) => g.state === "running") ? "running" : "over";

// What checking the group again takes: its time and price as far as past runs say, never a guess. The price is kept left
// to right, so the dollar sign stays before the number in Arabic.
export function costSaid(g: RecheckGroup, { t, count }: Said): string {
  const time = g.minutes === null ? null : count("recheck.minutes", g.minutes);
  if (g.id === "cities") return [time && t("recheck.cost.free", { time }), g.scores && t("recheck.cities.scores")].filter(Boolean).join(" ");
  const usd = g.usd === null ? null : `\u2066$${Math.max(0.01, g.usd).toFixed(2)}\u2069`;
  if (time && usd) return t("recheck.cost.both", { time, usd });
  return time ? t("recheck.cost.time", { time }) : usd ? t("recheck.cost.usd", { usd }) : t("recheck.cost.ai");
}

// How a group that was asked for stands: under way, stopped half way or done. Null before it was asked for.
export function standing(g: RecheckGroup, { t, count }: Said): string | null {
  const vars = { done: g.count - g.left, total: g.count };
  switch (g.state) {
    case "open":
      return null;
    case "running":
      return t(g.id === "cities" ? "recheck.reading" : "recheck.scoring", vars);
    case "stopped":
      return t("recheck.stopped", vars);
    case "done":
      return g.id !== "cities" ? t("recheck.scored") : g.found ? count("recheck.read", g.found) : t("recheck.readNone");
  }
}

// The companies by name, the first three when there are more than four.
const NAMED = 3;
export const companiesSaid = (names: readonly string[], { count, lang }: Said): string =>
  names.length > NAMED + 1 ? count("recheck.cities.more", names.length - NAMED, { names: names.slice(0, NAMED).map(isolate).join(lang === "ar" ? "، " : ", ") }) : formatList(names.map(isolate), lang);
// A name in the other direction of text stays whole inside the sentence.
const isolate = (name: string) => `\u2068${name}\u2069`;

// The jobs "Show them" lists.
export const backJobs = (recheck: Recheck | null | undefined): ReadonlySet<string> | null => {
  const moved = recheck?.groups.find((g) => g.id === "moved");
  return moved?.id === "moved" && moved.jobs.length ? new Set(moved.jobs) : null;
};
