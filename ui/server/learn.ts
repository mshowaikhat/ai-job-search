// The app learning from what the user removes, in plain code with no AI. It reads the jobs they removed (and the
// reason they tapped, if any), finds what several of them share (a title word or phrase, a company, a level, a place,
// a job type) and proposes a rule for it, as a proposal in the same rule model the user's own rules and the AI's
// suggestions use (less.ts). Nothing is set aside until the user accepts it in Preferences.
//
// When a pattern is worth a proposal:
//   - Weight. A silent removal counts 1 toward every pattern of its job. A removal with a tapped reason says what was
//     wrong, so it counts 2 toward patterns of that kind and nothing toward the others. A reason typed in the person's
//     own words names no kind this code can read, so it counts as a silent one here; the AI's "Suggest rules" reads it.
//   - Only once asked. A removal whose reason may still come (the Undo toast is up) is left out until that window has
//     closed, so a tapped reason never takes back a proposal the silent removal had just made.
//   - Enough of it. At least MIN_JOBS removals and MIN_WEIGHT weight: four silent removals, or three with one reason
//     tapped. Two alike are a coincidence in a list of hundreds.
//   - Never against the user. Not a word of a role they look for, a company they follow, a place, level or job type
//     they chose; and not a pattern the jobs they kept share: their removals must outnumber their kept jobs that
//     match KEPT_RATIO to 1.
//   - Never most of the list. A pattern that would set aside more than half the jobs listed now is what the whole list
//     has in common, as "Fewer like this" holds too.
//   - One proposal per group of jobs. When two patterns come from mostly the same removals, the one with more weight
//     stays, then the one that sets aside fewer jobs now (the narrower).
//   - A dismissed proposal comes back only once its evidence has doubled and grown by at least three removals.
import { countGroups, effectOf, titleTerms, withChange } from "./changes.ts";
import { isFollowed, type Company } from "./companies.ts";
import {
  addLearned, dropProposal, grouper, keptJobs, listRules, removals, setRuleSources, updateRule, type ActedJob, type Removal, type SkipReason,
  type Store,
} from "./db/index.ts";
import { employmentTypeOf } from "./filters.ts";
import { againstOwnRoles, inUse, matches, phraseOf, type RuleMatch } from "./less.ts";
import type { Preferences } from "./prefs.ts";
import { stageOf } from "./relevance.ts";
import { containsPhrase, nameKey, placeOf, places, samePlaceName, tokens, workModeOf } from "./text.ts";

export const MIN_JOBS = 3;
export const MIN_WEIGHT = 4;
export const KEPT_RATIO = 3;
export const AGAIN_FACTOR = 2;
export const AGAIN_MORE = 3;

export const PATTERN_KINDS = ["title", "level", "company", "place", "type"] as const;
export type PatternKind = (typeof PATTERN_KINDS)[number];

// The kind of pattern each reason the user can tap points at. A salary reason points at none: pay is a preference.
export const REASON_KIND: Partial<Record<SkipReason, PatternKind>> = {
  role_type: "title", seniority: "level", company: "company", location: "place", job_type: "type",
};

export type Pattern = { kind: PatternKind; key: string; match: RuleMatch; jobIds: string[]; weight: number; reasons: SkipReason[] };

type Feature = { kind: PatternKind; key: string; term: string };

// The career-stage words a role the user looks for holds ("manager" for "Product Manager"): never a level to set aside.
const ownWords = (prefs: Pick<Preferences, "roles">) => new Set(prefs.roles.flatMap((r) => tokens(r)));

// A place's key: the known place it names in either script, or its words.
const placeKey = (place: string) => [...places(place)].find((p) => p !== "remote") ?? nameKey(place);

// What a removed job could share with others, leaving out whatever the user asked for.
function features(job: Removal, prefs: Preferences, followed: readonly Company[]): Feature[] {
  const out: Feature[] = [];
  const terms = titleTerms(job.title, prefs);
  for (const term of terms) out.push({ kind: "title", key: `title:${nameKey(term)}`, term });
  // Two words side by side ("Business Development"), each one worth offering.
  for (let i = 1; i < terms.length; i++) {
    const pair = `${terms[i - 1]} ${terms[i]}`;
    if (containsPhrase(job.title, pair)) out.push({ kind: "title", key: `title:${nameKey(pair)}`, term: pair });
  }
  const stage = stageOf(job.title);
  // A level the user named is one they asked for; one they left out is set aside already.
  if (stage && prefs.experience.length === 0 && !tokens(stage.word).some((w) => ownWords(prefs).has(w))) {
    out.push({ kind: "level", key: `level:${stage.stage}`, term: stage.word });
  }
  if (job.company && !isFollowed({ name: job.company, careersUrl: null }, followed)) out.push({ kind: "company", key: `company:${nameKey(job.company)}`, term: job.company });
  const place = placeOf(job.location);
  if (place && workModeOf(job) !== "remote" && !prefs.locations.allowed.some((want) => samePlaceName(want, place))) {
    out.push({ kind: "place", key: `place:${placeKey(place)}`, term: place });
  }
  const type = employmentTypeOf(job);
  if (type && type !== "full_time" && prefs.employmentTypes.length === 0) out.push({ kind: "type", key: `type:${type}`, term: type });
  return out;
}

const FIELD: Record<PatternKind, keyof RuleMatch> = { title: "title", level: "title", company: "company", place: "location", type: "type" };

// How much one removal says about a pattern of this kind.
function weightOf(reasons: readonly SkipReason[], kind: PatternKind): number {
  const tapped = reasons.filter((r) => r !== "other");
  if (tapped.length === 0) return 1;
  return tapped.some((r) => REASON_KIND[r] === kind) ? 2 : 0;
}

// The patterns enough removals share, strongest first, before the list is consulted. Pure: tests hold it directly.
export function findPatterns(removed: readonly Removal[], kept: readonly ActedJob[], prefs: Preferences, followed: readonly Company[]): Pattern[] {
  const found = new Map<string, { kind: PatternKind; terms: string[]; jobs: Map<string, number>; reasons: Set<SkipReason> }>();
  for (const job of removed) {
    for (const f of features(job, prefs, followed)) {
      const w = weightOf(job.reasons, f.kind);
      if (w === 0) continue;
      let p = found.get(f.key);
      if (!p) found.set(f.key, (p = { kind: f.kind, terms: [], jobs: new Map(), reasons: new Set() }));
      // A level gathers every word that named it ("Senior", "Lead"); any other pattern keeps the first spelling seen.
      if (p.terms.length === 0 || (f.kind === "level" && !p.terms.some((t) => nameKey(t) === nameKey(f.term)))) p.terms.push(f.term);
      p.jobs.set(job.id, Math.max(p.jobs.get(job.id) ?? 0, w));
      for (const r of job.reasons) if (REASON_KIND[r] === f.kind) p.reasons.add(r);
    }
  }
  const out: Pattern[] = [];
  for (const [key, p] of found) {
    const weight = [...p.jobs.values()].reduce((a, b) => a + b, 0);
    if (p.jobs.size < MIN_JOBS || weight < MIN_WEIGHT) continue;
    const match: RuleMatch = { [FIELD[p.kind]]: p.terms };
    const keptLike = kept.filter((k) => matches(match, k)).length;
    if (keptLike > 0 && p.jobs.size < KEPT_RATIO * keptLike) continue;
    out.push({ kind: p.kind, key, match, jobIds: [...p.jobs.keys()], weight, reasons: [...p.reasons].sort() });
  }
  return out.sort((a, b) => b.weight - a.weight || b.jobIds.length - a.jobIds.length || a.key.localeCompare(b.key));
}

// The pattern a stored rule stands for, so a proposal is matched to the rule it would repeat whoever made it, and a
// level keeps its identity while it gathers words. Null for a rule no single pattern describes.
export function patternKeyOf(match: RuleMatch): string | null {
  const fields = Object.keys(match) as (keyof RuleMatch)[];
  if (fields.length !== 1) return null;
  const terms = match[fields[0]!]!;
  switch (fields[0]) {
    case "type":
      return terms.length === 1 ? `type:${terms[0]}` : null;
    case "company":
      return terms.length === 1 ? `company:${nameKey(terms[0]!)}` : null;
    case "location":
      return terms.length === 1 ? `place:${placeKey(terms[0]!)}` : null;
    case "title": {
      const stages = terms.map((t) => stageOf(t));
      const level = stages[0]?.stage;
      if (level && stages.every((s, i) => s?.stage === level && nameKey(s.word) === nameKey(terms[i]!))) return `level:${level}`;
      return terms.length === 1 ? `title:${nameKey(terms[0]!)}` : null;
    }
    default:
      return null;
  }
}

// Two matches that stand for the same rule: the same pattern, or the same fields and terms in any order and case.
export const sameRuleKey = (match: RuleMatch): string =>
  patternKeyOf(match) ?? JSON.stringify(Object.entries(match).map(([f, terms]) => [f, (terms ?? []).map((t) => nameKey(t)).sort()]).sort());

const overlap = (a: readonly string[], b: readonly string[]) => a.filter((id) => b.includes(id)).length;
const sameIds = (a: readonly string[], b: readonly string[]) => a.length === b.length && overlap(a, b) === a.length;

export type Learned = { proposed: number; updated: number; dropped: number };

// Brings the app's proposals in line with what the user has removed now: new patterns proposed, a proposal's evidence
// kept current, a dismissed one proposed again once its evidence has grown enough, and an unanswered one whose
// pattern has gone taken away. Running it twice changes nothing the second time. `asking` names removals whose reason
// window is still open: they count once it closes.
export function learn(store: Store, prefs: Preferences, followed: readonly Company[], { asking = new Set<string>() }: { asking?: ReadonlySet<string> } = {}): Learned {
  const removed = removals(store).filter((r) => !asking.has(r.id));
  const rules = listRules(store);
  const candidates = findPatterns(removed, keptJobs(store), prefs, followed);
  const done: Learned = { proposed: 0, updated: 0, dropped: 0 };
  const keep = new Set<number>();
  if (candidates.length) {
    const under = grouper(store);
    const now = under(prefs, rules);
    const listed = countGroups(now, under.view);
    const byId = new Map(removed.map((r) => [r.id, r]));
    const counted = candidates
      .map((p) => {
        const next = withChange(prefs, rules, { rule: p.match });
        return { ...p, aside: effectOf(now, under(next.prefs, next.rules), under.view).aside };
      })
      .filter((p) => p.aside * 2 <= listed.main + listed.unscored + listed.lower)
      // Removals a rule in use already covers have nothing more to teach.
      .filter((p) => !rules.some((r) => inUse(r) && p.jobIds.every((id) => matches(r.match, byId.get(id)!))))
      .sort((a, b) => b.weight - a.weight || a.aside - b.aside || b.jobIds.length - a.jobIds.length);
    const chosen: typeof counted = [];
    for (const p of counted) if (!chosen.some((c) => overlap(c.jobIds, p.jobIds) * 2 > p.jobIds.length)) chosen.push(p);

    for (const p of chosen) {
      const same = rules.filter((r) => patternKeyOf(r.match) === p.key);
      if (same.some((r) => r.state === "approved")) continue;
      const open = same.find((r) => r.state === "proposed");
      if (open) {
        keep.add(open.id);
        if (open.origin === "app" && (!sameIds(open.source.jobIds, p.jobIds) || JSON.stringify(open.match) !== JSON.stringify(p.match))) {
          updateRule(store, open.id, { match: p.match, phrase: phraseOf(p.match) });
          setRuleSources(store, open.id, p.jobIds);
          done.updated++;
        }
        continue;
      }
      const dismissed = same.find((r) => r.state === "rejected");
      if (dismissed) {
        const was = dismissed.source.jobIds.length;
        if (p.jobIds.length < Math.max(was * AGAIN_FACTOR, was + AGAIN_MORE)) continue;
        updateRule(store, dismissed.id, { match: p.match, phrase: phraseOf(p.match) });
        setRuleSources(store, dismissed.id, p.jobIds, { again: true });
        keep.add(dismissed.id);
        done.proposed++;
        continue;
      }
      keep.add(addLearned(store, { phrase: phraseOf(p.match), match: p.match, reasons: p.reasons, jobIds: p.jobIds }).id);
      done.proposed++;
    }
  }
  for (const r of rules) {
    // A proposal stored before a guard existed, the AI's included, goes once the guard would refuse it.
    const refused = r.state === "proposed" && againstOwnRoles(r.match, prefs.roles) !== null;
    if (refused || (r.origin === "app" && r.state === "proposed" && !keep.has(r.id))) {
      dropProposal(store, r.id);
      done.dropped++;
    }
  }
  return done;
}
