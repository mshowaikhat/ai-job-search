// On-demand Translate for Job detail: the posting in the UI language, cached per job and language until the posting
// text changes. Every translator and runner here is a fake; no test calls a model.
import { afterEach, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { fakeDeps, fixtureJob, fixtureWorkspace } from "../scripts/fixture_workspace.ts";
import { createApi } from "../server/api.ts";
import { createApp } from "../server/app.ts";
import { open, scoreRuns, upsertJob } from "../server/db/index.ts";
import type { ScoringChoice } from "../server/scoring/runtimes.ts";
import type { BatchCall, Lang } from "../server/scoring/score.ts";
import { liveTranslator, postingLang, type TranslateOutcome, type Translator } from "../server/translate.ts";
import { runTask } from "./task_helper.ts";

const CHOICE: ScoringChoice = { runtime: "opencode", model: "opencode/free-model", effort: null };
const ENGLISH = "We are hiring a data analyst in Riyadh. You will build dashboards in SQL and Power BI.";
const ARABIC = "نبحث عن محلل بيانات في الرياض. ستبني لوحات معلومات باستخدام SQL و Power BI.";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const c of cleanups.splice(0).reverse()) c();
});

// A fake translator that records every call and answers with the text in brackets.
function fake(answer: (text: string, to: Lang) => string = (text, to) => `[${to}] ${text}`) {
  const calls: { text: string; to: Lang }[] = [];
  const translate: Translator = async ({ text, to }) => {
    calls.push({ text, to });
    return answer(text, to);
  };
  return { calls, translate };
}

// An API over a fixture workspace with one job holding `description`.
function setup(translate: Translator, { description = ENGLISH, choice = CHOICE }: { description?: string | null; choice?: ScoringChoice | null } = {}) {
  const { ws, cleanup } = fixtureWorkspace();
  writeFileSync(ws.prefs, JSON.stringify({ scoring: choice }));
  const store = open(ws.db, ws.repo);
  const { id } = upsertJob(store, { ...fixtureJob(1), description });
  const server = createApi(ws, { ...fakeDeps(), translate });
  cleanups.push(cleanup, () => store.db.close(), () => server.close());
  const app = createApp({ api: server.routes });
  const translateJob = (lang: unknown, jobId = id) => runTask<TranslateOutcome & { code?: string }>(app, { kind: "translate", id: jobId, lang });
  return { id, store, translateJob };
}

test("a posting is translated into the UI language once, then served from the cache with no model call", async () => {
  const { calls, translate } = fake();
  const { translateJob } = setup(translate);
  const first = await translateJob("ar");
  expect(first).toEqual({ status: 200, body: { outcome: "ok", lang: "ar", text: `[ar] ${ENGLISH}`, from: "model" } });
  const again = await translateJob("ar");
  expect(again.body).toEqual({ outcome: "ok", lang: "ar", text: `[ar] ${ENGLISH}`, from: "cache" });
  expect(calls).toEqual([{ text: ENGLISH, to: "ar" }]);
});

test("a translation's tokens and cost are recorded with scoring's, under its own purpose; a cached one costs nothing", async () => {
  const usage = { model: "opencode/free-model-2", costUsd: 0.0042, tokensIn: 900, tokensOut: 700 };
  const translate: Translator = async ({ text, to }, _choice, spent) => (spent?.(usage), `[${to}] ${text}`);
  const { store, translateJob } = setup(translate);
  await translateJob("ar");
  await translateJob("ar");
  expect(scoreRuns(store)).toMatchObject([{ purpose: "translate", outcome: "ok", lang: "ar", jobs: 1, scored: null, model: usage.model, costUsd: 0.0042, tokensIn: 900, tokensOut: 700 }]);

  const failing = setup(async () => Promise.reject(new Error("429: usage limit reached")));
  await failing.translateJob("ar");
  expect(scoreRuns(failing.store)).toMatchObject([{ purpose: "translate", outcome: "error", error: "limit: 429: usage limit reached" }]);
});

test("a posting already in the UI language comes back unchanged, with no model call and no AI chosen", async () => {
  const { calls, translate } = fake();
  const english = setup(translate, { choice: null });
  expect((await english.translateJob("en")).body).toEqual({ outcome: "ok", lang: "en", text: ENGLISH, from: "unchanged" });
  const arabic = setup(translate, { description: ARABIC, choice: null });
  expect((await arabic.translateJob("ar")).body).toEqual({ outcome: "ok", lang: "ar", text: ARABIC, from: "unchanged" });
  expect(calls).toEqual([]);
});

test("with no AI chosen, a posting that needs translating returns not_chosen and the translator is never called", async () => {
  const { calls, translate } = fake();
  const { translateJob } = setup(translate, { choice: null });
  expect((await translateJob("ar")).body).toEqual({ outcome: "not_chosen" });
  expect(calls).toEqual([]);
});

test("a changed posting is translated again, and the stale translation is never served", async () => {
  const { calls, translate } = fake();
  const { id, store, translateJob } = setup(translate);
  await translateJob("ar");
  const changed = `${ENGLISH} Two years of experience.`;
  store.db.query("UPDATE jobs SET description = ? WHERE id = ?").run(changed, id);
  expect((await translateJob("ar")).body).toEqual({ outcome: "ok", lang: "ar", text: `[ar] ${changed}`, from: "model" });
  expect((await translateJob("ar")).body).toMatchObject({ from: "cache", text: `[ar] ${changed}` });
  expect(calls.map((c) => c.text)).toEqual([ENGLISH, changed]);
});

test("the cache is per language: an Arabic posting's English translation is its own entry", async () => {
  const { calls, translate } = fake();
  const { translateJob } = setup(translate, { description: ARABIC });
  expect((await translateJob("en")).body).toMatchObject({ from: "model", text: `[en] ${ARABIC}` });
  expect((await translateJob("ar")).body).toMatchObject({ from: "unchanged" });
  expect((await translateJob("en")).body).toMatchObject({ from: "cache" });
  expect(calls).toHaveLength(1);
});

test("two requests at once for one job and language make one model call", async () => {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  let n = 0;
  const { translateJob } = setup(async ({ text }) => {
    n++;
    await gate;
    return `[ar] ${text}`;
  });
  const both = Promise.all([translateJob("ar"), translateJob("ar")]);
  await Bun.sleep(20);
  release();
  const [a, b] = await both;
  expect(n).toBe(1);
  expect(a.body).toEqual(b.body);
});

test("translator errors come back as the scoring problems the UI words, and nothing is cached", async () => {
  const cases: [string, string][] = [
    ["opencode is not installed", "not_installed"],
    ["opencode did not finish within 20 min and was stopped", "timeout"],
    ["opencode: APIError (HTTP 429): Rate limit exceeded", "limit"],
    ["opencode exited 1: no output", "failed"],
  ];
  for (const [error, problem] of cases) {
    const { translateJob } = setup(async () => {
      throw new Error(error);
    });
    expect((await translateJob("ar")).body).toEqual({ outcome: "error", problem, error } as TranslateOutcome);
  }
  const { calls, translate } = fake(() => "  ");
  const empty = setup(translate);
  expect((await empty.translateJob("ar")).body).toMatchObject({ outcome: "error", problem: "failed", error: "the translation came back empty" });
  expect((await empty.translateJob("ar")).body).toMatchObject({ outcome: "error" });
  expect(calls).toHaveLength(2);
});

test("a job with no posting text, an unknown job and a bad language are answered without a model call", async () => {
  const { calls, translate } = fake();
  const none = setup(translate, { description: null });
  expect((await none.translateJob("ar")).body).toEqual({ outcome: "no_posting" });
  expect(await none.translateJob("ar", "url:https://nowhere.example/1")).toMatchObject({ status: 404, body: { code: "not_found" } });
  expect(await none.translateJob("fr")).toMatchObject({ status: 400, body: { code: "bad_request" } });
  expect(calls).toEqual([]);
});

test("the posting's language is read from its script", () => {
  expect(postingLang(ENGLISH)).toBe("en");
  expect(postingLang(ARABIC)).toBe("ar");
  expect(postingLang("Stellenangebot in Riad")).toBe("en");
});

test("the live translator refuses a runtime that is not installed, and sends the posting inline with the language asked for", async () => {
  const notInstalled = liveTranslator(() => {
    throw new Error("no runner should start");
  }, () => false);
  await expect(notInstalled({ text: ENGLISH, to: "ar" }, CHOICE)).rejects.toThrow("opencode is not installed");

  let seen: BatchCall | undefined;
  const live = liveTranslator(() => async (call) => {
    seen = call;
    return { answer: { translation: `[ar] ${(JSON.parse(call.input) as { text: string }).text}` }, usage: { model: null, costUsd: null, tokensIn: null, tokensOut: null } };
  }, () => true);
  expect(await live({ text: ENGLISH, to: "ar" }, CHOICE)).toBe(`[ar] ${ENGLISH}`);
  expect(seen!.system).toContain("into Arabic");
  expect(seen!.system).not.toContain("$LANGUAGE");
  expect(seen!.model).toBe(CHOICE.model);
  // An answer with no translation is an answer that could not be read.
  const broken = liveTranslator(() => async () => ({ answer: "I cannot", usage: { model: null, costUsd: null, tokensIn: null, tokensOut: null } }), () => true);
  await expect(broken({ text: ENGLISH, to: "ar" }, CHOICE)).rejects.toMatchObject({ problem: "parse" });
});
