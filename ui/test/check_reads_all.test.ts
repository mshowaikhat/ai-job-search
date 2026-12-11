// One press of "Find new jobs" reads every followed company, and none fails because it waited behind others: a company's
// time counts its own read and not its wait for a browser, a read stopped at its time gives its browser back and keeps
// the list it read, and a company that ran out of time beside others is read again alone at the end of the check. The
// web here is a fake whose pages take scripted times, scaled down: a 60 ms cap stands for the minute.
import { afterEach, expect, spyOn, test } from "bun:test";
import { createApi, type Status } from "../server/api.ts";
import { loadCompanies, type Company } from "../server/companies.ts";
import { finishRun, open, setCompanySource, sourceRuns, startRun, type Store } from "../server/db/index.ts";
import { failureWhat } from "../server/discover/failure.ts";
import { attempt, robotsOnce, type Proc, type Runner } from "../server/fetch/ladder.ts";
import { loadPreferences, type Preferences } from "../server/prefs.ts";
import { PYTHON } from "../server/python.ts";
import { refreshAll, refreshSource, type Lane, type Source } from "../server/refresh.ts";
import { planRefresh, refreshSources } from "../server/run.ts";
import { fakeDeps, fixtureJob, fixtureWorkspace } from "../scripts/fixture_workspace.ts";
import { html, SHELL } from "./fake_web.ts";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const c of cleanups.splice(0).reverse()) c();
});

const quiet = { log: () => {} };

// Waits `ms`, or rejects when `signal` aborts first, as a process the system's runner started is killed.
const wait = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => (clearTimeout(timer), reject(signal.reason)), { once: true });
  });

// An offline web whose pages take time: a plain request gets `plain` after `ms` (an app shell at once when left out),
// the browser gets `browser` after `ms`, and a stop ends either at once. robots.txt allows every page. `opened` notes when each
// page was opened in a browser and when its open ended.
type TimedPage = { ms: number; plain?: string; browser?: string };
function timedWeb(pages: Record<string, TimedPage>) {
  const opened = new Map<string, { at: number; ended?: number }>();
  const asked: string[] = [];
  const onSession = new Map<string, string>();
  const ok = (data: object): Proc => ({ code: 0, stdout: JSON.stringify({ success: true, data, error: null }), stderr: "" });
  const runner: Runner = {
    async exec(cmd, _timeoutMs, signal) {
      if (cmd[0] === PYTHON) return signal?.aborted ? { code: -1, stdout: "", stderr: "stopped" } : { code: 0, stdout: "ALLOWED", stderr: "" };
      const session = cmd[cmd.indexOf("--session") + 1]!;
      if (cmd.includes("open")) {
        const url = cmd.at(-1)!;
        onSession.set(session, url);
        const seen: { at: number; ended?: number } = { at: performance.now() };
        opened.set(url, seen);
        try {
          await wait(pages[url]?.ms ?? 0, signal);
        } catch {
          return { code: -1, stdout: "", stderr: "stopped" };
        } finally {
          seen.ended = performance.now();
        }
        return ok({ url });
      }
      if (cmd.includes("eval")) {
        const url = onSession.get(session)!;
        return ok({ result: JSON.stringify({ url, status: 200, html: pages[url]?.browser ?? "" }) });
      }
      return ok({});
    },
    async http(url, { signal }) {
      asked.push(url);
      const page = pages[url];
      if (page?.plain !== undefined) await wait(page.ms, signal);
      return page ? { status: 200, finalUrl: url, html: page.plain ?? SHELL } : { status: 404, finalUrl: url, html: "<html>Not found</html>" };
    },
    daemonPid: () => null,
  };
  return { runner, opened, asked };
}

// A workspace following `followed`, with its store and preferences, each company's list remembered at its careers link.
function following(followed: { name: string; careers_url: string }[]): { ws: ReturnType<typeof fixtureWorkspace>["ws"]; store: Store; prefs: Preferences; companies: Company[] } {
  const { ws, cleanup } = fixtureWorkspace({ followed });
  cleanups.push(cleanup);
  const store = open(ws.db, ws.repo);
  cleanups.push(() => store.db.close());
  for (const c of followed) setCompanySource(store, c.name, { startUrl: c.careers_url, method: { kind: "list", url: c.careers_url, vendor: null }, trail: [] });
  const prefs = loadPreferences(ws.prefs);
  const list = loadCompanies(ws.companies, "followed");
  if (!prefs.ok || !list.ok) throw new Error("the fixture's files did not load");
  return { ws, store, prefs: prefs.prefs, companies: list.companies };
}

// A company's sources as a check plans them, with `capMs` for its minute.
const sourcesOf = (w: ReturnType<typeof following>, runner: Runner, capMs: number): Source[] =>
  refreshSources(w.ws, w.store, w.prefs, w.companies, 5, runner).map((s) => (s.capMs ? { ...s, capMs } : s));

const listOf = (urls: readonly string[]) => html(urls.map((u, i) => `<a href="${u}">Data Analyst ${i + 1}</a>`).join(""));

test("a company whose list reads in time and whose job pages would not ends ok with its list stored, the rest left for the text step", async () => {
  // The list in 30 ms; each job page would take 100 ms, past the 60 ms cap.
  const board = "https://careers.acme.example/jobs";
  const jobs = [1, 2, 3, 4, 5, 6].map((n) => `https://careers.acme.example/job/${1000 + n}`);
  const web = timedWeb({ [board]: { ms: 30, plain: listOf(jobs) }, ...Object.fromEntries(jobs.map((u) => [u, { ms: 100, plain: html("<h1>Data Analyst</h1>") }])) });
  const w = following([{ name: "Acme", careers_url: board }]);
  const [source] = sourcesOf(w, web.runner, 60);
  const report = await refreshSource(w.store, source!, w.prefs);
  expect(report).toMatchObject({ source: "company:Acme", outcome: "ok", fetched: 6, new: 6 });
  // The job pages were begun, and the ones not read are stored as the list gave them.
  expect(web.asked).toContain(jobs[0]!);
  const stored = w.store.db.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM jobs WHERE source = 'company:Acme'").get();
  expect(stored?.n).toBe(6);
  const [run] = sourceRuns(w.store, "company:Acme");
  expect(run).toMatchObject({ outcome: "ok", fetched: 6 });
});

test("a company's time does not count its wait for one of the hidden browsers: it waits behind three other pages and still reads its list", async () => {
  const board = "https://careers.beta.example/jobs";
  const jobs = [1, 2, 3, 4, 5, 6].map((n) => `https://careers.beta.example/job/${1000 + n}`);
  // Three other pages hold the three browsers for 200 ms; the company's list needs a browser and reads in 20 ms.
  const others = [1, 2, 3].map((n) => `https://other${n}.example/jobs`);
  const web = timedWeb({
    [board]: { ms: 20, browser: listOf(jobs) },
    ...Object.fromEntries(others.map((u) => [u, { ms: 200, browser: html("<p>other</p>") }])),
  });
  const holding = others.map((u) => attempt("headless", u, { runner: web.runner, sessionPrefix: "other", robots: robotsOnce(u, web.runner) }));
  await Bun.sleep(5);
  const w = following([{ name: "Beta", careers_url: board }]);
  const [source] = sourcesOf(w, web.runner, 100);
  const report = await refreshSource(w.store, source!, w.prefs);
  await Promise.all(holding);
  expect(web.opened.get(board)!.at - web.opened.get(others[0]!)!.at).toBeGreaterThanOrEqual(190);
  expect(report).toMatchObject({ source: "company:Beta", outcome: "ok", fetched: 6 });
});

test("a company's read stopped at its time gives its browser back at once, so a page waiting for one opens then", async () => {
  const board = "https://careers.gamma.example/jobs";
  // The company's page would take a second to open; two other pages hold the other browsers for 400 ms.
  const others = [1, 2].map((n) => `https://hold${n}.example/jobs`);
  const next = "https://next.example/jobs";
  const web = timedWeb({
    [board]: { ms: 1000, browser: listOf(["https://careers.gamma.example/job/1001"]) },
    ...Object.fromEntries(others.map((u) => [u, { ms: 400, browser: html("<p>other</p>") }])),
    [next]: { ms: 10, browser: html("<p>next</p>") },
  });
  const holding = others.map((u) => attempt("headless", u, { runner: web.runner, sessionPrefix: "hold", robots: robotsOnce(u, web.runner) }));
  const w = following([{ name: "Gamma", careers_url: board }]);
  const [source] = sourcesOf(w, web.runner, 60);
  const reading = refreshSource(w.store, source!, w.prefs);
  await Bun.sleep(20);
  const waiting = attempt("headless", next, { runner: web.runner, sessionPrefix: "next", robots: robotsOnce(next, web.runner) });
  const report = await reading;
  await Promise.all([...holding, waiting]);
  expect(report).toMatchObject({ outcome: "error" });
  // Its page was closed at its time, and the waiting page opened then: not when the others let go at 400 ms.
  const page = web.opened.get(board)!;
  expect(page.ended! - page.at).toBeLessThan(150);
  expect(web.opened.get(next)!.at - page.at).toBeLessThan(150);
});

const BROWSER = (host: string): Lane => ({ kind: "browser", host });
const posting = (source: string, n: number) => ({ ...fixtureJob(n), source, url: `https://jobs.example.com/${encodeURIComponent(source)}/${n}` });

function storeFor() {
  const { ws, cleanup } = fixtureWorkspace({ followed: [] });
  const store = open(ws.db, ws.repo);
  cleanups.push(() => (store.db.close(), cleanup()));
  const prefs = loadPreferences(ws.prefs);
  if (!prefs.ok) throw new Error("the fixture's preferences did not load");
  return { store, prefs: prefs.prefs };
}

test("a company that ran out of its time while others were read is read once more, alone, after the rest, and keeps that read's jobs", async () => {
  const { store, prefs } = storeFor();
  let running = 0;
  const besideRetry: number[] = [];
  const other = (name: string): Source => ({
    name: `company:${name}`,
    lane: BROWSER(`${name}.example`),
    capMs: 500,
    async run() {
      running++;
      await Bun.sleep(40);
      running--;
      return { kind: "ok", postings: [posting(`company:${name}`, 1)] };
    },
  });
  let tries = 0;
  const slow: Source = {
    name: "company:Slow",
    lane: BROWSER("slow.example"),
    capMs: 60,
    async run(_window, _onSearch, time) {
      tries++;
      if (tries === 1) await wait(300, time?.signal);
      else besideRetry.push(running);
      return { kind: "ok", postings: [posting("company:Slow", 1), posting("company:Slow", 2)] };
    },
  };
  const reports = await refreshAll(store, [slow, ...["A", "B", "C", "D"].map(other)], prefs, quiet);
  expect(tries).toBe(2);
  expect(besideRetry).toEqual([0]);
  expect(reports[0]).toMatchObject({ source: "company:Slow", outcome: "ok", new: 2, retried: true });
  // One run for the company in this check, the second read's.
  expect(sourceRuns(store, "company:Slow").map((r) => r.outcome)).toEqual(["ok"]);
});

test("a company that runs out of time alone is not read again, and its error says it took too long, not that the app was busy", async () => {
  const { store, prefs } = storeFor();
  let tries = 0;
  const slow: Source = {
    name: "company:Slow",
    lane: BROWSER("slow.example"),
    capMs: 60,
    async run(_window, _onSearch, time) {
      tries++;
      await wait(300, time?.signal);
      return { kind: "ok", postings: [] };
    },
  };
  const [report] = await refreshAll(store, [slow], prefs, quiet);
  expect(tries).toBe(1);
  expect(report).toMatchObject({ outcome: "error" });
  expect(report!.outcome === "error" && failureWhat(report!.error)).toEqual({ kind: "slow", status: null });
  expect(report!.retried).toBeUndefined();
});

test("a press reads all twenty never-read browser companies, and the run names the one it held for failing twice", async () => {
  const followed = [
    { name: "Down", careers_url: "https://jobs.down.example/careers" },
    ...Array.from({ length: 20 }, (_, i) => ({ name: `Site ${i}`, careers_url: `https://careers.site${i}.example/jobs` })),
  ];
  const { ws, cleanup } = fixtureWorkspace({ followed });
  const failed = open(ws.db, ws.repo);
  for (const hoursAgo of [30, 6]) {
    const id = startRun(failed, "company:Down");
    finishRun(failed, id, { outcome: "error", error: "HTTP 503" });
    const at = new Date(Date.now() - hoursAgo * 3_600_000).toISOString();
    failed.db.query("UPDATE source_runs SET started_at = ?, finished_at = ? WHERE id = ?").run(at, at, id);
  }
  failed.db.close();
  // The plan is the app's own; each source it plans is read by a fake that finds one job.
  const fake = (name: string): Source => ({ name, run: async () => ({ kind: "ok", postings: [posting(name, 1)] }) });
  const api = createApi(ws, {
    ...fakeDeps(),
    plan: (w, only, since) => {
      const planned = planRefresh(w, { only, since });
      return { ...planned, sources: planned.sources.map((s) => fake(s.name)) };
    },
  });
  cleanups.push(() => (api.close(), cleanup()));
  const log = spyOn(console, "log").mockImplementation(() => {});
  let status: Status | undefined;
  try {
    await api.routes.request("/refresh", { method: "POST" });
    for (let i = 0; i < 2000 && status?.activity.phase !== "done"; i++) {
      await Bun.sleep(5);
      status = (await (await api.routes.request("/status")).json()) as Status;
    }
  } finally {
    log.mockRestore();
  }
  expect(status!.refresh!.held).toEqual([{ source: "company:Down", why: "failing" }]);
  const read = status!.refresh!.sources.filter((s) => s.source.startsWith("company:Site"));
  expect(read).toHaveLength(20);
  expect(read.every((s) => s.state === "done")).toBe(true);
});
