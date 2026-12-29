// The rule shared by `bun run refresh` and the UI's check: with scoring.auto on (the default once an AI is chosen),
// scoring starts after the check for every queued job, or at most scoring.perCheck of them. Nothing is scored until the user chooses
// an AI for scoring.
import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fixtureJob } from "../scripts/fixture_workspace.ts";
import { open, scoreRuns, upsertJob } from "../server/db/index.ts";
import { parsePreferences, type Preferences } from "../server/prefs.ts";
import { score, scoreAfterRefresh } from "../server/run.ts";
import { autoScoring, tallyOf } from "../server/scoring/score.ts";
import { applyChange, parseChange } from "../server/settings.ts";

const prefs = (raw: object) => (parsePreferences(raw) as { ok: true; prefs: Preferences }).prefs;
const CHOICE = { runtime: "claude", model: "sonnet", effort: "medium" };
const CHOSEN = prefs({ scoring: CHOICE });
const NOT_CHOSEN = prefs({});
const CHOOSE = ["scoring: no AI is chosen for scoring yet. Choose one in Settings, or run /setup."];
const TEXT = "A data analyst role building SQL models and dashboards for the retail team. ".repeat(8);

function queued(n: number) {
  const store = open(":memory:");
  for (let i = 1; i <= n; i++) upsertJob(store, { ...fixtureJob(i), description: TEXT });
  return store;
}

function counting() {
  const calls: unknown[] = [];
  const run: typeof score = async (_store, choice, { lang, limit }) => {
    calls.push({ choice, lang, limit });
    return { runtime: "claude", report: { outcome: "done", ...tallyOf({ scored: 3 }) } };
  };
  return { calls, run };
}

test("after a check, the chosen AI scores every queued job, or at most perCheck of them, in the language asked for", async () => {
  const { calls, run } = counting();
  expect(await scoreAfterRefresh(queued(40), CHOSEN, { lang: "ar", run })).toEqual(["scoring with claude: 3 scored in 0 call(s)"]);
  expect(await scoreAfterRefresh(queued(2), prefs({ scoring: { ...CHOICE, perCheck: 8 } }), { lang: "en", run })).toHaveLength(1);
  expect(calls).toEqual([{ choice: CHOICE, lang: "ar", limit: undefined }, { choice: { ...CHOICE, perCheck: 8 }, lang: "en", limit: 8 }]);
});

test("scoring.auto off, or --no-score, leaves the queue to the user; an empty queue says nothing", async () => {
  const { calls, run } = counting();
  expect(await scoreAfterRefresh(queued(3), prefs({ scoring: { ...CHOICE, auto: false } }), { lang: "en", run })).toEqual(["3 jobs queued for scoring: bun run score"]);
  expect(await scoreAfterRefresh(queued(3), CHOSEN, { lang: "en", skip: true, run })).toEqual(["3 jobs queued for scoring: bun run score"]);
  expect(await scoreAfterRefresh(queued(0), CHOSEN, { lang: "en", run })).toEqual([]);
  expect(calls).toEqual([]);
});

const never = () => {
  throw new Error("no runtime is looked up without a choice");
};

test("with no AI chosen, nothing runs and the user is told how to choose", async () => {
  const run: typeof score = (store, choice, opts) => score(store, choice, { ...opts, installed: never });
  const store = queued(3);
  expect(await scoreAfterRefresh(store, NOT_CHOSEN, { lang: "en", run })).toEqual(CHOOSE);
  expect(scoreRuns(store)).toEqual([]);
});

test("score never picks a runtime: no choice and a chosen runtime that is not installed both run nothing", async () => {
  const store = queued(2);
  expect(await score(store, null, { lang: "en", installed: never })).toEqual({ runtime: null, report: { outcome: "not_chosen" } });
  expect(await score(store, CHOSEN.scoring, { lang: "en", installed: (r) => r !== "claude" })).toMatchObject({
    runtime: "claude", report: { outcome: "stopped", problem: "not_installed", error: "claude is not installed", remaining: 2 },
  });
  expect(scoreRuns(store)).toEqual([]);
});

test("a 24 that setup wrote is no limit; one the person gave is, and so is any other number", () => {
  const limit = (scoring: object) => autoScoring(prefs({ scoring: { ...CHOICE, ...scoring } }).scoring).perCheck;
  expect([limit({ perCheck: 24 }), limit({ perCheck: 24, perCheckSet: true }), limit({ perCheck: 60 }), limit({ perCheck: null }), limit({})]).toEqual([null, 24, 60, null, null]);
});

test("Settings keeps a limit of 24 the person types, and takes the limit away when the box is emptied", () => {
  const dir = mkdtempSync(join(tmpdir(), "per-check-"));
  const path = join(dir, "preferences.json");
  try {
    writeFileSync(path, JSON.stringify({ scoring: { ...CHOICE, auto: true, perCheck: 24 } }));
    const save = (scoring: object) => autoScoring(applyChange(path, parseChange({ scoring: { ...CHOICE, ...scoring } })).scoring);
    expect(save({ auto: false })).toEqual({ on: false, perCheck: null });
    expect(save({ auto: true, perCheck: 24, perCheckSet: true })).toEqual({ on: true, perCheck: 24 });
    // Another AI keeps the limit.
    expect(save({ model: "opus" })).toEqual({ on: true, perCheck: 24 });
    expect(save({ perCheck: null, perCheckSet: false })).toEqual({ on: true, perCheck: null });
    expect(JSON.parse(readFileSync(path, "utf8")).scoring).toEqual({ ...CHOICE, auto: true });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("scoring.auto and scoring.perCheck are checked like every preference", () => {
  expect(parsePreferences({ scoring: { ...CHOICE, auto: "yes" } })).toMatchObject({ ok: false, errors: ['scoring.auto must be true or false, got "yes"'] });
  expect(parsePreferences({ scoring: { ...CHOICE, perCheck: 0 } })).toMatchObject({ ok: false, errors: ["scoring.perCheck must be a whole number of jobs above 0, got 0"] });
});
