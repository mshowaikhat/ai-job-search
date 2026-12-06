// How one "Find new jobs" press spends its time: each step says when it started and ended, the followed companies are
// read a few at a time with LinkedIn beside them, and a company that takes too long ends as such without holding up the
// rest. Every source here is a fake: nothing reaches a site or an AI.
import { afterEach, expect, spyOn, test } from "bun:test";
import { createApi, type Status } from "../server/api.ts";
import { loadCompanies } from "../server/companies.ts";
import { open, setCompanySource } from "../server/db/index.ts";
import { guard } from "../server/enrich.ts";
import { loadPreferences } from "../server/prefs.ts";
import { refreshSources } from "../server/run.ts";
import { fakeWeb, html, SHELL } from "./fake_web.ts";
import type { Source } from "../server/refresh.ts";
import { tallyOf } from "../server/scoring/score.ts";
import { fakeDeps, fixtureJob, fixtureWorkspace } from "../scripts/fixture_workspace.ts";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const c of cleanups.splice(0)) c();
});

const TEXT = "A data analyst role building SQL models and dashboards for the retail team. ".repeat(8);
const posting = (source: string, n: number) => ({ ...fixtureJob(n), source, url: `https://jobs.example.com/${encodeURIComponent(source)}/${n}`, description: TEXT });

type Deps = Partial<Parameters<typeof createApi>[1]>;

// Presses "Find new jobs" and waits for the whole progression to end, with the server's log lines it wrote.
async function press(sources: Source[], deps: Deps = {}, fixture: Parameters<typeof fixtureWorkspace>[0] = {}) {
  const { ws, cleanup } = fixtureWorkspace({ followed: [], ...fixture });
  const api = createApi(ws, { ...fakeDeps(() => sources), ...deps });
  cleanups.push(() => (api.close(), cleanup()));
  const lines: string[] = [];
  const log = spyOn(console, "log").mockImplementation((line: unknown) => void lines.push(String(line)));
  try {
    await api.routes.request("/refresh", { method: "POST" });
    for (let i = 0; i < 2000; i++) {
      await Bun.sleep(5);
      const status = (await (await api.routes.request("/status")).json()) as Status;
      if (status.activity.phase === "done") return { status, lines, api, ws };
    }
    throw new Error("the check did not end");
  } finally {
    log.mockRestore();
  }
}

const ISO = String.raw`\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z`;
const started = (lines: string[], name: string) => lines.some((l) => new RegExp(`^${ISO} ${name}: started$`).test(l));
const ended = (lines: string[], name: string) => lines.some((l) => new RegExp(`^${ISO} ${name}: ended after \\d+\\.\\ds`).test(l));

test("every step of a check writes when it started and when it ended: the check, each source, the posting texts, seen_jobs.json and scoring", async () => {
  const a: Source = { name: "company:Example Co", run: async () => ({ kind: "ok", postings: [posting("company:Example Co", 1)] }) };
  const b: Source = { name: "linkedin-search", run: async () => ({ kind: "error", message: "blocked" }) };
  const { lines } = await press([a, b], {
    score: async () => ({ runtime: "claude", report: { outcome: "done", ...tallyOf({ scored: 1, batches: 1 }) } }),
  }, { scoring: { runtime: "claude", model: "haiku", effort: null } });
  for (const name of ["check", "company:Example Co", "linkedin-search", "posting texts", "seen_jobs.json", "scoring"]) {
    expect(started(lines, name)).toBe(true);
    expect(ended(lines, name)).toBe(true);
  }
  expect(lines.find((l) => l.includes("linkedin-search: ended"))).toContain("error: blocked");
});

test("a search for companies to follow writes when it started and when it ended", async () => {
  const { api } = await press([]);
  const lines: string[] = [];
  const log = spyOn(console, "log").mockImplementation((line: unknown) => void lines.push(String(line)));
  try {
    await api.routes.request("/tasks", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ kind: "suggest" }) });
    for (let i = 0; i < 200 && !ended(lines, "suggestions"); i++) await Bun.sleep(5);
  } finally {
    log.mockRestore();
  }
  expect(started(lines, "suggestions")).toBe(true);
  expect(ended(lines, "suggestions")).toBe(true);
});

test("the integrity gate lets the rest of the server go on while it works, so companies read side by side are not held by each other's job pages", async () => {
  const other = Bun.sleep(1).then(() => "other work");
  const gate = Promise.resolve(guard(TEXT, "text")).then(() => "gate");
  expect(await Promise.race([other, gate])).toBe("other work");
  expect(await guard(TEXT, "text")).toContain("data analyst role");
});

test("two companies whose boards sit on one host each open their pages in a browser session of their own", async () => {
  const boards = { Acme: "https://jobs.example.com/acme", Beta: "https://jobs.example.com/beta" };
  const { ws, cleanup } = fixtureWorkspace({ followed: Object.entries(boards).map(([name, url]) => ({ name, careers_url: url })) });
  cleanups.push(cleanup);
  const listing = (slug: string) => html(`<a href="https://jobs.example.com/${slug}/job/1">Data Analyst</a><a href="https://jobs.example.com/${slug}/job/2">BI Developer</a>`);
  // Each list fills in with JavaScript, so each is read in the headless browser.
  const web = fakeWeb({ [boards.Acme]: { plain: SHELL, browser: listing("acme") }, [boards.Beta]: { plain: SHELL, browser: listing("beta") } });
  const store = open(ws.db, ws.repo);
  cleanups.push(() => store.db.close());
  for (const [name, url] of Object.entries(boards)) setCompanySource(store, name, { startUrl: url, method: { kind: "list", url, vendor: null }, trail: [] });
  const prefs = loadPreferences(ws.prefs);
  const followed = loadCompanies(ws.companies, "followed");
  if (!prefs.ok || !followed.ok) throw new Error("the fixture's files did not load");
  for (const source of refreshSources(ws, store, prefs.prefs, followed.companies, 5, web.runner)) {
    const result = await source.run({ days: 14 });
    expect(result.kind).toBe("ok");
  }
  const lists = [...web.sessions].filter((s) => s.endsWith("jobs-example-com"));
  expect(lists.length).toBe(2);
  expect(new Set(lists).size).toBe(2);
});
