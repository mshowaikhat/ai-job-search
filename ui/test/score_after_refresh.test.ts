// The rule shared by `bun run refresh` and the UI's refresh: score when fewer
// than 15 jobs wait, else leave the run to the user.
import { expect, test } from "bun:test";
import { fixtureJob } from "../scripts/fixture_workspace.ts";
import { open, upsertJob } from "../server/db/index.ts";
import { parsePreferences, type Preferences } from "../server/prefs.ts";
import { scoreAfterRefresh, type score } from "../server/run.ts";

const PREFS = (parsePreferences({}) as { ok: true; prefs: Preferences }).prefs;

function waiting(n: number) {
  const store = open(":memory:");
  for (let i = 1; i <= n; i++) upsertJob(store, fixtureJob(i));
  return store;
}

function counting() {
  const calls: string[] = [];
  const run: typeof score = async (_store, _pref, { lang }) => {
    calls.push(lang);
    return { runtime: "claude", report: { outcome: "nothing" } };
  };
  return { calls, run };
}

test("fewer than 15 waiting jobs are scored, in the language asked for", async () => {
  const { calls, run } = counting();
  expect(await scoreAfterRefresh(waiting(14), PREFS, { lang: "ar", run })).toEqual(["scoring: no jobs wait for a score"]);
  expect(calls).toEqual(["ar"]);
});

test("15 or more waiting, or --no-score, leaves the run to the user", async () => {
  const { calls, run } = counting();
  expect(await scoreAfterRefresh(waiting(15), PREFS, { lang: "en", run })).toEqual(["Score 15 jobs pending: bun run score"]);
  expect(await scoreAfterRefresh(waiting(3), PREFS, { lang: "en", skip: true, run })).toEqual(["Score 3 jobs pending: bun run score"]);
  expect(await scoreAfterRefresh(waiting(0), PREFS, { lang: "en", run })).toEqual([]);
  expect(calls).toEqual([]);
});
