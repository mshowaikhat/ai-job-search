import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  getJob, getScore, inboxDetailOf, open, scoreAttempts, scoreRuns, scoringQueue, setFilterResult, setStatus, skip, upsertJob, waitingForText, type JobInput,
  type Store,
} from "../server/db/index.ts";
import { FRAMEWORK_FILE, PROFILE_FILE, buildRubric, frameworkSections } from "../server/scoring/rubric.ts";
import {
  claudeBatchArgs, cliEnv, opencodeBatchArgs, opencodeBatchConfig, OPENCODE_AGENT, parseClaudeBatch, parseOpencode, postingGuard, scoringProblem,
} from "../server/scoring/runtimes.ts";
import {
  ANSWER_SCHEMA, autoScoring, bandOf, fitOf, MAX_TRIES, overall, PER_CHECK, scoreJobs, Stop, WEIGHTS, type BatchCall, type BatchRunner, type Gate, type JobState, type Lang,
  type ScoreOptions,
} from "../server/scoring/score.ts";
import { rankedEntries, shareWithRank } from "../server/scoring/shared.ts";

const FIXTURES = join(import.meta.dir, "fixtures", "scoring");
const POSTINGS: (JobInput & { description: string })[] = JSON.parse(readFileSync(join(FIXTURES, "postings.json"), "utf8"));
const lines = (name: string) => readFileSync(join(FIXTURES, name), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));

function setup(n = 8): { store: Store; ids: string[] } {
  const store = open(":memory:");
  return { store, ids: POSTINGS.slice(0, n).map((p) => upsertJob(store, p).id) };
}

// Writes the stored text where the real gate would, and calls it clean.
const fakeGate: Gate = (text, out) => {
  writeFileSync(out, text);
  return { verdict: "posting_guard: clean" };
};

const SUMMARY = { en: "A data role that fits the profile well.", ar: "دور في تحليل البيانات يناسب الملف الشخصي." };
const scored = (key: string, lang: Lang, extra: object = {}) => ({
  key, status: "scored", scores: { technical: 80, experience: 70, behavioral: 60, career: 90 },
  location_verdict: "PASS", language_gate: "PASS", language_note: null, deadline: null, strengths: [{ en: "SQL and dashboards", ar: "SQL ولوحات المعلومات" }],
  gaps: [{ en: "No retail domain", ar: "لا خبرة في التجزئة" }],
  summary: SUMMARY[lang], ...extra,
});

type Batch = { lang: Lang; jobs: { key: string; title: string; text: string }[] };
const USAGE = { model: "fake-model", costUsd: 0.01, tokensIn: 100, tokensOut: 20 };

// A runner that records every batch it is sent and answers with `answer`'s results for it.
function fakeRunner(answer: (batch: Batch, call: number) => unknown) {
  const sent: Batch[] = [];
  const runner: BatchRunner = async ({ input }) => {
    const batch = JSON.parse(input) as Batch;
    sent.push(batch);
    return { answer: answer(batch, sent.length), usage: USAGE };
  };
  return { runner, sent, titles: () => sent.map((b) => b.jobs.map((j) => j.title)) };
}
const allScored = (extra: object = {}) => fakeRunner((b) => ({ results: b.jobs.map((j) => scored(j.key, b.lang, extra)) }));

const run = (store: Store, runner: BatchRunner, opts: Partial<ScoreOptions> = {}) =>
  scoreJobs(store, { choice: { runtime: "claude", model: "haiku", effort: "low" }, runner, gate: fakeGate, lang: "en", rubric: "RUBRIC", ...opts });

test("a batch that answers for 5 of its 8 jobs keeps those 5, tries the other 3 once more, then marks them failed", async () => {
  const { store, ids } = setup();
  const states: [string, JobState][] = [];
  const { runner, sent } = fakeRunner((b) => ({ results: b.jobs.slice(0, 5).map((j) => scored(j.key, b.lang)) }));
  const report = await run(store, runner, { onJob: (id, s) => states.push([id, s]) });

  // First call: 8 jobs, 5 answered. Second: the 3 left, all answered as the first 5 of the batch, so all saved.
  expect(sent.map((b) => b.jobs.length)).toEqual([8, 3]);
  expect(report).toMatchObject({ outcome: "done", batches: 2, scored: 8, failed: [], remaining: 0 });
  for (const id of ids) expect(getScore(store, id)).toMatchObject({ aiScore: 78, verdicts: { location: "PASS", language: "PASS" } });
  expect(states.filter(([, s]) => s === "queued")).toHaveLength(3);

  // A job the AI leaves out twice has failed for good, with its reason, and leaves the queue.
  const fresh = setup(3);
  const skipsFirst = fakeRunner((b) => ({ results: b.jobs.filter((j) => j.title !== POSTINGS[0]!.title).map((j) => scored(j.key, b.lang)) }));
  const second = await run(fresh.store, skipsFirst.runner);
  expect(skipsFirst.titles().map((t) => t.length)).toEqual([3, 1]);
  expect(skipsFirst.titles()[1]).toEqual([POSTINGS[0]!.title]);
  expect(second).toMatchObject({ outcome: "done", scored: 2, failed: [{ id: fresh.ids[0], reason: "missing" }] });
  expect(scoreAttempts(fresh.store)).toMatchObject([{ jobId: fresh.ids[0], attempts: MAX_TRIES, reason: "missing", failed: true }]);
  expect(scoringQueue(fresh.store)).toEqual([]);
  expect(scoreRuns(fresh.store).map((r) => r.outcome === "ok" && r.scored)).toEqual([2, 0]);
});

test("a job deleted while its batch is with the AI is skipped, and the rest of the batch and the run go on", async () => {
  const { store, ids } = setup(3);
  // A check takes one job out for its place (db dropOutOfPlace) while the AI scores it.
  const { runner } = fakeRunner((b) => {
    store.db.query("DELETE FROM jobs WHERE id = ?").run(ids[0]!);
    return { results: b.jobs.map((j) => scored(j.key, b.lang)) };
  });
  expect(await run(store, runner)).toMatchObject({ outcome: "done", scored: 2, failed: [] });
  expect([getJob(store, ids[0]!), getScore(store, ids[1]!) !== null, getScore(store, ids[2]!) !== null]).toEqual([null, true, true]);
  // An answer that leaves a deleted job out records no try for it.
  const other = setup(2);
  const leavesOut = fakeRunner((b) => {
    other.store.db.query("DELETE FROM jobs WHERE id = ?").run(other.ids[0]!);
    return { results: b.jobs.filter((j) => j.title !== POSTINGS[0]!.title).map((j) => scored(j.key, b.lang)) };
  });
  expect(await run(other.store, leavesOut.runner)).toMatchObject({ outcome: "done", scored: 1, failed: [] });
});

test("one bad item costs no other job its score, and is tried again", async () => {
  const { store, ids } = setup(3);
  const { runner } = fakeRunner((b, call) => ({
    results: b.jobs.map((j, i) => (call === 1 && i === 0 ? scored(j.key, b.lang, { scores: { technical: 80.5 } }) : scored(j.key, b.lang))),
  }));
  expect(await run(store, runner)).toMatchObject({ outcome: "done", batches: 2, scored: 3, failed: [] });
  expect(ids.every((id) => getScore(store, id) !== null)).toBe(true);
});

test("a run the user stops ends after the batch in flight is saved, and the next run takes the rest", async () => {
  const { store, ids } = setup(8);
  let stop = false;
  // The user presses Stop while the first batch is with the AI.
  const { runner, sent } = fakeRunner((b) => {
    stop = true;
    return { results: b.jobs.map((j) => scored(j.key, b.lang)) };
  });
  const first = await run(store, runner, { batchSize: 3, stopped: () => stop });
  expect(sent.map((b) => b.jobs.length)).toEqual([3]);
  expect(first).toMatchObject({ outcome: "cancelled", batches: 1, scored: 3, failed: [], remaining: 5 });
  expect(ids.filter((id) => getScore(store, id) !== null)).toHaveLength(3);
  expect(scoreAttempts(store)).toEqual([]);

  const again = await run(store, allScored().runner, { batchSize: 3 });
  expect(again).toMatchObject({ outcome: "done", scored: 5, remaining: 0 });
  // Stopped before its first batch, a run sends nothing.
  const idle = fakeRunner(() => ({ results: [] }));
  expect(await run(setup(2).store, idle.runner, { stopped: () => true })).toMatchObject({ outcome: "cancelled", batches: 0, remaining: 2 });
  expect(idle.sent).toEqual([]);
});

test("a stopped run keeps what it saved, and the next run resumes without sending a saved job again", async () => {
  const { store, ids } = setup(8);
  // The first batch hits the limit while the second is with the AI: the second is saved, and no third is sent.
  const limited = fakeRunner((b, call) => {
    if (call === 1) throw new Stop("limit", "claude: success: 429: Claude AI usage limit reached");
    return { results: b.jobs.map((j) => scored(j.key, b.lang)) };
  });
  const first = await run(store, limited.runner, { batchSize: 3 });
  expect(limited.sent).toHaveLength(2);
  expect(first).toMatchObject({ outcome: "stopped", problem: "limit", scored: 3, remaining: 5 });
  // A limit says nothing about the jobs: none of them counts a try.
  expect(scoreAttempts(store)).toEqual([]);
  expect(scoreRuns(store).map((r) => r.outcome)).toEqual(["error", "ok"]);
  expect(scoreRuns(store)[0]).toMatchObject({ error: "limit: claude: success: 429: Claude AI usage limit reached" });

  const resumed = allScored();
  expect(await run(store, resumed.runner, { batchSize: 3 })).toMatchObject({ outcome: "done", scored: 5, remaining: 0 });
  const firstTitles = new Set(limited.sent[1]!.jobs.map((j) => j.title));
  expect(resumed.sent.flatMap((b) => b.jobs.map((j) => j.title)).some((t) => firstTitles.has(t))).toBe(false);
  expect(ids.every((id) => getScore(store, id) !== null)).toBe(true);
});

test("each stop has its own stored reason; a timeout, an unreadable answer or a refused request counts a try, and a limit, a missing CLI or an AI program that failed by itself does not", async () => {
  const cases: [Stop | "prose", string, boolean][] = [
    [new Stop("limit", "usage limit reached"), "limit", false],
    [new Stop("not_installed", "claude is not installed"), "not_installed", false],
    [new Stop("timeout", "claude did not finish within 5 min and was stopped"), "timeout", true],
    // A login that lapsed says nothing about the jobs: pressing Score twice must not fail them for good.
    [new Stop("failed", "claude exited 1: not logged in"), "failed", false],
    [new Stop("failed", "claude: 400: prompt is too long", true), "failed", true],
    ["prose", "parse", true],
  ];
  for (const [stop, problem, counts] of cases) {
    const { store } = setup(2);
    const { runner } = fakeRunner(() => {
      if (stop === "prose") return "I could not score these.";
      throw stop;
    });
    const report = await run(store, runner);
    expect(report).toMatchObject({ outcome: "stopped", problem, scored: 0 });
    expect(scoreRuns(store)[0]).toMatchObject({ outcome: "error" });
    expect((scoreRuns(store)[0] as { error: string }).error.startsWith(`${problem}: `)).toBe(true);
    expect(scoreAttempts(store).map((a) => a.reason as string)).toEqual(counts ? [problem, problem] : []);
  }
});

test("each failure a CLI reports maps to its kind, and the app's own budget is never called the user's limit", () => {
  expect(scoringProblem("claude did not finish within 5 min and was stopped")).toBe("timeout");
  expect(scoringProblem("opencode is not installed")).toBe("not_installed");
  expect(scoringProblem("opencode waited over 2 min to retry the model provider, which answered: Rate limit exceeded")).toBe("limit");
  expect(scoringProblem("opencode: APIError (HTTP 429): too many requests")).toBe("limit");
  expect(scoringProblem("Claude AI usage limit reached|1764460800")).toBe("limit");
  expect(scoringProblem("You've hit your session limit \u00b7 resets 3pm")).toBe("limit");
  expect(scoringProblem("claude: error_max_budget_usd: ")).toBe("failed");
  expect(scoringProblem("claude exited 1: Invalid API key")).toBe("failed");
  // claude's result event for a refused request, and for a budget it was given.
  expect(() => parseClaudeBatch([{ type: "result", subtype: "success", is_error: true, api_error_status: 429, result: "usage limit reached" }]))
    .toThrow(expect.objectContaining({ problem: "limit" }));
  expect(() => parseClaudeBatch([{ type: "result", subtype: "error_max_budget_usd", is_error: true }])).toThrow(expect.objectContaining({ problem: "failed" }));
  // A model that is not there is the AI program's trouble; a request too long to read is the batch's.
  expect(() => parseClaudeBatch([{ type: "result", subtype: "success", is_error: true, api_error_status: 404, result: "no such model" }])).toThrow(expect.objectContaining({ aboutJobs: false }));
  expect(() => parseClaudeBatch([{ type: "result", subtype: "success", is_error: true, api_error_status: 400, result: "prompt is too long" }])).toThrow(expect.objectContaining({ aboutJobs: true }));
  // An API error comes as a "success" result marked is_error: the message is the error, without that word.
  expect(() => parseClaudeBatch([{ type: "result", subtype: "success", is_error: true, api_error_status: 404, result: "There's an issue with the selected model" }]))
    .toThrow(expect.objectContaining({ problem: "failed", message: "claude: 404: There's an issue with the selected model" }));
  expect(parseClaudeBatch([{ type: "result", subtype: "success", is_error: false, result: "", structured_output: { results: [] }, total_cost_usd: 0.002 }]))
    .toMatchObject({ answer: { results: [] }, usage: { costUsd: 0.002 } });
});

test("every stop reason has its own message in both languages, and none blames the AI's limit for anything else", async () => {
  const { MESSAGES } = await import("../src/messages/index.ts");
  const keys = { limit: "find.stop.limit", timeout: "find.stop.timeout", not_installed: "find.stop.notInstalled", parse: "find.stop.parse", failed: "find.stop.cause" } as const;
  for (const m of [MESSAGES.en, MESSAGES.ar]) {
    const said = Object.values(keys).map((k) => m[k]);
    expect(said.every(Boolean)).toBe(true);
    expect(new Set(said).size).toBe(said.length);
  }
  for (const [problem, key] of Object.entries(keys)) if (problem !== "limit") expect(MESSAGES.en[key]).not.toContain("limit");
});

test("ids score only those jobs, whatever their tier, and try a failed one again", async () => {
  const { store, ids } = setup(5);
  const { runner, titles } = allScored();
  const report = await run(store, runner, { ids: [ids[3]!, ids[1]!] });
  expect(report).toMatchObject({ outcome: "done", scored: 2, batches: 1 });
  expect(titles()).toEqual([[POSTINGS[3]!.title, POSTINGS[1]!.title]]);
  expect(scoringQueue(store)).toHaveLength(3);

  // A job asked for mid-run goes first in the next batch.
  const { store: s2, ids: i2 } = setup(5);
  let asked = [i2[4]!];
  const mid = allScored();
  await run(s2, mid.runner, { batchSize: 2, asked: () => asked.splice(0) });
  expect(mid.sent[0]!.jobs[0]!.title).toBe(POSTINGS[4]!.title);
  asked = [];
});

// The Tracker's "Score now": a job the user kept is scored when asked for, though it is no longer new.
test("a saved job, or one in the Tracker, is scored when asked for by id, and a removed one is not", async () => {
  const { store, ids } = setup(4);
  const [saved, tracked, removed, hidden] = ids as [string, string, string, string];
  setStatus(store, saved, "saved");
  store.db.query("DELETE FROM job_status WHERE job_id = ?").run(tracked);
  skip(store, removed, ["other"]);
  // A saved job the filters would hide is still the user's own choice.
  setStatus(store, hidden, "saved");
  setFilterResult(store, hidden, { failed: ["location"], labels: [] });
  expect(scoringQueue(store)).toEqual([]);

  const { runner, titles } = allScored();
  const report = await run(store, runner, { ids: [saved, tracked, removed, hidden] });
  expect(report).toMatchObject({ outcome: "done", scored: 3 });
  expect(titles()).toEqual([[POSTINGS[0]!.title, POSTINGS[1]!.title, POSTINGS[3]!.title]]);
  expect([saved, tracked, removed, hidden].map((id) => getScore(store, id) !== null)).toEqual([true, true, false, true]);
});

test("the queue goes on_target, then maybe, newest first within each, and leaves off_target jobs to the user", async () => {
  const { store, ids } = setup(4);
  const tiers = ["maybe", "on_target", "off_target", "on_target"];
  ids.forEach((id, i) => store.db.query("INSERT OR REPLACE INTO job_relevance (job_id, tier, why_code) VALUES (?, ?, 'role')").run(id, tiers[i]!));
  // postedAt: 0 is 2026-11-28, 3 is 2026-11-30, so 3 is newer.
  expect(scoringQueue(store).map((j) => j.id)).toEqual([ids[3]!, ids[1]!, ids[0]!]);
  const { runner, titles } = allScored();
  await run(store, runner);
  expect(titles()).toEqual([[POSTINGS[3]!.title, POSTINGS[1]!.title, POSTINGS[0]!.title]]);
  expect(getScore(store, ids[2]!)).toBeNull();
  // Asked for by id, an off_target job is scored.
  await run(store, allScored().runner, { ids: [ids[2]!] });
  expect(getScore(store, ids[2]!)).not.toBeNull();
});

test("without a stored tier the queue is newest first", () => {
  const { store } = setup(8);
  const dates = scoringQueue(store).map((j) => j.postedAt!);
  expect(dates).toEqual([...dates].sort().reverse());
});

test("a job is never scored from its title: no text waits for text, and text that is no posting fails for good", async () => {
  const store = open(":memory:");
  const bare = upsertJob(store, { ...POSTINGS[0]!, url: "https://x.example/1", description: null }).id;
  const thin = upsertJob(store, { ...POSTINGS[1]!, url: "https://x.example/2", description: "Senior Data Analyst. Apply now." }).id;
  const full = upsertJob(store, POSTINGS[2]!).id;
  const listing = upsertJob(store, { ...POSTINGS[3]!, url: "https://x.example/4" }).id;
  expect(waitingForText(store).sort()).toEqual([bare, thin].sort());

  const states: Record<string, JobState> = {};
  const { runner, titles } = fakeRunner((b) => ({
    results: b.jobs.map((j) => (j.title === POSTINGS[3]!.title ? { ...scored(j.key, b.lang), status: "not_a_posting", summary: "A list of open jobs." } : scored(j.key, b.lang))),
  }));
  const report = await run(store, runner, { onJob: (id, s) => (states[id] = s) });
  expect(titles()).toEqual([[POSTINGS[3]!.title, POSTINGS[2]!.title]]);
  expect(report).toMatchObject({ outcome: "done", scored: 1, failed: [{ id: listing, reason: "no_posting" }] });
  expect(report.waitingText).toEqual([]);
  expect(getScore(store, full)).not.toBeNull();
  expect([bare, thin, listing].map((id) => getScore(store, id))).toEqual([null, null, null]);
  expect(states[listing]).toBe("failed");

  // Asked for by id, a job with no text is reported waiting for text, and no AI call is made.
  const byId = allScored();
  expect(await run(store, byId.runner, { ids: [bare] })).toMatchObject({ outcome: "nothing", waitingText: [bare] });
  expect(byId.sent).toEqual([]);
  expect(getJob(store, bare)!.title).toBe(POSTINGS[0]!.title);
});

test("a run scores at most its limit and reports the queue left", async () => {
  const { store } = setup(8);
  const { runner, sent } = allScored();
  expect(await run(store, runner, { limit: 5, batchSize: 3 })).toMatchObject({ outcome: "done", scored: 5, remaining: 3 });
  expect(sent.map((b) => b.jobs.length)).toEqual([3, 2]);
  // A job asked for by id is outside the limit.
  const { store: s2, ids } = setup(4);
  const asked = [ids[0]!];
  const two = allScored();
  expect(await run(s2, two.runner, { limit: 3, batchSize: 8, asked: () => asked.splice(0) })).toMatchObject({ scored: 4, remaining: 0 });
  expect(two.sent[0]!.jobs[0]!.title).toBe(POSTINGS[0]!.title);
  expect(autoScoring(null)).toEqual({ on: false, perCheck: PER_CHECK });
  expect(autoScoring({ runtime: "claude", model: "m", effort: null })).toEqual({ on: true, perCheck: 24 });
  expect(autoScoring({ runtime: "claude", model: "m", effort: null, auto: false, perCheck: 8 })).toEqual({ on: false, perCheck: 8 });
});

test("only new jobs that passed the filters and have no score take part", async () => {
  const { store, ids } = setup(3);
  setFilterResult(store, ids[0]!, { failed: ["location"], labels: [] });
  skip(store, ids[1]!, ["salary"]);
  expect(scoringQueue(store).map((j) => j.id)).toEqual([ids[2]!]);
  expect(await run(store, allScored().runner)).toMatchObject({ outcome: "done", scored: 1 });
  expect(await run(store, allScored().runner)).toMatchObject({ outcome: "nothing" });
  expect(scoreRuns(store)).toHaveLength(1);
});

test("a title is stored unchanged, a summary asked for in Arabic must be in Arabic, and verdicts are kept", async () => {
  const { store, ids } = setup(2);
  const before = ids.map((id) => getJob(store, id)!.title);
  const { runner } = fakeRunner((b) => ({
    results: b.jobs.map((j) => scored(j.key, "ar", { title: "Translated", location_verdict: "FAIL", language_gate: "FLAG", language_note: "Fluent Arabic; you list native", deadline: "2026-12-20" })),
  }));
  await run(store, runner, { lang: "ar" });
  expect(ids.map((id) => getJob(store, id)!.title)).toEqual(before);
  expect(getJob(store, ids[0]!)!.summary).toBe(SUMMARY.ar);
  expect(getScore(store, ids[0]!)!.verdicts).toEqual({ location: "FAIL", language: "FLAG", languageNote: "Fluent Arabic; you list native", deadline: "2026-12-20" });
  // A location FAIL sets the job aside whatever its score, with the gate named.
  expect(inboxDetailOf(store, ids[0]!)).toMatchObject({
    group: "set_aside", setAside: { kind: "veto", gates: ["location"] }, score: { fit: "strong", verdicts: { location: "FAIL" } },
  });

  const en = setup(1);
  await run(en.store, fakeRunner((b) => ({ results: b.jobs.map((j) => scored(j.key, "en")) })).runner, { lang: "ar" });
  expect(scoreAttempts(en.store)).toMatchObject([{ reason: "invalid", detail: "summary is not in Arabic" }]);
});

test("each reason is stored in English and Arabic, whatever language the job was scored in, and an old score shows as it was", async () => {
  const { store, ids } = setup(3);
  const { runner } = fakeRunner((b) => ({
    // The third job's "Arabic" is English: its reasons keep the English alone rather than show the wrong language.
    results: b.jobs.map((j) => scored(j.key, b.lang, j.title === POSTINGS[2]!.title ? { gaps: [{ en: "No retail domain", ar: "No retail domain" }] } : {})),
  }));
  await run(store, runner, { lang: "ar" });
  expect(inboxDetailOf(store, ids[0]!)!.score).toMatchObject({
    reasons: ["SQL and dashboards"], gaps: ["No retail domain"], ar: { reasons: ["SQL ولوحات المعلومات"], gaps: ["لا خبرة في التجزئة"] },
  });
  expect(inboxDetailOf(store, ids[2]!)!.score).toMatchObject({ reasons: ["SQL and dashboards"], ar: null });
  // A score from before both languages (or /rank's) has no Arabic: the page shows its reasons as they were written.
  const old = setup(1);
  const run1 = old.store.db.query("INSERT INTO score_runs (runtime, model, effort, lang, jobs, started_at) VALUES ('claude', 'm', NULL, 'ar', 1, 'now') RETURNING id").get() as { id: number };
  old.store.db.query("INSERT INTO job_scores (job_id, run_id, ai_score, score, reasons, gaps, guard, summary_lang, scored_at) VALUES (?, ?, 70, 70, ?, '[]', 'clean', 'ar', 'now')")
    .run(old.ids[0]!, run1.id, JSON.stringify(["لوحات المعلومات"]));
  expect(inboxDetailOf(old.store, old.ids[0]!)!.score).toMatchObject({ reasons: ["لوحات المعلومات"], gaps: [], ar: null });
  // The schema asks for both, and nothing else, in every phrase.
  const phrase = ANSWER_SCHEMA.properties.results.items.properties.strengths.items;
  expect(phrase).toEqual({ type: "object", additionalProperties: false, required: ["en", "ar"], properties: { en: { type: "string" }, ar: { type: "string" } } });
});

test("the runner gets the rubric as its system prompt, the chosen model and effort, the answer schema, and each key's job", async () => {
  const { store, ids } = setup(1);
  const calls: Omit<BatchCall, "input">[] = [];
  const runner: BatchRunner = async ({ input, ...call }) => {
    calls.push(call);
    const b = JSON.parse(input) as Batch;
    return { answer: JSON.stringify({ results: b.jobs.map((j) => scored(j.key, "en")) }), usage: { model: null, costUsd: null, tokensIn: null, tokensOut: null } };
  };
  await scoreJobs(store, { choice: { runtime: "opencode", model: "opencode/m", effort: null }, runner, gate: fakeGate, lang: "en", rubric: "THE RUBRIC" });
  expect(calls).toEqual([{ system: "THE RUBRIC", model: "opencode/m", effort: null, schema: ANSWER_SCHEMA, jobs: [{ key: "1", id: ids[0]! }] }]);
  expect(scoreRuns(store)[0]).toMatchObject({ runtime: "opencode", model: "opencode/m", outcome: "ok", scored: 1 });
});

test("claude scores with no tools, none of the user's customizations, the rubric as the whole system prompt, and no budget", () => {
  const argv = claudeBatchArgs({ system: "RUBRIC", schema: ANSWER_SCHEMA, model: "haiku", effort: "low" });
  expect(argv.slice(0, 9)).toEqual(["claude", "-p", "--safe-mode", "--strict-mcp-config", "--tools", "", "--disable-slash-commands", "--no-session-persistence", "--output-format"]);
  expect(argv[argv.indexOf("--system-prompt") + 1]).toBe("RUBRIC");
  expect(JSON.parse(argv[argv.indexOf("--json-schema") + 1]!)).toEqual(ANSWER_SCHEMA);
  expect(argv.slice(-4)).toEqual(["--model", "haiku", "--effort", "low"]);
  expect(argv.join(" ")).not.toMatch(/max-budget|allowedTools|add-dir/);
  expect(claudeBatchArgs({ system: "R", schema: {}, model: "haiku", effort: null })).not.toContain("--effort");
});

test("opencode scores through a run-only agent with every tool off and the batch on stdin", () => {
  const config = JSON.parse(opencodeBatchConfig("RUBRIC", ANSWER_SCHEMA));
  expect(config.agent[OPENCODE_AGENT]).toMatchObject({ mode: "primary", tools: { "*": false }, permission: { "*": "deny" } });
  expect(config.agent[OPENCODE_AGENT].prompt.startsWith("RUBRIC")).toBe(true);
  expect(opencodeBatchArgs("opencode/m", "high")).toEqual([
    "opencode", "run", "--pure", "--agent", OPENCODE_AGENT, "--format", "json", "--print-logs", "-m", "opencode/m", "--variant", "high",
    "Answer the JSON that follows.",
  ]);
});

test("the rubric is the profile and /rank's framework sections, built by code and rewritten only when they change", () => {
  const repo = mkdtempSync(join(tmpdir(), "ksa-rubric-"));
  try {
    const framework = readFileSync(join(import.meta.dir, "..", "..", FRAMEWORK_FILE), "utf8");
    for (const [path, text] of [[FRAMEWORK_FILE, framework], [PROFILE_FILE, "# Candidate\n<!-- setup note -->\n- **Primary:** SQL\n"]] as const) {
      mkdirSync(join(repo, "profile", path, ".."), { recursive: true });
      writeFileSync(join(repo, "profile", path), text);
    }
    const first = buildRubric(repo);
    expect(first.text).toContain("- **Primary:** SQL");
    expect(first.text).not.toContain("setup note");
    for (const kept of ["## Language Gate", "## Scoring Dimensions", "### 4. Location & Logistics", "## Weighting", "## Thresholds"]) expect(first.text).toContain(kept);
    for (const dropped of ["## Eligibility Gate", "Salary Benchmark", "## Output Format", "## Company Research Cache"]) expect(first.text).not.toContain(dropped);
    expect(readFileSync(first.path, "utf8")).toBe(first.text);
    expect(buildRubric(repo).hash).toBe(first.hash);
    writeFileSync(join(repo, "profile", PROFILE_FILE), "# Candidate\n- **Primary:** Go\n");
    expect(buildRubric(repo).hash).not.toBe(first.hash);
    expect(frameworkSections("## Thresholds\n- Strong\n## Output Format\nx")).toBe("## Thresholds\n- Strong");
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("scores are shared with /rank's seen_jobs.json both ways, through rank_state.py", async () => {
  const repo = mkdtempSync(join(tmpdir(), "ksa-shared-"));
  try {
    const store = open(":memory:", repo);
    const [a, b, c] = POSTINGS.slice(0, 3).map((p) => getJob(store, upsertJob(store, p).id)!);
    mkdirSync(join(repo, "job_scraper"));
    const seen = {
      seen: {
        [a!.upstreamKey]: { title: a!.title, company: a!.company, url: a!.url, status: "new" },
        [b!.upstreamKey]: {
          title: b!.title, company: b!.company, url: b!.url, status: "ranked", rank_score: 64, rank_verdict: "Good Fit", location_verdict: "PASS",
          language_gate: "FLAG", language_note: "Fluent English", strengths: ["Dashboards"], gaps: ["No retail"],
        },
      },
    };
    writeFileSync(join(repo, "job_scraper", "seen_jobs.json"), JSON.stringify(seen, null, 2) + "\n");
    const { runner, titles } = allScored();
    const report = await run(store, runner, { shared: { ranked: () => rankedEntries(repo), write: (r) => shareWithRank(repo, r) } });

    // /rank's score is taken as it is, and that job is not sent to the AI.
    expect(report).toMatchObject({ outcome: "done", fromRank: 1, scored: 2, notShared: null });
    expect(titles().flat().sort()).toEqual([a!.title, c!.title].sort());
    expect(getScore(store, b!.id)).toMatchObject({ aiScore: 64, reasons: ["Dashboards"], verdicts: { language: "FLAG", languageNote: "Fluent English" } });
    expect(fitOf(64)).toBe("good");

    // The app's score lands in seen_jobs.json as /rank writes it; a job /rank never saw is left to the app.
    const after = JSON.parse(readFileSync(join(repo, "job_scraper", "seen_jobs.json"), "utf8")).seen;
    expect(after[a!.upstreamKey]).toMatchObject({ status: "ranked", rank_score: 78, rank_verdict: "Strong Fit", location_verdict: "PASS", strengths: ["SQL and dashboards"] });
    expect(Object.keys(after)).toHaveLength(2);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
}, 20_000);

test("fits are upstream's five bands; the Inbox's three bands stay as DESIGN §1 has them", () => {
  expect([100, 75, 74, 60, 59, 45, 44, 30, 29, 0].map(fitOf)).toEqual(["strong", "strong", "good", "good", "moderate", "moderate", "weak", "weak", "poor", "poor"]);
  const source = readFileSync(join(import.meta.dir, "..", "..", "tools", "rank_state.py"), "utf8");
  expect(source).toContain('BANDS = ((75, "Strong Fit"), (60, "Good Fit"), (45, "Moderate Fit"), (30, "Weak Fit"), (0, "Poor Fit"))');
  expect([100, 75, 74, 55, 54, 0].map(bandOf)).toEqual(["strong", "strong", "worth_a_look", "worth_a_look", "weak", "weak"]);
});

test("the overall score uses rank_state.py's weights", () => {
  const source = readFileSync(join(import.meta.dir, "..", "..", "tools", "rank_state.py"), "utf8");
  const line = source.match(/^WEIGHTS = (\{.*\})$/m)![1]!;
  const weights = JSON.parse(line.replaceAll("'", '"')) as Record<string, number>;
  expect(Object.fromEntries(Object.entries(WEIGHTS).map(([k, v]) => [k, v / 100]))).toEqual(weights);
  expect(overall({ technical: 59, experience: 60, behavioral: 60, career: 60 })).toBe(60);
  expect(overall({ technical: 100, experience: 100, behavioral: 100, career: 100 })).toBe(100);
});

test("the posting integrity gate runs on stored text", () => {
  const dir = mkdtempSync(join(tmpdir(), "ksa-gate-"));
  const out = join(dir, "1.txt");
  expect(postingGuard(POSTINGS[0]!.description, out)).toEqual({ verdict: "posting_guard: clean" });
  expect(readFileSync(out, "utf8")).toContain("Senior Data Analyst");
  expect(postingGuard("   ", join(dir, "2.txt"))).toBeNull();
  rmSync(dir, { recursive: true, force: true });
}, 20_000); // two Python starts; slow on a busy Windows machine

test("opencode's json events: a real rate-limit error is a failure, and an answer is the primary session's last text", () => {
  expect(() => parseOpencode(lines("opencode-429.jsonl"), "m")).toThrow("opencode: APIError (HTTP 429): Rate limit exceeded: free-models-per-day");
  const s = "ses_primary";
  const events = [
    { type: "step_start", sessionID: s, part: { type: "step-start" } },
    { type: "text", sessionID: "ses_child", part: { type: "text", text: "child notes" } },
    { type: "step_finish", sessionID: "ses_child", part: { type: "step-finish", cost: 0, tokens: { input: 50, output: 5, reasoning: 1, cache: { read: 10, write: 0 } } } },
    { type: "text", sessionID: s, part: { type: "text", text: "```json\n[]\n```" } },
    { type: "step_finish", sessionID: s, part: { type: "step-finish", cost: 0, tokens: { input: 100, output: 20, reasoning: 0, cache: { read: 0, write: 0 } } } },
  ];
  expect(parseOpencode(events, "openrouter/x:free")).toEqual({
    text: "```json\n[]\n```", usage: { model: "openrouter/x:free", costUsd: 0, tokensIn: 160, tokensOut: 26 },
  });
});

test("a runtime's working directory is the one it runs in, whatever PWD the shell left", () => {
  const before = process.env.PWD;
  process.env.PWD = "C:\\some\\other\\checkout";
  try {
    expect(cliEnv({ X: "1" })).toMatchObject({ X: "1", PWD: join(import.meta.dir, "..", "..") });
  } finally {
    process.env.PWD = before;
  }
});
