// AI scoring of stored jobs. The AI (claude -p or opencode run) runs /rank's
// posting-scorer subagent over a batch; this module gates the posting text
// first, parses the AI's answer strictly, and writes every score of a run in
// one transaction or none. Every run is recorded in score_runs.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  finishScoreRun, getJob, saveScores, startScoreRun, unscoredJobs, type Job, type Store,
} from "../db/index.ts";

import type { Runtime } from "./runtimes.ts";

export const LANGS = ["en", "ar"] as const;
export type Lang = (typeof LANGS)[number];

// DESIGN §1 score bands.
export type Band = "strong" | "worth_a_look" | "weak";
export const bandOf = (score: number): Band => (score >= 75 ? "strong" : score >= 55 ? "worth_a_look" : "weak");

// Scoring runs on its own after a refresh while fewer than this many jobs
// wait; at this many or more the user starts it ("Score N jobs").
export const AUTO_LIMIT = 15;
export type Trigger = { kind: "none" } | { kind: "auto"; pending: number } | { kind: "button"; pending: number };
export function trigger(pending: number): Trigger {
  if (pending === 0) return { kind: "none" };
  return pending < AUTO_LIMIT ? { kind: "auto", pending } : { kind: "button", pending };
}

// 04-job-evaluation.md's weights, in percent, as tools/rank_state.py holds them.
export const WEIGHTS = { technical: 30, experience: 25, behavioral: 15, career: 30 } as const;
export type Dimensions = Record<keyof typeof WEIGHTS, number>;
// Integer dimensions, rounded half up like rank_state.py's overall_score.
export const overall = (s: Dimensions): number =>
  Math.floor(((Object.keys(WEIGHTS) as (keyof Dimensions)[]).reduce((t, k) => t + s[k] * WEIGHTS[k], 0) + 50) / 100);

// An approved "Less of this" rule that applies to a job. PR 22 supplies them;
// until then no rule applies.
export interface RulePenalty {
  ruleId: number;
  points: number;
}
export type RuleHook = (job: Job) => readonly RulePenalty[];
export const NO_RULES: RuleHook = () => [];
// Rules only lower a score: a negative penalty counts as zero, and the score
// never drops below 0. Hiding a job is a filter's job, never a rule's.
export const applyRules = (aiScore: number, penalties: readonly RulePenalty[]): number =>
  Math.max(0, aiScore - penalties.reduce((sum, p) => sum + Math.max(0, p.points), 0));

// One job in the AI's answer: /rank Step 2's object plus `summary`.
export type ScorerResult =
  | { key: string; status: "scored"; scores: Dimensions; strengths: string[]; gaps: string[]; summary: string; guard: string }
  | { key: string; status: "expired" | "unreachable"; fetchError: string | null };

const SCORED_KEYS = new Set([
  "key", "status", "scores", "strengths", "gaps", "summary", "guard",
  "location_verdict", "language_gate", "language_note", "deadline", "language", "fetch_error",
]);
const ARABIC = /[؀-ۿ]/;
const MAX_SUMMARY = 1000;

type Obj = Record<string, unknown>;
const isObject = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const isText = (v: unknown): v is string => typeof v === "string" && v.trim() !== "";

function texts(v: unknown, at: string, min: number): string[] {
  if (!Array.isArray(v) || v.length < min || v.length > 3 || !v.every(isText)) {
    throw new Error(`${at} must be a list of ${min} to 3 non-empty strings`);
  }
  return v.map((s) => s.trim());
}

function dimensions(v: unknown, at: string): Dimensions {
  if (!isObject(v)) throw new Error(`${at} must be an object`);
  const keys = Object.keys(WEIGHTS);
  if (Object.keys(v).length !== keys.length) throw new Error(`${at} must have exactly ${keys.join(", ")}`);
  for (const k of keys) {
    const n = v[k];
    if (!Number.isInteger(n) || (n as number) < 0 || (n as number) > 100) throw new Error(`${at}.${k} must be an integer from 0 to 100`);
  }
  return v as Dimensions;
}

function result(v: unknown, i: number, lang: Lang): ScorerResult {
  const at = `item ${i}`;
  if (!isObject(v)) throw new Error(`${at} is not an object`);
  for (const k of Object.keys(v)) if (!SCORED_KEYS.has(k)) throw new Error(`${at} has unknown field "${k}"`);
  if (!isText(v.key)) throw new Error(`${at}.key must be a non-empty string`);
  if (v.status === "expired" || v.status === "unreachable") {
    return { key: v.key, status: v.status, fetchError: isText(v.fetch_error) ? v.fetch_error.trim().slice(0, 200) : null };
  }
  if (v.status !== "scored") throw new Error(`${at}.status must be scored, expired or unreachable`);
  if (!isText(v.summary) || v.summary.length > MAX_SUMMARY) throw new Error(`${at}.summary must be a non-empty string under ${MAX_SUMMARY} characters`);
  if (lang === "ar" && !ARABIC.test(v.summary)) throw new Error(`${at}.summary is not in Arabic`);
  if (!isText(v.guard)) throw new Error(`${at}.guard must be a non-empty string`);
  return {
    key: v.key, status: "scored", scores: dimensions(v.scores, `${at}.scores`),
    strengths: texts(v.strengths, `${at}.strengths`, 1), gaps: texts(v.gaps, `${at}.gaps`, 0),
    summary: v.summary.trim(), guard: v.guard.trim().slice(0, 200),
  };
}

// The AI's final message must be one JSON array, bare or in one ```json
// block, with exactly one object per job it was given. Anything else is an
// error for the whole run.
export function parseAnswer(text: string, keys: readonly string[], lang: Lang): ScorerResult[] {
  const fences = [...text.matchAll(/```(?:json)?\s*\n([\s\S]*?)\n```/g)];
  if (fences.length > 1) throw new Error("the answer has more than one code block");
  const body = (fences[0]?.[1] ?? text).trim();
  // The AI's own words go into the recorded error, so a refusal says why.
  const notArray = () => new Error(`the answer is not a JSON array: ${text.trim().replace(/\s+/g, " ").slice(0, 300)}`);
  let raw: unknown;
  try {
    raw = JSON.parse(body);
  } catch {
    throw notArray();
  }
  if (!Array.isArray(raw)) throw notArray();
  const results = raw.map((v, i) => result(v, i, lang));
  const want = new Set(keys);
  const seen = new Set<string>();
  for (const r of results) {
    if (!want.has(r.key)) throw new Error(`the answer has a job it was not given: ${r.key}`);
    if (seen.has(r.key)) throw new Error(`the answer has job ${r.key} twice`);
    seen.add(r.key);
  }
  const missing = keys.filter((k) => !seen.has(k));
  if (missing.length) throw new Error(`the answer is missing ${missing.length} job(s): ${missing.join(", ")}`);
  return results;
}

// What the runtime reports about one AI call. Unknown values are null.
export interface Usage {
  model: string | null;
  costUsd: number | null;
  tokensIn: number | null;
  tokensOut: number | null;
}
export interface RunRequest {
  // The prompt template; $ARGUMENTS stands for `args`.
  template: string;
  args: string;
  // A directory the AI must be able to read: the batch and the gated postings.
  workDir: string;
  model: string | null;
  onEvent?: (line: string) => void;
}
// Rejects when the CLI fails; the error message is recorded.
export type Runner = (req: RunRequest) => Promise<{ text: string; usage: Usage }>;

// The posting integrity gate: tools/posting_guard.py over stored text. Gated
// text is written to `out`. Returns the verdict line, or null when the text
// held no posting.
export type Gate = (text: string, out: string) => { verdict: string } | null;

export interface ScoreOptions {
  runtime: Runtime;
  runner: Runner;
  gate: Gate;
  lang: Lang;
  model?: string | null;
  // Job ids to score; all unscored jobs when absent.
  ids?: readonly string[];
  rules?: RuleHook;
  template?: string;
  onEvent?: (line: string) => void;
}

export type ScoreReport =
  | { outcome: "ok"; runId: number; jobs: number; scored: number; unscored: { id: string; status: string; reason: string | null }[] }
  | { outcome: "error"; runId: number; jobs: number; error: string }
  | { outcome: "nothing" };

export const PROMPT = readFileSync(join(import.meta.dir, "prompt.md"), "utf8");
const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

export async function scoreJobs(store: Store, opts: ScoreOptions): Promise<ScoreReport> {
  const jobs = opts.ids ? opts.ids.map((id) => getJob(store, id) ?? fail(`no job ${id}`)) : unscoredJobs(store);
  if (jobs.length === 0) return { outcome: "nothing" };
  const model = opts.model ?? null;
  const runId = startScoreRun(store, { runtime: opts.runtime, model, lang: opts.lang, jobs: jobs.length });
  const started = performance.now();
  const workDir = mkdtempSync(join(tmpdir(), "ksa-score-"));
  let usage: Usage | null = null;
  try {
    const batch = jobs.map((job, i) => {
      const gated = job.description?.trim() ? opts.gate(job.description, join(workDir, `${i + 1}.txt`)) : null;
      return {
        key: job.id, title: job.title, company: job.company, url: job.url,
        text_file: gated ? join(workDir, `${i + 1}.txt`) : null, guard: gated?.verdict ?? null,
      };
    });
    const index = join(workDir, "batch.json");
    writeFileSync(index, JSON.stringify({ lang: opts.lang, jobs: batch }, null, 2));
    const answer = await opts.runner({ template: opts.template ?? PROMPT, args: index, workDir, model, onEvent: opts.onEvent });
    usage = answer.usage;
    const results = parseAnswer(answer.text, jobs.map((j) => j.id), opts.lang);
    const rules = opts.rules ?? NO_RULES;
    const byId = new Map(jobs.map((j) => [j.id, j]));
    const gateVerdict = new Map(batch.map((b) => [b.key, b.guard]));
    const scored = results.flatMap((r) => {
      if (r.status !== "scored") return [];
      const aiScore = overall(r.scores);
      return [{
        jobId: r.key, aiScore, score: applyRules(aiScore, rules(byId.get(r.key)!)), reasons: r.strengths, gaps: r.gaps,
        summary: r.summary, lang: opts.lang, guard: gateVerdict.get(r.key) ?? r.guard,
      }];
    });
    saveScores(store, runId, scored);
    finishScoreRun(store, runId, { outcome: "ok", scored: scored.length, durationMs: elapsed(started), usage });
    const unscored = results.flatMap((r) => (r.status === "scored" ? [] : [{ id: r.key, status: r.status, reason: r.fetchError }]));
    return { outcome: "ok", runId, jobs: jobs.length, scored: scored.length, unscored };
  } catch (err) {
    finishScoreRun(store, runId, { outcome: "error", error: message(err), durationMs: elapsed(started), usage });
    return { outcome: "error", runId, jobs: jobs.length, error: message(err) };
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

const elapsed = (started: number) => Math.round(performance.now() - started);
function fail(msg: string): never {
  throw new Error(msg);
}
