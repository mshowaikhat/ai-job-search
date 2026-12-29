// AI scoring of stored jobs, a batch at a time. Each call sends the rubric (rubric.ts) as the system prompt and up to
// BATCH_SIZE gated postings inline, with no tools; the AI answers one JSON object. Every job's result is checked and
// saved on its own as its batch returns, so one bad item never costs another its score. A job with no usable result
// is tried again in a later batch, and after MAX_TRIES it has failed for good, with its reason. The queue is the DB, so
// a run that stops for any reason resumes where it stopped. Every AI call is recorded in score_runs.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  canScore, clearAttempts, finishScoreRun, getJob, getScore, MIN_POSTING_CHARS, recordAttempt, saveScores, scoreAttempts, scoredJobs, scoringQueue,
  startScoreRun, unscoredJobs, waitingForText, type Job, type Store,
} from "../db/index.ts";

import { MAX_YEARS } from "../choices.ts";
import { locationVerdict } from "../filters.ts";
import { requiresEnrolment } from "../relevance.ts";
import { neutral } from "./neutral.ts";
import type { ScoringChoice } from "./runtimes.ts";
import type { RankResult, Ranked } from "./shared.ts";
import { tasteSection } from "./taste.ts";

export const LANGS = ["en", "ar"] as const;
export type Lang = (typeof LANGS)[number];

// The Inbox's three bands (DESIGN §1).
export type Band = "strong" | "worth_a_look" | "weak";
export const bandOf = (score: number): Band => (score >= 75 ? "strong" : score >= 55 ? "worth_a_look" : "weak");

// Upstream /rank's five bands, from 04-job-evaluation.md's Thresholds.
export const FITS = ["strong", "good", "moderate", "weak", "poor"] as const;
export type Fit = (typeof FITS)[number];
export const fitOf = (score: number): Fit => (score >= 75 ? "strong" : score >= 60 ? "good" : score >= 45 ? "moderate" : score >= 30 ? "weak" : "poor");

// After each check, scoring starts on its own unless the user turned `scoring.auto` off, and scores the whole
// queue. A user who set `scoring.perCheck` has at most that many scored, from the head of the queue; the rest stay
// queued for "Score N more".
export const autoScoring = (choice: ScoringChoice | null): { on: boolean; perCheck: number | null } => ({
  on: choice !== null && choice.auto !== false, perCheck: choice?.perCheck ?? null,
});

// 04-job-evaluation.md's weights, in percent, as tools/rank_state.py holds them.
export const WEIGHTS = { technical: 30, experience: 25, behavioral: 15, career: 30 } as const;
export type Dimensions = Record<keyof typeof WEIGHTS, number>;
// Integer dimensions, rounded half up like rank_state.py's overall_score.
export const overall = (s: Dimensions): number =>
  Math.floor(((Object.keys(WEIGHTS) as (keyof Dimensions)[]).reduce((t, k) => t + s[k] * WEIGHTS[k], 0) + 50) / 100);

// The highest overall score a job may have while the band Good (60 and up, fitOf) is out of reach.
export const BELOW_GOOD = 59;
// The highest overall score a Poor job may have (under 30, fitOf).
export const POOR = 29;
// The dimensions scaled down together until their overall score is `ceiling`. Scores already at or under it are returned
// as they are.
export function capped(scores: Dimensions, ceiling: number): Dimensions {
  const top = overall(scores);
  if (top <= ceiling) return scores;
  for (let f = ceiling / top; f > 0; f -= 0.01) {
    const next = Object.fromEntries(Object.entries(scores).map(([k, v]) => [k, Math.floor(v * f)])) as Dimensions;
    if (overall(next) > ceiling) continue;
    // Rounding down can land a point or two under the ceiling: the dimensions get those points back.
    for (const k of Object.keys(next) as (keyof Dimensions)[]) {
      while (next[k] < scores[k] && overall({ ...next, [k]: next[k] + 1 }) <= ceiling) next[k]++;
    }
    return next;
  }
  return Object.fromEntries(Object.keys(scores).map((k) => [k, 0])) as Dimensions;
}

// What "What is missing" says of a posting that asks for a current student, in both page languages.
export const ENROLMENT_GAP = {
  unknown: { en: "Asks for a current student; your status is not known", ar: "يشترط الدراسة الحالية، وحالتك الدراسية غير معروفة" },
  no: { en: "Asks for a current student; you are not one", ar: "يشترط الدراسة الحالية، وهذا لا ينطبق عليك" },
} as const;

type Gapped = { gaps: string[]; ar: { gaps: string[] } | null };
type Said = { en: string; ar: string };
// `it` with `gap` leading its gaps in both languages (3 at most, so the last gap makes room), less the ones `same` says
// repeat it. `gaps` and `ar.gaps` are the same phrases in the same order.
function leadGap<T extends Gapped>(it: T, gap: Said, same: (en: string) => boolean = (en) => en === gap.en): T {
  const kept = it.gaps.map((g) => !same(g));
  const lead = (first: string, gaps: string[]) => [first, ...gaps.filter((_, i) => kept[i])].slice(0, 3);
  return { ...it, gaps: lead(gap.en, it.gaps), ar: it.ar && { ...it.ar, gaps: lead(gap.ar, it.ar.gaps) } };
}

type Scored = Extract<Item, { status: "scored" }>;
// A scored posting that asks for a current student, for a user who is not one or has not said: its overall score is held
// below Good and the requirement leads its gaps.
export function studentHold(it: Scored, student: boolean | null): Scored {
  return leadGap({ ...it, scores: capped(it.scores, BELOW_GOOD) }, ENROLMENT_GAP[student === false ? "no" : "unknown"]);
}

// The highest overall score a posting asking for `asked` years may have for a person whose limit is `limit`
// (choices.ts yearsLimit): under Good at one year over, Poor from two. Null when the years hold nothing down.
export function yearsCeiling(asked: YearsAsked | null | undefined, limit: number | null): number | null {
  if (typeof asked !== "number" || limit === null || asked <= limit) return null;
  return asked - limit === 1 ? BELOW_GOOD : POOR;
}

const YEARS_AR: Partial<Record<Intl.LDMLPluralRule, (n: number) => string>> = {
  one: () => "سنة واحدة", two: () => "سنتين", few: (n) => `${n} سنوات`,
};
// What "What is missing" says of a posting that asks for more years than the person's limit.
export const yearsGap = (asked: number): Said => ({
  en: `Asks for at least ${asked} ${asked === 1 ? "year" : "years"} of experience`,
  ar: `يشترط خبرة لا تقل عن ${YEARS_AR[new Intl.PluralRules("ar").select(asked)]?.(asked) ?? `${asked} سنة`}`,
});

// A scored posting's gaps with the years it asks for first. The scorer's own line goes when it says no more than ours: the
// same number of years, of experience in general. One that names a skill or a field ("5 years of experience in SAP") stays.
export function leadYears<T extends Gapped>(it: T, asked: number): T {
  const general = new RegExp(`\\b${asked}(\\+| or more)? years?( of)?( work| professional| relevant)? experience(?! (in|with|as|on|of|using)\\b)`, "i");
  return leadGap(it, yearsGap(asked), (en) => general.test(en));
}

function yearsHold(it: Scored, limit: number | null): Scored {
  const ceiling = yearsCeiling(it.years, limit);
  return ceiling === null ? it : leadYears({ ...it, scores: capped(it.scores, ceiling) }, it.years as number);
}

// /rank's gate verdicts. A FAIL sets a job aside whatever its score; a FLAG is for the user to judge.
export const VERDICTS = ["PASS", "FAIL", "FLAG"] as const;
export type Verdict = (typeof VERDICTS)[number];
export type Verdicts = { location: Verdict; language: Verdict; languageNote: string | null; deadline: string | null };
// The fewest years of work experience a posting asks for, as the AI read it, or "not_stated" when it does not say.
export type YearsAsked = number | "not_stated";

export const BATCH_SIZE = 8;
// How many batches are with the AI at once. The AI plan's rate limit bounds it: batches side by side spend no more of the
// plan in total, but they spend it faster, and a plan spent faster reaches its rate limit sooner, which stops the run.
// Two halve the wait at twice one call's rate. A third saves only a further sixth of the first wait, for half again the
// rate and a third AI program running on the computer. A constant, not a setting: the app cannot see a plan's rate, so
// no person could choose it well.
export const PARALLEL_BATCHES = 2;
// A job is tried this many times before it has failed for good.
export const MAX_TRIES = 2;
// Posting text past this many characters is cut before it is sent.
export const MAX_TEXT = 6000;

// Where one job is in scoring. `failed` is for good, until the user asks for the job again.
export type JobState = "waiting_text" | "queued" | "scoring" | "scored" | "failed";
// Why a try at one job gave no score: the answer left it out, its result broke the contract, its text is not a
// posting, or its whole batch ended without an answer.
export type FailReason = "missing" | "invalid" | "no_posting" | "timeout" | "parse" | "failed";
// Why a run stopped before the queue was empty: the user's plan or provider limit, a call that ran out of time, no
// CLI, an answer that was not the JSON asked for, or any other failure of the CLI.
export type ScoringProblem = "limit" | "timeout" | "not_installed" | "parse" | "failed";

// What the runtime reports about one AI call. Unknown values are null.
export interface Usage {
  model: string | null;
  costUsd: number | null;
  tokensIn: number | null;
  tokensOut: number | null;
}

// One tool-free AI call (runtimes.ts): the system prompt, the message (a JSON object), and the answer's JSON Schema.
// Scoring sends the rubric and a batch; translation and suggested rules send their own. `jobs` says which job each key
// of a scoring batch is; the AI never sees it, an agent's own answers are matched to their jobs by it (scripts/app.ts).
export interface BatchCall {
  system: string;
  input: string;
  schema: object;
  model: string;
  effort: string | null;
  jobs?: readonly { key: string; id: string }[];
}
// `answer` is the structured output when the runtime gives one, else the answer's text. A call that fails throws Stop.
export type BatchRunner = (call: BatchCall) => Promise<{ answer: unknown; usage: Usage }>;

// `aboutJobs` is whether the stop may be down to the jobs that were sent, so each of them counts as tried: a call that
// ran out of time, an answer that could not be read, a request refused for what it held. A limit, a missing CLI, or a
// failure of the AI program itself (a login that lapsed, a model that is not there, a server error) says nothing
// about the jobs.
export class Stop extends Error {
  constructor(readonly problem: ScoringProblem, message: string, readonly aboutJobs = problem === "timeout" || problem === "parse") {
    super(message);
  }
}

// The posting integrity gate: tools/posting_guard.py over stored text. Gated text is written to `out`. Returns the
// verdict line, or null when the text held no posting.
export type Gate = (text: string, out: string) => { verdict: string } | null;

const STATUSES = ["scored", "not_a_posting"] as const;
const SCORE = { type: "integer", minimum: 0, maximum: 100 };
// Each strength and gap in both page languages, so the Arabic page never shows English reasons. Short strings.
const PHRASE = { type: "object", additionalProperties: false, required: ["en", "ar"], properties: { en: { type: "string" }, ar: { type: "string" } } };
const PHRASES = { type: "array", items: PHRASE, maxItems: 3 };
const VERDICT = { type: "string", enum: VERDICTS };
// The answer's shape, given to the runtime. The code checks each result again on its own.
export const ANSWER_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["results"],
  properties: {
    results: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["key", "status", "scores", "location_verdict", "language_gate", "language_note", "deadline", "min_years", "strengths", "gaps", "summary"],
        properties: {
          key: { type: "string" },
          status: { type: "string", enum: STATUSES },
          scores: {
            type: "object",
            additionalProperties: false,
            required: Object.keys(WEIGHTS),
            properties: Object.fromEntries(Object.keys(WEIGHTS).map((k) => [k, SCORE])),
          },
          location_verdict: VERDICT,
          language_gate: VERDICT,
          language_note: { type: ["string", "null"] },
          deadline: { type: ["string", "null"] },
          min_years: { type: ["integer", "null"], minimum: 0, maximum: MAX_YEARS },
          strengths: PHRASES,
          gaps: PHRASES,
          summary: { type: "string" },
        },
      },
    },
  },
} as const;

// One job's result: a score, or the AI's word that the text is no posting. An item that breaks the contract is
// `invalid`, with what was wrong. `strengths` and `gaps` are English; `ar` holds them in Arabic, or is null when the AI
// gave an Arabic version that is not Arabic (the page then shows the English). `years` is absent when the answer gave no
// usable years: the score stands without them.
export type Item =
  | {
    status: "scored"; scores: Dimensions; verdicts: Verdicts; strengths: string[]; gaps: string[]; ar: { strengths: string[]; gaps: string[] } | null; summary: string;
    years?: YearsAsked;
  }
  | { status: "not_a_posting"; summary: string }
  | { status: "invalid"; error: string };

type Obj = Record<string, unknown>;
const isObject = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const isText = (v: unknown): v is string => typeof v === "string" && v.trim() !== "";
const ARABIC = /[؀-ۿ]/;
const MAX_SUMMARY = 1000;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

class Invalid extends Error {}

// A reason as it is shown: no third-person word for the candidate (neutral.ts). One that cannot be put right is invalid.
function clean(text: string, lang: Lang, at: string): string {
  try {
    return neutral(text, lang);
  } catch (err) {
    throw new Invalid(`${at} ${err instanceof Error ? err.message : String(err)}`);
  }
}

// A list of { en, ar } phrases, as the English list and the Arabic one (null when any Arabic phrase is not Arabic).
function phrases(v: unknown, at: string, min: number): { en: string[]; ar: string[] | null } {
  if (!Array.isArray(v) || v.length < min || v.length > 3 || !v.every((p) => isObject(p) && isText(p.en) && isText(p.ar))) {
    throw new Invalid(`${at} must be a list of ${min} to 3 objects of non-empty en and ar strings`);
  }
  const both = v as { en: string; ar: string }[];
  const ar = both.map((p) => clean(p.ar.trim(), "ar", at));
  return { en: both.map((p) => clean(p.en.trim(), "en", at)), ar: ar.every((s) => ARABIC.test(s)) ? ar : null };
}

function dimensions(v: unknown): Dimensions {
  if (!isObject(v)) throw new Invalid("scores must be an object");
  for (const k of Object.keys(WEIGHTS)) {
    const n = v[k];
    if (!Number.isInteger(n) || (n as number) < 0 || (n as number) > 100) throw new Invalid(`scores.${k} must be an integer from 0 to 100`);
  }
  return Object.fromEntries(Object.keys(WEIGHTS).map((k) => [k, v[k]])) as Dimensions;
}

function verdict(v: unknown, at: string): Verdict {
  if (!(VERDICTS as readonly unknown[]).includes(v)) throw new Invalid(`${at} must be PASS, FAIL or FLAG`);
  return v as Verdict;
}

// `min_years` as stored: a whole number of years, or null for a posting that does not say. Anything else is no answer,
// as a deadline that is not a date is none: the job keeps its score.
const yearsOf = (v: unknown): YearsAsked | undefined =>
  v === null ? "not_stated" : Number.isInteger(v) && (v as number) >= 0 && (v as number) <= MAX_YEARS ? (v as number) : undefined;

function item(v: Obj, lang: Lang): Item {
  if (!isText(v.summary) || v.summary.length > MAX_SUMMARY) throw new Invalid(`summary must be a non-empty string under ${MAX_SUMMARY} characters`);
  if (lang === "ar" && !ARABIC.test(v.summary)) throw new Invalid("summary is not in Arabic");
  const summary = clean(v.summary.trim(), lang, "summary");
  if (v.status === "not_a_posting") return { status: "not_a_posting", summary };
  if (v.status !== "scored") throw new Invalid("status must be scored or not_a_posting");
  const language = verdict(v.language_gate, "language_gate");
  const strengths = phrases(v.strengths, "strengths", 1);
  const gaps = phrases(v.gaps, "gaps", 0);
  const years = yearsOf(v.min_years);
  return {
    status: "scored", scores: dimensions(v.scores), strengths: strengths.en, gaps: gaps.en, summary,
    ar: strengths.ar && gaps.ar ? { strengths: strengths.ar, gaps: gaps.ar } : null,
    ...(years !== undefined && { years }),
    verdicts: {
      location: verdict(v.location_verdict, "location_verdict"), language,
      languageNote: language !== "PASS" && isText(v.language_note) ? clean(v.language_note.trim().slice(0, 300), ARABIC.test(v.language_note) ? "ar" : "en", "language_note") : null,
      deadline: typeof v.deadline === "string" && DATE.test(v.deadline) ? v.deadline : null,
    },
  };
}

// The answer as structured output, or as text holding one JSON object, bare or in one ```json block.
export function answerObject(answer: unknown): Obj {
  if (isObject(answer)) return answer;
  const text = String(answer ?? "");
  const body = (text.match(/```(?:json)?\s*\n([\s\S]*?)\n```/)?.[1] ?? text).trim();
  try {
    const value: unknown = JSON.parse(body);
    if (isObject(value)) return value;
  } catch {}
  throw new Stop("parse", `the answer is not the JSON object asked for: ${text.trim().replace(/\s+/g, " ").slice(0, 300)}`);
}

// Each given key's item, or nothing when the answer left it out. A key the batch did not have is ignored, and so is a
// key's second result. Throws Stop("parse") only when there is no `results` list at all.
export function parseBatch(answer: unknown, keys: readonly string[], lang: Lang): Map<string, Item> {
  const results = answerObject(answer).results;
  if (!Array.isArray(results)) throw new Stop("parse", "the answer has no results list");
  const items = new Map<string, Item>();
  for (const v of results) {
    if (!isObject(v) || typeof v.key !== "string" || !keys.includes(v.key) || items.has(v.key)) continue;
    try {
      items.set(v.key, item(v, lang));
    } catch (err) {
      if (!(err instanceof Invalid)) throw err;
      items.set(v.key, { status: "invalid", error: err.message });
    }
  }
  return items;
}

export interface ScoreOptions {
  choice: ScoringChoice;
  runner: BatchRunner;
  gate: Gate;
  lang: Lang;
  // The system prompt (rubric.ts).
  rubric: string;
  // Only these jobs, in this order, whatever their tier; tries that failed for good count again, and a job with a score
  // is scored again, its new score replacing the old. The whole queue when absent.
  ids?: readonly string[];
  // Jobs the user asked for while this run goes; they go first in the next batch, as `ids` do.
  asked?: () => readonly string[];
  onJob?: (id: string, state: JobState) => void;
  batchSize?: number;
  // At most this many jobs are sent to the AI in this run; the rest stay queued.
  limit?: number;
  // True once the user asked the run to stop: it sends no further batch, and the one in flight is saved as usual.
  stopped?: () => boolean;
  // Whether the user is a current student (the preference `student`): absent or null is not known.
  student?: boolean | null;
  // The most years of experience a posting may ask for before its score is held down (choices.ts yearsLimit): absent or
  // null is no limit. Only /rank's record takes it from here: the store keeps the score as it was given, and holds it as
  // it is read (db/index.ts).
  yearsLimit?: number | null;
  // The places the user chose to work in; empty is anywhere, absent is not known. The scorer is told them, and /rank's
  // record gets the location verdict as they read it; the store keeps the AI's own (db/index.ts readPlace).
  places?: readonly string[];
  // upstream /rank's record (shared.ts): its ranked jobs are taken as scored first, and each batch's scores are
  // written back to it.
  shared?: { ranked: () => Map<string, Ranked>; write: (results: RankResult[]) => string | null };
}

export type Failure = { id: string; reason: FailReason; detail: string | null };
// `remaining` is the queue left when the run ended; `fromRank` the jobs taken from /rank's record; `notShared` why the
// last write to it failed.
export type Tally = { batches: number; scored: number; fromRank: number; failed: Failure[]; waitingText: string[]; remaining: number; notShared: string | null };
export const tallyOf = (counts: Partial<Tally> = {}): Tally => ({ batches: 0, scored: 0, fromRank: 0, failed: [], waitingText: [], remaining: 0, notShared: null, ...counts });
// `cancelled` is a run the user stopped before the queue was empty.
export type ScoreReport =
  | ({ outcome: "nothing" } & Tally)
  | ({ outcome: "done" } & Tally)
  | ({ outcome: "cancelled" } & Tally)
  | ({ outcome: "stopped"; problem: ScoringProblem; error: string } & Tally);

// A gated posting's text as it is sent: one kind of line end, at most MAX_TEXT characters.
export const sentText = (gated: string) => gated.replace(/\r\n/g, "\n").slice(0, MAX_TEXT);

// The message of one scoring call: the summaries' language, whether the candidate is a current student, the places they
// chose, and the jobs.
export function batchInput(lang: Lang, { student = null, places }: Pick<ScoreOptions, "student" | "places">, jobs: readonly { key: string; job: Pick<Job, "title" | "company" | "location">; text: string }[]): string {
  return JSON.stringify({
    lang,
    candidate: { student: student === true ? "yes" : student === false ? "no" : "unknown", ...(places && { places }) },
    jobs: jobs.map(({ job, key, text }) => ({ key, title: job.title, company: job.company, location: job.location, text })),
  });
}

const hasText = (job: Job) => (job.description?.trim().length ?? 0) >= MIN_POSTING_CHARS;
const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

// Whether /rank's entry says something other than the job's stored score, on the day of that score or later: /rank in
// the terminal scored it again. The app writes its own scores to the same entry, held for the years asked under the limit
// of that day and with its location FAIL read against the places of that day, so an entry that only repeats the score, whole
// or held, or one older than it, changes nothing.
function rankedSince(store: Store, id: string, r: Ranked): boolean {
  const s = getScore(store, id);
  if (!s || (r.date !== null && r.date < s.scoredAt.slice(0, 10))) return false;
  const v = s.verdicts;
  const whole = { score: s.aiScore, gaps: [...s.gaps] };
  const asked = s.years;
  const written = typeof asked !== "number" ? [whole] : [
    whole, ...[BELOW_GOOD, POOR].map((ceiling) => ({ score: Math.min(s.aiScore, ceiling), gaps: leadYears({ gaps: whole.gaps, ar: null }, asked).gaps })),
  ];
  return (
    !written.some((w) => w.score === r.score && JSON.stringify(w.gaps) === JSON.stringify(r.gaps)) || JSON.stringify(s.reasons) !== JSON.stringify(r.strengths) ||
    !v || (v.location !== r.verdicts.location && v.location !== "FAIL") || v.language !== r.verdicts.language
  );
}

// Saves, as scored, each job waiting for a score that /rank already ranked, and each scored job /rank has scored again
// since. Returns their ids.
export function takeRanked(store: Store, ranked: Map<string, Ranked>, choice: Pick<ScoringChoice, "runtime"> | null): string[] {
  const jobs = [
    ...unscoredJobs(store).filter((j) => ranked.has(j.upstreamKey)),
    ...scoredJobs(store).filter((j) => ranked.has(j.upstreamKey) && rankedSince(store, j.id, ranked.get(j.upstreamKey)!)),
  ];
  if (jobs.length === 0) return [];
  const runId = startScoreRun(store, { runtime: choice?.runtime ?? "claude", model: RANK_MODEL, effort: null, lang: "en", jobs: jobs.length });
  saveScores(store, runId, jobs.map((j) => {
    const r = ranked.get(j.upstreamKey)!;
    return { jobId: j.id, aiScore: r.score, reasons: r.strengths, gaps: r.gaps, summary: null, lang: "en", guard: r.guard ?? "clean", verdicts: r.verdicts };
  }));
  finishScoreRun(store, runId, { outcome: "ok", scored: jobs.length, durationMs: 0, usage: null });
  return jobs.map((j) => j.id);
}
// The model a score_runs row names for scores taken from /rank's record.
export const RANK_MODEL = "/rank (seen_jobs.json)";

export async function scoreJobs(store: Store, opts: ScoreOptions): Promise<ScoreReport> {
  const { runtime, model, effort } = opts.choice;
  const size = opts.batchSize ?? BATCH_SIZE;
  const emit = opts.onJob ?? (() => {});
  const tally = tallyOf();
  let budget = opts.limit ?? Infinity;
  // The rubric, then what this person kept and removed (taste.ts): the same for every batch of the run.
  const system = opts.rubric + tasteSection(store);
  if (opts.shared) {
    const taken = takeRanked(store, opts.shared.ranked(), opts.choice);
    tally.fromRank = taken.length;
    for (const id of taken) emit(id, "scored");
  }
  // Jobs asked for by id, first in every batch until this run has scored each. One already scored is scored again.
  const asked: string[] = [];
  const done = new Set<string>();
  const ask = (ids: readonly string[]) => {
    const fresh = ids.filter((id) => !asked.includes(id));
    clearAttempts(store, fresh);
    asked.push(...fresh);
  };
  if (opts.ids) ask(opts.ids);

  // Jobs in a batch that is with the AI: the DB still queues them until their results are saved, so no other batch takes them.
  const inFlight = new Set<string>();
  const nextBatch = (): Job[] => {
    ask(opts.asked?.() ?? []);
    const failed = new Set(scoreAttempts(store).filter((a) => a.failed).map((a) => a.jobId));
    const askedJobs = asked.filter((id) => !done.has(id) && !inFlight.has(id) && canScore(store, id) && !failed.has(id)).map((id) => getJob(store, id)!);
    for (const job of askedJobs.filter((j) => !hasText(j))) {
      asked.splice(asked.indexOf(job.id), 1);
      tally.waitingText.push(job.id);
      emit(job.id, "waiting_text");
    }
    // Jobs asked for by id are outside the run's limit.
    const mine = askedJobs.filter(hasText);
    const queue = opts.ids ? [] : scoringQueue(store).filter((j) => !asked.includes(j.id) && !inFlight.has(j.id)).slice(0, Math.max(0, budget));
    return [...mine, ...queue].slice(0, size);
  };
  const end = <R extends ScoreReport>(report: R): R => ({ ...report, remaining: scoringQueue(store).length });

  // A job deleted while its batch was with the AI (a check took it out for its place) has nothing left to save.
  const gone = (id: string) => getJob(store, id) === null;
  const fail = (id: string, reason: FailReason, detail: string | null, final = false) => {
    if (gone(id)) return;
    if (recordAttempt(store, id, reason, detail, { limit: MAX_TRIES, final })) {
      tally.failed.push({ id, reason, detail });
      emit(id, "failed");
    } else emit(id, "queued");
  };

  // The first stop ends the run: no batch starts after it, and a batch already with the AI is saved as usual.
  type Halt = { problem: ScoringProblem; error: string };
  const ended: { halted: Halt | null; cancelled: boolean } = { halted: null, cancelled: false };

  // Sends one batch and saves what comes back. Returns the stop it ran into, if any.
  async function send(batch: Job[]): Promise<Halt | null> {
    for (const job of batch) emit(job.id, "scoring");
    const workDir = mkdtempSync(join(tmpdir(), "ksa-score-"));
    const sent: { job: Job; key: string; guard: string; text: string }[] = [];
    try {
      batch.forEach((job, i) => {
        const out = join(workDir, `${i + 1}.txt`);
        const gated = opts.gate(job.description!, out);
        if (gated) sent.push({ job, key: String(i + 1), guard: gated.verdict, text: sentText(readFileSync(out, "utf8")) });
        else fail(job.id, "no_posting", "posting_guard found no posting text", true);
      });
    } catch (err) {
      for (const { id } of batch) emit(id, "queued");
      return { problem: "failed", error: message(err) };
    } finally {
      rmSync(workDir, { recursive: true, force: true });
    }
    if (sent.length === 0) return null;

    const input = batchInput(opts.lang, opts, sent);
    const runId = startScoreRun(store, { runtime, model, effort, lang: opts.lang, jobs: sent.length });
    const started = performance.now();
    let usage: Usage | null = null;
    try {
      const reply = await opts.runner({ system, input, schema: ANSWER_SCHEMA, model, effort, jobs: sent.map(({ key, job }) => ({ key, id: job.id })) });
      usage = reply.usage;
      const items = parseBatch(reply.answer, sent.map((s) => s.key), opts.lang);
      const shared: RankResult[] = [];
      for (const { job, key, guard } of sent) {
        const it = items.get(key);
        if (gone(job.id)) continue;
        if (!it) fail(job.id, "missing", "the answer left this job out");
        else if (it.status === "invalid") fail(job.id, "invalid", it.error);
        else if (it.status === "not_a_posting") fail(job.id, "no_posting", it.summary.slice(0, 200), true);
        else {
          // A posting that asks for a current student is held below Good unless the user is one, and says so in "What is
          // missing" (students.ts). /rank's record gets the same scores, so it never scores the job higher again. The hold
          // for the years asked follows the person's limit, which can change, so the store keeps the score without it.
          const held = requiresEnrolment(job.description) !== null && opts.student !== true ? studentHold(it, opts.student ?? null) : it;
          saveScores(store, runId, [{
            jobId: job.id, aiScore: overall(held.scores), reasons: held.strengths, gaps: held.gaps, ar: held.ar && { reasons: held.ar.strengths, gaps: held.ar.gaps },
            summary: held.summary, lang: opts.lang, guard,
            verdicts: held.verdicts, years: held.years,
          }]);
          done.add(job.id);
          emit(job.id, "scored");
          const v = held.verdicts;
          const shown = yearsHold(held, opts.yearsLimit ?? null);
          shared.push({
            key: job.upstreamKey, status: "scored", scores: shown.scores, location_verdict: opts.places ? locationVerdict(v.location, job.location, opts.places) : v.location, language_gate: v.language,
            language_note: v.languageNote, deadline: v.deadline, strengths: shown.strengths, gaps: shown.gaps, guard,
          });
        }
      }
      tally.scored += shared.length;
      finishScoreRun(store, runId, { outcome: "ok", scored: shared.length, durationMs: elapsed(started), usage });
      if (opts.shared && shared.length) tally.notShared = opts.shared.write(shared) ?? tally.notShared;
      return null;
    } catch (err) {
      const stop = err instanceof Stop ? err : new Stop("failed", message(err));
      finishScoreRun(store, runId, { outcome: "error", error: `${stop.problem}: ${stop.message}`, durationMs: elapsed(started), usage });
      for (const { job } of sent) {
        if (stop.aboutJobs) fail(job.id, stop.problem as FailReason, stop.message.slice(0, 200));
        else emit(job.id, "queued");
      }
      return { problem: stop.problem, error: stop.message };
    }
  }

  // One lane: takes the next batch, in the queue's order, until the queue is empty, the run stopped, or the user asked
  // it to stop (read between batches). A batch is taken and counted with no wait in between, so two lanes never take
  // the same job.
  async function lane() {
    while (!ended.halted) {
      if (opts.stopped?.()) {
        ended.cancelled = true;
        return;
      }
      const batch = nextBatch();
      if (batch.length === 0) return;
      tally.batches++;
      budget -= batch.filter((j) => !asked.includes(j.id)).length;
      for (const job of batch) inFlight.add(job.id);
      try {
        ended.halted = (await send(batch)) ?? ended.halted;
      } finally {
        for (const job of batch) inFlight.delete(job.id);
      }
    }
  }
  await Promise.all(Array.from({ length: PARALLEL_BATCHES }, lane));

  if (ended.halted) return end({ outcome: "stopped", ...ended.halted, ...tally });
  if (ended.cancelled) return end({ outcome: "cancelled", ...tally });
  if (tally.batches === 0) return end({ outcome: "nothing", ...tally, waitingText: opts.ids ? tally.waitingText : waitingForText(store) });
  return end({ outcome: "done", ...tally });
}

const elapsed = (started: number) => Math.round(performance.now() - started);
