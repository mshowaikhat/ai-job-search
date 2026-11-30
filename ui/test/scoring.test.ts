import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  getJob, getScore, getStatus, open, saveScores, scoreRuns, setFilterResult, skip, unscoredJobs, upsertJob, type JobInput, type Store,
} from "../server/db/index.ts";
import {
  claudeArgs, cliEnv, opencodeArgs, opencodeConfig, OPENCODE_COMMAND, parseOpencode, postingGuard, readsOutside,
} from "../server/scoring/runtimes.ts";
import {
  applyRules, AUTO_LIMIT, bandOf, overall, parseAnswer, scoreJobs, trigger, WEIGHTS, type Gate, type Lang, type Runner,
} from "../server/scoring/score.ts";

const FIXTURES = join(import.meta.dir, "fixtures", "scoring");
const JOBS: JobInput[] = JSON.parse(readFileSync(join(FIXTURES, "jobs.json"), "utf8"));
const lines = (name: string) => readFileSync(join(FIXTURES, name), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));

function setup(): { store: Store; ids: string[] } {
  const store = open(":memory:");
  return { store, ids: JOBS.map((j) => upsertJob(store, j).id) };
}

// Writes the stored text where the real gate would, and calls it clean.
const fakeGate: Gate = (text, out) => {
  writeFileSync(out, text);
  return { verdict: "posting_guard: clean" };
};

const SUMMARY = { en: "A data role that fits the profile well.", ar: "دور في تحليل البيانات يناسب الملف الشخصي." };
const scored = (key: string, lang: Lang, extra: object = {}) => ({
  key, status: "scored", scores: { technical: 80, experience: 70, behavioral: 60, career: 90 },
  location_verdict: "PASS", language_gate: "PASS", deadline: null, strengths: ["SQL and dashboards"], gaps: ["No retail domain"],
  language: "English", guard: "clean", summary: SUMMARY[lang], ...extra,
});

// A runner that answers for every job in the batch it was handed.
function fakeRunner(answer: (keys: string[], lang: Lang) => unknown, usage = { model: "fake-model", costUsd: 0.01, tokensIn: 100, tokensOut: 20 }): Runner {
  return async ({ args }) => {
    const batch = JSON.parse(readFileSync(args, "utf8")) as { lang: Lang; jobs: { key: string }[] };
    const body = answer(batch.jobs.map((j) => j.key), batch.lang);
    return { text: typeof body === "string" ? body : "Done.\n```json\n" + JSON.stringify(body) + "\n```", usage };
  };
}
const allScored = (extra: object = {}) => fakeRunner((keys, lang) => keys.map((k) => scored(k, lang, extra)));
const run = (store: Store, runner: Runner, lang: Lang = "en", rules?: Parameters<typeof scoreJobs>[1]["rules"]) =>
  scoreJobs(store, { choice: { runtime: "claude", model: "haiku", effort: "high" }, runner, gate: fakeGate, lang, rules });

test("scoring fills score, band, reasons and summary for every fixture job, and records the run", async () => {
  const { store, ids } = setup();
  const report = await run(store, allScored());
  expect(report).toMatchObject({ outcome: "ok", jobs: 3, scored: 3, unscored: [] });
  for (const id of ids) {
    // 80*.30 + 70*.25 + 60*.15 + 90*.30 = 77.5, rounded half up.
    expect(getScore(store, id)).toMatchObject({ aiScore: 78, score: 78, band: "strong", reasons: ["SQL and dashboards"], gaps: ["No retail domain"], lang: "en", guard: "posting_guard: clean" });
    expect(getJob(store, id)!.summary).toBe(SUMMARY.en);
  }
  const [rec] = scoreRuns(store);
  expect(rec).toMatchObject({ runtime: "claude", model: "fake-model", effort: "high", lang: "en", jobs: 3, outcome: "ok", scored: 3, costUsd: 0.01, tokensIn: 100, tokensOut: 20 });
  expect(rec!.outcome === "ok" && rec!.durationMs >= 0).toBe(true);
  expect(unscoredJobs(store)).toEqual([]);
});

test("a title is stored unchanged, in any language, even when the AI answers with one", async () => {
  const { store, ids } = setup();
  const before = ids.map((id) => getJob(store, id)!.title);
  expect(before).toContain("محلل بيانات أول");
  await run(store, allScored(), "ar");
  expect(ids.map((id) => getJob(store, id)!.title)).toEqual(before);
  expect(getJob(store, ids[1]!)!.summary).toBe(SUMMARY.ar);

  const fresh = setup();
  const report = await run(fresh.store, allScored({ title: "Senior Data Analyst (translated)" }), "en");
  expect(report).toMatchObject({ outcome: "error", error: 'item 0 has unknown field "title"' });
  expect(fresh.ids.map((id) => getJob(fresh.store, id)!.title)).toEqual(before);
});

test("bad output is a recorded error and writes nothing", async () => {
  const cases: [string, Runner, string][] = [
    ["prose", fakeRunner(() => "I could not score these."), "the answer is not a JSON array"],
    ["an object", fakeRunner(() => ({ jobs: [] })), "the answer is not a JSON array"],
    ["a missing job", fakeRunner((keys, lang) => keys.slice(1).map((k) => scored(k, lang))), "the answer is missing 1 job(s)"],
    ["a job twice", fakeRunner((keys, lang) => [...keys, keys[0]!].map((k) => scored(k, lang))), "twice"],
    ["a job it was not given", fakeRunner((keys, lang) => [...keys, "other"].map((k) => scored(k, lang))), "not given: other"],
    ["a fractional score", allScored({ scores: { technical: 80.5, experience: 70, behavioral: 60, career: 90 } }), "technical must be an integer"],
    ["no strengths", allScored({ strengths: [] }), "strengths must be a list of 1 to 3"],
    ["an empty summary", allScored({ summary: " " }), "summary must be a non-empty string"],
    ["two code blocks", fakeRunner(() => "```json\n[]\n```\n```json\n[]\n```"), "more than one code block"],
    ["an unknown status", allScored({ status: "maybe" }), "status must be scored, expired or unreachable"],
  ];
  for (const [, runner, error] of cases) {
    const { store, ids } = setup();
    const report = await run(store, runner);
    expect(report.outcome).toBe("error");
    expect(report.outcome === "error" && report.error).toContain(error);
    expect(ids.map((id) => [getScore(store, id), getJob(store, id)!.summary])).toEqual(ids.map(() => [null, null]));
    expect(scoreRuns(store)).toMatchObject([{ outcome: "error", jobs: 3 }]);
  }
});

test("a summary asked for in Arabic must be in Arabic", async () => {
  const { store } = setup();
  const report = await run(store, fakeRunner((keys) => keys.map((k) => scored(k, "en"))), "ar");
  expect(report).toMatchObject({ outcome: "error", error: "item 0.summary is not in Arabic" });
});

test("a runtime that fails is recorded with its message", async () => {
  const { store } = setup();
  const runner: Runner = async () => {
    throw new Error("opencode: APIError (HTTP 429): Rate limit exceeded");
  };
  expect(await run(store, runner)).toMatchObject({ outcome: "error", error: "opencode: APIError (HTTP 429): Rate limit exceeded" });
  expect(scoreRuns(store)).toMatchObject([{ outcome: "error", error: "opencode: APIError (HTTP 429): Rate limit exceeded", jobs: 3 }]);
});

test("expired and unreachable jobs stay unscored and wait for the next run", async () => {
  const { store, ids } = setup();
  const runner = fakeRunner((keys, lang) => keys.map((k, i) => (i === 0 ? { key: k, status: "unreachable", fetch_error: "403 after curl retry" } : scored(k, lang))));
  expect(await run(store, runner)).toMatchObject({ outcome: "ok", scored: 2, unscored: [{ id: ids[0], status: "unreachable", reason: "403 after curl retry" }] });
  expect(unscoredJobs(store).map((j) => j.id)).toEqual([ids[0]!]);
});

test("only new jobs that passed the filters and have no score wait for scoring", async () => {
  const { store, ids } = setup();
  setFilterResult(store, ids[0]!, { failed: ["location"], labels: [] });
  skip(store, ids[1]!, ["salary"]);
  expect(unscoredJobs(store).map((j) => j.id)).toEqual([ids[2]!]);
  expect(await run(store, allScored())).toMatchObject({ outcome: "ok", jobs: 1 });
  expect(await run(store, allScored())).toEqual({ outcome: "nothing" });
  expect(scoreRuns(store)).toHaveLength(1);
});

test("scoring runs on its own under 15 waiting jobs, and is a button from 15", () => {
  expect(AUTO_LIMIT).toBe(15);
  expect(trigger(0)).toEqual({ kind: "none" });
  expect(trigger(1)).toEqual({ kind: "auto", pending: 1 });
  expect(trigger(14)).toEqual({ kind: "auto", pending: 14 });
  expect(trigger(15)).toEqual({ kind: "button", pending: 15 });
  expect(trigger(40)).toEqual({ kind: "button", pending: 40 });
});

test("bands follow DESIGN §1", () => {
  expect([100, 75, 74, 55, 54, 0].map(bandOf)).toEqual(["strong", "strong", "worth_a_look", "worth_a_look", "weak", "weak"]);
});

test("a rule can only lower a score, and never hides the job", async () => {
  expect(applyRules(60, [{ ruleId: 1, points: -40 }])).toBe(60);
  expect(applyRules(60, [{ ruleId: 1, points: 10 }, { ruleId: 2, points: -5 }])).toBe(50);
  expect(applyRules(20, [{ ruleId: 1, points: 50 }])).toBe(0);

  const { store, ids } = setup();
  await run(store, allScored(), "en", (job) => (job.title === "Senior Data Analyst" ? [{ ruleId: 7, points: 30 }] : [{ ruleId: 8, points: -30 }]));
  expect(getScore(store, ids[0]!)).toMatchObject({ aiScore: 78, score: 48, band: "weak" });
  expect(getScore(store, ids[2]!)).toMatchObject({ aiScore: 78, score: 78, band: "strong" });
  expect(getStatus(store, ids[0]!)).toBe("new");
  expect(getJob(store, ids[0]!)).not.toBeNull();
  // The store itself refuses a score above the AI's.
  expect(() => saveScores(store, 1, [{ jobId: ids[0]!, aiScore: 50, score: 60, reasons: [], gaps: [], summary: "x", lang: "en", guard: "clean" }])).toThrow();
});

test("the overall score uses rank_state.py's weights", () => {
  const source = readFileSync(join(import.meta.dir, "..", "..", "tools", "rank_state.py"), "utf8");
  const line = source.match(/^WEIGHTS = (\{.*\})$/m)![1]!;
  const weights = JSON.parse(line.replaceAll("'", '"')) as Record<string, number>;
  expect(Object.fromEntries(Object.entries(WEIGHTS).map(([k, v]) => [k, v / 100]))).toEqual(weights);
  expect(overall({ technical: 59, experience: 60, behavioral: 60, career: 60 })).toBe(60);
  expect(overall({ technical: 100, experience: 100, behavioral: 100, career: 100 })).toBe(100);
});

test("parseAnswer takes a bare array as well as a fenced one", () => {
  const body = [scored("a", "en")];
  expect(parseAnswer(JSON.stringify(body), ["a"], "en")).toHaveLength(1);
  expect(parseAnswer("Here:\n```json\n" + JSON.stringify(body) + "\n```\n", ["a"], "en")[0]).toMatchObject({ key: "a", status: "scored" });
});

test("the posting integrity gate runs on stored text", () => {
  const dir = mkdtempSync(join(tmpdir(), "ksa-gate-"));
  const out = join(dir, "1.txt");
  expect(postingGuard(JOBS[0]!.description!, out)).toEqual({ verdict: "posting_guard: clean" });
  expect(readFileSync(out, "utf8")).toContain("Senior Data Analyst");
  expect(postingGuard("   ", join(dir, "2.txt"))).toBeNull();
  rmSync(dir, { recursive: true, force: true });
}, 20_000); // two Python starts; slow on a busy Windows machine

test("opencode's json events: a real rate-limit error is a failure, and an answer is the primary session's last text", () => {
  expect(() => parseOpencode(lines("opencode-429.jsonl"), "m")).toThrow("opencode: APIError (HTTP 429): Rate limit exceeded: free-models-per-day");
  // The event shapes opencode 1.19.6 writes with --format json; a subagent's come from opencode export.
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

test("opencode gets the prompt as a command for this run only", () => {
  const config = JSON.parse(opencodeConfig("Score $ARGUMENTS", "C:\\Temp\\ksa-score-1"));
  expect(config.command[OPENCODE_COMMAND].template).toBe("Score $ARGUMENTS");
  expect(Object.keys(config.permission.external_directory)).toContain("C:/Temp/ksa-score-1/*");
});

test("the runner gets the chosen model and effort, and the run records them when the runtime reports no model", async () => {
  const { store } = setup();
  const asked: { model: string; effort: string | null }[] = [];
  const answer = allScored();
  const runner: Runner = async (req) => {
    asked.push({ model: req.model, effort: req.effort });
    return { ...(await answer(req)), usage: { model: null, costUsd: null, tokensIn: null, tokensOut: null } };
  };
  await scoreJobs(store, { choice: { runtime: "opencode", model: "opencode/some-model", effort: null }, runner, gate: fakeGate, lang: "en" });
  expect(asked).toEqual([{ model: "opencode/some-model", effort: null }]);
  expect(scoreRuns(store)[0]).toMatchObject({ runtime: "opencode", model: "opencode/some-model", effort: null, outcome: "ok" });
});

test("claude gets the chosen model, and --effort only when an effort is chosen", () => {
  const argv = claudeArgs("C:\\Temp\\batch", "sonnet", "high");
  expect(argv.slice(argv.indexOf("--model"), argv.indexOf("--model") + 4)).toEqual(["--model", "sonnet", "--effort", "high"]);
  const plain = claudeArgs("C:\\Temp\\batch", "sonnet", null);
  expect(plain).toContain("sonnet");
  expect(plain).not.toContain("--effort");
});

// Recorded from a live opencode score:check whose inherited PWD named the
// checkout: the model read the checkout's profile instead of the copy's.
test("a read outside the copy is caught in a run's events, for both runtimes", () => {
  expect(readsOutside(lines("opencode-reads.jsonl"), "C:\\COPY")).toEqual([
    "C:\\CHECKOUT\\.claude\\commands\\rank.md",
    "C:\\CHECKOUT\\.claude\\skills\\job-application-assistant\\04-job-evaluation.md",
    "C:\\CHECKOUT\\.claude\\skills\\job-application-assistant\\01-candidate-profile.md",
  ]);
  const claude = (input: object, name = "Read") => ({ type: "assistant", message: { content: [{ type: "tool_use", name, input }] } });
  expect(readsOutside([
    claude({ file_path: "C:/copy/.claude/commands/rank.md" }),
    claude({ file_path: ".claude/skills/job-application-assistant/01-candidate-profile.md" }),
    claude({ file_path: "../profile/CLAUDE.md" }),
    claude({ pattern: "C:\\COPY\\..\\CHECKOUT\\**\\*.md" }, "Glob"),
    claude({ command: "cat /etc/hosts" }, "Bash"),
  ], "C:\\COPY")).toEqual(["../profile/CLAUDE.md", "C:\\COPY\\..\\CHECKOUT\\**\\*.md"]);
  // score:check's layout: the CLI runs in root/repo and the batch sits in root/tmp.
  expect(readsOutside([claude({ file_path: "../tmp/ksa-score-1/batch.json" }), claude({ file_path: "../../x" })], "C:/ROOT/repo", "C:/ROOT"))
    .toEqual(["../../x"]);
});

test("a runtime's working directory is the one scoring runs it in, whatever PWD the shell left", () => {
  const before = process.env.PWD;
  process.env.PWD = "C:\\some\\other\\checkout";
  try {
    expect(cliEnv({ X: "1" })).toMatchObject({ X: "1", PWD: join(import.meta.dir, "..", "..") });
  } finally {
    process.env.PWD = before;
  }
});

test("opencode gets the chosen model, and --variant only when an effort is chosen", () => {
  expect(opencodeArgs("opencode/m", "high", "batch.json")).toEqual([
    "opencode", "run", "--command", OPENCODE_COMMAND, "--format", "json", "--print-logs", "-m", "opencode/m", "--variant", "high", "batch.json",
  ]);
  expect(opencodeArgs("opencode/m", null, "batch.json")).toEqual([
    "opencode", "run", "--command", OPENCODE_COMMAND, "--format", "json", "--print-logs", "-m", "opencode/m", "batch.json",
  ]);
});
