// On-demand translation of a posting into the UI language. Titles are never
// translated (SPEC 7); this is the full posting, asked for one job at a time
// from Job detail. A translation is cached per job and language, and a posting
// already in the UI language is returned as it is, with no model call.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { finishScoreRun, getTranslation, saveTranslation, startScoreRun, type Job, type Store } from "./db/index.ts";
import { batchRunnerFor, isInstalled, scoringProblem, type Runtime, type ScoringChoice } from "./scoring/runtimes.ts";
import { answerObject, Stop, type BatchRunner, type Lang, type ScoringProblem, type Usage } from "./scoring/score.ts";
import { isArabic } from "./text.ts";

// Translates `text` into `to` and returns the translation, telling `spent` what the call used once it answers.
// Injected everywhere, so tests use a fake and never call a model.
export type Translator = (input: { text: string; to: Lang }, choice: ScoringChoice, spent?: (usage: Usage) => void) => Promise<string>;

export type TranslateOutcome =
  // `from` says where the text came from: the posting itself (already in `lang`), the cache, or the model just now.
  | { outcome: "ok"; lang: Lang; text: string; from: "unchanged" | "cache" | "model" }
  // The job has no posting text to translate.
  | { outcome: "no_posting" }
  // No AI is chosen for scoring yet; none is ever picked for the user.
  | { outcome: "not_chosen" }
  | { outcome: "error"; problem: ScoringProblem; error: string };

// The posting's language by script: Arabic when most of its letters are Arabic, else English. The UI has only these
// two languages, so a posting in a third reads as English and is translated into Arabic but never into English.
export const postingLang = (text: string): Lang => (isArabic(text) ? "ar" : "en");

const hash = (text: string) => createHash("sha256").update(text).digest("hex");

// The job's posting in `lang`. Checks run cheapest first: a posting already in `lang` or a translation cached for
// this exact posting text needs no AI, so neither needs one to be chosen.
export async function translatePosting(store: Store, job: Job, lang: Lang, choice: ScoringChoice | null, translate: Translator): Promise<TranslateOutcome> {
  const posting = job.description;
  if (!posting?.trim()) return { outcome: "no_posting" };
  if (postingLang(posting) === lang) return { outcome: "ok", lang, text: posting, from: "unchanged" };
  const sourceHash = hash(posting);
  const cached = getTranslation(store, job.id, lang, sourceHash);
  if (cached !== null) return { outcome: "ok", lang, text: cached, from: "cache" };
  if (choice === null) return { outcome: "not_chosen" };
  // Recorded as scoring records its calls, so the spend is in one place.
  const runId = startScoreRun(store, { purpose: "translate", runtime: choice.runtime, model: choice.model, effort: choice.effort, lang, jobs: 1 });
  const started = performance.now();
  let usage: Usage | null = null;
  try {
    const text = (await translate({ text: posting, to: lang }, choice, (u) => (usage = u))).trim();
    if (!text) throw new Error("the translation came back empty");
    saveTranslation(store, job.id, lang, sourceHash, text);
    finishScoreRun(store, runId, { outcome: "ok", durationMs: Math.round(performance.now() - started), usage });
    return { outcome: "ok", lang, text, from: "model" };
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    const problem = err instanceof Stop ? err.problem : scoringProblem(error);
    finishScoreRun(store, runId, { outcome: "error", error: `${problem}: ${error}`, durationMs: Math.round(performance.now() - started), usage });
    return { outcome: "error", problem, error };
  }
}

const PROMPT = readFileSync(join(import.meta.dir, "translate_prompt.md"), "utf8");
const LANGUAGE: Record<Lang, string> = { en: "English", ar: "Arabic" };
// The answer: the translation alone.
export const TRANSLATION_SCHEMA = {
  type: "object", additionalProperties: false, required: ["translation"], properties: { translation: { type: "string" } },
} as const;

// The translator that runs the AI the user chose for scoring, through the same tool-free call scoring makes
// (runtimes.ts): the instructions as the system prompt and the posting inline as `{ "text": ... }`, with no tool, file
// or web search, and the same time limit.
export function liveTranslator(
  runner: (choice: ScoringChoice) => BatchRunner = (c) => batchRunnerFor(c.runtime),
  installed: (r: Runtime) => boolean = isInstalled,
): Translator {
  return async ({ text, to }, choice, spent) => {
    if (!installed(choice.runtime)) throw new Error(`${choice.runtime} is not installed`);
    const system = PROMPT.replaceAll("$LANGUAGE", LANGUAGE[to]);
    const { answer, usage } = await runner(choice)({ system, input: JSON.stringify({ text }), schema: TRANSLATION_SCHEMA, model: choice.model, effort: choice.effort });
    spent?.(usage);
    const translation = answerObject(answer).translation;
    if (typeof translation !== "string") throw new Stop("parse", "the answer has no translation");
    return translation;
  };
}
