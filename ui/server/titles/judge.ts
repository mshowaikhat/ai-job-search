// The title judge: whether a title is the user's kind of role, asked of the AI the user chose for scoring after a look
// has stored what it found, never inside a save or a read. The word lists (relevance.ts) answer every title at once;
// every title no rule decided (JUDGED) goes to the AI in numbered batches, with the user's roles, levels, student and
// programme settings and nothing else, no company and no posting. Its verdicts are stored (db title_verdicts) under a
// hash of those settings and override the lists from then on; the jobs that carry a judged title are tiered again, so
// a kept one joins the posting-text queue and a dropped one is set aside with its reason. Each call is recorded as a
// run with its tokens and cost, like a scoring batch. With no AI chosen, or a failed call, nothing changes.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  evaluateJobs, finishScoreRun, mergeCopies, saveTitleVerdicts, settingsHash, startScoreRun, titlesToJudge, type Store,
} from "../db/index.ts";
import type { Preferences } from "../prefs.ts";
import { studentOf, titleKey, type TitleVerdict } from "../relevance.ts";
import { batchRunnerFor, isInstalled, scoringProblem, type Runtime, type ScoringChoice } from "../scoring/runtimes.ts";
import { answerObject, Stop, type BatchRunner, type ScoringProblem, type Usage } from "../scoring/score.ts";

// Titles per call, chosen on the 361 labelled titles with Sonnet 5.5: the largest of 20, 50 and 100 that lost no recall
// and gave no skipped or misnumbered answer. 50 and 100 each set aside 4 of the 73 titles labelled keep, 20 one (twice
// in a row); an earlier answer to 100 numbered a title twice. 20 costs $0.046 per 500 titles, 100 $0.038.
export const TITLE_BATCH = 20;
// Calls in flight at once: a first look on a large profile brings a few hundred titles.
export const TITLE_CONCURRENCY = 4;

// What the AI is told of the user.
export type JudgeSettings = { roles: string[]; levels: string[]; student: boolean | null; graduate_programmes: boolean | null; tamheer: boolean | null };
export const settingsOf = (prefs: Pick<Preferences, "roles" | "experience" | "student" | "graduatePrograms" | "tamheer">): JudgeSettings => ({
  roles: [...prefs.roles], levels: [...prefs.experience], student: studentOf(prefs), graduate_programmes: prefs.graduatePrograms ?? null, tamheer: prefs.tamheer ?? null,
});

// One batch's verdicts, by the title's place in the batch: null where the answer said nothing of it.
export type JudgeAnswer = { verdicts: (TitleVerdict | null)[]; usage: Usage | null };
// Asks about one batch. Injected everywhere, so tests use a fake and never call a model. Throws Stop when it fails.
export type TitleJudge = (input: { settings: JudgeSettings; titles: readonly string[] }, choice: ScoringChoice) => Promise<JudgeAnswer>;

const PROMPT = readFileSync(join(import.meta.dir, "prompt.md"), "utf8");
// The answer: one line of the titles' numbers in order, each with its letter (k keep, d drop, u unsure): "1k 2d 3u".
// One slot per title, in the order they were sent, at two or three tokens each; three lists of numbers cost as little
// but let the AI sort the titles without passing over each, and its verdicts varied from run to run.
export const TITLES_SCHEMA = {
  type: "object", additionalProperties: false, required: ["verdicts"], properties: { verdicts: { type: "string" } },
} as const;
const LETTERS: Record<string, TitleVerdict> = { k: "keep", u: "keep", d: "drop" };

// The script checks the answer itself, since not every runtime holds the AI to the schema. A piece that is not a
// number and a letter, or a number outside the batch, given twice or out of order, makes the whole answer no verdict:
// the AI lost count. A number left out is no verdict for that title, which waits for the next look. Unsure is kept, so
// a title the AI cannot place is never hidden.
export function readVerdicts(answer: unknown, count: number): (TitleVerdict | null)[] {
  const line = answerObject(answer).verdicts;
  if (typeof line !== "string") throw new Stop("parse", "the answer has no verdicts line");
  const verdicts: (TitleVerdict | null)[] = Array.from({ length: count }, () => null);
  let last = 0;
  for (const piece of line.trim().split(/[\s,]+/).filter(Boolean)) {
    const m = /^(\d+)([kdu])$/i.exec(piece);
    if (!m) throw new Stop("parse", `the answer holds "${piece.slice(0, 20)}", not a number and a letter`);
    const n = Number(m[1]);
    if (n < 1 || n > count) throw new Stop("parse", `the answer numbers a title ${n} of ${count}`);
    if (n <= last) throw new Stop("parse", `the answer gives title ${n} after ${last}`);
    last = n;
    verdicts[n - 1] = LETTERS[m[2]!.toLowerCase()]!;
  }
  return verdicts;
}

// The effort a title call runs at. Sorting one-line titles needs no long thinking, and the user's scoring effort would
// buy it: measured on 100 labelled titles with Sonnet 5.5, "high" wrote 2,437 tokens and cost 4 times "low" (220).
// OpenCode's variants are named per model, so there the user's own choice stands.
export const judgeEffort = (choice: ScoringChoice): string | null => (choice.runtime === "opencode" ? choice.effort : "low");

// The message: the settings as JSON, then one numbered line per title, which costs fewer tokens than JSON.
export const inputFor = (settings: JudgeSettings, titles: readonly string[]): string =>
  `${JSON.stringify(settings)}\n\n${titles.map((t, i) => `${i + 1}. ${t.replace(/\s+/g, " ").trim()}`).join("\n")}`;

// An answer that came back and could not be used: it is no verdict, but it was paid for.
export class UnreadAnswer extends Stop {
  constructor(message: string, readonly usage: Usage) {
    super("parse", message);
  }
}

// The judge that runs the AI the user chose, through the same tool-free call scoring makes: the instructions as the
// system prompt, the settings and the numbered titles as the message.
export function liveTitleJudge(
  runner: (choice: ScoringChoice) => BatchRunner = (c) => batchRunnerFor(c.runtime),
  installed: (r: Runtime) => boolean = isInstalled,
): TitleJudge {
  return async ({ settings, titles }, choice) => {
    if (!installed(choice.runtime)) throw new Stop("not_installed", `${choice.runtime} is not installed`);
    const input = inputFor(settings, titles);
    const { answer, usage } = await runner(choice)({ system: PROMPT, input, schema: TITLES_SCHEMA, model: choice.model, effort: judgeEffort(choice) });
    try {
      return { verdicts: readVerdicts(answer, titles.length), usage };
    } catch (err) {
      throw new UnreadAnswer((err as Error).message, usage);
    }
  };
}

export type JudgeReport = {
  // Titles that waited for a verdict, and of them the ones the AI kept and set aside.
  titles: number; kept: number; dropped: number;
  calls: number; costUsd: number | null; ms: number;
  // The first problem a call met; the titles of that call keep the word lists' answer.
  problem: ScoringProblem | null;
};

// After a look: every title no rule decided, and that has no verdict under the user's settings now, is put
// to the AI in batches; the verdicts are stored and the jobs carrying them tiered again. With no AI chosen nothing is
// asked. A failed call is recorded with its error and leaves its titles to the lists; a limit or a missing program
// stops the calls still to start. `onProgress` hears how many titles have been put to the AI and answered or failed, from
// none on; it is never called when no title waits.
export async function judgeTitles(
  store: Store, prefs: Preferences, judge: TitleJudge, { batch = TITLE_BATCH, concurrency = TITLE_CONCURRENCY, onProgress }: { batch?: number; concurrency?: number; onProgress?: (done: number, of: number) => void } = {},
): Promise<JudgeReport | null> {
  const choice = prefs.scoring;
  if (choice === null) return null;
  // In an order of their own, not the order found: one company's or one search's titles side by side make the AI keep
  // more of them. Measured on 300 labelled titles: 38 and 41 labelled drops kept in alphabetical order, 26 to 33 mixed.
  const place = (title: string) => createHash("sha1").update(titleKey(title)).digest("hex");
  const waiting = titlesToJudge(store, prefs).sort((a, b) => place(a.title).localeCompare(place(b.title)));
  const report: JudgeReport = { titles: waiting.length, kept: 0, dropped: 0, calls: 0, costUsd: null, ms: 0, problem: null };
  if (waiting.length === 0) return report;
  onProgress?.(0, waiting.length);
  const started = performance.now();
  const hash = settingsHash(prefs);
  const settings = settingsOf(prefs);
  const batches = Array.from({ length: Math.ceil(waiting.length / batch) }, (_, i) => waiting.slice(i * batch, (i + 1) * batch));
  let judged = 0;
  let tried = 0;
  let next = 0;
  let stopped = false;
  const worker = async (calls = Infinity) => {
    for (let n = 0; n < calls && next < batches.length && !stopped; n++) {
      const part = batches[next++]!;
      const runId = startScoreRun(store, { purpose: "titles", runtime: choice.runtime, model: choice.model, effort: judgeEffort(choice), lang: "en", jobs: part.length });
      const t0 = performance.now();
      report.calls++;
      try {
        const { verdicts, usage } = await judge({ settings, titles: part.map((p) => p.title) }, choice);
        finishScoreRun(store, runId, { outcome: "ok", durationMs: Math.round(performance.now() - t0), usage });
        if (usage?.costUsd != null) report.costUsd = (report.costUsd ?? 0) + usage.costUsd;
        const said = part.flatMap((p, i) => (verdicts[i] ? [[p, verdicts[i]] as const] : []));
        saveTitleVerdicts(store, hash, said.map(([p, v]) => [p.title, v]));
        // Tiered as soon as stored, so a process that ends mid-look leaves no verdict unapplied.
        evaluateJobs(store, prefs, said.flatMap(([p]) => p.ids));
        for (const [, v] of said) report[v === "keep" ? "kept" : "dropped"]++;
        judged += said.length;
      } catch (err) {
        const error = err instanceof Error ? err.message : String(err);
        const problem = err instanceof Stop ? err.problem : scoringProblem(error);
        const usage = err instanceof UnreadAnswer ? err.usage : null;
        if (usage?.costUsd != null) report.costUsd = (report.costUsd ?? 0) + usage.costUsd;
        finishScoreRun(store, runId, { outcome: "error", error: `${problem}: ${error}`, durationMs: Math.round(performance.now() - t0), usage });
        report.problem ??= problem;
        if (problem !== "parse" && problem !== "timeout") stopped = true;
      }
      onProgress?.((tried += part.length), waiting.length);
    }
  };
  // The first call goes alone, so the runtime has the instructions in its prompt cache before the rest start: on the
  // Claude API the rest then read them at a tenth of the price (measured: 860 of a call's tokens are the instructions).
  await worker(1);
  await Promise.all(Array.from({ length: Math.min(concurrency, batches.length - next) }, () => worker()));
  if (judged) mergeCopies(store);
  report.ms = Math.round(performance.now() - started);
  return report;
}

// The report as the lines a check logs.
export function describeJudging(r: JudgeReport | null): string[] {
  if (r === null || r.titles === 0) return [];
  const cost = r.costUsd === null ? "" : `, $${r.costUsd.toFixed(4)}`;
  const head = `titles: ${r.titles} judged by the AI in ${r.calls} call(s), ${r.kept} kept and ${r.dropped} set aside${cost}, ${(r.ms / 1000).toFixed(1)} s`;
  return [head, ...(r.problem ? [`  a call stopped (${r.problem}); its titles keep the word lists' answer until the next look`] : [])];
}
