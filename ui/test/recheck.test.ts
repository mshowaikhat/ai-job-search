// "Check again": what an earlier version hid or lost, worked out from the person's own stored jobs and runs, offered
// once, and checked again through the app's own check and scoring. No network and no AI.
import { afterEach, describe, expect, test } from "bun:test";
import { createApi, type ApiDeps } from "../server/api.ts";
import type { Recheck, RecheckGroup } from "../server/recheck.ts";
import { recheckNotice, open, saveScores, startScoreRun, finishScoreRun, upsertJob, setStatus, skip } from "../server/db/index.ts";
import { tallyOf } from "../server/scoring/score.ts";
import type { Source } from "../server/refresh.ts";
import { fakeDeps, fixtureWorkspace, type FixtureJob, type FixtureOptions } from "../scripts/fixture_workspace.ts";

const TEXT = "Riyadh. You will build dashboards in SQL and Power BI for the finance team and write the monthly reports. ".repeat(6);
const said = (en: string) => ({ en, ar: `${en} (ar)` });
const score = (over: Partial<NonNullable<FixtureJob["score"]>> = {}) => ({ score: 80, reasons: [said("SQL")], gaps: [], summary: said("A data role."), ...over });
const job = (title: string, over: Partial<FixtureJob> = {}): FixtureJob => ({ title, company: "Example Co", location: "Riyadh, Saudi Arabia", postedDaysAgo: 3, foundDaysAgo: 3, description: TEXT, ...over });
const AI = { runtime: "claude", model: "sonnet", effort: null } as const;
const follow = (name: string) => ({ name, careers_url: `https://jobs.example.com/${encodeURIComponent(name)}` });

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const c of cleanups.splice(0).reverse()) c();
});

type Score = ApiDeps["score"];
// Scores the jobs asked for by id, as the app's scorer stores them, at most `most` of them.
const scorer = (asked: string[][], most = Infinity): Score => async (store, _choice, { ids = [], lang, onJob }) => {
  asked.push([...ids]);
  const run = startScoreRun(store, { runtime: "claude", model: "fake", effort: null, lang, jobs: ids.length });
  const done = ids.slice(0, most);
  saveScores(store, run, done.map((jobId) => ({ jobId, aiScore: 85, reasons: ["SQL"], gaps: [], summary: "Again.", lang, guard: "clean", years: 2 })));
  for (const id of done) onJob?.(id, "scored");
  finishScoreRun(store, run, { outcome: "ok", scored: done.length, durationMs: 20_000, usage: null });
  return done.length === ids.length
    ? { runtime: "claude", report: { outcome: "done", ...tallyOf({ scored: done.length }) } }
    : { runtime: "claude", report: { outcome: "stopped", problem: "limit", error: "the usage limit is reached", ...tallyOf({ scored: done.length }) } };
};
const source = (name: string, titles: string[], read: string[] = []): Source => ({
  name: `company:${name}`,
  run: async () => {
    read.push(name);
    return { kind: "ok" as const, postings: titles.map((title, i) => ({ source: `company:${name}`, url: `https://jobs.example.com/${name}/${title}-${i}`, title, company: name, location: "Riyadh, Saudi Arabia" })) };
  },
});

function app(options: FixtureOptions, { score, sources = () => [] }: { score?: Score; sources?: () => Source[] } = {}) {
  const f = fixtureWorkspace({ updated: true, prefs: { locations: { allowed: ["Riyadh"] } }, ...options });
  const deps = { ...fakeDeps(sources), ...(score && { score }) };
  const start = () => createApi(f.ws, deps);
  let api = start();
  cleanups.push(f.cleanup, () => api.close());
  const send = async (method: string, path: string, body?: unknown) => {
    const res = await api.routes.request(path, { method, headers: { "Content-Type": "application/json" }, ...(body !== undefined && { body: JSON.stringify(body) }) });
    return { status: res.status, body: (await res.json()) as any };
  };
  const read = async () => (await send("GET", "/recheck")).body as Recheck | null;
  const group = async <I extends RecheckGroup["id"]>(id: I) => (await read())?.groups.find((g): g is Extract<RecheckGroup, { id: I }> => g.id === id);
  const idle = async () => {
    for (let i = 0; i < 200; i++) {
      const { activity } = (await send("GET", "/status")).body;
      if (activity.phase === "done") return;
      await Bun.sleep(10);
    }
    throw new Error("the work never ended");
  };
  return { ws: f.ws, send, read, group, idle, restart: () => (api.close(), (api = start())) };
}

const MOVED = [job("Data Analyst", { score: score({ move: true, years: 2 }) }), job("BI Analyst", { score: score({ move: true, years: 2 }) })];
const LOST = { followed: [follow("Several Cities Co"), follow("One City Co")], history: { "Several Cities Co": [{ fetched: 9, removed: 2 }, { fetched: 9, removed: 2 }], "One City Co": [{ fetched: 9, removed: 2 }, 9] } };

describe("what is offered", () => {
  test("a new user is offered nothing, now or later, and nor is one with nothing wrong", async () => {
    expect(await app({ updated: false, inbox: MOVED, ...LOST, scoring: AI }).read()).toBeNull();
    expect(await app({ inbox: [job("Data Analyst", { score: score({ years: 2 }) })], scoring: AI }).read()).toBeNull();
  });

  test("the notice is made once, at the first start, and only what was there before it counts", async () => {
    const a = app({ inbox: MOVED, scoring: AI });
    expect((await a.group("moved"))!.count).toBe(2);
    const store = open(a.ws.db, a.ws.repo);
    const { since } = recheckNotice(store);
    // Scored by this version, and called a move by it: not an old mistake.
    const { id } = upsertJob(store, { source: "test", url: "https://jobs.example.com/later", title: "Later Analyst", company: "Example Co", location: "Riyadh, Saudi Arabia", description: TEXT });
    const run = startScoreRun(store, { runtime: "claude", model: "fake", effort: null, lang: "en", jobs: 1 });
    await Bun.sleep(5);
    saveScores(store, run, [{ jobId: id, aiScore: 80, reasons: [], gaps: [], summary: "x", lang: "en", guard: "clean", verdicts: { location: "FAIL", language: "PASS", languageNote: null, deadline: null } }]);
    store.db.close();
    expect((await a.group("moved"))!.count).toBe(2);
    const again = open(a.ws.db, a.ws.repo);
    expect(recheckNotice(again).since).toBe(since);
    again.db.close();
  });

  test("moved: the jobs the AI called a move in a chosen place, listed again; one truly elsewhere or one the person removed is not counted", async () => {
    const a = app({ inbox: [...MOVED, job("Far Analyst", { location: "London, United Kingdom", score: score({ move: true }) }), job("Removed Analyst", { score: score({ move: true }) }), job("Saved Analyst", { score: score({ move: true }) })], scoring: AI });
    const store = open(a.ws.db, a.ws.repo);
    const id = (title: string) => store.db.query<{ id: string }, [string]>("SELECT id FROM jobs WHERE title = ?").get(title)!.id;
    skip(store, id("Removed Analyst"), ["other"]);
    setStatus(store, id("Saved Analyst"), "saved");
    const expected = [id("Data Analyst"), id("BI Analyst")].sort();
    store.db.close();
    const moved = (await a.group("moved"))!;
    expect(moved).toMatchObject({ count: 2, left: 2, state: "open", chosen: true });
    expect([...moved.jobs].sort()).toEqual(expected);
  });

  test("moved is still news with no AI chosen, and cannot be run", async () => {
    const a = app({ inbox: MOVED });
    expect(await a.group("moved")).toMatchObject({ count: 2, chosen: false });
    expect((await a.send("POST", "/recheck/run", { groups: ["moved"] })).status).toBe(409);
    expect(await a.group("moved")).toMatchObject({ state: "open" });
  });

  test("cities: a company whose last two reads each saved jobs and removed some; one read that lost none is enough to leave it out", async () => {
    const a = app(LOST);
    expect(await a.group("cities")).toMatchObject({ companies: ["Several Cities Co"], count: 1, left: 1, state: "open", scores: false });
  });

  test("years: jobs scored before the years were read, only with a limit on years and an AI to ask, and never twice with moved", async () => {
    const inbox = [job("Old Analyst", { score: score() }), job("New Analyst", { score: score({ years: "not_stated" }) }), job("Moved Analyst", { score: score({ move: true }) })];
    const limit = { locations: { allowed: ["Riyadh"] }, maxYearsAsked: 3 };
    expect(await app({ inbox, scoring: AI, prefs: limit }).group("years")).toMatchObject({ count: 1, left: 1, state: "open" });
    expect(await app({ inbox, scoring: AI }).group("years")).toBeUndefined();
    expect(await app({ inbox, prefs: limit }).group("years")).toBeUndefined();
  });

  test("the time and the price come from past scoring runs, and are left out when nothing says", async () => {
    const a = app({ inbox: MOVED, scoring: AI, costUsd: 0.1 });
    const moved = (await a.group("moved"))!;
    expect(moved.minutes).toBe(1);
    expect(moved.usd).toBeCloseTo(0.1);
    const store = open(a.ws.db, a.ws.repo);
    store.db.exec("UPDATE score_runs SET duration_ms = 0, cost_usd = NULL");
    store.db.close();
    expect(await a.group("moved")).toMatchObject({ minutes: null, usd: null });
  });
});

describe("checking again", () => {
  test("only the groups asked for run, through the app's own check and scoring, and asking twice does no harm", async () => {
    const asked: string[][] = [];
    const read: string[] = [];
    const a = app({ ...LOST, inbox: MOVED, scoring: { ...AI, auto: false } as never }, { score: scorer(asked), sources: () => [source("Several Cities Co", ["Senior Data Analyst"], read), source("One City Co", [], read)] });
    expect((await a.send("POST", "/recheck/run", { groups: ["cities"], lang: "ar" })).status).toBe(202);
    await a.send("POST", "/recheck/run", { groups: ["cities"] });
    await a.idle();
    expect(read).toEqual(["Several Cities Co"]);
    expect(asked).toEqual([]);
    expect(await a.group("cities")).toMatchObject({ state: "done", count: 1, left: 0, found: 1 });
    expect(await a.group("moved")).toMatchObject({ state: "open", left: 2 });
    await a.send("POST", "/recheck/run", { groups: ["cities"] });
    await a.idle();
    expect(read).toHaveLength(1);
  });

  test("a scoring run that stops half way is stopped, goes on with what is left, and ends done", async () => {
    const asked: string[][] = [];
    let most = 1;
    const a = app({ inbox: MOVED, scoring: AI }, { score: (...args) => scorer(asked, most)(...args) });
    await a.send("POST", "/recheck/run", { groups: ["moved"] });
    await a.idle();
    expect(await a.group("moved")).toMatchObject({ state: "stopped", count: 2, left: 1 });
    a.restart();
    expect(await a.group("moved")).toMatchObject({ state: "stopped", count: 2, left: 1 });
    most = Infinity;
    await a.send("POST", "/recheck/run", { groups: ["moved"] });
    await a.idle();
    expect(asked.map((ids) => ids.length)).toEqual([2, 1]);
    expect(await a.group("moved")).toMatchObject({ state: "done", count: 2, left: 0 });
  });

  test("a group being checked says so, and pressing again while it runs sends no job twice", async () => {
    const asked: string[][] = [];
    let end = () => {};
    const wait = new Promise<void>((done) => (end = done));
    const a = app({ inbox: MOVED, scoring: AI }, { score: async (...args) => (await wait, scorer(asked)(...args)) });
    const first = await a.send("POST", "/recheck/run", { groups: ["moved"] });
    expect(first.body.groups[0].state).toBe("running");
    await a.send("POST", "/recheck/run", { groups: ["moved"] });
    expect((await a.send("GET", "/status")).body.scoring.run.jobs).toBe(2);
    end();
    await a.idle();
    expect(asked).toHaveLength(1);
  });

  test("another program scoring on the same file is not paid for twice", async () => {
    const asked: string[][] = [];
    const a = app({ inbox: MOVED, scoring: AI }, { score: scorer(asked) });
    const store = open(a.ws.db, a.ws.repo);
    startScoreRun(store, { runtime: "claude", model: "fake", effort: null, lang: "en", jobs: 2 });
    store.db.close();
    expect(await a.send("POST", "/recheck/run", { groups: ["moved"] })).toMatchObject({ status: 409, body: { code: "busy" } });
    expect(asked).toEqual([]);
  });

  test("a group it does not know, or none, is refused", async () => {
    const a = app({ inbox: MOVED, scoring: AI });
    expect((await a.send("POST", "/recheck/run", { groups: ["everything"] })).status).toBe(400);
    expect((await a.send("POST", "/recheck/run", { groups: [] })).status).toBe(400);
    expect((await a.send("POST", "/recheck/answer", { answer: "maybe" })).status).toBe(400);
  });
});

test("Not now keeps it, Don't show again ends it, and both outlive a restart", async () => {
  const a = app({ inbox: MOVED, scoring: AI });
  expect((await a.send("POST", "/recheck/answer", { answer: "later" })).body).toMatchObject({ answer: "later" });
  a.restart();
  expect((await a.read())!.answer).toBe("later");
  expect((await a.send("POST", "/recheck/answer", { answer: null })).body.answer).toBeNull();
  expect((await a.send("POST", "/recheck/answer", { answer: "never" })).body).toBeNull();
  a.restart();
  expect(await a.read()).toBeNull();
});
