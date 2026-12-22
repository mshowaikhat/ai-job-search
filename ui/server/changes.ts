// What a change to the preferences or the rules does to the jobs listed now, counted before it is made, and the
// changes the Preferences screen offers for one job ("Fewer like this", "Change what gets set aside"). Every count
// comes from the same grouping the Inbox uses (db grouper), run on the preferences and rules as they would be.
import { EMPLOYMENT_TYPES, EXPERIENCE_LEVELS, WORK_MODES, yearsLimit, type EmploymentType, type ExperienceLevel, type WorkMode } from "./choices.ts";
import { isFollowed, type Company } from "./companies.ts";
import { getJob, getScore, getSkip, grouper, type AsideView, type InboxEntry, type InboxGroup, type SetAside, type Store } from "./db/index.ts";
import { employmentTypeOf } from "./filters.ts";
import { inUse, type MatchField, type Rule, type RuleMatch } from "./less.ts";
import type { Preferences } from "./prefs.ts";
import { roleKinds, stageOf } from "./relevance.ts";
import { fitOf, yearsCeiling } from "./scoring/score.ts";
import type { Filters } from "./settings.ts";
import { containsPhrase, containsTerm, nameKey, placeOf, samePlaceName, tokens, workModeOf } from "./text.ts";

export type GroupCounts = { main: number; lower: number; setAside: number };
// `aside` jobs leave the list (main or lower), `back` jobs come into it, and `after` is the three groups once the
// change is made. A job in no group is folded into another as one more place of it.
export type Effect = { aside: number; back: number; after: GroupCounts };

export type Groups = ReadonlyMap<string, InboxGroup>;

// The three numbers the Inbox shows for a grouping. Set aside there also lists the jobs the user removed, and leaves
// out the ones its tidy has taken out of view; `view` says which.
export function countGroups(groups: Groups, view: AsideView): GroupCounts {
  const counts: GroupCounts = { main: 0, lower: 0, setAside: view.removed };
  for (const [id, g] of groups) {
    if (g !== "set_aside") counts[g]++;
    else if (!view.tidied.has(id)) counts.setAside++;
  }
  return counts;
}

export function effectOf(before: Groups, after: Groups, view: AsideView): Effect {
  const listed = (group: InboxGroup | undefined) => group !== undefined && group !== "set_aside";
  let aside = 0;
  let back = 0;
  for (const [id, was] of before) if (listed(was) && !listed(after.get(id))) aside++;
  for (const [id, now] of after) if (listed(now) && !listed(before.get(id))) back++;
  return { aside, back, after: countGroups(after, view) };
}

// A change as the page sends it to the routes that make it: preference fields to save, a rule to add, a rule to
// switch on or off, or a title to keep whatever the AI said of it (db ownTitle).
export type Apply = { filters: Partial<Filters> } | { rule: RuleMatch } | { ruleEnabled: { id: number; enabled: boolean } } | { keepTitle: string };

// The preferences and rules a change would leave, and the titles it keeps. Only the fields the grouping reads are
// changed.
export function withChange(
  prefs: Preferences, rules: readonly Rule[], apply: Apply, nextId = -1,
): { prefs: Preferences; rules: readonly Rule[]; kept?: readonly string[] } {
  if ("keepTitle" in apply) return { prefs, rules, kept: [apply.keepTitle] };
  if ("rule" in apply) return { prefs, rules: [...rules, draftRule(nextId, apply.rule)] };
  if ("ruleEnabled" in apply) {
    const { id, enabled } = apply.ruleEnabled;
    return { prefs, rules: rules.map((r) => (r.id === id ? { ...r, state: "approved", enabled } : r)) };
  }
  const f = apply.filters;
  return {
    rules,
    prefs: {
      ...prefs,
      roles: f.roles ?? prefs.roles,
      experience: f.experience ?? prefs.experience,
      graduatePrograms: f.graduatePrograms === undefined ? prefs.graduatePrograms : (f.graduatePrograms ?? undefined),
      tamheer: f.tamheer === undefined ? prefs.tamheer : (f.tamheer ?? undefined),
      workModes: f.workModes ?? prefs.workModes,
      employmentTypes: f.employmentTypes ?? prefs.employmentTypes,
      excludeTitleTerms: f.excludeTitleTerms ?? prefs.excludeTitleTerms,
      locations: { allowed: f.places ?? prefs.locations.allowed },
      salaryMin: f.salaryMin === undefined ? prefs.salaryMin : f.salaryMin === null ? undefined : { amount: f.salaryMin, currency: prefs.salaryMin?.currency ?? "SAR", period: "month" },
      maxYearsAsked: f.maxYearsAsked === undefined ? prefs.maxYearsAsked : (f.maxYearsAsked ?? undefined),
    },
  };
}

const draftRule = (id: number, match: RuleMatch): Rule => ({
  id, phrase: "", match, source: { jobIds: [], reasons: [] }, state: "approved", enabled: true, createdAt: "", updatedAt: "", origin: "you", seenAt: null,
});

// A rule with how many of the jobs listed now it covers: the jobs it sets aside while in use (they come back when it
// is switched off), or the jobs it would set aside once switched on or approved. `evidence` is the jobs it came from,
// for the person to see why it is there, each with the reason they typed when they removed it.
export type Evidence = { id: string; title: string; company: string | null; note: string | null };
export type RuleView = Rule & { jobs: number; evidence: Evidence[] };

// The three groups as they are now, and every rule that is not deleted with its count.
export type PreferencesView = { counts: GroupCounts; rules: RuleView[] };

export function preferencesView(store: Store, prefs: Preferences, rules: readonly Rule[]): PreferencesView {
  const under = grouper(store);
  const now = under(prefs, rules);
  return {
    counts: countGroups(now, under.view),
    rules: rules
      .filter((r) => r.state !== "rejected")
      .map((r) => {
        const flipped = withChange(prefs, rules, { ruleEnabled: { id: r.id, enabled: !inUse(r) } });
        const effect = effectOf(now, under(flipped.prefs, flipped.rules), under.view);
        const evidence = r.source.jobIds.flatMap((id) => {
          const job = getJob(store, id);
          return job ? [{ id, title: job.title, company: job.company, note: getSkip(store, id).note }] : [];
        });
        return { ...r, jobs: inUse(r) ? effect.back : effect.aside, evidence };
      }),
  };
}

// What saving `next` over `prefs` does to the jobs listed now.
export function effectOfSave(store: Store, prefs: Preferences, next: Preferences, rules: readonly Rule[]): Effect {
  const under = grouper(store);
  return effectOf(under(prefs, rules), under(next, rules), under.view);
}

// What a change is, for the page to word in its own language.
export type What =
  // Set aside by a new rule: titles with a word, a company, a place. A place the user listed as one of theirs is
  // set aside by taking it off that list instead, so the list and the rules never say opposite things.
  | { kind: "title"; term: string }
  | { kind: "company"; name: string }
  | { kind: "place"; place: string }
  // Stop (`on` false) or start (`on` true) looking for a career stage, a job type or a way of working.
  | { kind: "stage"; stage: ExperienceLevel; on: boolean }
  | { kind: "type"; type: EmploymentType; on: boolean }
  | { kind: "mode"; mode: WorkMode; on: boolean }
  // Bring back: stop leaving out a title word, look in one more place, look for one more role, switch a rule off.
  | { kind: "keepWord"; term: string }
  | { kind: "addPlace"; place: string }
  | { kind: "addRole"; role: string }
  | { kind: "ruleOff"; rule: Rule }
  // Keep a title the AI set aside: the owner's word wins over the AI's from then on.
  | { kind: "keepTitle"; title: string }
  // Allow postings that ask for up to this many years of experience.
  | { kind: "maxYears"; years: number };

export type Option = { what: What; apply: Apply; effect: Effect };

// The one-press changes offered for a job. `aside`: changes drawn from the job that set jobs like it aside, for a job
// in the list. `back`: the change that brings a set-aside job back. A page that has made one of the changes asks again
// with the same `offer`, so the other rows' counts stay true while the job itself has moved. `fixed` is true for a job
// set aside by something no preference changes (the AI's score or one of its gates).
export const OFFERS = ["aside", "back"] as const;
export type Offer = (typeof OFFERS)[number];
export type JobOptions = {
  job: Pick<InboxEntry, "id" | "title" | "company" | "location" | "group" | "setAside">;
  offer: Offer;
  options: Option[];
  fixed: boolean;
};

const MAX_WORDS = 4;
// Words too common in titles to be worth a rule of their own.
const PLAIN = new Set(["of", "and", "the", "for", "in", "to", "a", "an", "at", "with", "و", "في", "من"]);

// The words of a title worth offering: not a number, not one of the user's own role words or a kind of role the title
// gate counts as theirs ("Developer" for an engineer in software), not a career stage (the stage has its own change),
// each once, in the title's order.
export function titleTerms(title: string, prefs: Pick<Preferences, "roles" | "excludeTitleTerms">): string[] {
  const own = new Set([...prefs.roles.flatMap((r) => tokens(r)), ...roleKinds(prefs.roles)]);
  const stage = stageOf(title)?.word;
  const stageWords = new Set(stage ? tokens(stage) : []);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of title.split(/[^\p{L}\p{N}]+/u).filter(Boolean)) {
    const [word] = tokens(raw);
    if (!word || word.length < 3 || /^\d+$/.test(word) || PLAIN.has(word) || own.has(word) || stageWords.has(word) || seen.has(word)) continue;
    if (prefs.excludeTitleTerms.some((t) => containsTerm(raw, t))) continue;
    seen.add(word);
    out.push(raw);
  }
  return out;
}
const titleWords = (title: string, prefs: Preferences) => titleTerms(title, prefs).slice(0, MAX_WORDS);

// Each fixed choice as the list that holds it; an empty list means every value.
const chosen = <T extends string>(list: readonly T[], all: readonly T[]): T[] => (list.length ? [...list] : [...all]);
const without = <T extends string>(list: readonly T[], all: readonly T[], value: T): T[] => chosen(list, all).filter((v) => v !== value);
const withValue = <T extends string>(list: readonly T[], all: readonly T[], value: T): T[] => {
  const next = all.filter((v) => list.includes(v) || v === value);
  return next.length === all.length ? [] : next;
};

const MAX_ROLE = 60;

function asideChanges(job: InboxEntry, prefs: Preferences, followed: readonly Company[]): { what: What; apply: Apply }[] {
  const out: { what: What; apply: Apply }[] = [];
  const rule = (field: MatchField, term: string, what: What) => out.push({ what, apply: { rule: { [field]: [term] } } });
  for (const term of titleWords(job.title, prefs)) rule("title", term, { kind: "title", term });
  // A company the user follows is one they asked to see: the way to see less of it is to stop following it.
  if (job.company && !isFollowed({ name: job.company, careersUrl: null }, followed)) rule("company", job.company, { kind: "company", name: job.company });
  const place = placeOf(job.location);
  if (place && workModeOf(job) !== "remote") {
    const allowed = prefs.locations.allowed;
    const mine = allowed.filter((want) => samePlaceName(want, place));
    if (mine.length === 0) rule("location", place, { kind: "place", place });
    // Their only place cannot be taken off: an empty list means anywhere.
    else if (mine.length < allowed.length) out.push({ what: { kind: "place", place }, apply: { filters: { places: allowed.filter((want) => !mine.includes(want)) } } });
  }
  const stage = stageOf(job.title)?.stage ?? (job.door === "internship" ? "intern" : undefined);
  if (stage && chosen(prefs.experience, EXPERIENCE_LEVELS).length > 1) {
    out.push({ what: { kind: "stage", stage, on: false }, apply: { filters: { experience: without(prefs.experience, EXPERIENCE_LEVELS, stage) } } });
  }
  // An internship is both a level and a job type, and the title's one word says both: the level alone is offered.
  // Full time is what a job is unless it says otherwise, so it is never what sets this job apart.
  const type = employmentTypeOf(job);
  if (type && type !== "full_time" && !(type === "internship" && stage === "intern") && chosen(prefs.employmentTypes, EMPLOYMENT_TYPES).length > 1) {
    out.push({ what: { kind: "type", type, on: false }, apply: { filters: { employmentTypes: without(prefs.employmentTypes, EMPLOYMENT_TYPES, type) } } });
  }
  const mode = workModeOf(job);
  if (mode && chosen(prefs.workModes, WORK_MODES).length > 1) {
    out.push({ what: { kind: "mode", mode, on: false }, apply: { filters: { workModes: without(prefs.workModes, WORK_MODES, mode) } } });
  }
  return out;
}

function backChanges(job: InboxEntry, aside: SetAside, prefs: Preferences, rules: readonly Rule[]): { what: What; apply: Apply }[] {
  const out: { what: What; apply: Apply }[] = [];
  const keepWord = (term: string) =>
    out.push({ what: { kind: "keepWord", term }, apply: { filters: { excludeTitleTerms: prefs.excludeTitleTerms.filter((t) => nameKey(t) !== nameKey(term)) } } });
  if (aside.kind === "rule") {
    const rule = rules.find((r) => r.id === aside.ruleId);
    if (rule) out.push({ what: { kind: "ruleOff", rule }, apply: { ruleEnabled: { id: rule.id, enabled: false } } });
  } else if (aside.kind === "years") {
    // The smallest raise that brings this job back.
    out.push({ what: { kind: "maxYears", years: aside.asked }, apply: { filters: { maxYearsAsked: aside.asked } } });
  } else if (aside.kind === "filter") {
    for (const filter of aside.filters) {
      const mode = workModeOf(job);
      const type = employmentTypeOf(job);
      const place = placeOf(job.location);
      if (filter === "work_mode" && mode) out.push({ what: { kind: "mode", mode, on: true }, apply: { filters: { workModes: withValue(prefs.workModes, WORK_MODES, mode) } } });
      if (filter === "employment_type" && type) {
        out.push({ what: { kind: "type", type, on: true }, apply: { filters: { employmentTypes: withValue(prefs.employmentTypes, EMPLOYMENT_TYPES, type) } } });
      }
      if (filter === "location" && place) out.push({ what: { kind: "addPlace", place }, apply: { filters: { places: [...prefs.locations.allowed, place] } } });
      if (filter === "title_terms") for (const term of prefs.excludeTitleTerms.filter((t) => containsTerm(job.title, t))) keepWord(term);
    }
  } else if (aside.kind === "off_target") {
    const { code, term } = aside.why;
    const stage = stageOf(job.title)?.stage;
    // An event or a list of jobs is not a role to add.
    if (code === "not_a_job") return out;
    // The AI set the title aside: the owner keeps it, and the AI is not asked about it again.
    if (code === "judged_drop") {
      out.push({ what: { kind: "keepTitle", title: job.title }, apply: { keepTitle: job.title } });
      return out;
    }
    if (code === "left_out" && term) keepWord(term);
    else if (code === "stage" && stage) out.push({ what: { kind: "stage", stage, on: true }, apply: { filters: { experience: withValue(prefs.experience, EXPERIENCE_LEVELS, stage) } } });
    else if (job.title.length <= MAX_ROLE) out.push({ what: { kind: "addRole", role: job.title }, apply: { filters: { roles: [...prefs.roles, job.title] } } });
  }
  return out;
}

// A job the user removed was set aside by the user, not by a preference: it is offered the changes that set jobs
// like it aside.
const offerFor = (job: InboxEntry): Offer => (job.setAside && job.setAside.kind !== "removed" ? "back" : "aside");

export function jobOptions(
  store: Store, prefs: Preferences, rules: readonly Rule[], followed: readonly Company[], job: InboxEntry, offer: Offer = offerFor(job),
): JobOptions {
  const under = grouper(store);
  const now = under(prefs, rules);
  const listed = countGroups(now, under.view);
  // A Poor score that only the years asked hold down (scoring/score.ts yearsCeiling) comes back as a years limit does.
  const stored = job.setAside?.kind === "low_score" ? getScore(store, job.id) : null;
  const heldAt = stored && fitOf(stored.score) !== "poor" && yearsCeiling(stored.years, yearsLimit(prefs)) !== null ? (stored.years as number) : null;
  const aside: SetAside | null = heldAt === null ? job.setAside : { kind: "years", asked: heldAt, limit: yearsLimit(prefs)! };
  const changes = offer === "aside" ? asideChanges(job, prefs, followed) : aside ? backChanges(job, aside, prefs, rules) : [];
  const options = changes
    .map(({ what, apply }): Option => {
      const next = withChange(prefs, rules, apply);
      return { what, apply, effect: effectOf(now, under(next.prefs, next.rules, next.kept), under.view) };
    })
    // A change that would move nothing is not worth a row, and one that would set aside most of the list is not
    // "fewer like this": it is what the whole list has in common, such as the city the user lives in.
    .filter((o) => (offer === "back" ? o.effect.back > 0 : o.effect.aside > 0 && o.effect.aside * 2 <= listed.main + listed.lower));
  const { id, title, company, location, group, setAside } = job;
  return { job: { id, title, company, location, group, setAside }, offer, options, fixed: heldAt === null && setAside !== null && (setAside.kind === "low_score" || setAside.kind === "veto") };
}
