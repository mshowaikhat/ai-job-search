// How one "Find new jobs" press spends its time: each step says when it started and ended, the followed companies are
// read a few at a time with LinkedIn beside them, and a company that takes too long ends as such without holding up the
// rest. Every source here is a fake: nothing reaches a site or an AI.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, spyOn, test } from "bun:test";
import { createApi, type Status } from "../server/api.ts";
import { loadCompanies } from "../server/companies.ts";
import { open, setCompanySource } from "../server/db/index.ts";
import { failureWhat } from "../server/discover/failure.ts";
import { guard } from "../server/enrich.ts";
import { loadPreferences } from "../server/prefs.ts";
import { COMPANY_CAP_MS, findSuggestions, refreshSources } from "../server/run.ts";
import { fakeWeb, html, SHELL } from "./fake_web.ts";
import { refreshAll, type Lane, type Source } from "../server/refresh.ts";
import { tallyOf } from "../server/scoring/score.ts";
import { fakeDeps, fixtureJob, fixtureWorkspace } from "../scripts/fixture_workspace.ts";

const cleanups: (() => void)[] = [];
afterEach(() => {
  // Last pushed first: a store opened after its workspace closes before the workspace's folder is removed (Windows
  // refuses to remove a folder holding an open database).
  for (const c of cleanups.splice(0).reverse()) c();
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

type Seen = { now: number; most: number; ended: string[]; lanes?: Record<Lane["kind"], { now: number; most: number }>; hosts?: Map<string, { now: number; most: number }> };
const BROWSER: Lane = { kind: "browser", host: null };

// A company that takes `ms` and finds `jobs` postings in `lane`, noting how many companies are being read while it
// runs: in all, in each lane, and on each host.
function timedCompany(name: string, ms: number, jobs: number, seen: Seen, lane: Lane = BROWSER): Source {
  const source = `company:${name}`;
  const up = (c: { now: number; most: number }) => (c.most = Math.max(c.most, ++c.now));
  return {
    name: source,
    lane,
    async run() {
      up(seen);
      const inLane = seen.lanes?.[lane.kind];
      if (inLane) up(inLane);
      const onHost = lane.host === null || !seen.hosts ? undefined : seen.hosts.get(lane.host) ?? seen.hosts.set(lane.host, { now: 0, most: 0 }).get(lane.host)!;
      if (onHost) up(onHost);
      await Bun.sleep(ms);
      seen.now--;
      if (inLane) inLane.now--;
      if (onHost) onHost.now--;
      seen.ended.push(name);
      return { kind: "ok", postings: Array.from({ length: jobs }, (_, n) => posting(source, n + 1)) };
    },
  };
}

const counting = (): Seen => ({ now: 0, most: 0, ended: [], lanes: { light: { now: 0, most: 0 }, browser: { now: 0, most: 0 } }, hosts: new Map() });

function storeFor() {
  const { ws, cleanup } = fixtureWorkspace({ followed: [] });
  const store = open(ws.db, ws.repo);
  cleanups.push(() => (store.db.close(), cleanup()));
  const prefs = loadPreferences(ws.prefs);
  if (!prefs.ok) throw new Error("the fixture's preferences did not load");
  return { store, prefs: prefs.prefs };
}

const quiet = { log: () => {} };

test("a check reads browser companies three at a time and the rest six at a time, side by side, and stores every company's jobs", async () => {
  const { store, prefs } = storeFor();
  const seen = counting();
  const light = Array.from({ length: 10 }, (_, i) => timedCompany(`L${i}`, 20, 1, seen, { kind: "light", host: `l${i}.example` }));
  const browser = Array.from({ length: 5 }, (_, i) => timedCompany(`B${i}`, 30, 2, seen, { kind: "browser", host: `b${i}.example` }));
  const sources = [...browser, ...light];
  const reports = await refreshAll(store, sources, prefs, quiet);
  expect(seen.lanes!.light.most).toBe(6);
  expect(seen.lanes!.browser.most).toBe(3);
  expect(seen.most).toBe(9);
  expect(reports.map((r) => r.source)).toEqual(sources.map((s) => s.name));
  expect(reports.map((r) => (r.outcome === "ok" ? r.new : -1))).toEqual([2, 2, 2, 2, 2, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1]);
  const stored = store.db.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM jobs").get();
  expect(stored?.n).toBe(20);
});

test("a check never reads more than two companies at once from one host, and the ones behind them on other hosts go first", async () => {
  const { store, prefs } = storeFor();
  const seen = counting();
  const shared = Array.from({ length: 5 }, (_, i) => timedCompany(`G${i}`, 30, 1, seen, { kind: "light", host: "boards-api.greenhouse.io" }));
  const own = timedCompany("Own", 5, 1, seen, { kind: "light", host: "own.example" });
  await refreshAll(store, [...shared, own], prefs, quiet);
  expect(seen.hosts!.get("boards-api.greenhouse.io")!.most).toBe(2);
  expect(seen.ended[0]).toBe("Own");
  expect(seen.ended).toHaveLength(6);
});

test("one slow company does not hold up the ones after it", async () => {
  const { store, prefs } = storeFor();
  const seen: Seen = { now: 0, most: 0, ended: [] };
  await refreshAll(store, [timedCompany("Slow", 150, 1, seen), timedCompany("B", 10, 1, seen), timedCompany("C", 10, 1, seen), timedCompany("D", 10, 1, seen)], prefs, quiet);
  expect(seen.ended.at(-1)).toBe("Slow");
});

test("LinkedIn's sweep runs beside the companies from the start, not after the last of them", async () => {
  const { store, prefs } = storeFor();
  const seen: Seen = { now: 0, most: 0, ended: [] };
  const linkedin: Source = {
    name: "linkedin-search",
    async run() {
      await Bun.sleep(10);
      seen.ended.push("LinkedIn");
      return { kind: "ok", postings: [posting("linkedin-search", 1)] };
    },
  };
  const companies = ["A", "B", "C", "D"].map((n) => timedCompany(n, 40, 1, seen));
  const reports = await refreshAll(store, [...companies, linkedin], prefs, quiet);
  expect(seen.ended[0]).toBe("LinkedIn");
  expect(seen.ended).toHaveLength(5);
  expect(reports.at(-1)).toMatchObject({ source: "linkedin-search", outcome: "ok", new: 1 });
});

test("a company that takes longer than its time ends as too long, stores nothing it finds later, and the check goes on", async () => {
  const { store, prefs } = storeFor();
  const seen: Seen = { now: 0, most: 0, ended: [] };
  let rediscovered = false;
  const slow: Source = { ...timedCompany("Slow", 300, 4, seen), capMs: 60, rediscover: async () => (rediscovered = true) };
  const quick: Source = { ...timedCompany("Quick", 10, 2, seen), capMs: 60 };
  const started = performance.now();
  const reports = await refreshAll(store, [slow, quick], prefs, quiet);
  expect(performance.now() - started).toBeLessThan(250);
  const [late, onTime] = reports;
  expect(late).toMatchObject({ source: "company:Slow", outcome: "error", needsAttention: true, rediscovered: false });
  expect(late!.outcome === "error" && failureWhat(late!.error).kind).toBe("slow");
  expect(onTime).toMatchObject({ source: "company:Quick", outcome: "ok", new: 2 });
  // The slow read ends later and finds its jobs: none are stored under a run already recorded as too long.
  await Bun.sleep(300);
  expect(seen.ended).toContain("Slow");
  const stored = store.db.query<{ source: string; n: number }, []>("SELECT source, COUNT(*) AS n FROM jobs GROUP BY source").all();
  expect(stored).toEqual([{ source: "company:Quick", n: 2 }]);
  expect(rediscovered).toBe(false);
  const run = store.db.query<{ error: string }, []>("SELECT error FROM source_runs WHERE source = 'company:Slow'").get();
  expect(run?.error).toStartWith("took too long");
});

test("a company that ends within its time keeps everything it found", async () => {
  const { store, prefs } = storeFor();
  const seen: Seen = { now: 0, most: 0, ended: [] };
  const [report] = await refreshAll(store, [{ ...timedCompany("Steady", 30, 3, seen), capMs: 200 }], prefs, quiet);
  expect(report).toMatchObject({ outcome: "ok", new: 3 });
});

test("every followed company a check reads has a time limit", () => {
  const { ws, cleanup } = fixtureWorkspace({ followed: [{ name: "Acme", careers_url: "https://jobs.example.com/acme" }, { name: "Beta", careers_url: "https://careers.beta.sa/" }] });
  cleanups.push(cleanup);
  const store = open(ws.db, ws.repo);
  cleanups.push(() => store.db.close());
  const prefs = loadPreferences(ws.prefs);
  const followed = loadCompanies(ws.companies, "followed");
  if (!prefs.ok || !followed.ok) throw new Error("the fixture's files did not load");
  const sources = refreshSources(ws, store, prefs.prefs, followed.companies);
  expect(sources.filter((s) => s.name.startsWith("company:")).map((s) => s.capMs)).toEqual([COMPANY_CAP_MS, COMPANY_CAP_MS]);
});

// A portal CLI that answers after `ms` with `results`, as `search --format json` prints them.
function fakeCli(repo: string, skill: string, ms: number, results: unknown[]) {
  const dir = join(repo, ".agents", "skills", skill, "cli", "src");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "cli.ts"), `await Bun.sleep(${ms});\nconsole.log(${JSON.stringify(JSON.stringify({ meta: { companies: [] }, results }))});\n`);
}

test("a search for companies reads the seed boards and LinkedIn side by side, not one after the other", async () => {
  const { ws, cleanup } = fixtureWorkspace({ followed: [], linkedin: true });
  cleanups.push(cleanup);
  const seed = join(ws.repo, "profile", "seed.json");
  writeFileSync(seed, JSON.stringify([{ name: "Seed Co", careers_url: "https://job-boards.greenhouse.io/seedco" }]));
  fakeCli(ws.repo, "ats-search", 300, [{ title: "Data Analyst", url: "https://job-boards.greenhouse.io/seedco/jobs/1", location: "Riyadh" }]);
  fakeCli(ws.repo, "linkedin-search", 300, [{ title: "Data Analyst", url: "https://www.linkedin.com/jobs/view/1", company: "Card Co", location: "Riyadh" }]);
  const loaded = loadPreferences(ws.prefs);
  if (!loaded.ok) throw new Error("the fixture's preferences did not load");
  const prefs = { ...loaded.prefs, roles: ["Data Analyst"], linkedin: { ...loaded.prefs.linkedin, enabled: true, locations: ["Riyadh"] } };
  const lines: string[] = [];
  const log = spyOn(console, "log").mockImplementation((line: unknown) => void lines.push(String(line)));
  let run: Awaited<ReturnType<typeof findSuggestions>>;
  try {
    run = await findSuggestions({ ...ws, seed }, prefs, { roles: prefs.roles, excludeFollowed: true, timeoutS: 30 });
  } finally {
    log.mockRestore();
  }
  const at = (what: string) => lines.findIndex((l) => l.includes(what));
  expect(at("suggestions: LinkedIn: started")).toBeGreaterThanOrEqual(0);
  expect(at("suggestions: LinkedIn: started")).toBeLessThan(at("suggestions: seed boards: ended"));
  expect(at("suggestions: seed boards: started")).toBeLessThan(at("suggestions: LinkedIn: ended"));
  // Both were read: the seed company's board and LinkedIn's company are candidates.
  expect(run.candidates).toBe(2);
});
