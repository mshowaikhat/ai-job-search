// "Less of this": rules the user approves from their own skips. The AI proposes
// them; matching a rule to a job is plain code, so a rule's effect is the same
// on every job and free to recompute whenever the user changes it. A rule only
// lowers a job's score, by its strength. Hiding a job is a filter's job, never
// a rule's.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SkipReason } from "./db/index.ts";
import { runnerFor, type ScoringChoice } from "./scoring/runtimes.ts";
import type { Runner } from "./scoring/score.ts";

export const STRENGTHS = ["low", "medium", "high"] as const;
export type Strength = (typeof STRENGTHS)[number];
// Points a matching rule takes off the AI's score. The UI shows the step, never the points (DESIGN).
export const STRENGTH_POINTS: Record<Strength, number> = { low: 5, medium: 12, high: 25 };
export const NEW_RULE_STRENGTH: Strength = "medium";

export const RULE_STATES = ["proposed", "approved", "rejected"] as const;
export type RuleState = (typeof RULE_STATES)[number];

// The nudge ("turn them into rules?") is due from this many skips the AI has not reviewed yet.
export const NUDGE_AFTER = 5;

export const MATCH_FIELDS = ["title", "company", "location"] as const;
export type MatchField = (typeof MATCH_FIELDS)[number];
// A job matches when every field the rule names holds one of that field's terms, in any letter case. Fields are
// combined with AND, so one rule can join reasons ("senior roles in Jeddah"); terms within a field with OR.
export type RuleMatch = Partial<Record<MatchField, string[]>>;

export interface Rule {
  id: number;
  phrase: string;
  match: RuleMatch;
  // The source line: the skipped jobs the rule came from, and the skip reasons they share.
  source: { jobIds: string[]; reasons: SkipReason[] };
  state: RuleState;
  enabled: boolean;
  strength: Strength;
  createdAt: string;
  updatedAt: string;
}

// What a rule is matched against.
export type Matchable = { title: string; company: string | null; location: string | null };

export const matches = (match: RuleMatch, job: Matchable): boolean =>
  MATCH_FIELDS.every((field) => {
    const terms = match[field];
    if (!terms) return true;
    const value = (job[field] ?? "").toLocaleLowerCase();
    return terms.some((t) => value.includes(t.toLocaleLowerCase()));
  });

export interface RulePenalty {
  ruleId: number;
  points: number;
}

// The approved, enabled rules that match the job. Proposed, rejected and switched-off rules change nothing.
export const penalties = (rules: readonly Rule[], job: Matchable): RulePenalty[] =>
  rules
    .filter((r) => r.state === "approved" && r.enabled && matches(r.match, job))
    .map((r) => ({ ruleId: r.id, points: STRENGTH_POINTS[r.strength] }));

// Rules only lower a score: a negative penalty counts as zero, and the score never drops below 0.
export const applyRules = (aiScore: number, list: readonly RulePenalty[]): number =>
  Math.max(0, aiScore - list.reduce((sum, p) => sum + Math.max(0, p.points), 0));

const MAX_PHRASE = 120;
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
  // Rules the user already has, so the AI does not propose one again.
  existing: { phrase: string; state: RuleState }[];
}
// Proposes rules from skips. Injected everywhere, so tests use a fake and never call a model. Its answer is checked
// by checkProposals before anything is stored.
export type Proposer = (input: ProposeInput, choice: ScoringChoice) => Promise<unknown>;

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
export function checkProposals(raw: unknown, skips: readonly SkipEvidence[]): { proposals: Proposal[]; dropped: string[] } {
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

// The AI's final message: one JSON array, bare or in one ```json block.
export function parseProposerAnswer(text: string): unknown {
  const fences = [...text.matchAll(/```(?:json)?\s*\n([\s\S]*?)\n```/g)];
  if (fences.length > 1) throw new Error("the answer has more than one code block");
  try {
    return JSON.parse((fences[0]?.[1] ?? text).trim());
  } catch {
    throw new Error(`the answer is not JSON: ${text.trim().replace(/\s+/g, " ").slice(0, 300)}`);
  }
}

const PROMPT = readFileSync(join(import.meta.dir, "less_prompt.md"), "utf8");

// The proposer that runs the AI the user chose for scoring, through the same runners scoring uses.
export function liveProposer(runner: (choice: ScoringChoice) => Runner = (c) => runnerFor(c.runtime)): Proposer {
  return async (input, choice) => {
    const workDir = mkdtempSync(join(tmpdir(), "ksa-less-"));
    try {
      const file = join(workDir, "skips.json");
      writeFileSync(file, JSON.stringify(input, null, 2));
      const { text } = await runner(choice)({ template: PROMPT, args: file, workDir, model: choice.model, effort: choice.effort });
      return parseProposerAnswer(text);
    } finally {
      rmSync(workDir, { recursive: true, force: true });
    }
  };
}
