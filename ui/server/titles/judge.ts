// The title judge: whether a title is the user's kind of role, asked of the AI the user chose for scoring after a look
// has stored what it found, never inside a save or a read. The word lists (relevance.ts) answer every title at once;
// the titles they only guessed at (JUDGED) go to the AI in numbered batches, with the user's roles, levels, student and
// programme settings and nothing else, no company and no posting. Its verdicts are stored (db title_verdicts) under a
// hash of those settings and override the lists from then on; the jobs that carry a judged title are tiered again, so
// a kept one joins the posting-text queue and a dropped one is set aside with its reason. Each call is recorded as a
// run with its tokens and cost, like a scoring batch. With no AI chosen, or a failed call, nothing changes.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  evaluateJobs, finishScoreRun, mergeCopies, saveTitleVerdicts, settingsHash, startScoreRun, titlesToJudge, type Store,
} from "../db/index.ts";
import type { Preferences } from "../prefs.ts";
import { studentOf, type TitleVerdict } from "../relevance.ts";
import { batchRunnerFor, isInstalled, scoringProblem, type Runtime, type ScoringChoice } from "../scoring/runtimes.ts";
import { answerObject, Stop, type BatchRunner, type ScoringProblem, type Usage } from "../scoring/score.ts";

// Titles per call, chosen on the labelled titles: the largest of 20, 50 and 100 that lost no recall and gave no
// skipped or misnumbered answer.
export const TITLE_BATCH = 50;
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
const ids = { type: "array", items: { type: "integer" } } as const;
// The answer: each title's number in one of three lists.
export const TITLES_SCHEMA = {
  type: "object", additionalProperties: false, required: ["keep", "drop", "unsure"], properties: { keep: ids, drop: ids, unsure: ids },
} as const;

// The script checks the answer itself, since not every runtime holds the AI to the schema. A list that is not one of
// whole numbers, or a number outside the batch or given twice, makes the whole answer no verdict: the AI lost count.
// A number left out is no verdict for that title, which waits for the next look. Unsure is kept, so a title the AI
// cannot place is never hidden.
export function readVerdicts(answer: unknown, count: number): (TitleVerdict | null)[] {
  const body = answerObject(answer);
  const verdicts: (TitleVerdict | null)[] = Array.from({ length: count }, () => null);
  const seen = new Set<number>();
  for (const [list, verdict] of [["keep", "keep"], ["unsure", "keep"], ["drop", "drop"]] as const) {
    const numbers: unknown = body[list] ?? [];
    if (!Array.isArray(numbers)) throw new Stop("parse", `the answer's ${list} is not a list`);
    for (const n of numbers as unknown[]) {
      if (typeof n !== "number" || !Number.isInteger(n) || n < 1 || n > count) throw new Stop("parse", `the answer numbers a title ${String(n)} of ${count}`);
      if (seen.has(n)) throw new Stop("parse", `the answer gives title ${n} twice`);
      seen.add(n);
      verdicts[n - 1] = verdict;
    }
  }
  return verdicts;
}

// The effort a title call runs at. Sorting one-line titles needs no long thinking, and the user's scoring effort would
// buy it: measured on 100 labelled titles with Sonnet 5.5, "high" wrote 2,437 tokens and cost 4 times "low" (220).
// OpenCode's variants are named per model, so there the user's own choice stands.
export const judgeEffort = (choice: ScoringChoice): string | null => (choice.runtime === "opencode" ? choice.effort : "low");

// The judge that runs the AI the user chose, through the same tool-free call scoring makes: the instructions as the
// system prompt, the settings and the numbered titles as the message.
export function liveTitleJudge(
  runner: (choice: ScoringChoice) => BatchRunner = (c) => batchRunnerFor(c.runtime),
  installed: (r: Runtime) => boolean = isInstalled,
): TitleJudge {
  return async ({ settings, titles }, choice) => {
    if (!installed(choice.runtime)) throw new Stop("not_installed", `${choice.runtime} is not installed`);
    const input = JSON.stringify({ ...settings, titles: Object.fromEntries(titles.map((t, i) => [i + 1, t])) });
    const { answer, usage } = await runner(choice)({ system: PROMPT, input, schema: TITLES_SCHEMA, model: choice.model, effort: judgeEffort(choice) });
    return { verdicts: readVerdicts(answer, titles.length), usage };
  };
}

export type JudgeReport = {
  // Titles that waited for a verdict, and of them the ones the AI kept and set aside.
  titles: number; kept: number; dropped: number;
  calls: number; costUsd: number | null; ms: number;
  // The first problem a call met; the titles of that call keep the word lists' answer.
  problem: ScoringProblem | null;
};

// After a look: every title the lists only guessed at, and that has no verdict under the user's settings now, is put
// to the AI in batches; the verdicts are stored and the jobs carrying them tiered again. With no AI chosen nothing is
// asked. A failed call is recorded with its error and leaves its titles to the lists; a limit or a missing program
// stops the calls still to start.
export async function judgeTitles(
  store: Store, prefs: Preferences, judge: TitleJudge, { batch = TITLE_BATCH, concurrency = TITLE_CONCURRENCY }: { batch?: number; concurrency?: number } = {},
): Promise<JudgeReport | null> {
  const choice = prefs.scoring;
  if (choice === null) return null;
  const waiting = titlesToJudge(store, prefs);
  const report: JudgeReport = { titles: waiting.length, kept: 0, dropped: 0, calls: 0, costUsd: null, ms: 0, problem: null };
  if (waiting.length === 0) return report;
  const started = performance.now();
  const hash = settingsHash(prefs);
  const settings = settingsOf(prefs);
  const batches = Array.from({ length: Math.ceil(waiting.length / batch) }, (_, i) => waiting.slice(i * batch, (i + 1) * batch));
  const judgedIds: string[] = [];
  let next = 0;
  let stopped = false;
  const worker = async () => {
    while (next < batches.length && !stopped) {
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
        for (const [p, v] of said) {
          report[v === "keep" ? "kept" : "dropped"]++;
          judgedIds.push(...p.ids);
        }
      } catch (err) {
        const error = err instanceof Error ? err.message : String(err);
        const problem = err instanceof Stop ? err.problem : scoringProblem(error);
        finishScoreRun(store, runId, { outcome: "error", error: `${problem}: ${error}`, durationMs: Math.round(performance.now() - t0), usage: null });
        report.problem ??= problem;
        if (problem !== "parse" && problem !== "timeout") stopped = true;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, batches.length) }, worker));
  if (judgedIds.length) {
    evaluateJobs(store, prefs, judgedIds);
    mergeCopies(store);
  }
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
