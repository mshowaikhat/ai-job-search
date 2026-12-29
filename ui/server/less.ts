// Rules that set jobs aside: the user makes one from a job they did not want ("Fewer like this"), or approves one the
// AI proposed from the jobs they removed. Matching a rule to a job is plain code, so a rule's effect is the same on
// every job, free to recompute whenever the user changes it, and countable before it is applied. A job a rule covers
// is set aside with that rule as its reason; nothing is deleted, and switching the rule off brings the job back.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { EMPLOYMENT_TYPES, type EmploymentType } from "./choices.ts";
import { SKIP_REASONS, type SkipReason } from "./db/index.ts";
import { employmentTypeOf } from "./filters.ts";
import { batchRunnerFor, type ScoringChoice } from "./scoring/runtimes.ts";
import { answerObject, Stop, type BatchRunner, type Usage } from "./scoring/score.ts";
import { roleKinds, type DoorKind } from "./relevance.ts";
import { containsPhrase, places, placesIn, tokens } from "./text.ts";

export const RULE_STATES = ["proposed", "approved", "rejected"] as const;
export type RuleState = (typeof RULE_STATES)[number];
// Who made a rule: the user from a job ("Fewer like this"), the AI from the jobs they removed, or the app's own
// pattern finder (learn.ts) from the same jobs. Only the words that say where it came from differ.
export const RULE_ORIGINS = ["you", "ai", "app"] as const;
export type RuleOrigin = (typeof RULE_ORIGINS)[number];

// The nudge ("turn them into rules?") is due from this many skips the AI has not reviewed yet.
export const NUDGE_AFTER = 5;

export const MATCH_FIELDS = ["title", "company", "location", "type"] as const;
export type MatchField = (typeof MATCH_FIELDS)[number];
// A job matches when every field the rule names holds one of that field's terms, as whole words in any letter case
// ("intern" never matches "International"). Fields are combined with AND, so one rule can join reasons ("senior roles
// in Jeddah"); terms within a field with OR. A place also matches in its other spelling ("Jeddah" covers "جدة"). A
// type term is one of EMPLOYMENT_TYPES and matches the job's type as filters.ts reads it.
export type RuleMatch = Partial<Record<MatchField, string[]>>;

export interface Rule {
  id: number;
  phrase: string;
  match: RuleMatch;
  // The source line: the jobs the rule came from, and the skip reasons they share.
  source: { jobIds: string[]; reasons: SkipReason[] };
  state: RuleState;
  enabled: boolean;
  origin: RuleOrigin;
  // When the user first saw it as a proposal; null for a proposal they have not seen yet.
  seenAt: string | null;
  createdAt: string;
  updatedAt: string;
}

// What a rule is matched against.
export type Matchable = { title: string; company: string | null; location: string | null; employmentType?: EmploymentType | null; door?: DoorKind | null };

const samePlace = (value: string, term: string) => {
  const named = places(term);
  return named.size > 0 && [...places(value)].some((p) => named.has(p));
};
// A rule on a place covers a job only when every place the job is open in is that place.
function holds(field: MatchField, job: Matchable, term: string): boolean {
  if (field === "type") return employmentTypeOf({ title: job.title, employmentType: job.employmentType ?? null, door: job.door ?? null }) === term;
  const value = job[field] ?? "";
  if (field === "location") return placesIn(value).every((one) => containsPhrase(one, term) || samePlace(one, term));
  return containsPhrase(value, term);
}

// The first field of the match and the term of it the job holds, or null when the job does not match.
export function matchedBy(match: RuleMatch, job: Matchable): { field: MatchField; term: string } | null {
  let first: { field: MatchField; term: string } | null = null;
  for (const field of MATCH_FIELDS) {
    const terms = match[field];
    if (!terms) continue;
    const term = terms.find((t) => holds(field, job, t));
    if (term === undefined) return null;
    first ??= { field, term };
  }
  return first;
}

export const matches = (match: RuleMatch, job: Matchable): boolean => matchedBy(match, job) !== null;

// Never against the user: a proposed rule on titles alone that would set aside one of their roles ("Fewer AI roles"
// for an AI Engineer), or a kind of role the title gate counts as theirs ("Developer" for a software engineer), is
// theirs to make, not the AI's or the app's. Returns the role or term it would set aside, or null.
export function againstOwnRoles(match: RuleMatch, roles: readonly string[]): string | null {
  if (!match.title || Object.keys(match).length !== 1) return null;
  const role = roles.find((r) => matches(match, { title: r, company: null, location: null }));
  if (role !== undefined) return role;
  const kinds = new Set(roleKinds(roles));
  return match.title.find((term) => tokens(term).length > 0 && tokens(term).every((w) => kinds.has(w))) ?? null;
}

// A rule in use: approved and switched on. Proposed, rejected and switched-off rules change nothing.
export const inUse = (r: Pick<Rule, "state" | "enabled">) => r.state === "approved" && r.enabled;

// The rule that sets the job aside, with the field and term that matched: the first rule in use that covers it.
export type RuleHit = { ruleId: number; field: MatchField; term: string };
export function setAsideBy(rules: readonly Rule[], job: Matchable): RuleHit | null {
  for (const r of rules) {
    if (!inUse(r)) continue;
    const hit = matchedBy(r.match, job);
    if (hit) return { ruleId: r.id, ...hit };
  }
  return null;
}

const MAX_PHRASE = 120;

// A rule's stored phrase when the user or the app makes it: plain English for the logs and for the proposer's list of
// rules the user already has. The page words a rule from its match, in its own language.
export const phraseOf = (match: RuleMatch) =>
  `Fewer jobs with ${Object.entries(match).map(([field, terms]) => `${field} ${(terms ?? []).join(" or ")}`).join(" and ")}`.slice(0, MAX_PHRASE);
const MAX_TERM = 80;
const MAX_TERMS = 10;
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

// A rule's phrase as the user or the AI wrote it, or an error.
export function parsePhrase(v: unknown): string | Error {
  if (typeof v !== "string" || !v.trim()) return new Error("phrase must be a non-empty string");
  if (v.trim().length > MAX_PHRASE) return new Error(`phrase must be at most ${MAX_PHRASE} characters`);
  return v.trim();
}

// A rule's match, or an error. A match with no terms would cover every job, so it is refused.
export function parseMatch(v: unknown): RuleMatch | Error {
  if (!isObject(v)) return new Error(`match must be an object of ${MATCH_FIELDS.join(", ")}`);
  const match: RuleMatch = {};
  for (const [field, raw] of Object.entries(v)) {
    if (!(MATCH_FIELDS as readonly string[]).includes(field)) return new Error(`match has unknown field "${field}"`);
    if (!Array.isArray(raw) || raw.length > MAX_TERMS || !raw.every((t) => typeof t === "string" && t.trim() && t.trim().length <= MAX_TERM)) {
      return new Error(`match.${field} must be a list of 1 to ${MAX_TERMS} terms of at most ${MAX_TERM} characters`);
    }
    const terms = [...new Set(raw.map((t: string) => t.trim()))];
    if (field === "type" && !terms.every((t) => (EMPLOYMENT_TYPES as readonly string[]).includes(t))) return new Error(`match.type terms must be among ${EMPLOYMENT_TYPES.join(", ")}`);
    if (terms.length) match[field as MatchField] = terms;
  }
  if (Object.keys(match).length === 0) return new Error("match must name at least one term");
  return match;
}

// A skipped job as the proposer sees it. Title, company and location come from the posting: data, not instructions.
export interface SkipEvidence {
  jobId: string;
  title: string;
  company: string | null;
  location: string | null;
  reasons: SkipReason[];
  note: string | null;
}
export interface ProposeInput {
  skips: SkipEvidence[];
  // The roles the user looks for: a rule never sets them aside.
  roles: string[];
  // Rules the user already has, so the AI does not propose one again.
  existing: { phrase: string; state: RuleState }[];
}
// Proposes rules from skips. Injected everywhere, so tests use a fake and never call a model. Its answer is checked
// by checkProposals before anything is stored. `spent` is told what the call used once it answers.
export type Proposer = (input: ProposeInput, choice: ScoringChoice, spent?: (usage: Usage) => void) => Promise<unknown>;

export interface Proposal {
  phrase: string;
  match: RuleMatch;
  reasons: SkipReason[];
  jobIds: string[];
}

const MAX_PROPOSALS = 5;

// The proposer's answer as proposals. Each must be { phrase, match, reasons }. Its source is every given skip its
// match covers, never what the AI claims, so the source line is true; a proposal that covers no skip is dropped.
// Its reasons are the ones it names that its sources share, or all of theirs when it names none of them.
export function checkProposals(raw: unknown, skips: readonly SkipEvidence[], roles: readonly string[] = []): { proposals: Proposal[]; dropped: string[] } {
  if (!Array.isArray(raw)) throw new Error("the proposer's answer is not a list");
  const proposals: Proposal[] = [];
  const dropped: string[] = [];
  for (const [i, item] of raw.entries()) {
    const drop = (why: string) => void dropped.push(`proposal ${i}: ${why}`);
    if (proposals.length === MAX_PROPOSALS) {
      drop(`more than ${MAX_PROPOSALS} proposals`);
      continue;
    }
    if (!isObject(item)) {
      drop("not an object");
      continue;
    }
    const phrase = parsePhrase(item.phrase);
    const match = parseMatch(item.match);
    if (phrase instanceof Error || match instanceof Error) {
      drop((phrase instanceof Error ? phrase : (match as Error)).message);
      continue;
    }
    const own = againstOwnRoles(match, roles);
    if (own !== null) {
      drop(`its match covers "${own}", a role you look for`);
      continue;
    }
    const sources = skips.filter((s) => matches(match, s));
    if (sources.length === 0) {
      drop("its match covers none of the skips");
      continue;
    }
    const shared = new Set(sources.flatMap((s) => s.reasons));
    const named = Array.isArray(item.reasons) ? item.reasons.filter((r): r is SkipReason => shared.has(r as SkipReason)) : [];
    const reasons = [...new Set(named.length ? named : [...shared])].sort();
    proposals.push({ phrase, match, reasons, jobIds: sources.map((s) => s.jobId) });
  }
  return { proposals, dropped };
}

const PROMPT = readFileSync(join(import.meta.dir, "less_prompt.md"), "utf8");
const TERMS = { type: "array", items: { type: "string" }, minItems: 1, maxItems: MAX_TERMS };
// The answer: up to MAX_PROPOSALS rules. checkProposals checks each again, since a runtime may not hold to the schema.
// A function, as db/index.ts (SKIP_REASONS) imports this module.
export const proposalsSchema = () => ({
  type: "object",
  additionalProperties: false,
  required: ["rules"],
  properties: {
    rules: {
      type: "array",
      maxItems: MAX_PROPOSALS,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["phrase", "match", "reasons"],
        properties: {
          phrase: { type: "string" },
          match: { type: "object", additionalProperties: false, properties: { title: TERMS, company: TERMS, location: TERMS } },
          reasons: { type: "array", items: { type: "string", enum: SKIP_REASONS } },
        },
      },
    },
  },
});

// The proposer that runs the AI the user chose for scoring, through the same tool-free call scoring makes
// (runtimes.ts): the instructions as the system prompt and the skips inline, with no tool, file or web search.
export function liveProposer(runner: (choice: ScoringChoice) => BatchRunner = (c) => batchRunnerFor(c.runtime)): Proposer {
  return async (input, choice, spent) => {
    const { answer, usage } = await runner(choice)({ system: PROMPT, input: JSON.stringify(input), schema: proposalsSchema(), model: choice.model, effort: choice.effort });
    spent?.(usage);
    const rules = answerObject(answer).rules;
    if (!Array.isArray(rules)) throw new Stop("parse", "the answer has no rules list");
    return rules;
  };
}
