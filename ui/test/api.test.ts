// The server API over a made-up user in a temp folder: what each route answers,
// what it writes, and what reaches an open page over the event stream.
import { afterEach, expect, spyOn, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fakeDeps, fakeDiscover, fixtureJob, fixtureWorkspace, FIXTURE_COMPANY } from "../scripts/fixture_workspace.ts";
import { writeDrafted } from "../scripts/tracker_write.ts";
import { createApi, type LiveEvent, type RefreshRun, type Status } from "../server/api.ts";
import { createApp } from "../server/app.ts";
import { getCompanySource, getJob, open, setFilterResult, unscoredJobs, upsertJob } from "../server/db/index.ts";
import type { Source } from "../server/refresh.ts";
import { score } from "../server/run.ts";
import type { Workspace } from "../server/workspace.ts";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const c of cleanups.splice(0).reverse()) c();
});

function setup(options: Parameters<typeof fixtureWorkspace>[0] = {}, sources?: (ws: Workspace) => Source[]) {
  const { ws, cleanup } = fixtureWorkspace(options);
  const api = createApi(ws, fakeDeps(sources));
  cleanups.push(cleanup, () => api.close());
  const app = createApp({ api: api.routes });
  const json = async <T>(path: string, init?: RequestInit) => {
    const res = await app.request(`/api${path}`, init);
    return { status: res.status, body: (await res.json()) as T };
  };
  const post = <T>(path: string, body?: unknown) =>
    json<T>(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { ws, app, json, post };
}

// Reads events from /api/events until `until` matches one, or the time runs out.
async function events(app: ReturnType<typeof createApp>, until: (e: LiveEvent, seen: LiveEvent[]) => boolean, act: () => unknown, ms = 3000): Promise<LiveEvent[]> {
  const controller = new AbortController();
  const res = await app.request("/api/events", { signal: controller.signal });
  const reader = res.body!.getReader();
  const seen: LiveEvent[] = [];
  const deadline = setTimeout(() => controller.abort(), ms);
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    // The stream is open once its headers are back, so `act` happens after subscribing.
    await act();
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const blocks = buffer.split("\n\n");
      buffer = blocks.pop()!;
      for (const block of blocks) {
        const data = block.split("\n").find((l) => l.startsWith("data: "));
        if (!data) continue;
        const event = JSON.parse(data.slice(6)) as LiveEvent;
        seen.push(event);
        if (until(event, seen)) return seen;
      }
    }
  } catch {
    // aborted at the deadline
  } finally {
    clearTimeout(deadline);
    controller.abort();
  }
  return seen;
}

test("status counts followed companies, new jobs that passed the filters, the last run and the next one", async () => {
  const { ws, json } = setup({ jobs: 3, ranHoursAgo: 2 });
  const store = open(ws.db, ws.repo);
  setFilterResult(store, getJob(store, upsertJob(store, fixtureJob(1)).id)!.id, { failed: ["location"], labels: [] });
  store.db.close();

  const { status, body } = await json<Status>("/status");
  expect(status).toBe(200);
  expect(body.followedCompanies).toBe(1);
  expect(body.linkedin).toBe(false);
  expect(body.newJobs).toBe(2);
  expect(body.lastRun?.ok).toBe(true);
  expect(Date.now() - Date.parse(body.lastRun!.at)).toBeGreaterThan(3_500_000);
  expect(Date.parse(body.nextRun!)).toBeGreaterThan(Date.now());
  expect(body.refresh).toBeNull();
});

test("the next run comes from the scheduled task, and is null when none is installed", async () => {
  const { ws, app } = setup();
  const api = createApi(ws, { ...fakeDeps(), nextRun: async () => null });
  cleanups.push(() => api.close());
  const res = await createApp({ api: api.routes }).request("/api/status");
  expect(((await res.json()) as Status).nextRun).toBeNull();
  expect(((await (await app.request("/api/status")).json()) as Status).nextRun).not.toBeNull();
});

test("a broken follow list is refused with a code the UI words, not a crash", async () => {
  const { ws, json, post } = setup();
  await Bun.write(ws.companies, "[{ not json");
  const { status, body } = await json<{ code: string; error: string }>("/status");
  expect(status).toBe(409);
  expect(body.code).toBe("bad_files");
  expect(body.error).toContain("not valid JSON");
  expect((await post<{ code: string }>("/companies", { query: "Sample Bank" })).body.code).toBe("bad_files");
});

test("adding a company by name follows the board discovery found, once", async () => {
  const { ws, post } = setup();
  const first = await post<{ name: string; careersUrl: string; added: boolean; found: string }>("/companies", { query: " Sample Bank " });
  expect(first.status).toBe(200);
  expect(first.body).toEqual({ name: "Sample Bank", careersUrl: "https://job-boards.greenhouse.io/sample-bank", added: true, found: "reader" });
  const file = JSON.parse(readFileSync(ws.companies, "utf8"));
  expect(file).toEqual([FIXTURE_COMPANY, { name: "Sample Bank", careers_url: "https://job-boards.greenhouse.io/sample-bank" }]);
  const store = open(ws.db, ws.repo);
  expect(getCompanySource(store, "Sample Bank")?.method.kind).toBe("reader");
  store.db.close();

  const again = await post<{ added: boolean }>("/companies", { query: "sample bank" });
  expect(again.body.added).toBe(false);
  expect(JSON.parse(readFileSync(ws.companies, "utf8"))).toHaveLength(2);
});

test("a careers link is followed as given, named after its host", async () => {
  const { ws, post } = setup({ followed: [] });
  const { body } = await post<{ name: string; added: boolean; found: string }>("/companies", { query: "https://careers.sample.sa/jobs" });
  expect(body).toMatchObject({ name: "careers.sample.sa", added: true, found: "list" });
  expect(JSON.parse(readFileSync(ws.companies, "utf8"))).toEqual([{ careers_url: "https://careers.sample.sa/jobs" }]);
});

test("adding a company discovers it with the browser the user allowed", async () => {
  const { ws } = setup({ followed: [] });
  writeFileSync(ws.prefs, JSON.stringify({ browser: { maxRung: "visible" } }));
  const seen: unknown[] = [];
  const api = createApi(ws, { ...fakeDeps(), discover: async (start, browser) => (seen.push(browser), fakeDiscover(start, browser)) });
  cleanups.push(() => api.close());
  await createApp({ api: api.routes }).request("/api/companies", { method: "POST", body: JSON.stringify({ query: "https://careers.sample.sa/jobs" }) });
  expect(seen).toEqual([{ maxRung: "visible", browseExtension: false }]);
});

test("a name discovery cannot place is refused with its next step, and nothing is written", async () => {
  const { ws, app } = setup();
  const api = createApi(ws, { ...fakeDeps(), discover: async () => ({ method: { kind: "none" }, trail: [] }) });
  cleanups.push(() => api.close());
  const res = await createApp({ api: api.routes }).request("/api/companies", { method: "POST", body: JSON.stringify({ query: "Nowhere Ltd" }) });
  expect(res.status).toBe(422);
  expect(((await res.json()) as { code: string }).code).toBe("not_found");
  expect(JSON.parse(readFileSync(ws.companies, "utf8"))).toEqual([FIXTURE_COMPANY]);
  expect((await app.request("/api/companies", { method: "POST", body: "{}" })).status).toBe(400);
});

test("suggestions come back without the English evidence line", async () => {
  const { json } = setup();
  const { body } = await json<Record<string, unknown>[]>("/suggestions");
  expect(body[0]).toMatchObject({ name: "Sample Bank", open: 4, matches: 2 });
  expect(body[0]).not.toHaveProperty("evidence");
});

test("a refresh streams each source's progress, then its end, and stores what it found", async () => {
  const slow: Source = { name: "company:Example Co", run: async () => ({ kind: "ok", postings: [fixtureJob(7), fixtureJob(8)] }) };
  const broken: Source = { name: "linkedin-search", run: async () => ({ kind: "error", message: "blocked" }) };
  const { app, json, post } = setup({}, () => [slow, broken]);

  let started: RefreshRun | undefined;
  const seen = await events(app, (e) => e.type === "refresh" && e.run.finished !== null, async () => {
    started = (await post<RefreshRun>("/refresh")).body;
  });
  const runs = seen.flatMap((e) => (e.type === "refresh" ? [e.run] : []));
  expect(started!.sources.map((s) => s.state)).toEqual(["waiting", "waiting"]);
  expect(runs.map((r) => r.sources.map((s) => s.state).join(","))).toContain("running,waiting");
  const last = runs.at(-1)!;
  expect(last.id).toBe(started!.id);
  expect(last.finished).toMatchObject({ ok: true, error: null });
  const [company, linkedin] = last.sources;
  expect(company).toMatchObject({ state: "done", report: { outcome: "ok", new: 2 } });
  expect(linkedin).toMatchObject({ state: "done", report: { outcome: "error", error: "blocked" } });

  const status = (await json<Status>("/status")).body;
  expect(status.newJobs).toBe(2);
  expect(status.refresh?.id).toBe(started!.id);
});

test("a refresh scores the new jobs after its sources, by the CLI's rule, and only through the injected scorer", async () => {
  const finds: Source = { name: "company:Example Co", run: async () => ({ kind: "ok", postings: [fixtureJob(7), fixtureJob(8)] }) };
  const { ws } = setup();
  const asked: { pending: number; lang: string }[] = [];
  const api = createApi(ws, {
    ...fakeDeps(() => [finds]),
    score: async (store, _pref, { lang }) => {
      asked.push({ pending: unscoredJobs(store).length, lang });
      return { runtime: "claude", report: { outcome: "nothing" } };
    },
  });
  cleanups.push(() => api.close());
  const scored = createApp({ api: api.routes });
  await events(scored, (e) => e.type === "refresh" && e.run.finished !== null, () => scored.request("/api/refresh", { method: "POST" }));
  expect(asked).toEqual([{ pending: 2, lang: "en" }]);
});

test("a refresh with no AI chosen for scoring runs none, says how to choose, and still ends ok", async () => {
  const finds: Source = { name: "company:Example Co", run: async () => ({ kind: "ok", postings: [fixtureJob(7)] }) };
  const { ws } = setup();
  const api = createApi(ws, {
    ...fakeDeps(() => [finds]),
    score: (store, choice, opts) => score(store, choice, { ...opts, installed: () => { throw new Error("a runtime was looked up"); } }),
  });
  cleanups.push(() => api.close());
  const app = createApp({ api: api.routes });
  const logged: string[] = [];
  const log = spyOn(console, "log").mockImplementation((line: string) => void logged.push(line));
  try {
    const seen = await events(app, (e) => e.type === "refresh" && e.run.finished !== null, () => app.request("/api/refresh", { method: "POST" }));
    const end = seen.findLast((e) => e.type === "refresh");
    expect(end?.type === "refresh" && end.run.finished).toMatchObject({ ok: true, error: null });
  } finally {
    log.mockRestore();
  }
  expect(logged).toEqual(["scoring: no AI is chosen for scoring yet. Choose one in Settings, or run /setup."]);
  const store = open(ws.db, ws.repo);
  expect(unscoredJobs(store)).toHaveLength(1);
  store.db.close();
});

test("a refresh asked for while one runs joins it, and one with every source failing ends not ok", async () => {
  let release = () => {};
  const gate = new Promise<void>((r) => (release = r));
  const waits: Source = { name: "ats-search", run: async () => (await gate, { kind: "error", message: "down" }) };
  const { app, post } = setup({}, () => [waits]);
  const a = (await post<RefreshRun>("/refresh")).body;
  const b = (await post<RefreshRun>("/refresh")).body;
  expect(b.id).toBe(a.id);
  const seen = await events(app, (e) => e.type === "refresh" && e.run.finished !== null, release);
  const end = seen.findLast((e) => e.type === "refresh");
  expect(end?.type === "refresh" && end.run.finished).toMatchObject({ ok: false, error: "every source failed" });
});

test("a tracker change written from outside reaches an open page as a change event", async () => {
  const { ws, app } = setup({ jobs: 1 });
  const store = open(ws.db, ws.repo);
  const job = getJob(store, upsertJob(store, fixtureJob(1)).id)!;
  store.db.close();
  const t0 = performance.now();
  const changed = (all: LiveEvent[]) => new Set(all.flatMap((e) => (e.type === "changed" ? e.what : [])));
  const seen = await events(app, (_e, all) => changed(all).has("tracker") && changed(all).has("seen"), () => writeDrafted({ repo: ws.repo, job }));
  expect([...changed(seen)]).toEqual(expect.arrayContaining(["tracker", "seen"]));
  expect(performance.now() - t0).toBeLessThan(1000);
  expect(readFileSync(join(ws.repo, "job_search_tracker.csv"), "utf8")).toContain("drafted");
});
