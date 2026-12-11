// Scoring sends PARALLEL_BATCHES batches at once, in the Inbox's order of need, and a stop in one batch ends the whole
// run: no batch starts after it, a batch already with the AI is saved, and every call keeps its own record and cost.
import { expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { fixtureJob } from "../scripts/fixture_workspace.ts";
import { getScore, open, scoreAttempts, scoreCost, scoreRuns, scoringQueue, upsertJob, type Store } from "../server/db/index.ts";
import { PARALLEL_BATCHES, scoreJobs, Stop, type BatchRunner, type Gate, type JobState, type ScoreOptions } from "../server/scoring/score.ts";

const TEXT = "A data analyst role building SQL models and dashboards for the retail team. ".repeat(8);
const USAGE = { model: "fake-model", costUsd: 0.01, tokensIn: 100, tokensOut: 20 };
const fakeGate: Gate = (text, out) => {
  writeFileSync(out, text);
  return { verdict: "posting_guard: clean" };
};
const scored = (key: string) => ({
  key, status: "scored", scores: { technical: 80, experience: 70, behavioral: 60, career: 90 }, location_verdict: "PASS", language_gate: "PASS",
  language_note: null, deadline: null, strengths: [{ en: "SQL and dashboards", ar: "SQL ولوحات المعلومات" }], gaps: [], summary: "A data role that fits the profile well.",
});

function queued(n: number): Store {
  const store = open(":memory:");
  for (let i = 1; i <= n; i++) upsertJob(store, { ...fixtureJob(i), description: TEXT });
  return store;
}

type Sent = { titles: string[]; answer: (result: "ok" | Stop) => void };
// A runner whose calls wait until the test answers them, and which counts how many are with it at once.
function heldRunner() {
  const sent: Sent[] = [];
  let open = 0;
  let most = 0;
  const runner: BatchRunner = ({ input }) => {
    const jobs = (JSON.parse(input) as { jobs: { key: string; title: string }[] }).jobs;
    open++;
    most = Math.max(most, open);
    return new Promise((resolve, reject) => {
      sent.push({
        titles: jobs.map((j) => j.title),
        answer: (result) => {
          open--;
          if (result === "ok") resolve({ answer: { results: jobs.map((j) => scored(j.key)) }, usage: USAGE });
          else reject(result);
        },
      });
    });
  };
  return { runner, sent, most: () => most };
}

const tick = () => new Promise((r) => setTimeout(r, 0));
const run = (store: Store, runner: BatchRunner, opts: Partial<ScoreOptions> = {}) =>
  scoreJobs(store, { choice: { runtime: "claude", model: "sonnet", effort: "high" }, runner, gate: fakeGate, lang: "en", rubric: "RUBRIC", batchSize: 3, ...opts });

test("two batches are with the AI at once, taken in the Inbox's order of need, each call recorded with its cost", async () => {
  expect(PARALLEL_BATCHES).toBe(2);
  const store = queued(10);
  const order = scoringQueue(store).map((j) => j.title);
  const ai = heldRunner();
  const going = run(store, ai.runner);
  await tick();
  // Both lanes have a batch out and neither has an answer yet.
  expect(ai.sent.map((s) => s.titles)).toEqual([order.slice(0, 3), order.slice(3, 6)]);
  // Answers come back in any order; each lane takes the next batch of the queue as its own comes back.
  ai.sent[1]!.answer("ok");
  await tick();
  expect(ai.sent[2]!.titles).toEqual(order.slice(6, 9));
  ai.sent[0]!.answer("ok");
  await tick();
  expect(ai.sent[3]!.titles).toEqual(order.slice(9));
  ai.sent[2]!.answer("ok");
  ai.sent[3]!.answer("ok");
  const report = await going;

  expect(ai.most()).toBe(2);
  expect(report).toMatchObject({ outcome: "done", batches: 4, scored: 10, failed: [], remaining: 0 });
  expect(scoreRuns(store).map((r) => r.outcome === "ok" && [r.jobs, r.scored, r.costUsd])).toEqual([[3, 3, 0.01], [3, 3, 0.01], [3, 3, 0.01], [1, 1, 0.01]]);
  expect(scoreCost(store)).toMatchObject({ scored: 10 });
  expect(scoreCost(store)!.usd).toBeCloseTo(0.04);
});

test("a limit hit in one batch stops both lanes: the other batch is saved, no batch starts after it, and the rest stays queued", async () => {
  const store = queued(10);
  const states = new Map<string, JobState>();
  const ai = heldRunner();
  const going = run(store, ai.runner, { onJob: (id, s) => states.set(id, s) });
  await tick();
  const [limited, other] = ai.sent;
  limited!.answer(new Stop("limit", "claude: 429: usage limit reached"));
  await tick();
  // The limit is known: the lane whose batch is still out takes no other when it comes back.
  other!.answer("ok");
  const report = await going;

  expect(ai.sent).toHaveLength(2);
  expect(report).toMatchObject({ outcome: "stopped", problem: "limit", batches: 2, scored: 3, failed: [], remaining: 7 });
  // Nothing half-written: the saved batch has its scores, the limited one has no score and no try, and is queued again.
  const byTitle = new Map(scoringQueue(store).map((j) => [j.title, j.id]));
  expect(limited!.titles.every((t) => byTitle.has(t))).toBe(true);
  expect(other!.titles.some((t) => byTitle.has(t))).toBe(false);
  for (const t of limited!.titles) {
    expect(getScore(store, byTitle.get(t)!)).toBeNull();
    expect(states.get(byTitle.get(t)!)).toBe("queued");
  }
  expect(scoreAttempts(store)).toEqual([]);
  expect(scoreRuns(store).map((r) => r.outcome)).toEqual(["error", "ok"]);
  expect([...states.values()].filter((s) => s === "scoring")).toEqual([]);
});

test("a run's limit holds across both lanes", async () => {
  const store = queued(10);
  const sizes: number[] = [];
  const runner: BatchRunner = async ({ input }) => {
    const jobs = (JSON.parse(input) as { jobs: { key: string }[] }).jobs;
    sizes.push(jobs.length);
    await tick();
    return { answer: { results: jobs.map((j) => scored(j.key)) }, usage: USAGE };
  };
  expect(await run(store, runner, { limit: 7 })).toMatchObject({ outcome: "done", scored: 7, remaining: 3 });
  expect(sizes).toEqual([3, 3, 1]);
});
