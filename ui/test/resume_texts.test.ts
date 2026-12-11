// One press of Find new jobs ends with every result ready, even when the app was stopped during the text step: at
// startup, posting texts still waiting are read and then scored, as the check would have done, without another press.
import { afterEach, expect, spyOn, test } from "bun:test";
import { mkdirSync, rmSync } from "node:fs";
import { createApi, type Status } from "../server/api.ts";
import { textQueue, open, scoringQueue } from "../server/db/index.ts";
import type { Source } from "../server/refresh.ts";
import { PER_CHECK, tallyOf } from "../server/scoring/score.ts";
import { fakeDeps, fixtureJob, fixtureWorkspace } from "../scripts/fixture_workspace.ts";

const CHOICE = { runtime: "claude", model: "haiku", effort: null } as const;
const TEXT = "A data analyst role building SQL models and dashboards for the retail team. ".repeat(8);

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const c of cleanups.splice(0).reverse()) c();
});

// A workspace whose Inbox holds `jobs` jobs with no posting text yet, as a check stopped during its text step leaves it,
// and a server on it whose text fetches and scoring runs are counted.
function stopped(options: Parameters<typeof fixtureWorkspace>[0], sources: Source[] = []) {
  const { ws, cleanup } = fixtureWorkspace({ jobs: 3, ...options });
  const fetched: string[] = [];
  const scored: { lang: string; limit?: number; queued: number }[] = [];
  const api = createApi(ws, {
    ...fakeDeps(() => sources),
    texts: () => async (job) => (fetched.push(job.id), { kind: "ok", text: TEXT, via: "page" }),
    score: async (store, _choice, { lang, limit }) => {
      scored.push({ lang, limit, queued: scoringQueue(store).length });
      return { runtime: "claude", report: { outcome: "done", ...tallyOf({ scored: 0 }) } };
    },
  });
  cleanups.push(cleanup, () => api.close());
  const status = async () => (await (await api.routes.request("/status")).json()) as Status;
  // Until the progression the resume began has ended.
  const settled = async () => {
    for (let i = 0; i < 200; i++) {
      const s = await status();
      if (s.activity.phase === "done" || s.activity.phase === "idle") return s;
      await new Promise((r) => setTimeout(r, 10));
    }
    throw new Error("the work never ended");
  };
  const queue = () => {
    const store = open(ws.db, ws.repo);
    try {
      return textQueue(store).length;
    } finally {
      store.db.close();
    }
  };
  return { ws, api, fetched, scored, status, settled, queue };
}

test("at startup the texts left waiting are read, then scored under the per-check limit, with no press", async () => {
  const s = stopped({ scoring: CHOICE });
  expect(s.queue()).toBe(3);
  await s.api.resume();
  const end = await s.settled();
  expect(s.fetched).toHaveLength(3);
  expect(s.queue()).toBe(0);
  expect(s.scored).toEqual([{ lang: "en", limit: PER_CHECK, queued: 3 }]);
  expect(end.activity).toMatchObject({ phase: "done", ok: true });
  expect(end.texts).toMatchObject({ jobs: 3, fetched: 3 });
});

test("the scoring after the resumed texts is in the app's language", async () => {
  const s = stopped({ scoring: { ...CHOICE, perCheck: 2 }, lang: "ar" });
  await s.api.resume();
  await s.settled();
  expect(s.scored).toEqual([{ lang: "ar", limit: 2, queued: 3 }]);
});

test("with scoring after checks off, or no AI chosen, startup reads the texts and scores nothing", async () => {
  for (const options of [{ scoring: { ...CHOICE, auto: false } }, {}]) {
    const s = stopped(options);
    await s.api.resume();
    expect(s.fetched.length).toBeGreaterThan(0);
    expect(s.scored).toEqual([]);
  }
});

test("startup does not resume beside a check that is running, and the check reads each text once and scores once", async () => {
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  const source: Source = { name: "company:Example Co", run: async () => (await held, { kind: "ok", postings: [fixtureJob(1)] }) };
  const s = stopped({ scoring: CHOICE }, [source]);
  await s.api.routes.request("/refresh", { method: "POST" });
  await s.api.resume();
  expect(s.fetched).toEqual([]);
  release();
  await s.settled();
  expect(s.fetched).toHaveLength(3);
  expect(s.scored).toHaveLength(1);
});

test("a check pressed during the resume that fails before its scoring step leaves the resumed texts to be scored", async () => {
  const { ws, cleanup } = fixtureWorkspace({ jobs: 3, scoring: CHOICE });
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  const scored: number[] = [];
  const api = createApi(ws, {
    ...fakeDeps(() => []),
    plan: () => {
      throw new Error("the followed companies file is broken");
    },
    texts: () => async () => (await held, { kind: "ok", text: TEXT, via: "page" }),
    score: async (store) => {
      scored.push(scoringQueue(store).length);
      return { runtime: "claude", report: { outcome: "done", ...tallyOf({ scored: 0 }) } };
    },
  });
  cleanups.push(cleanup, () => api.close());
  const resumed = api.resume();
  await api.routes.request("/refresh", { method: "POST" });
  release();
  await resumed;
  for (let i = 0; i < 200 && scored.length === 0; i++) await new Promise((r) => setTimeout(r, 10));
  expect(scored).toEqual([3]);
});

test("a resume that cannot open the jobs file says so and does not reject", async () => {
  const { ws, cleanup } = fixtureWorkspace({ jobs: 1, scoring: CHOICE });
  // A folder where the jobs file should be: opening it throws before the resume's own steps begin.
  rmSync(ws.db, { force: true });
  mkdirSync(ws.db);
  const api = createApi(ws, fakeDeps(() => []));
  cleanups.push(cleanup, () => api.close());
  const said = spyOn(console, "error").mockImplementation(() => {});
  try {
    await api.resume();
    expect(said.mock.calls.flat().join(" ")).toContain("posting texts left from before the app started");
  } finally {
    said.mockRestore();
  }
});

test("a resume never runs twice at once, and a check pressed during it reads only what is left", async () => {
  const s = stopped({ scoring: CHOICE });
  await Promise.all([s.api.resume(), s.api.resume()]);
  await s.settled();
  expect(new Set(s.fetched).size).toBe(3);
  expect(s.fetched).toHaveLength(3);
  expect(s.scored).toHaveLength(1);

  const t = stopped({ scoring: CHOICE });
  const resumed = t.api.resume();
  await t.api.routes.request("/refresh", { method: "POST" });
  await resumed;
  await t.settled();
  expect(t.fetched).toHaveLength(3);
  expect(new Set(t.fetched).size).toBe(3);
  expect(t.scored).toHaveLength(1);
});
