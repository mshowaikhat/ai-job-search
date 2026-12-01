// On-demand translation of a posting into the UI language. Titles are never
// translated (SPEC 7); this is the full posting, asked for one job at a time
// from Job detail. A translation is cached per job and language, and a posting
// already in the UI language is returned as it is, with no model call.
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getTranslation, saveTranslation, type Job, type Store } from "./db/index.ts";
import { scoringProblem, type ScoringProblem } from "./run.ts";
import { isInstalled, runnerFor, type Runtime, type ScoringChoice } from "./scoring/runtimes.ts";
import type { Lang, Runner } from "./scoring/score.ts";
import { isArabic } from "./text.ts";

// Translates `text` into `to` and returns the translation. Injected everywhere, so tests use a fake and never call
// a model.
export type Translator = (input: { text: string; to: Lang }, choice: ScoringChoice) => Promise<string>;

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
  try {
    const text = (await translate({ text: posting, to: lang }, choice)).trim();
    if (!text) throw new Error("the translation came back empty");
    saveTranslation(store, job.id, lang, sourceHash, text);
    return { outcome: "ok", lang, text, from: "model" };
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    return { outcome: "error", problem: scoringProblem(error), error };
  }
}

const PROMPT = readFileSync(join(import.meta.dir, "translate_prompt.md"), "utf8");
const LANGUAGE: Record<Lang, string> = { en: "English", ar: "Arabic" };

// The translator that runs the AI the user chose for scoring, through the runners scoring uses, so it has their time
// limit and ends the CLI's whole process tree when it runs over. The posting goes in a file, never on a command line.
export function liveTranslator(
  runner: (choice: ScoringChoice) => Runner = (c) => runnerFor(c.runtime),
  installed: (r: Runtime) => boolean = isInstalled,
): Translator {
  return async ({ text, to }, choice) => {
    if (!installed(choice.runtime)) throw new Error(`${choice.runtime} is not installed`);
    const workDir = mkdtempSync(join(tmpdir(), "ksa-translate-"));
    try {
      const file = join(workDir, "posting.txt");
      writeFileSync(file, text);
      const template = PROMPT.replaceAll("$LANGUAGE", LANGUAGE[to]);
      return (await runner(choice)({ template, args: file, workDir, model: choice.model, effort: choice.effort })).text;
    } finally {
      rmSync(workDir, { recursive: true, force: true });
    }
  };
}
