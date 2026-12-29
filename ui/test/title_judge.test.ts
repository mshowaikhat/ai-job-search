// The title judge (server/titles/judge.ts): after a look, every title no rule of the word lists decided goes to the AI
// the person chose, and its stored verdict overrides the lists. Every job and every answer here is made up; the AI is a
// fake, so nothing starts a model.
import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fakeDeps, fixtureWorkspace, type FixtureJob } from "../scripts/fixture_workspace.ts";
import { createApi, type JobOptions } from "../server/api.ts";
import { createApp } from "../server/app.ts";
import { getRelevance, inboxGroups, open, ownTitle, scoreRuns, settingsHash, startScoreRun, syncVerdicts, titlesToJudge, type Store } from "../server/db/index.ts";
import { loadPreferences, type Preferences } from "../server/prefs.ts";
import { titleGate, type RelevancePrefs, type VerdictOf } from "../server/relevance.ts";
import type { ScoringChoice } from "../server/scoring/runtimes.ts";
import { Stop, type BatchCall } from "../server/scoring/score.ts";
import { judgeTitles, liveTitleJudge, readVerdicts, TITLES_SCHEMA, type TitleJudge } from "../server/titles/judge.ts";

const CHOICE: ScoringChoice = { runtime: "claude", model: "sonnet", effort: null };
const USAGE = { model: "sonnet", costUsd: 0.001, tokensIn: 400, tokensOut: 20 };

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const c of cleanups.splice(0).reverse()) c();
});

// A cloud engineer at the start of their career who wants graduate programmes.
const PREFS = { roles: ["Cloud Engineer"], experience: ["intern", "entry"], student: false, graduatePrograms: true, excludeTitleTerms: ["frontend"] };
const job = (title: string, more: Partial<FixtureJob> = {}): FixtureJob => ({ title, company: "Example Co", location: "Riyadh", postedDaysAgo: 1, foundDaysAgo: 0, ...more });
const JOBS: FixtureJob[] = [
  job("Cloud Engineer"), // role: judged too, since a title can hold a role at a level the lists cannot read
  job("Emerging Talent Trainee 2026"), // no_match: the lists set it aside
  job("Business Developer"), // kind_only: the lists keep it
  job("Senior Cloud Engineer"), // stage: a rule
  job("Frontend Engineer"), // left_out: a rule
  job("Accountant"), // other_field
];

// A judge that keeps "trainee" titles, drops the rest, and writes down what it was sent.
function fakeJudge(answer = (t: string) => (/trainee/i.test(t) ? "keep" as const : "drop" as const)): TitleJudge & { sent: string[][] } {
  const sent: string[][] = [];
  return Object.assign(async ({ titles }: { titles: readonly string[] }) => {
    sent.push([...titles]);
    return { verdicts: titles.map(answer), usage: USAGE };
  }, { sent });
}

function setup(prefs: Record<string, unknown> = PREFS, inbox = JOBS) {
  const { ws, cleanup } = fixtureWorkspace({ inbox, prefs, scoring: CHOICE });
  cleanups.push(cleanup);
  const store = open(ws.db, ws.repo);
  cleanups.push(() => store.db.close());
  const prefsNow = () => {
    const read = loadPreferences(ws.prefs);
    if (!read.ok) throw new Error(read.errors.join("; "));
    return read.prefs;
  };
  syncVerdicts(store, prefsNow());
  const idOf = (title: string) => store.db.query<{ id: string }, [string]>("SELECT id FROM jobs WHERE title = ?").get(title)!.id;
  const why = (title: string) => getRelevance(store, idOf(title));
  return { ws, store, prefsNow, idOf, why };
}

describe("the gate with a verdict", () => {
  const prefs: RelevancePrefs = { roles: ["Cloud Engineer"], experience: ["intern", "entry"], excludeTitleTerms: ["frontend"], graduatePrograms: true };

  test("a verdict overrides the lists' guess, both ways", () => {
    const gate = titleGate(prefs, (t) => (t === "Emerging Talent Trainee 2026" ? "keep" : "drop"));
    expect(gate("Emerging Talent Trainee 2026")).toEqual({ tier: "maybe", why: { code: "judged_keep", term: null } });
    expect(gate("Business Developer")).toEqual({ tier: "off_target", why: { code: "judged_drop", term: null } });
    // A verdict that agrees leaves the lists' own reason.
    expect(gate("Accountant").why.code).toBe("other_field");
  });

  test("the rule codes never look a verdict up", () => {
    const asked: string[] = [];
    const verdictOf: VerdictOf = (t) => (asked.push(t), "drop");
    const gate = titleGate({ ...prefs, tamheer: false }, verdictOf);
    const ruled = ["Senior Cloud Engineer", "Frontend Engineer", "Career Fair 2026", "Tamheer Program"];
    expect(ruled.map((t) => gate(t).why.code)).toEqual(["stage", "left_out", "not_a_job", "tamheer_off"]);
    expect(asked).toEqual([]);
    expect(titleGate({ ...prefs, roles: [] }, verdictOf)("Accountant").why.code).toBe("no_roles");
    expect(asked).toEqual([]);
  });

  test("a verdict can set aside a title that holds one of the roles", () => {
    expect(titleGate(prefs, () => "drop")("Cloud Engineer")).toEqual({ tier: "off_target", why: { code: "judged_drop", term: null } });
    expect(titleGate(prefs, () => "keep")("Cloud Engineer").why).toEqual({ code: "role", term: "Cloud Engineer" });
  });
});

describe("reading the AI's answer", () => {
  test("each number in order with its letter: unsure is kept, a number left out is no verdict", () => {
    expect(readVerdicts({ verdicts: "1k 3D 4u" }, 4)).toEqual(["keep", null, "drop", "keep"]);
    expect(readVerdicts(JSON.stringify({ verdicts: "1d, 2d" }), 2)).toEqual(["drop", "drop"]);
  });

  test("a misnumbered or malformed answer is no verdict at all", () => {
    for (const verdicts of ["1k 5d", "1k 1d", "2k 1d", "0k", "1x", "1 k", "1keep"]) {
      expect(() => readVerdicts({ verdicts }, 3)).toThrow(Stop);
    }
    for (const bad of [{ verdicts: ["1k"] }, { keep: [1] }, "not json"]) expect(() => readVerdicts(bad, 3)).toThrow(Stop);
  });

  test("one tool-free call with the settings and the numbered titles, nothing else", async () => {
    const sent: BatchCall[] = [];
    const judge = liveTitleJudge(() => async (call) => (sent.push(call), { answer: { verdicts: "1d 2k" }, usage: USAGE }), () => true);
    const settings = { roles: ["Cloud Engineer"], levels: ["entry"], student: false, graduate_programmes: true, tamheer: null };
    const out = await judge({ settings, titles: ["Accountant", "Cloud  Support\nTrainee"] }, CHOICE);
    expect(out.verdicts).toEqual(["drop", "keep"]);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.schema).toBe(TITLES_SCHEMA);
    expect(sent[0]!.input).toBe(`${JSON.stringify(settings)}\n\n1. Accountant\n2. Cloud Support Trainee`);
    // Sorting titles runs at low effort whatever scoring uses, except where effort names are the model's own.
    expect(sent[0]!.effort).toBe("low");
    await judge({ settings, titles: ["Accountant", "Cloud Support Trainee"] }, { runtime: "opencode", model: "m", effort: "high" });
    expect(sent[1]!.effort).toBe("high");
  });

  test("an answer that cannot be read is no verdict, and its cost is still recorded", async () => {
    const { store, prefsNow, why } = setup();
    const judge = liveTitleJudge(() => async () => ({ answer: { verdicts: "1k 1k" }, usage: USAGE }), () => true);
    expect(await judgeTitles(store, prefsNow(), judge)).toMatchObject({ kept: 0, dropped: 0, costUsd: 0.001, problem: "parse" });
    expect(why("Emerging Talent Trainee 2026")!.why.code).toBe("no_match");
    expect(scoreRuns(store).map((r) => [r.outcome, "costUsd" in r ? r.costUsd : null])).toEqual([["error", 0.001]]);
  });
});

describe("after a look", () => {
  test("every title no rule decided is sent, once each, and its verdict applies", async () => {
    const { store, prefsNow, why } = setup();
    expect(why("Emerging Talent Trainee 2026")!.tier).toBe("off_target");
    expect(why("Business Developer")!.tier).toBe("maybe");
    const judge = fakeJudge();
    const report = await judgeTitles(store, prefsNow(), judge);
    expect(judge.sent.flat().sort()).toEqual(["Accountant", "Business Developer", "Cloud Engineer", "Emerging Talent Trainee 2026"]);
    expect(report).toMatchObject({ titles: 4, kept: 1, dropped: 3, calls: 1, problem: null });
    expect(why("Emerging Talent Trainee 2026")).toEqual({ tier: "maybe", why: { code: "judged_keep", term: null } });
    expect(why("Business Developer")).toEqual({ tier: "off_target", why: { code: "judged_drop", term: null } });
    expect(why("Senior Cloud Engineer")!.why.code).toBe("stage");
    // A kept job is listed, so the text step reads it.
    expect(inboxGroups(store).unscored.map((j) => j.title)).toContain("Emerging Talent Trainee 2026");
    // Each call is a run with its purpose, tokens and cost.
    expect(scoreRuns(store).map((r) => ({ purpose: r.purpose, jobs: r.jobs, outcome: r.outcome, costUsd: "costUsd" in r ? r.costUsd : null }))).toEqual([
      { purpose: "titles", jobs: 4, outcome: "ok", costUsd: 0.001 },
    ]);
  });

  test("a judged title is not sent again", async () => {
    const { store, prefsNow } = setup();
    await judgeTitles(store, prefsNow(), fakeJudge());
    const again = fakeJudge();
    expect(await judgeTitles(store, prefsNow(), again)).toMatchObject({ titles: 0, calls: 0 });
    expect(again.sent).toEqual([]);
  });

  test("titles go in batches of the size asked", async () => {
    const { store, prefsNow } = setup(PREFS, Array.from({ length: 7 }, (_, i) => job(`Platform Trainee ${String.fromCharCode(65 + i)}`)));
    const judge = fakeJudge();
    await judgeTitles(store, prefsNow(), judge, { batch: 3, concurrency: 2 });
    expect(judge.sent.map((b) => b.length).sort()).toEqual([1, 3, 3]);
  });

  test("the batches do not follow the order the jobs were found in", async () => {
    const titles = Array.from({ length: 9 }, (_, i) => `Platform Trainee ${String.fromCharCode(65 + i)}`);
    const sent = async (order: string[]) => {
      const { store, prefsNow } = setup(PREFS, order.map((t, i) => job(t, { foundDaysAgo: i })));
      const judge = fakeJudge();
      await judgeTitles(store, prefsNow(), judge, { batch: 3, concurrency: 1 });
      return judge.sent;
    };
    const found = await sent(titles);
    expect(await sent([...titles].reverse())).toEqual(found);
    expect(found.flat()).not.toEqual(titles);
    expect(found.flat()).not.toEqual([...titles].reverse());
  });

  test("a roles change falls back to the lists, and the next look judges again", async () => {
    const { store, prefsNow, why } = setup();
    await judgeTitles(store, prefsNow(), fakeJudge());
    const changed: Preferences = { ...prefsNow(), roles: ["Cloud Engineer", "DevOps Engineer"] };
    expect(settingsHash(changed)).not.toBe(settingsHash(prefsNow()));
    const { evaluateJobs } = await import("../server/db/index.ts");
    evaluateJobs(store, changed);
    expect(why("Emerging Talent Trainee 2026")!.why.code).toBe("no_match");
    expect(why("Business Developer")!.why.code).toBe("kind_only");
    const judge = fakeJudge();
    await judgeTitles(store, changed, judge);
    expect(judge.sent.flat()).toContain("Emerging Talent Trainee 2026");
    expect(why("Emerging Talent Trainee 2026")!.why.code).toBe("judged_keep");
  });

  test("the student and programme settings are part of the key", () => {
    const { prefsNow } = setup();
    const p = prefsNow();
    for (const changed of [{ ...p, student: true }, { ...p, graduatePrograms: false }, { ...p, tamheer: true }, { ...p, experience: ["entry" as const] }]) {
      expect(settingsHash(changed)).not.toBe(settingsHash(p));
    }
    // Left-out words decide by rule, before any verdict is read, so they are not part of it.
    const withWord: Preferences = { ...p, excludeTitleTerms: ["sales"] };
    expect(settingsHash(withWord)).toBe(settingsHash(p));
  });

  test("a failed call changes nothing and is recorded", async () => {
    const { store, prefsNow, why } = setup();
    const before = ["Emerging Talent Trainee 2026", "Business Developer", "Accountant"].map(why);
    const failing: TitleJudge = async () => {
      throw new Stop("limit", "usage limit reached");
    };
    expect(await judgeTitles(store, prefsNow(), failing)).toMatchObject({ kept: 0, dropped: 0, problem: "limit" });
    expect(["Emerging Talent Trainee 2026", "Business Developer", "Accountant"].map(why)).toEqual(before);
    expect(titlesToJudge(store, prefsNow())).toHaveLength(4);
    expect(scoreRuns(store).map((r) => [r.purpose, r.outcome])).toEqual([["titles", "error"]]);
  });

  test("with no AI chosen nothing is asked", async () => {
    const { store, prefsNow } = setup();
    const judge = fakeJudge();
    expect(await judgeTitles(store, { ...prefsNow(), scoring: null }, judge)).toBeNull();
    expect(judge.sent).toEqual([]);
  });
});

describe("the owner's word", () => {
  test("Bring back on an AI drop keeps the title for good, under any settings", async () => {
    const { ws, store, prefsNow, idOf, why } = setup();
    await judgeTitles(store, prefsNow(), fakeJudge());
    expect(why("Business Developer")!.why.code).toBe("judged_drop");
    const api = createApi(ws, fakeDeps());
    cleanups.push(() => api.close());
    const app = createApp({ api: api.routes });
    const call = async <T>(path: string, method = "GET", body?: unknown) => {
      const res = await app.request(`/api${path}`, { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
      return { status: res.status, body: (res.status === 204 ? null : await res.json()) as T };
    };
    const offered = (await call<JobOptions>(`/preferences/job/${encodeURIComponent(idOf("Business Developer"))}`)).body;
    expect(offered.offer).toBe("back");
    expect(offered.options.map((o) => o.what)).toEqual([{ kind: "keepTitle", title: "Business Developer" }]);
    expect(offered.options[0]!.effect.back).toBe(1);
    expect((await call("/titles/keep", "POST", { title: "Business Developer", keep: true })).status).toBe(204);
    expect(why("Business Developer")!.tier).toBe("maybe");
    // The AI is not asked again, and does not overwrite the owner under these settings or others.
    expect(titlesToJudge(store, prefsNow()).map((t) => t.title)).not.toContain("Business Developer");
    const changed = { ...prefsNow(), roles: ["Cloud Engineer", "DevOps Engineer"] };
    const judge = fakeJudge();
    await judgeTitles(store, changed, judge);
    expect(judge.sent.flat()).not.toContain("Business Developer");
    expect(why("Business Developer")!.tier).toBe("maybe");
    // Undo takes the owner's word back, and the AI's counts again.
    expect((await call("/titles/keep", "POST", { title: "Business Developer", keep: false })).status).toBe(204);
    expect(why("Business Developer")!.why.code).toBe("judged_drop");
  });

  test("an owner's verdict is never replaced by the AI's", () => {
    const { store, prefsNow } = setup();
    ownTitle(store, "Accountant", true);
    expect(titlesToJudge(store, prefsNow()).map((t) => t.title)).not.toContain("Accountant");
  });
});

describe("Settings", () => {
  test("a save makes no AI call, and its preview counts with the word lists", async () => {
    const { ws, store, prefsNow } = setup();
    await judgeTitles(store, prefsNow(), fakeJudge());
    const judge = fakeJudge();
    const api = createApi(ws, { ...fakeDeps(), judgeTitles: judge });
    cleanups.push(() => api.close());
    const app = createApp({ api: api.routes });
    const res = await app.request("/api/settings", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ filters: { roles: ["Cloud Engineer", "DevOps Engineer"] } }) });
    expect(res.status).toBe(200);
    expect(judge.sent).toEqual([]);
    const reopened = open(ws.db, ws.repo);
    cleanups.push(() => reopened.db.close());
    const code = (s: Store, t: string) => getRelevance(s, s.db.query<{ id: string }, [string]>("SELECT id FROM jobs WHERE title = ?").get(t)!.id)!.why.code;
    expect(code(reopened, "Emerging Talent Trainee 2026")).toBe("no_match");
  });
});

// A table an earlier copy renamed into place is stored as CREATE TABLE "score_runs" (the owner's own file is one).
test.each([["as made", "score_runs"], ["renamed into place", "score_runs_old"]])("a file from before the title judge takes its runs (%s)", (_, made) => {
  const dir = mkdtempSync(join(tmpdir(), "ksa-titles-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "jobs.db");
  const old = new Database(path, { create: true });
  old.exec(`CREATE TABLE ${made} (
    id INTEGER PRIMARY KEY, runtime TEXT NOT NULL CHECK (runtime IN ('claude', 'opencode')), model TEXT NOT NULL, effort TEXT,
    lang TEXT NOT NULL CHECK (lang IN ('en', 'ar')), jobs INTEGER NOT NULL, started_at TEXT NOT NULL, finished_at TEXT,
    outcome TEXT CHECK (outcome IN ('ok', 'error')), error TEXT, scored INTEGER, duration_ms INTEGER, cost_usd REAL, tokens_in INTEGER,
    tokens_out INTEGER, CHECK ((outcome IS NULL) = (finished_at IS NULL)), CHECK ((outcome IS 'error') = (error IS NOT NULL)))`);
  if (made !== "score_runs") old.exec(`ALTER TABLE ${made} RENAME TO score_runs`);
  old.exec("ALTER TABLE score_runs ADD COLUMN purpose TEXT NOT NULL DEFAULT 'score' CHECK (purpose IN ('score', 'translate', 'propose'))");
  old.exec("INSERT INTO score_runs (runtime, model, lang, jobs, started_at) VALUES ('claude', 'sonnet', 'en', 3, '2026-12-01T00:00:00Z')");
  old.close();
  const store = open(path);
  cleanups.push(() => store.db.close());
  startScoreRun(store, { purpose: "titles", runtime: "claude", model: "sonnet", effort: null, lang: "en", jobs: 2 });
  expect(scoreRuns(store).map((r) => r.purpose)).toEqual(["score", "titles"]);
});
