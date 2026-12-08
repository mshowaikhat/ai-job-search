// The Preferences screen's rules, free of React and the DOM so tests can hold them: how a list of fixed choices is
// shown and changed, and the words for a rule, a change and what a change did.
import type { EmploymentType } from "../../server/choices.ts";
import type { Effect, Filters, Option, RuleMatch, RuleView, What } from "../lib/api.ts";
import { formatChoices, formatList, type Lang } from "../lib/format.ts";
import { placeName } from "../lib/places.ts";
import type { Vars } from "../lib/i18n.tsx";
import type { MessageKey } from "../messages/index.ts";

type Words = { t: (key: MessageKey, vars?: Vars) => string; count: (key: MessageKey, n: number, vars?: Vars) => string; lang: Lang };

// A list of fixed choices as the page shows it: a stored empty list means every choice, so every box is on.
export const shown = <T extends string>(stored: readonly T[], all: readonly T[]): readonly T[] => (stored.length ? stored : all);

// The list to store after one choice is pressed, in the order of `all`, with "every choice" stored as the empty list.
// Null when the press would leave none on: a person looking for no kind of job is looking for nothing.
export function toggled<T extends string>(stored: readonly T[], all: readonly T[], value: T): T[] | null {
  const on = shown(stored, all);
  const next = all.filter((v) => (v === value ? !on.includes(v) : on.includes(v)));
  if (next.length === 0) return null;
  return next.length === all.length ? [] : next;
}

const quoted = (term: string, lang: Lang) => (lang === "ar" ? `«${term}»` : `“${term}”`);

// A rule in plain words, from what it matches: "Title has “sales” or “مبيعات”", "Company is Example Co and place is
// Jeddah". Written from the match, never from a stored phrase, so it is always in the page's language and always true.
export function ruleWords(match: RuleMatch, { t, lang }: Words): string {
  const parts: string[] = [];
  if (match.title?.length) parts.push(t("prefs.rule.title", { terms: formatChoices(match.title.map((term) => quoted(term, lang)), lang) }));
  if (match.company?.length) parts.push(t("prefs.rule.company", { terms: formatChoices(match.company, lang) }));
  if (match.location?.length) parts.push(t("prefs.rule.location", { terms: formatChoices([...new Set(match.location.map((place) => placeName(place, lang)))], lang) }));
  if (match.type?.length) parts.push(t("prefs.rule.type", { terms: formatChoices(match.type.map((type) => t(`type.${type as EmploymentType}`)), lang) }));
  // Each part starts a sentence on its own; joined, only the first one does.
  return formatList(parts.map((part, i) => (i ? part.replace(/^[A-Z]/, (c) => c.toLowerCase()) : part)), lang);
}

// The kinds of job a fixed choice stands for, as a phrase that can end a sentence: "senior and manager jobs".
const kindOf = (what: Extract<What, { kind: "stage" | "type" | "mode" }>): MessageKey =>
  what.kind === "stage" ? `prefs.jobs.stage.${what.stage}` : what.kind === "type" ? `prefs.jobs.type.${what.type}` : `prefs.jobs.mode.${what.mode}`;

// One offered change in plain words. Changes that set aside read as the jobs they cover ("Jobs from Example Co");
// changes that bring back read as what to do ("Show remote jobs").
export function whatWords(what: What, words: Words): string {
  const { t, lang } = words;
  switch (what.kind) {
    case "title":
      return t("prefs.what.title", { term: quoted(what.term, lang) });
    case "company":
      return t("prefs.what.company", { name: what.name });
    case "place":
      return t("prefs.what.place", { place: placeName(what.place, lang) });
    case "stage":
    case "type":
    case "mode":
      // Alone on its line, the phrase starts the line.
      return what.on ? t("prefs.what.show", { jobs: t(kindOf(what)) }) : t(kindOf(what)).replace(/^./, (c) => c.toUpperCase());
    case "keepWord":
      return t("prefs.what.keepWord", { term: quoted(what.term, lang) });
    case "addPlace":
      return t("prefs.what.addPlace", { place: placeName(what.place, lang) });
    case "addRole":
      return t("prefs.what.addRole", { role: quoted(what.role, lang) });
    case "keepTitle":
      return t("prefs.what.keepTitle", { title: quoted(what.title, lang) });
    case "ruleOff":
      return t("prefs.what.ruleOff", { rule: ruleWords(what.rule.match, words) });
    case "maxYears":
      return words.count("prefs.what.maxYears", what.years);
  }
}

// What a change did, for the toast: "12 jobs set aside", "3 jobs back in your list", both, or null when no job moved.
export function movedWords(effect: Pick<Effect, "aside" | "back">, { t, count }: Words): string | null {
  if (effect.aside && effect.back) return t("prefs.moved.both", { aside: effect.aside, back: effect.back });
  if (effect.aside) return count("prefs.moved.aside", effect.aside);
  if (effect.back) return count("prefs.moved.back", effect.back);
  return null;
}

// The preference fields a change writes, as they stand now: what Undo sends back.
export function before(filters: Filters, change: Partial<Filters>): Partial<Filters> {
  return Object.fromEntries((Object.keys(change) as (keyof Filters)[]).map((key) => [key, filters[key]])) as Partial<Filters>;
}

// One offered change's identity, to find it again after the list is read anew.
export const optionKey = (option: Pick<Option, "what">): string =>
  option.what.kind === "ruleOff" ? `ruleOff:${option.what.rule.id}` : JSON.stringify(option.what);

// Where a rule came from, as the message that says it: counted by the jobs it came from when the app or the AI made it
// from jobs the person removed. Null for a learned rule whose jobs are all gone: nothing true is left to say.
export function evidenceKey(rule: Pick<RuleView, "origin" | "evidence">): { key: MessageKey; counted: boolean } | null {
  if (rule.origin === "you") return { key: rule.evidence.length ? "prefs.learned.from.you" : "prefs.learned.from.youAlone", counted: false };
  if (rule.evidence.length === 0) return null;
  return { key: rule.origin === "ai" ? "prefs.learned.from.ai" : "prefs.learned.from.app", counted: true };
}
