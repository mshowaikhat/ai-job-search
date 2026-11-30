// The rule shared by `bun run refresh` and the UI's refresh: score when fewer
// than 15 jobs wait, else leave the run to the user. Nothing is scored until
// the user chooses an AI for scoring.
import { expect, test } from "bun:test";
import { fixtureJob } from "../scripts/fixture_workspace.ts";
import { open, scoreRuns, upsertJob } from "../server/db/index.ts";
import { parsePreferences, type Preferences } from "../server/prefs.ts";
import { score, scoreAfterRefresh } from "../server/run.ts";

const prefs = (raw: object) => (parsePreferences(raw) as { ok: true; prefs: Preferences }).prefs;
const CHOSEN = prefs({ scoring: { runtime: "claude", model: "sonnet", effort: "medium" } });
const NOT_CHOSEN = prefs({});
const CHOOSE = ["scoring: no AI is chosen for scoring yet. Choose one in Settings, or run /setup."];

function waiting(n: number) {
  const store = open(":memory:");
  for (let i = 1; i <= n; i++) upsertJob(store, fixtureJob(i));
  return store;
}

function counting() {
  const calls: unknown[] = [];
  const run: typeof score = async (_store, choice, { lang }) => {
    calls.push({ choice, lang });
    return { runtime: "claude", report: { outcome: "nothing" } };
  };
  return { calls, run };
}

test("fewer than 15 waiting jobs are scored with the chosen AI, in the language asked for", async () => {
  const { calls, run } = counting();
  expect(await scoreAfterRefresh(waiting(14), CHOSEN, { lang: "ar", run })).toEqual(["scoring: no jobs wait for a score"]);
  expect(calls).toEqual([{ choice: { runtime: "claude", model: "sonnet", effort: "medium" }, lang: "ar" }]);
});

test("15 or more waiting, or --no-score, leaves the run to the user", async () => {
  const { calls, run } = counting();
  expect(await scoreAfterRefresh(waiting(15), CHOSEN, { lang: "en", run })).toEqual(["Score 15 jobs pending: bun run score"]);
  expect(await scoreAfterRefresh(waiting(3), CHOSEN, { lang: "en", skip: true, run })).toEqual(["Score 3 jobs pending: bun run score"]);
  expect(await scoreAfterRefresh(waiting(0), CHOSEN, { lang: "en", run })).toEqual([]);
  expect(calls).toEqual([]);
});

const never = () => {
  throw new Error("no runtime is looked up without a choice");
};

test("with no AI chosen, nothing runs and the user is told how to choose, however many jobs wait", async () => {
  const run: typeof score = (store, choice, opts) => score(store, choice, { ...opts, installed: never });
  for (const n of [3, 15]) {
    const store = waiting(n);
    expect(await scoreAfterRefresh(store, NOT_CHOSEN, { lang: "en", run })).toEqual(CHOOSE);
    expect(scoreRuns(store)).toEqual([]);
  }
});

test("score never picks a runtime: no choice and a chosen runtime that is not installed both run nothing", async () => {
  const store = waiting(2);
  expect(await score(store, null, { lang: "en", installed: never })).toEqual({ runtime: null, report: { outcome: "not_chosen" } });
  expect(await score(store, CHOSEN.scoring, { lang: "en", installed: (r) => r !== "claude" })).toEqual({
    runtime: "claude", report: { outcome: "error", error: "claude is not installed" },
  });
  expect(scoreRuns(store)).toEqual([]);
});
