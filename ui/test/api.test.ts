// The server API over a made-up user in a temp folder: what each route answers,
// what it writes, and what reaches an open page over the event stream.
import { afterEach, expect, spyOn, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fakeDeps, fakeDiscover, fixtureJob, fixtureWorkspace, FIXTURE_COMPANY, type FixtureJob } from "../scripts/fixture_workspace.ts";
import { writeDrafted } from "../scripts/tracker_write.ts";
import {
  createApi, type Followed, type InboxJob, type InboxView, type LiveEvent, type RefreshRun, type ScoringQueue, type ScoringRun, type Status, type SuggestionsView, type Task,
  type TaskStart, type Unfollowed,
} from "../server/api.ts";
import { createApp } from "../server/app.ts";
import { nameFromLink, type Method } from "../server/discover/ats.ts";
import type { Discovery } from "../server/discover/discover.ts";
import { followedSource, type CompanyDeps } from "../server/discover/company.ts";
import type { Outcome } from "../server/fetch/ladder.ts";
import type { Web } from "../server/discover/careers_check.ts";
import { digestHtml } from "../server/discover/careers_digest.ts";
import type { CareersDeps } from "../server/discover/careers_follow.ts";
import { finishScoreRun, getCareersPage, getCompanySource, getJob, open, saveScores, scoringQueue, setFilterResult, startScoreRun, unscoredJobs, upsertJob } from "../server/db/index.ts";
import { tallyOf } from "../server/scoring/score.ts";
import type { Source } from "../server/refresh.ts";
import type { SourceChoice } from "../server/source_choice.ts";
import { score } from "../server/run.ts";
import type { Workspace } from "../server/workspace.ts";
import { listRead } from "./fake_web.ts";
import { readGroups } from "./inbox_read.ts";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const c of cleanups.splice(0).reverse()) c();
});

// Adds preferences to the workspace's file. The server judges every stored job by the file, so a test hides a job
// the way a user does.
function addPrefs(ws: Workspace, more: Record<string, unknown>): void {
  writeFileSync(ws.prefs, JSON.stringify({ ...(JSON.parse(readFileSync(ws.prefs, "utf8")) as object), ...more }));
}

function setup(options: Parameters<typeof fixtureWorkspace>[0] = {}, sources?: (ws: Workspace) => Source[]) {
  const { ws, cleanup } = fixtureWorkspace(options);
  const api = createApi(ws, fakeDeps(sources));
  cleanups.push(cleanup, () => api.close());
  const app = createApp({ api: api.routes });
  const json = async <T>(path: string, init?: RequestInit) => {
    const res = await app.request(`/api${path}`, init);
    return { status: res.status, body: (res.status === 204 ? null : await res.json()) as T };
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

test("status counts the Inbox's New group apart from every new job, so the bar's count says the group", async () => {
  const job = (title: string, foundDaysAgo: number) => ({ title, company: "Example Co", postedDaysAgo: foundDaysAgo, foundDaysAgo });
  const { json } = setup({ ranHoursAgo: 2, inbox: [job("Found now", 0), job("Also now", 0), job("Found before", 3)] });
  const { body } = await json<Status>("/status");
  expect(body.newJobs).toBe(3);
  expect(body.freshJobs).toBe(2);
  expect((await json<{ fresh: boolean }[]>("/inbox")).body.filter((j) => j.fresh)).toHaveLength(body.freshJobs);
});

test("status counts followed companies, new jobs that passed the filters, the last run and the next one", async () => {
  const { ws, json } = setup({ jobs: 3, ranHoursAgo: 2 });
  addPrefs(ws, { excludeTitleTerms: ["Analyst 1"] });
  // The scheduled task is read in the background when the server starts, never on a request.
  await Bun.sleep(5);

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
  const api = createApi(ws, { ...fakeDeps(), taskState: async () => ({ installed: false, nextRun: null, otherCopies: ["C:\\Users\\a\\other-copy"] }) });
  cleanups.push(() => api.close());
  const read = async () => (await (await createApp({ api: api.routes }).request("/api/status")).json()) as Status;
  let status = await read();
  // Task Scheduler is read in the background; the first answer lands soon after start.
  for (let i = 0; i < 100 && !status.schedule.checkedAt; i++) status = (await Bun.sleep(5), await read());
  expect(status.nextRun).toBeNull();
  // Another copy's task is named, never counted as this copy's.
  expect(status.schedule).toMatchObject({ installed: false, otherCopies: ["C:\\Users\\a\\other-copy"] });
  expect(((await (await app.request("/api/status")).json()) as Status).nextRun).not.toBeNull();
});

// Starts a background task and waits for its end, as the page does through POST /api/tasks and the "task" events.
// A request the server refuses comes back with its status and body, and no task.
async function runTask(app: ReturnType<typeof createApp>, start: TaskStart | Record<string, unknown>): Promise<{ status: number; refused: { code: string } | null; task: Task | null }> {
  const res = await app.request("/api/tasks", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(start) });
  if (res.status !== 202) return { status: res.status, refused: (await res.json()) as { code: string }, task: null };
  let task = (await res.json()) as Task;
  for (let i = 0; i < 500 && !task.finished; i++) {
    await Bun.sleep(2);
    task = (await (await app.request(`/api/tasks/${task.id}`)).json()) as Task;
  }
  return { status: 202, refused: null, task };
}

// The result of a task that ended well; a failed or unfinished one fails the test with what it said.
function resultOf<K extends Task["kind"]>(task: Task | null, kind: K): Extract<Task, { kind: K }>["finished"] & { ok: true } {
  if (task?.kind !== kind || !task.finished?.ok) throw new Error(`expected a finished ${kind} task, got ${JSON.stringify(task)}`);
  return task.finished as never;
}

test("the follow list comes back as names and careers links, a nameless company under its careers host", async () => {
  const { json } = setup({ followed: [FIXTURE_COMPANY, { careers_url: "https://careers.sample.sa/jobs" }] });
  const { status, body } = await json<{ name: string; careersUrl: string }[]>("/companies");
  expect(status).toBe(200);
  expect(body.map(({ name, careersUrl }) => ({ name, careersUrl }))).toEqual([
    { name: FIXTURE_COMPANY.name, careersUrl: FIXTURE_COMPANY.careers_url },
    { name: "careers.sample.sa", careersUrl: "https://careers.sample.sa/jobs" },
  ]);
});

test("a broken follow list is refused with a code the UI words, not a crash", async () => {
  const { ws, app, json } = setup();
  await Bun.write(ws.companies, "[{ not json");
  const { status, body } = await json<{ code: string; error: string }>("/status");
  expect(status).toBe(409);
  expect(body.code).toBe("bad_files");
  expect(body.error).toContain("not valid JSON");
  expect((await runTask(app, { kind: "follow", query: "Sample Bank" })).refused?.code).toBe("bad_files");
});

test("adding a company by name follows the board discovery found, once", async () => {
  const { ws, app } = setup();
  const first = await runTask(app, { kind: "follow", query: " Sample Bank " });
  expect(first.task?.subject).toBe("Sample Bank");
  expect(resultOf(first.task, "follow").result).toEqual({ kind: "followed", name: "Sample Bank", careersUrl: "https://job-boards.greenhouse.io/sample-bank", added: true, found: "reader", page: null });
  const file = JSON.parse(readFileSync(ws.companies, "utf8"));
  expect(file).toEqual([FIXTURE_COMPANY, { name: "Sample Bank", careers_url: "https://job-boards.greenhouse.io/sample-bank" }]);
  const store = open(ws.db, ws.repo);
  expect(getCompanySource(store, "Sample Bank")?.method.kind).toBe("reader");
  store.db.close();

  const again = await runTask(app, { kind: "follow", query: "sample bank" });
  expect(resultOf(again.task, "follow").result).toMatchObject({ added: false });
  expect(JSON.parse(readFileSync(ws.companies, "utf8"))).toHaveLength(2);
});

test("a careers link is followed as given, under the company's name as the link has it", async () => {
  const { ws, app } = setup({ followed: [] });
  const { task } = await runTask(app, { kind: "follow", query: "https://careers.sample.sa/jobs" });
  expect(resultOf(task, "follow").result).toMatchObject({ name: "Sample", added: true, found: "list" });
  expect(JSON.parse(readFileSync(ws.companies, "utf8"))).toEqual([{ name: "Sample", careers_url: "https://careers.sample.sa/jobs" }]);
});

test("a link to a board on a shared jobs site is named after the company, never after the jobs site", () => {
  const reader = (board: string, url: string): Method => ({ kind: "reader", vendor: "any", board, url });
  const list = (url: string): Method => ({ kind: "list", url, vendor: null });
  const named = (url: string, method: Method = list(url)) => nameFromLink(url, method);
  expect(named("https://jobs.smartrecruiters.com/SampleFoods", reader("SampleFoods", "https://jobs.smartrecruiters.com/SampleFoods"))).toBe("Sample Foods");
  expect(named("https://apply.workable.com/sample-bank/", reader("sample-bank", "https://apply.workable.com/sample-bank/"))).toBe("Sample Bank");
  expect(named("https://samplepay.wd5.myworkdayjobs.com/en-US/Careers")).toBe("Samplepay");
  expect(named("https://jobs.lever.co/sample-health/")).toBe("Sample Health");
  expect(named("https://www.sample.com/careers")).toBe("Sample");
  // No part of the address reads as a name: the host, as before.
  expect(named("https://jobs.lever.co/")).toBe("jobs.lever.co");
  expect(named("https://careers.sample.sa/?company=S4", reader("S4", "https://careers.sample.sa/?company=S4"))).toBe("Sample");
  expect(named("https://10.0.0.7/jobs")).toBe("10.0.0.7");
});

test("adding a company discovers it with the browser the user allowed", async () => {
  const { ws } = setup({ followed: [] });
  writeFileSync(ws.prefs, JSON.stringify({ browser: { maxRung: "visible" } }));
  const seen: unknown[] = [];
  const api = createApi(ws, { ...fakeDeps(), discover: async (start, browser) => (seen.push(browser), fakeDiscover(start, browser)) });
  cleanups.push(() => api.close());
  await runTask(createApp({ api: api.routes }), { kind: "follow", query: "https://careers.sample.sa/jobs" });
  expect(seen).toEqual([{ maxRung: "visible", browseExtension: false, readDespiteRobots: false }]);
});

test("a careers link sent with a name is followed under that name", async () => {
  const { ws, app } = setup({ followed: [] });
  const { task } = await runTask(app, { kind: "follow", query: "https://careers.sample.sa/jobs", name: " Sample Bank " });
  expect(task?.subject).toBe("Sample Bank");
  expect(resultOf(task, "follow").result).toMatchObject({ name: "Sample Bank", added: true });
  expect(JSON.parse(readFileSync(ws.companies, "utf8"))).toEqual([{ name: "Sample Bank", careers_url: "https://careers.sample.sa/jobs" }]);
});

test("a site discovery doubted by its name, with no finder verdict, is marked unsure until the person keeps the link", async () => {
  const { ws } = setup({ followed: [] });
  const url = "https://www.acmesamples.com/jobs/";
  const api = createApi(ws, {
    ...fakeDeps(),
    discover: async (start) => "name" in start
      ? { method: { kind: "list", url, vendor: null }, trail: [{ url, depth: 0, result: "name_unsure", names: ["Open roles", "acmesamples.com"] }] }
      : { method: { kind: "list", url, vendor: null }, trail: [{ url, depth: 0, result: "ok" }] },
  });
  cleanups.push(() => api.close());
  const app = createApp({ api: api.routes });
  const { task } = await runTask(app, { kind: "follow", query: "Acme Sample" });
  expect(resultOf(task, "follow").result).toMatchObject({ name: "Acme Sample", added: true, page: null });
  const listed = async () => ((await (await app.request("/api/companies")).json()) as Followed[])[0]!.page;
  expect(await listed()).toEqual({ state: "unsure", host: "acmesamples.com", waiting: 0, doubt: null });
  // "It's the right page" reads the same link again as one the person gave.
  await runTask(app, { kind: "relink", name: "Acme Sample", careersUrl: url });
  expect(await listed()).toBeNull();
});

// The finder's web for the tests below: a search that finds nothing, and every page a plain one that names no company.
const quietWeb = (): Web => ({
  search: async () => ({ kind: "none" }),
  page: async (url) => ({ url, status: "200", rung: "plain", reader: null, ...digestHtml("<title>Open roles</title><p>Roles</p>", url) }),
  reader: async () => null,
  vendorTotal: async () => null,
  render: async (url) => ({ url, final: url, status: "200", links: [], buttons: [], network: [] }),
  json: async () => null,
});
const finder: CareersDeps = { web: quietWeb, runner: () => async () => { throw new Error("no model in tests"); }, installed: () => true };

test("a page nothing ties to the company is followed held, until the person uses it; their own link is never held", async () => {
  const { ws } = setup({ followed: [] });
  const url = "https://www.acmesamples.com/jobs/";
  const api = createApi(ws, { ...fakeDeps(), careers: finder, discover: async () => ({ method: { kind: "list", url, vendor: null }, trail: [{ url, depth: 0, result: "ok" }] }) });
  cleanups.push(() => api.close());
  const app = createApp({ api: api.routes });
  const { task } = await runTask(app, { kind: "follow", query: "Acme Sample" });
  expect(resultOf(task, "follow").result).toMatchObject({ added: true, careersUrl: url, page: { state: "held", host: "acmesamples.com" } });
  const listed = async (i = 0) => ((await (await app.request("/api/companies")).json()) as Followed[])[i]!.page;
  expect(await listed()).toEqual({ state: "held", host: "acmesamples.com", waiting: 0, doubt: { kind: "untied", site: null } });
  // "Use this page" sends the same link back: the page becomes the person's word, with nothing read again.
  await runTask(app, { kind: "relink", name: "Acme Sample", careersUrl: url });
  expect(await listed()).toBeNull();
  const link = await runTask(app, { kind: "follow", query: "https://careers.othersample.sa/jobs" });
  expect(resultOf(link.task, "follow").result).toMatchObject({ added: true, page: null });
  const store = open(ws.db, ws.repo);
  cleanups.push(() => store.db.close());
  expect(getCareersPage(store, "Acme Sample")).toMatchObject({ origin: "owner", state: "unsure" });
  expect(getCareersPage(store, (resultOf(link.task, "follow").result as { name: string }).name)).toMatchObject({ origin: "owner" });
});

test("a check judges a stored careers page with no verdict once; a doubt leaves it unsure, its jobs shown, and says what it doubts", async () => {
  const { ws, cleanup } = fixtureWorkspace({ followed: [FIXTURE_COMPANY], jobs: 2 });
  let next = 7;
  const reads: Source = { name: "company:Example Co", run: async () => ({ kind: "ok", postings: [fixtureJob(next++)] }) };
  const api = createApi(ws, { ...fakeDeps(() => [reads]), careers: finder });
  cleanups.push(cleanup, () => api.close());
  const app = createApp({ api: api.routes });
  const row = async () => ((await (await app.request("/api/companies")).json()) as Followed[])[0]!;
  const check = () => events(app, (e) => e.type === "activity" && e.activity.phase === "done", () => app.request("/api/refresh", { method: "POST" }));
  const before = await row();
  expect(before.page).toBeNull();
  expect(before.inbox).toBeGreaterThan(0);
  await check();
  const after = await row();
  // An update never holds back jobs it already showed: the jobs stay, the new one arrives, and the row says the doubt.
  expect(after.page).toEqual({ state: "unsure", host: "jobs.example.com", waiting: 0, doubt: { kind: "untied", site: null } });
  expect(after.inbox).toBe(before.inbox + 1);
  await check();
  expect((await row()).inbox).toBe(before.inbox + 2);
});

test("with LinkedIn on, a check stores the LinkedIn page a followed company's own careers page links, once", async () => {
  const { ws, cleanup } = fixtureWorkspace({ followed: [FIXTURE_COMPANY], linkedin: true });
  const page = "https://www.linkedin.com/company/example-co";
  const opened: string[] = [];
  const web = (): Web => ({
    ...quietWeb(),
    page: async (url) => (opened.push(url), { url, status: "200", rung: "plain", reader: null, ...digestHtml(`<title>Open roles</title><p>Roles</p><a href="${page}">LinkedIn</a>`, url) }),
  });
  const reads: Source = { name: "company:Example Co", run: async () => ({ kind: "ok", postings: [] }) };
  const api = createApi(ws, { ...fakeDeps(() => [reads]), careers: { ...finder, web } });
  cleanups.push(cleanup, () => api.close());
  const app = createApp({ api: api.routes });
  const row = async () => ((await (await app.request("/api/companies")).json()) as Followed[])[0]!;
  const check = () => events(app, (e) => e.type === "activity" && e.activity.phase === "done", () => app.request("/api/refresh", { method: "POST" }));
  expect((await row()).linkedinUrl).toBeNull();
  await check();
  // The company's own page is read once the check has said it is done.
  await api.settled();
  expect((await row()).linkedinUrl).toBe(page);
  const looks = opened.length;
  await check();
  await api.settled();
  expect(opened).toHaveLength(looks);
});

test("finding a careers page again keeps the link the company has unless the finder confirms another", async () => {
  const { ws } = setup({ followed: [] });
  const other = "https://jobs.elsewhere-sample.com/openings";
  const api = createApi(ws, { ...fakeDeps(), careers: finder, discover: async (start) => ({ method: { kind: "list", url: "url" in start ? start.url : other, vendor: null }, trail: [] }) });
  cleanups.push(() => api.close());
  const app = createApp({ api: api.routes });
  const link = "https://careers.acmesample.sa/jobs";
  await runTask(app, { kind: "follow", query: link, name: "Acme Sample" });
  const { task } = await runTask(app, { kind: "relink", name: "Acme Sample", careersUrl: link, find: true });
  expect(resultOf(task, "relink").result).toMatchObject({ careersUrl: link, page: null });
  const store = open(ws.db, ws.repo);
  cleanups.push(() => store.db.close());
  expect(getCareersPage(store, "Acme Sample")).toMatchObject({ url: link, origin: "owner" });
});

test("a web search turned away refuses the follow as that, not as nothing found", async () => {
  const { ws } = setup({ followed: [] });
  const api = createApi(ws, {
    ...fakeDeps(),
    careers: { ...finder, web: () => ({ ...quietWeb(), search: async () => ({ kind: "refused", why: "http 403" }) }) },
    discover: async () => ({ method: { kind: "none" }, trail: [] }),
  });
  cleanups.push(() => api.close());
  const { refused, task } = await runTask(createApp({ api: api.routes }), { kind: "follow", query: "Acme Sample" });
  expect(refused).toBeNull();
  expect(task?.finished).toMatchObject({ ok: false, code: "search_refused" });
});

test("a name discovery cannot place ends the task as not found, and nothing is written", async () => {
  const { ws, app } = setup();
  const api = createApi(ws, { ...fakeDeps(), discover: async () => ({ method: { kind: "none" }, trail: [] }) });
  cleanups.push(() => api.close());
  const { task } = await runTask(createApp({ api: api.routes }), { kind: "follow", query: "Nowhere Ltd" });
  expect(task).toMatchObject({ kind: "follow", subject: "Nowhere Ltd", finished: { ok: false, code: "not_found" } });
  expect(JSON.parse(readFileSync(ws.companies, "utf8"))).toEqual([FIXTURE_COMPANY]);
  expect((await runTask(app, { kind: "follow" })).status).toBe(400);
});

// An app over a workspace whose discovery finds `found` (nothing, by default) and never runs for a link.
function lostApp(ws: Workspace, found: Discovery = { method: { kind: "none" }, trail: [] }) {
  const api = createApi(ws, { ...fakeDeps(), discover: async () => found });
  cleanups.push(() => api.close());
  return createApp({ api: api.routes });
}

test("a name with no careers page is refused with the way to follow it on LinkedIn when LinkedIn is on, and plainly when it is not", async () => {
  const on = setup({ linkedin: true });
  const found = await runTask(lostApp(on.ws), { kind: "follow", query: "Barq" });
  expect(found.task?.finished).toMatchObject({ ok: false, code: "not_found_linkedin" });
  expect(JSON.parse(readFileSync(on.ws.companies, "utf8"))).toEqual([FIXTURE_COMPANY]);

  // A page that wants a person to pass a check exists: that is no case for LinkedIn.
  const captcha = await runTask(lostApp(on.ws, { method: { kind: "none" }, trail: [], captcha: "https://barq.example/careers" }), { kind: "follow", query: "Barq" });
  expect(captcha.task?.finished).toMatchObject({ ok: false, code: "not_found" });

  const off = setup();
  expect((await runTask(lostApp(off.ws), { kind: "follow", query: "Barq" })).task?.finished).toMatchObject({ ok: false, code: "not_found" });
  addPrefs(on.ws, { linkedin: { enabled: true, followedCompanies: false } });
  expect((await runTask(lostApp(on.ws), { kind: "follow", query: "Thmanyah" })).task?.finished).toMatchObject({ ok: false, code: "not_found" });
});

test("across the branches: a page that checks for a real browser is no case for LinkedIn alone, and a site with only a register-interest form is followed at its page, with its LinkedIn page kept", async () => {
  const { ws } = setup({ linkedin: true });
  const visible = await runTask(lostApp(ws, { method: { kind: "none" }, trail: [], needsVisible: "https://barq.example/careers" }), { kind: "follow", query: "Barq" });
  expect(visible.task?.finished).toMatchObject({ ok: false, code: "not_found" });
  expect(JSON.parse(readFileSync(ws.companies, "utf8"))).toEqual([FIXTURE_COMPANY]);

  const form = "https://nesr.example/careers";
  const page = "https://www.linkedin.com/company/nesr-sample";
  const door = { program: "jobs" as const, how: "form" as const, url: form, label: "Share your CV" };
  const app = lostApp(ws, { method: { kind: "none" }, trail: [{ url: form, depth: 0, result: "ok", jobLinks: 0 }], doors: [door], linkedin: page });
  const followed = await runTask(app, { kind: "follow", query: "NESR Sample" });
  expect(resultOf(followed.task, "follow").result).toMatchObject({ name: "NESR Sample", careersUrl: form, added: true });
  expect(JSON.parse(readFileSync(ws.companies, "utf8"))).toContainEqual({ name: "NESR Sample", careers_url: form, linkedin_url: page });
  const list = (await (await app.request("/api/companies")).json()) as Followed[];
  expect(list.find((c) => c.name === "NESR Sample")).toMatchObject({ health: { state: "interest" }, interest: [{ url: form, how: "form", state: "todo" }], linkedinUrl: page, source: { careers: true, linkedin: true } });
});

test("a name whose site only links to LinkedIn is refused as such, and following it on LinkedIn next keeps its LinkedIn page", async () => {
  const { ws } = setup({ linkedin: true });
  const page = "https://www.linkedin.com/company/sirarbystc";
  const app = lostApp(ws, { method: { kind: "none" }, trail: [], linkedin: page });
  const refused = await runTask(app, { kind: "follow", query: "Sirar by stc" });
  expect(refused.task?.finished).toMatchObject({ ok: false, code: "only_linkedin" });
  expect(JSON.parse(readFileSync(ws.companies, "utf8"))).toEqual([FIXTURE_COMPANY]);

  const followed = await runTask(app, { kind: "follow", query: "Sirar by stc", linkedinOnly: true });
  expect(resultOf(followed.task, "follow").result).toMatchObject({ name: "Sirar by stc", careersUrl: null, added: true });
  expect(JSON.parse(readFileSync(ws.companies, "utf8"))).toEqual([FIXTURE_COMPANY, { name: "Sirar by stc", linkedin_only: true, linkedin_url: page }]);
  const list = (await (await app.request("/api/companies")).json()) as Followed[];
  expect(list.find((c) => c.name === "Sirar by stc")).toMatchObject({ careersUrl: null, linkedinUrl: page, source: { careers: false, linkedin: true } });

  // With LinkedIn off there is nothing to offer: the refusal is the plain one.
  const off = setup();
  expect((await runTask(lostApp(off.ws, { method: { kind: "none" }, trail: [], linkedin: page }), { kind: "follow", query: "Sirar by stc" })).task?.finished).toMatchObject({ ok: false, code: "not_found" });
});

test("a name whose own site's Careers link goes to LinkedIn is offered on LinkedIn with that page, though the finder held a page elsewhere", async () => {
  const { ws } = setup({ linkedin: true });
  const home = "https://www.sirarsample.sa/";
  const elsewhere = "https://jobs.other-sirar.com/";
  const web: Web = {
    ...quietWeb(),
    search: async (q) => ({ kind: "results", urls: [{ url: q === "Sirar Sample" ? home : elsewhere, title: "Sirar Sample" }] }),
    page: async (url) => ({
      url, status: "200", rung: "plain", reader: null,
      ...digestHtml(url === home ? `<title>Sirar Sample</title><h1>Sirar Sample</h1><a href="https://www.linkedin.com/company/sirar-sample/jobs/">Careers</a>` : "<title>Open roles</title>", url),
    }),
  };
  const api = createApi(ws, { ...fakeDeps(), careers: { ...finder, web: () => web }, discover: async () => ({ method: { kind: "list", url: elsewhere, vendor: null }, trail: [] }) });
  cleanups.push(() => api.close());
  const app = createApp({ api: api.routes });
  expect((await runTask(app, { kind: "follow", query: "Sirar Sample" })).task?.finished).toMatchObject({ ok: false, code: "only_linkedin" });
  await runTask(app, { kind: "follow", query: "Sirar Sample", linkedinOnly: true });
  expect(JSON.parse(readFileSync(ws.companies, "utf8"))).toContainEqual({ name: "Sirar Sample", linkedin_only: true, linkedin_url: "https://www.linkedin.com/company/sirar-sample" });
});

test("a company is followed on LinkedIn alone by name, with no careers discovery, once LinkedIn is on", async () => {
  const { ws } = setup({ linkedin: true });
  const api = createApi(ws, { ...fakeDeps(), discover: async () => { throw new Error("discovery must not run for a company with no careers page"); } });
  cleanups.push(() => api.close());
  const app = createApp({ api: api.routes });

  const first = await runTask(app, { kind: "follow", query: " Barq ", linkedinOnly: true });
  expect(first.task?.subject).toBe("Barq");
  expect(resultOf(first.task, "follow").result).toEqual({ kind: "followed", name: "Barq", careersUrl: null, added: true, found: "none", page: null });
  expect(JSON.parse(readFileSync(ws.companies, "utf8"))).toEqual([FIXTURE_COMPANY, { name: "Barq", linkedin_only: true }]);

  const list = (await (await app.request("/api/companies")).json()) as Followed[];
  expect(list.find((c) => c.name === "Barq")).toMatchObject({ careersUrl: null, source: { why: "no_list", linkedin: true }, health: { state: "unchecked" } });

  const again = await runTask(app, { kind: "follow", query: "barq", linkedinOnly: true });
  expect(resultOf(again.task, "follow").result).toMatchObject({ added: false });
  expect(JSON.parse(readFileSync(ws.companies, "utf8"))).toHaveLength(2);
});

test("following on LinkedIn alone is refused while LinkedIn, or its search of followed companies, is off, and a link is never sent that way", async () => {
  const { ws, app } = setup();
  const off = await runTask(app, { kind: "follow", query: "Barq", linkedinOnly: true });
  expect([off.status, off.refused?.code]).toEqual([409, "bad_request"]);
  addPrefs(ws, { linkedin: { enabled: true, followedCompanies: false } });
  expect((await runTask(app, { kind: "follow", query: "Barq", linkedinOnly: true })).status).toBe(409);
  addPrefs(ws, { linkedin: { enabled: true } });
  expect((await runTask(app, { kind: "follow", query: "https://barq.example/jobs", linkedinOnly: true })).status).toBe(400);
  expect(JSON.parse(readFileSync(ws.companies, "utf8"))).toEqual([FIXTURE_COMPANY]);
});

test("a company with no careers page shows as not read while LinkedIn is off, has nothing to allow against robots.txt, and takes a careers link later", async () => {
  const { ws, app, json } = setup({ linkedin: true, followed: [FIXTURE_COMPANY, { name: "Barq", linkedin_only: true }] });
  const barq = async () => (await json<Followed[]>("/companies")).body.find((c) => c.name === "Barq")!;
  expect(await barq()).toMatchObject({ careersUrl: null, source: { why: "no_list", linkedin: true } });

  addPrefs(ws, { linkedin: { enabled: false } });
  expect(await barq()).toMatchObject({ careersUrl: null, health: { state: "needs_look", reason: "linkedin_off" }, source: { why: "no_list", linkedin: false } });
  const robots = await json<{ code: string }>("/companies/Barq/robots", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ allow: true }) });
  expect([robots.status, robots.body.code]).toEqual([400, "bad_request"]);

  // Adding the page makes it the first source again: the entry holds the link and no longer says LinkedIn alone.
  const { task } = await runTask(app, { kind: "relink", name: "Barq", careersUrl: "https://barq.example/jobs" });
  expect(resultOf(task, "relink").result).toMatchObject({ name: "Barq", careersUrl: "https://barq.example/jobs" });
  expect(JSON.parse(readFileSync(ws.companies, "utf8"))).toEqual([FIXTURE_COMPANY, { name: "Barq", careers_url: "https://barq.example/jobs" }]);
  expect(await barq()).toMatchObject({ careersUrl: "https://barq.example/jobs", health: expect.not.objectContaining({ reason: "linkedin_off" }) });
});

test("suggestions come back without the English evidence line", async () => {
  const { app } = setup();
  const found = resultOf((await runTask(app, { kind: "suggest" })).task, "suggest").result;
  expect(found.suggestions[0]).toMatchObject({ name: "Sample Bank", open: 4, matches: 2 });
  expect(found.suggestions[0]).not.toHaveProperty("evidence");
});

test("a company already followed is never suggested, matched by name or by careers link", async () => {
  // The fake finder suggests Sample Bank (careers.example.org), مثال القابضة, Example Logistics and Sample Pay, as a
  // finder that ignores the follow list would.
  const { app } = setup({
    followed: [{ name: "example logistics", careers_url: "https://jobs.example-logistics.com/careers" }, { name: "Bank Two", careers_url: "https://careers.example.org" }],
  });
  const found = resultOf((await runTask(app, { kind: "suggest" })).task, "suggest").result;
  expect(found.suggestions.map((s) => s.name)).toEqual(["مثال القابضة", "Sample Pay"]);
});

test("a search's suggestions are kept: a restarted app answers with them at once, less any company followed since", async () => {
  const { ws, app, json } = setup({ followed: [] });
  expect((await json<SuggestionsView | null>("/suggestions")).body).toBeNull();
  const before = Date.now();
  const found = resultOf((await runTask(app, { kind: "suggest" })).task, "suggest").result;
  expect(found.suggestions.map((s) => s.name)).toEqual(["Sample Bank", "مثال القابضة", "Example Logistics", "Sample Pay"]);
  expect(Date.parse(found.foundAt)).toBeGreaterThanOrEqual(before);

  // A second server over the same folder is the app after a restart; its finder would fail if it were asked again.
  const restarted = createApi(ws, { ...fakeDeps(), suggest: async () => Promise.reject(new Error("searched again")) });
  cleanups.push(() => restarted.close());
  const again = createApp({ api: restarted.routes });
  const read = async () => (await (await again.request("/api/suggestions")).json()) as SuggestionsView | null;
  expect(await read()).toEqual(found);

  await runTask(again, { kind: "follow", query: "https://careers.example.org", name: "Sample Bank" });
  expect((await read())?.suggestions.map((s) => s.name)).toEqual(["مثال القابضة", "Example Logistics", "Sample Pay"]);
  expect((await read())?.foundAt).toBe(found.foundAt);
});

test("a company the person unfollowed, or whose job they removed as not this company, is not suggested again", async () => {
  const { ws, app, json, post } = setup({ followed: [FIXTURE_COMPANY, { name: "Example Logistics", careers_url: "https://jobs.example-logistics.com/careers" }] });
  await runTask(app, { kind: "suggest" });
  const names = async () => (await json<SuggestionsView>("/suggestions")).body.suggestions.map((s) => s.name);
  expect(await names()).toEqual(["Sample Bank", "مثال القابضة", "Sample Pay"]);

  // Unfollowed: gone from the suggestions. The unfollow undone and done again: still gone.
  const gone = (await json<Unfollowed>("/companies/Example%20Logistics", { method: "DELETE" })).body;
  expect(await names()).not.toContain("Example Logistics");
  await post("/companies/restore", { entry: gone.entry, at: gone.at });
  await json("/companies/Example%20Logistics", { method: "DELETE" });
  expect(await names()).not.toContain("Example Logistics");

  // A follow taken back at once is not an unfollow: the company is suggested as before.
  await runTask(app, { kind: "follow", query: "https://careers.example.org", name: "Sample Bank" });
  await json("/companies/Sample%20Bank?undo=1", { method: "DELETE" });
  expect(await names()).toContain("Sample Bank");

  // A job of Sample Pay's removed as "not this company": Sample Pay leaves the suggestions; brought back, it returns.
  const store = open(ws.db, ws.repo);
  const job = upsertJob(store, { ...fixtureJob(7), source: "linkedin", url: "https://www.linkedin.com/jobs/view/7", company: "Sample Pay" });
  store.db.close();
  const path = `/jobs/${encodeURIComponent(job.id)}/status`;
  await post(path, { status: "skipped", reasons: ["company"] });
  expect(await names()).toEqual(["Sample Bank", "مثال القابضة"]);
  await post(path, { status: "new" });
  expect(await names()).toContain("Sample Pay");
});

test("a search that fails ends its task with the reason and keeps the suggestions found before", async () => {
  const { ws, app } = setup({ followed: [] });
  const found = resultOf((await runTask(app, { kind: "suggest" })).task, "suggest").result;
  const failing = createApi(ws, { ...fakeDeps(), suggest: async () => Promise.reject(new Error("the network is down")) });
  cleanups.push(() => failing.close());
  const again = createApp({ api: failing.routes });
  expect((await runTask(again, { kind: "suggest" })).task?.finished).toMatchObject({ ok: false, error: "the network is down", code: null });
  expect((await (await again.request("/api/suggestions")).json()) as SuggestionsView).toEqual(found);
});

test("a suggestions file that is not one reads as no search yet, not as an error", async () => {
  const { ws, json } = setup();
  for (const text of ["{ not json", "[]", JSON.stringify({ foundAt: "soon", suggestions: [] })]) {
    writeFileSync(ws.suggestions, text);
    expect((await json<SuggestionsView | null>("/suggestions")).body).toBeNull();
  }
  const kept = { name: "Sample Bank", careersUrl: null, open: 3, matches: 1, checkedAt: "2026-11-30T09:00:00.000Z" };
  writeFileSync(ws.suggestions, JSON.stringify({ foundAt: "2026-11-30T09:00:00.000Z", suggestions: [kept, { name: "", open: "many" }, "junk"] }));
  expect((await json<SuggestionsView | null>("/suggestions")).body?.suggestions).toEqual([kept]);
});

const careers = (name: string, host: string) => ({ name, careers_url: `https://${host}/careers` });
const FIVE = [careers("Works", "a.example"), careers("Went Quiet", "b.example"), careers("No Page", "c.example"), careers("Down", "d.example"), careers("New", "e.example")];

test("each followed company says how it is being read, from the reads and discovery already stored", async () => {
  const { json } = setup({
    ranHoursAgo: 3,
    followed: FIVE,
    history: { Works: [4, 6], "Went Quiet": [5, 0], "No Page": ["error"], Down: [7, "error", "error"] },
    found: {
      Works: { kind: "reader", vendor: "greenhouse", board: "works", url: "https://job-boards.greenhouse.io/works" },
      "No Page": { kind: "none" },
      Down: { kind: "list", url: "https://d.example/careers", vendor: null },
    },
  });
  const { status, body } = await json<Followed[]>("/companies");
  expect(status).toBe(200);
  const by = Object.fromEntries(body.map((c) => [c.name, c]));
  const hoursAgo = (iso: string | null) => (iso === null ? null : Math.round((Date.now() - Date.parse(iso)) / 3_600_000));

  // The board listed 6; none of them is a stored job the user would see.
  expect(by.Works!.health).toMatchObject({ state: "working", onBoard: 6, openJobs: 0 });
  expect(by.Works!.health.state === "working" && hoursAgo(by.Works!.health.checkedAt)).toBe(3);

  // Found jobs before and none now: the link likely needs a look, whatever the read says.
  expect(by["Went Quiet"]!.health).toMatchObject({ state: "needs_look", reason: "found_none" });
  expect(by["No Page"]!.health).toMatchObject({ state: "needs_look", reason: "no_jobs_page" });

  const down = by.Down!.health;
  expect(down.state).toBe("cant_reach");
  expect(down.state === "cant_reach" && [hoursAgo(down.checkedAt), hoursAgo(down.lastReachedAt)]).toEqual([3, 51]);

  expect(by.New!.health).toEqual({ state: "unchecked" });
});

test("a failing company never read before was never reached", async () => {
  const { json } = setup({ followed: [careers("Down", "d.example")], history: { Down: ["error", "error"] } });
  expect((await json<Followed[]>("/companies")).body[0]!.health).toMatchObject({ state: "cant_reach", lastReachedAt: null });
});

test("a careers page that turns the app away is blocked, with why, and a page that is only down is not", async () => {
  const followed = ["Robots", "Captcha", "Window", "Refused", "Down", "Hidden"].map((name) => careers(name, `${name.toLowerCase()}.example`));
  const page = (name: string) => ({ kind: "list" as const, url: `https://${name.toLowerCase()}.example/careers`, vendor: null });
  // How each company's careers page answers the app's reader. Hidden has no page on record: discovery ends on a page
  // whose robots.txt keeps the app out.
  const answers: Record<string, Outcome> = {
    "https://robots.example/careers": { kind: "robots_disallowed", url: "https://robots.example/careers", reason: "Disallow: /careers" },
    "https://captcha.example/careers": { kind: "captcha", rung: "headless", url: "https://captcha.example/careers" },
    "https://window.example/careers": { kind: "needs_visible", rung: "headless", url: "https://window.example/careers" },
    "https://refused.example/careers": { kind: "blocked", rung: "headless", reason: "status", status: 403 },
    "https://down.example/careers": { kind: "error", rung: "plain", message: "timed out after 30s" },
  };
  const deps: CompanyDeps = {
    discover: async (start) =>
      "url" in start && start.url.includes("hidden")
        ? { method: { kind: "none" }, trail: [{ url: start.url, depth: 0, result: "robots_disallowed" }] }
        : fakeDiscover(start, { maxRung: "headless", browseExtension: false, readDespiteRobots: false }),
    readReader: async () => ({ kind: "ok", postings: [] }),
    readList: async (url) => listRead(answers[url]!),
  };
  // The real reader of a followed company, as a check runs it.
  const { app, json } = setup(
    { followed, history: { Robots: [4] }, found: { Robots: page("Robots"), Captcha: page("Captcha"), Window: page("Window"), Refused: page("Refused"), Down: page("Down") } },
    (ws) => {
      const store = open(ws.db, ws.repo);
      cleanups.push(() => store.db.close());
      return followed.map((c) => followedSource(store, { name: c.name, careersUrl: c.careers_url, robotsOverride: null }, deps));
    },
  );
  await events(app, (e) => e.type === "refresh" && e.run.finished !== null, () => app.request("/api/refresh", { method: "POST" }));
  const by = Object.fromEntries((await json<Followed[]>("/companies")).body.map((c) => [c.name, c.health]));
  expect(by.Robots).toMatchObject({ state: "blocked", why: "robots" });
  expect(by.Robots!.state === "blocked" && by.Robots!.lastReachedAt).not.toBeNull();
  expect(by.Captcha).toMatchObject({ state: "blocked", why: "captcha", lastReachedAt: null });
  expect(by.Window).toMatchObject({ state: "blocked", why: "needs_visible", lastReachedAt: null, error: expect.stringContaining("Open one when needed") });
  expect(by.Refused).toMatchObject({ state: "blocked", why: "refused" });
  expect(by.Hidden).toMatchObject({ state: "blocked", why: "robots" });
  expect(by.Down).toMatchObject({ state: "cant_reach" });
});

test("each followed company counts its jobs in the Inbox, whichever source found them, and says which source is read and why", async () => {
  const job = (title: string, company: string, more: Partial<FixtureJob> = {}): FixtureJob => ({ title, company, postedDaysAgo: 1, foundDaysAgo: 0, ...more });
  const { ws, json } = setup({
    ranHoursAgo: 2,
    history: { Works: [3], Paged: [0], Quiet: ["error"] },
    followed: [{ ...careers("Works", "a.example"), aliases: ["Works Arabia"] }, careers("Paged", "b.example"), careers("Quiet", "c.example")],
    found: {
      Works: { kind: "reader", vendor: "greenhouse", board: "works", url: "https://job-boards.greenhouse.io/works" },
      Paged: { kind: "list", url: "https://b.example/careers", vendor: null },
    },
    // LinkedIn writes both names of a company with a bar between; a job of another company with a like name is not theirs.
    inbox: [job("Analyst", "Works"), job("Engineer", "Works Arabia | وركس"), job("Designer", "Works Elsewhere"), job("Planner", "Paged")],
  });
  const by = async () => Object.fromEntries((await json<Followed[]>("/companies")).body.map((c) => [c.name, c]));
  expect(Object.fromEntries(Object.values(await by()).map((c) => [c.name, c.inbox]))).toEqual({ Works: 2, Paged: 1, Quiet: 0 });
  // A job the user's filters set aside is not in the Inbox's list, so it is not counted.
  addPrefs(ws, { excludeTitleTerms: ["Planner"] });
  expect((await by()).Paged!.inbox).toBe(0);

  // The careers page is read for every company. LinkedIn is read beside it for every company, whatever its page did, and
  // only when the user lets it.
  const via = async () => Object.fromEntries(Object.values(await by()).map((c) => [c.name, c.source]));
  const off: Record<string, SourceChoice> = {
    Works: { why: "listed", careers: true, linkedin: false, optedOut: false },
    Paged: { why: "empty", careers: true, linkedin: false, optedOut: false },
    Quiet: { why: "failed", careers: true, linkedin: false, optedOut: false },
  };
  expect(await via()).toEqual(off);
  addPrefs(ws, { linkedin: { enabled: true } });
  const on = Object.fromEntries(Object.entries(off).map(([name, s]) => [name, { ...s, linkedin: true }]));
  expect(await via()).toEqual(on);
  addPrefs(ws, { linkedin: { enabled: true, followedCompanies: false } });
  expect(await via()).toEqual(off);
});

test("a company can be told not to be read on LinkedIn and told to be read there again, and the file keeps nothing else changed", async () => {
  const { ws, json, app } = setup({ followed: [{ ...careers("Works", "a.example"), aliases: ["Works Arabia"] }, careers("Paged", "b.example")] });
  addPrefs(ws, { linkedin: { enabled: true } });
  const post = (name: string, body: unknown) =>
    app.request(`/api/companies/${encodeURIComponent(name)}/linkedin`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const source = async () => Object.fromEntries((await json<Followed[]>("/companies")).body.map((c) => [c.name, c.source]));
  expect((await source()).Works).toMatchObject({ linkedin: true, optedOut: false });

  const off = await post("Works", { read: false });
  expect(off.status).toBe(200);
  expect(((await off.json()) as Followed).source).toMatchObject({ careers: true, linkedin: false, optedOut: true });
  expect(JSON.parse(readFileSync(ws.companies, "utf8"))[0]).toEqual({ ...careers("Works", "a.example"), aliases: ["Works Arabia"], linkedin: false });
  expect(await source()).toMatchObject({ Works: { linkedin: false, optedOut: true }, Paged: { linkedin: true, optedOut: false } });

  // Back on: the key goes, so the file reads as it did.
  expect(((await (await post("Works", { read: true })).json()) as Followed).source).toMatchObject({ linkedin: true, optedOut: false });
  expect(JSON.parse(readFileSync(ws.companies, "utf8"))[0]).toEqual({ ...careers("Works", "a.example"), aliases: ["Works Arabia"] });

  expect((await post("Works", { read: "no" })).status).toBe(400);
  expect((await post("Nobody", { read: false })).status).toBe(404);
});

test("a company can be read on LinkedIn only, which drops its careers link, and Undo puts it back as it was", async () => {
  const works = { ...careers("Works", "a.example"), aliases: ["Works Arabia"], linkedin: false, robots_override: { on_since: "2026-11-30T09:00:00Z" } };
  const list = [works, careers("Paged", "b.example")];
  const { ws, json, post } = setup({ followed: list });
  const only = (name: string) => post<{ company: Followed; before: Unfollowed }>(`/companies/${encodeURIComponent(name)}/linkedin-only`, {});
  // Without LinkedIn on for followed companies it is refused, as a follow on LinkedIn alone is, and nothing changes.
  expect((await only("Works")).status).toBe(409);
  addPrefs(ws, { linkedin: { enabled: true } });
  const before = (await json<Followed[]>("/companies")).body;

  const done = await only("Works");
  expect(done.status).toBe(200);
  expect(done.body.company).toMatchObject({ name: "Works", careersUrl: null, source: { careers: false, linkedin: true } });
  expect(done.body.before).toEqual({ name: "Works", entry: works, at: 0 });
  expect(JSON.parse(readFileSync(ws.companies, "utf8"))).toEqual([{ name: "Works", aliases: ["Works Arabia"], linkedin_only: true }, list[1]]);
  expect((await only("Works")).status).toBe(400);
  expect((await only("Nobody")).status).toBe(404);

  // Undo, as the page does it: the company comes off the list without being remembered as unfollowed, then back as it was.
  expect((await json<Unfollowed>("/companies/Works?undo=1", { method: "DELETE" })).status).toBe(200);
  expect((await post<Followed>("/companies/restore", done.body.before)).status).toBe(200);
  expect(JSON.parse(readFileSync(ws.companies, "utf8"))).toEqual(list);
  expect((await json<Followed[]>("/companies")).body).toEqual(before);
});

test("fixing a company's link keeps its name, reads it from the new link, and leaves every other entry as written", async () => {
  const other = { careers_url: "https://other.example/jobs", aliases: ["Other"] };
  const { ws, app } = setup({ followed: [other, careers("No Page", "c.example")], found: { "No Page": { kind: "none" } } });
  const { task } = await runTask(app, { kind: "relink", name: "No Page", careersUrl: " https://c.example/jobs " });
  const fixed = resultOf(task, "relink").result;
  expect(fixed).toMatchObject({ name: "No Page", careersUrl: "https://c.example/jobs" });
  expect(fixed.health).not.toMatchObject({ reason: "no_jobs_page" });
  expect(JSON.parse(readFileSync(ws.companies, "utf8"))).toEqual([other, { name: "No Page", careers_url: "https://c.example/jobs" }]);

  const bad = await runTask(app, { kind: "relink", name: "No Page", careersUrl: "c.example" });
  expect([bad.status, bad.refused?.code]).toEqual([400, "bad_request"]);
  const missing = await runTask(app, { kind: "relink", name: "Nobody", careersUrl: "https://n.example" });
  expect(missing.task?.finished).toMatchObject({ ok: false, code: "not_found" });
});

test("unfollowing removes only that company, and an unknown name is not found", async () => {
  const nameless = { careers_url: "https://careers.sample.sa/jobs" };
  const { ws, app } = setup({ followed: [FIXTURE_COMPANY, nameless] });
  expect((await app.request("/api/companies/careers.sample.sa", { method: "DELETE" })).status).toBe(200);
  expect(JSON.parse(readFileSync(ws.companies, "utf8"))).toEqual([FIXTURE_COMPANY]);
  expect((await app.request("/api/companies/careers.sample.sa", { method: "DELETE" })).status).toBe(404);
});

test("Undo of an unfollow puts the company back where it was, as it was written and as it was read", async () => {
  const first = { name: "First", careers_url: "https://first.example/jobs", aliases: ["First Co"], robots_override: { on_since: "2026-11-30T09:00:00Z" } };
  const list = [first, FIXTURE_COMPANY, careers("Last", "l.example")];
  const { ws, json, post } = setup({ ranHoursAgo: 2, followed: list, history: { First: [3, 5] }, found: { First: { kind: "list", url: "https://first.example/jobs", vendor: null } } });
  const before = (await json<Followed[]>("/companies")).body;
  const gone = await json<Unfollowed>("/companies/First", { method: "DELETE" });
  expect(gone.body).toEqual({ name: "First", entry: first, at: 0 });
  expect((await json<Followed[]>("/companies")).body.map((c) => c.name)).toEqual(["Example Co", "Last"]);

  const back = await post<Followed>("/companies/restore", gone.body);
  expect(back.status).toBe(200);
  expect(back.body).toEqual(before[0]!);
  expect(JSON.parse(readFileSync(ws.companies, "utf8"))).toEqual(list);
  expect((await json<Followed[]>("/companies")).body).toEqual(before);

  // Pressed twice, or after the company was followed again some other way, it changes nothing.
  expect((await post<Followed>("/companies/restore", gone.body)).status).toBe(200);
  expect(JSON.parse(readFileSync(ws.companies, "utf8"))).toEqual(list);
  expect((await post<{ code: string }>("/companies/restore", { entry: { name: "No Link" }, at: 0 })).body.code).toBe("bad_request");
  expect((await post<{ code: string }>("/companies/restore", { at: 0 })).status).toBe(400);
});

test("a renamed company keeps its place, its link, what was read from it and its jobs, and answers to its old name", async () => {
  const first = { name: "First", careers_url: "https://first.example/jobs", aliases: ["First Co"] };
  const list = [first, FIXTURE_COMPANY];
  const { ws, json } = setup({ ranHoursAgo: 2, jobs: 3, followed: list, history: { First: [3, 5] }, found: { First: { kind: "list", url: "https://first.example/jobs", vendor: null } } });
  const patch = <T>(name: string, to: unknown) =>
    json<T>(`/companies/${encodeURIComponent(name)}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: to }) });
  const before = (await json<Followed[]>("/companies")).body;
  const jobs = (await json<InboxView>("/inbox/groups")).body.main.length;
  expect(before[1]!.inbox).toBe(jobs);

  const renamed = await patch<Followed>("First", "  الأولى ");
  expect(renamed.status).toBe(200);
  expect(renamed.body).toEqual({ ...before[0]!, name: "الأولى" });
  expect(JSON.parse(readFileSync(ws.companies, "utf8"))).toEqual([{ name: "الأولى", careers_url: first.careers_url, aliases: ["First Co", "First"] }, FIXTURE_COMPANY]);

  // The company the jobs came from: they show its new name, and its row still counts them.
  const company = await patch<Followed>("Example Co", "Example Company");
  expect(company.body).toEqual({ ...before[1]!, name: "Example Company" });
  const inbox = (await json<InboxView>("/inbox/groups")).body.main;
  expect([inbox.length, [...new Set(inbox.map((j) => j.company))]]).toEqual([jobs, ["Example Company"]]);

  // Named back, it still answers to the name in between. A name in use, an empty one or an unknown company is refused.
  expect((await patch<Followed>("الأولى", "First")).body).toEqual(before[0]!);
  expect(JSON.parse(readFileSync(ws.companies, "utf8"))[0]).toEqual({ name: "First", careers_url: first.careers_url, aliases: ["First Co", "الأولى"] });
  expect((await patch<{ code: string }>("First", "example co")).body.code).toBe("taken");
  expect((await patch<{ code: string }>("First", " ")).status).toBe(400);
  expect((await patch<{ code: string }>("Nobody", "Somebody")).status).toBe(404);
});

test("a refresh for one company runs that company's source alone", async () => {
  const ran: string[] = [];
  const source = (name: string): Source => ({ name, run: async () => (ran.push(name), { kind: "ok", postings: [] }) });
  const { app, post } = setup({ followed: [FIXTURE_COMPANY, careers("Sample Health", "h.example")] }, () => [
    source("company:Example Co"),
    source("company:Sample Health"),
    source("ats-search"),
  ]);
  let started: RefreshRun | undefined;
  await events(app, (e) => e.type === "refresh" && e.run.finished !== null, async () => {
    started = (await post<RefreshRun>("/refresh", { company: "Sample Health" })).body;
  });
  expect(started!.sources.map((s) => s.source)).toEqual(["company:Sample Health"]);
  expect(ran).toEqual(["company:Sample Health"]);
  expect((await post<{ code: string }>("/refresh", { company: "Nobody" })).status).toBe(422);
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
  // LinkedIn is read beside the company, so both are running before either ends.
  expect(runs.map((r) => r.sources.map((s) => s.state).join(","))).toContain("running,running");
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

const CHOICE = { runtime: "claude", model: "haiku", effort: null } as const;
const TEXT = "A data analyst role building SQL models and dashboards for the retail team. ".repeat(8);
const withText = (n: number) => ({ ...fixtureJob(n), description: TEXT });

test("a check scores its new jobs after its sources, once, all of them with no limit set, only through the injected scorer", async () => {
  const finds: Source = { name: "company:Example Co", run: async () => ({ kind: "ok", postings: [withText(7), withText(8)] }) };
  const { ws } = setup({ scoring: CHOICE, prefs: { experience: ["mid"] } });
  const asked: { queued: number; lang: string; limit?: number; ids?: readonly string[]; yearsLimit?: number | null }[] = [];
  const api = createApi(ws, {
    ...fakeDeps(() => [finds]),
    score: async (store, _pref, { lang, limit, ids, yearsLimit }) => {
      asked.push({ queued: scoringQueue(store).length, lang, limit, ids, yearsLimit });
      return { runtime: "claude", report: { outcome: "nothing", ...tallyOf({ remaining: 2 }) } };
    },
  });
  cleanups.push(() => api.close());
  const scored = createApp({ api: api.routes });
  const seen = await events(
    scored,
    (e) => e.type === "scoring" && e.run.finished !== null,
    () => scored.request("/api/refresh", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ lang: "ar" }) }),
  );
  expect(asked).toEqual([{ queued: 2, lang: "ar", limit: undefined, ids: undefined, yearsLimit: 5 }]);
  // The check ends first; scoring is a run of its own after it.
  const order = seen.filter((e) => e.type === "refresh" || e.type === "scoring").map((e) => `${e.type}:${e.run.finished ? "end" : "on"}`);
  expect(order.indexOf("refresh:end")).toBeLessThan(order.indexOf("scoring:on"));
  expect(seen.findLast((e) => e.type === "scoring")).toMatchObject({ run: { jobs: 2, remaining: 2, finished: { outcome: "nothing" } } });
  const status = (await (await scored.request("/api/status")).json()) as Status;
  expect(status.activity).toMatchObject({ phase: "done", ok: true, scored: 0, remaining: 2, waitingText: 0, problem: null });
});

test("with scoring.auto off a check scores nothing, and Score scores the whole queue and says what remains", async () => {
  const many: Source = { name: "company:Example Co", run: async () => ({ kind: "ok", postings: Array.from({ length: 30 }, (_, i) => withText(i + 1)) }) };
  const { ws } = setup({ scoring: { ...CHOICE, auto: false } });
  const limits: (number | undefined)[] = [];
  const api = createApi(ws, {
    ...fakeDeps(() => [many]),
    score: async (_s, _c, { limit }) => (limits.push(limit), { runtime: "claude", report: { outcome: "done", ...tallyOf({ scored: 30, batches: 4 }) } }),
  });
  cleanups.push(() => api.close());
  const app = createApp({ api: api.routes });
  await events(app, (e) => e.type === "refresh" && e.run.finished !== null, () => app.request("/api/refresh", { method: "POST" }));
  const status = (await (await app.request("/api/status")).json()) as Status;
  expect(status.scoring).toMatchObject({ waiting: 30, waitingText: 0, failed: 0, run: null });
  expect(limits).toEqual([]);
  const seen = await events(app, (e) => e.type === "scoring" && e.run.finished !== null, () => app.request("/api/score", { method: "POST" }));
  expect(limits).toEqual([undefined]);
  expect(seen.findLast((e) => e.type === "scoring")).toMatchObject({ run: { jobs: 30, remaining: 0, finished: { outcome: "ok", scored: 30 } } });
});

test("Stop ends a scoring run after the batch in flight, says what it scored and what is left, and Score works again", async () => {
  const { ws } = setup({ scoring: { ...CHOICE, auto: false } });
  let release: () => void = () => {};
  // A scorer whose batch in flight is saved once the test lets it go: it stops then if it was asked to.
  const api = createApi(ws, {
    ...fakeDeps(),
    score: async (_s, _c, { stopped }) => {
      await new Promise<void>((resolve) => (release = resolve));
      return { runtime: "claude", report: { outcome: stopped?.() ? "cancelled" : "done", ...tallyOf({ scored: 8, batches: 1, remaining: 22 }) } };
    },
  });
  cleanups.push(() => api.close());
  const app = createApp({ api: api.routes });
  const call = async (path: string) => (await app.request(`/api${path}`, { method: "POST" })).json() as Promise<ScoringRun>;
  const log = spyOn(console, "log").mockImplementation(() => {});
  try {
    expect((await app.request("/api/score/stop", { method: "POST" })).status).toBe(409);
    await call("/score");
    expect(await call("/score/stop")).toMatchObject({ stopping: true, finished: null });
    expect((await (await app.request("/api/status")).json() as Status).activity).toMatchObject({ phase: "scoring", stopping: true });
    // "Score N more" while it stops keeps it going; Stop again stops it.
    expect(await call("/score")).toMatchObject({ stopping: false, finished: null });
    await call("/score/stop");
    const seen = await events(app, (e) => e.type === "scoring" && e.run.finished !== null, () => release());
    expect(seen.findLast((e) => e.type === "scoring")).toMatchObject({ run: { stopping: false, remaining: 22, finished: { outcome: "cancelled", scored: 8 } } });
    const status = (await (await app.request("/api/status")).json()) as Status;
    expect(status.activity).toMatchObject({ phase: "done", ok: true, stopped: true });
    expect(status.scoring.run?.finished).toMatchObject({ outcome: "cancelled" });
    // Nothing is going now: Score starts a new run at once.
    expect(await call("/score")).toMatchObject({ id: 2, stopping: false, finished: null });
    release();
  } finally {
    log.mockRestore();
  }
});

test("each job's state reaches the page, ids score one job, and a stop names its kind", async () => {
  const { ws } = setup({ jobs: 3, scoring: CHOICE });
  const store = open(ws.db, ws.repo);
  const [a, b] = store.db.query<{ id: string }, []>("SELECT id FROM jobs ORDER BY id").all().map((r) => r.id);
  store.db.query("UPDATE jobs SET description = ? WHERE id = ?").run(TEXT, a!);
  store.db.close();
  const asked: (readonly string[] | undefined)[] = [];
  const api = createApi(ws, {
    ...fakeDeps(),
    score: async (_store, _choice, { ids, onJob }) => {
      asked.push(ids);
      onJob?.(a!, "scoring");
      onJob?.(a!, "scored");
      return { runtime: "claude", report: { outcome: "stopped", problem: "limit", error: "claude: success: 429: usage limit reached", ...tallyOf({ scored: 1 }) } };
    },
  });
  cleanups.push(() => api.close());
  const scorer = createApp({ api: api.routes });
  const post = (body: unknown) => scorer.request("/api/score", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const log = spyOn(console, "log").mockImplementation(() => {});
  try {
    expect((await post({ ids: ["nope"] })).status).toBe(404);
    expect((await post({ ids: [] })).status).toBe(400);
    const seen = await events(scorer, (e) => e.type === "scoring" && e.run.finished !== null, () => post({ ids: [a] }));
    expect(asked).toEqual([[a!]]);
    const runs = seen.flatMap((e) => (e.type === "scoring" ? [e.run] : []));
    expect(runs.map((r) => r.states[a!])).toEqual(["queued", "scoring", "scored", "scored"]);
    expect(runs.at(-1)).toMatchObject({ jobs: 1, read: 1, scored: 1, finished: { outcome: "error", problem: "limit" } });
    const queue = (await (await scorer.request("/api/score")).json()) as ScoringQueue;
    expect(queue).toMatchObject({ queued: [a], auto: { on: true, perCheck: null }, failed: [] });
    expect(queue.waitingText).toContain(b!);
  } finally {
    log.mockRestore();
  }
});

test("the Inbox groups move when Settings change the roles, and a set-aside job says why", async () => {
  const { json } = setup({ jobs: 3, ranHoursAgo: 2 });
  const put = (filters: object) => json("/settings", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ filters }) });
  const groups = () => readGroups(async (path) => (await json(path)).body);
  expect((await groups()).main).toHaveLength(3);

  expect((await put({ roles: ["Cloud Engineer"] })).status).toBe(200);
  const after = await groups();
  expect(after.main).toHaveLength(0);
  expect(after.setAside.map((j) => j.setAside)).toEqual(Array(3).fill({ kind: "off_target", why: { code: "no_match", term: null } }));
  // The one-list Inbox follows: set-aside jobs leave it.
  expect((await json<InboxJob[]>("/inbox")).body).toHaveLength(0);

  await put({ roles: ["Data Analyst"] });
  expect((await groups()).main.map((j) => j.tier)).toEqual(["on_target", "on_target", "on_target"]);
});

test("the Inbox lists new jobs that passed the filters, the latest check's first, each with its score once scored", async () => {
  const { ws, json } = setup({ jobs: 3, ranHoursAgo: 2 });
  addPrefs(ws, { excludeTitleTerms: ["Analyst 3"], salaryMin: { amount: 10000, currency: "SAR", period: "month" } });
  const store = open(ws.db, ws.repo);
  const run = startScoreRun(store, { runtime: "claude", model: "m", effort: null, lang: "en", jobs: 1 });
  saveScores(store, run, [{ jobId: upsertJob(store, fixtureJob(1)).id, aiScore: 80, reasons: ["SQL"], gaps: [], summary: "Fits", lang: "en", guard: "clean" }]);
  store.db.close();

  const list = (await json<InboxJob[]>("/inbox")).body;
  expect(list.map((j) => j.title)).toEqual(["Data Analyst 1", "Data Analyst 2"]);
  expect(list[0]).toMatchObject({ fresh: true, seen: false, summary: "Fits", score: { score: 80, band: "strong", reasons: ["SQL"] } });
  expect(list[1]).toMatchObject({ score: null, labels: ["salary_not_stated"] });
  expect("description" in list[0]!).toBe(false);
  expect((await json(`/jobs/${encodeURIComponent(list[1]!.id)}`)).status).toBe(200);
  expect((await json("/jobs/nope")).status).toBe(404);
});

test("opening a job marks it seen, and Save, Skip with reasons and Undo move it in and out of the Inbox", async () => {
  const { json, post } = setup({ jobs: 2 });
  const [a, b] = (await json<InboxJob[]>("/inbox")).body;
  const path = (id: string) => `/jobs/${encodeURIComponent(id)}`;
  expect((await post(`${path(a!.id)}/seen`)).status).toBe(204);
  expect((await json<InboxJob[]>("/inbox")).body.find((j) => j.id === a!.id)?.seen).toBe(true);

  expect((await post(`${path(b!.id)}/status`, { status: "skipped", reasons: [] })).status).toBe(400);
  expect((await post(`${path(b!.id)}/status`, { status: "skipped", reasons: ["salary", "nope"] })).status).toBe(400);
  expect((await post(`${path(b!.id)}/status`, { status: "skipped", reasons: ["salary", "location"], note: " too far " })).status).toBe(204);
  expect((await post(`${path(a!.id)}/status`, { status: "saved" })).status).toBe(204);
  expect((await json<InboxJob[]>("/inbox")).body).toEqual([]);
  expect((await json<Status>("/status")).body.newJobs).toBe(0);

  expect((await post(`${path(b!.id)}/status`, { status: "new" })).status).toBe(204);
  expect((await json<InboxJob[]>("/inbox")).body.map((j) => j.id)).toEqual([b!.id]);
  expect((await post("/jobs/nope/status", { status: "saved" })).status).toBe(404);
});

test("Mark as unread takes a job's seen mark back, and the status counts the saved jobs", async () => {
  const { json, post } = setup({ jobs: 2 });
  const [a, b] = (await json<InboxJob[]>("/inbox")).body;
  const path = (id: string) => `/jobs/${encodeURIComponent(id)}`;
  await post(`${path(a!.id)}/seen`);
  expect((await json(`${path(a!.id)}/seen`, { method: "DELETE" })).status).toBe(204);
  expect((await json<InboxJob[]>("/inbox")).body.find((j) => j.id === a!.id)?.seen).toBe(false);
  expect((await json("/jobs/nope/seen", { method: "DELETE" })).status).toBe(404);

  expect((await json<Status>("/status")).body.savedJobs).toBe(0);
  await post(`${path(b!.id)}/status`, { status: "saved" });
  expect((await json<Status>("/status")).body.savedJobs).toBe(1);
  await post(`${path(b!.id)}/status`, { status: "new" });
  expect((await json<Status>("/status")).body.savedJobs).toBe(0);
});

test("a check with no AI chosen for scoring starts no scoring and still ends ok", async () => {
  const finds: Source = { name: "company:Example Co", run: async () => ({ kind: "ok", postings: [withText(7)] }) };
  const { ws } = setup();
  const api = createApi(ws, {
    ...fakeDeps(() => [finds]),
    score: (store, choice, opts) => score(store, choice, { ...opts, installed: () => { throw new Error("a runtime was looked up"); } }),
  });
  cleanups.push(() => api.close());
  const app = createApp({ api: api.routes });
  const seen = await events(app, (e) => e.type === "refresh" && e.run.finished !== null, () => app.request("/api/refresh", { method: "POST" }));
  const end = seen.findLast((e) => e.type === "refresh");
  expect(end?.type === "refresh" && end.run.finished).toMatchObject({ ok: true, error: null });
  const status = (await (await app.request("/api/status")).json()) as Status;
  expect(status.scoring).toMatchObject({ chosen: false, waiting: 1, run: null });
  // The check is a whole progression: found one job, read no posting, scored nothing, one left queued.
  expect(status.activity).toMatchObject({ phase: "done", ok: true, found: 1, read: 0, scored: 0, remaining: 1 });
  const store = open(ws.db, ws.repo);
  expect(scoringQueue(store)).toHaveLength(1);
  store.db.close();
});

test("while a refresh runs, the last check is still the one that ended before it", async () => {
  let release = () => {};
  const gate = new Promise<void>((r) => (release = r));
  const quick: Source = { name: "company:Example Co", run: async () => ({ kind: "ok", postings: [] }) };
  const waits: Source = { name: "company:Sample Health", run: async () => (await gate, { kind: "ok", postings: [] }) };
  const { app, json, post } = setup({ ranHoursAgo: 2 }, () => [quick, waits]);
  await events(app, (e) => e.type === "refresh" && e.run.sources[0]?.state === "done", () => post("/refresh"));
  const during = (await json<Status>("/status")).body;
  expect(Date.now() - Date.parse(during.lastRun!.at)).toBeGreaterThan(3_500_000);
  await events(app, (e) => e.type === "refresh" && e.run.finished !== null, release);
  const after = (await json<Status>("/status")).body;
  expect(Date.now() - Date.parse(after.lastRun!.at)).toBeLessThan(60_000);
});

// Seen on the owner's machine: Look now on a second company joined the first one's look and showed nothing.
test("Look now on several companies reads each of them at once in the look under way", async () => {
  const gates = new Map<string, () => void>();
  const started: string[] = [];
  const held = (name: string): Source => ({
    name: `company:${name}`,
    run: async () => {
      started.push(name);
      await new Promise<void>((r) => gates.set(name, r));
      return { kind: "ok", postings: [] };
    },
  });
  const followed = [
    { name: "Example Co", careers_url: "https://jobs.example.com/careers" }, { name: "Sample Health", careers_url: "https://careers.sample-health.sa/" },
    { name: "Bank AlJazira", careers_url: "https://careers.example-bank.sa/" },
  ];
  const { app, post } = setup({ followed }, () => [held("Example Co"), held("Sample Health"), held("Bank AlJazira")]);
  const first = (await post<RefreshRun>("/refresh", { company: "Example Co" })).body;
  const second = (await post<RefreshRun>("/refresh", { company: "Sample Health" })).body;
  const third = (await post<RefreshRun>("/refresh", { company: "Bank AlJazira" })).body;
  // One look, with every company pressed in it, each said to be read.
  expect(second.id).toBe(first.id);
  expect(third.sources.map((s) => s.source)).toEqual(["company:Example Co", "company:Sample Health", "company:Bank AlJazira"]);
  // Pressed again, a company already in the look is not read twice.
  expect((await post<RefreshRun>("/refresh", { company: "Sample Health" })).body.sources).toHaveLength(3);
  await Bun.sleep(20);
  // They are read side by side, not one after another.
  expect(started.sort()).toEqual(["Bank AlJazira", "Example Co", "Sample Health"]);
  const end = await events(app, (e) => e.type === "refresh" && e.run.finished !== null, () => {
    for (const open of gates.values()) open();
  });
  const done = end.findLast((e) => e.type === "refresh");
  expect(done?.type === "refresh" && done.run.sources.map((s) => s.state)).toEqual(["done", "done", "done"]);
  expect(done?.type === "refresh" && done.run.finished).toMatchObject({ ok: true });
});

test("after a check whose every read failed, okAt is still the check before it", async () => {
  const fails: Source = { name: "company:Example Co", run: async () => ({ kind: "error", message: "timed out after 120s" }) };
  const { app, json, post } = setup({ ranHoursAgo: 2 }, () => [fails]);
  await events(app, (e) => e.type === "refresh" && e.run.finished !== null, () => post("/refresh"));
  const { lastRun } = (await json<Status>("/status")).body;
  expect(lastRun!.ok).toBe(false);
  expect(Date.now() - Date.parse(lastRun!.at)).toBeLessThan(60_000);
  expect(Date.now() - Date.parse(lastRun!.okAt!)).toBeGreaterThan(3_500_000);
});

test("a failed read is listed with its source and what it said, and a later read that works takes it away", async () => {
  let down = true;
  const flaky: Source = { name: "company:Bank AlJazira", run: async () => (down ? { kind: "error", message: "no job list found after 1 page" } : { kind: "ok", postings: [] }) };
  const fine: Source = { name: "company:Example Co", run: async () => ({ kind: "ok", postings: [] }) };
  const followed = [{ name: "Example Co", careers_url: "https://jobs.example.com/careers" }, { name: "Bank AlJazira", careers_url: "https://careers.example-bank.sa/" }];
  const { app, json, post } = setup({ ranHoursAgo: 2, followed }, () => [flaky, fine]);
  await events(app, (e) => e.type === "refresh" && e.run.finished !== null, () => post("/refresh"));
  const first = (await json<Status>("/status")).body;
  // One company of two failing is that company's problem, said on its row: the look as a whole worked.
  expect(first.lastRun!.ok).toBe(true);
  expect(first.failures).toMatchObject([{ kind: "source", source: "company:Bank AlJazira", error: "no job list found after 1 page" }]);
  down = false;
  await events(app, (e) => e.type === "refresh" && e.run.finished !== null && e.run.id > 1, () => post("/refresh"));
  const second = (await json<Status>("/status")).body;
  expect(second.lastRun!.ok).toBe(true);
  expect(second.failures).toEqual([]);
});

// Seen on a real check: Alinma Bank's read failed, the person stopped following it, and "What went wrong" still listed it
// (and the top bar still said the look failed) with no company left to open.
test("a failed read of a company the person no longer follows is neither listed nor counted as a failed look", async () => {
  const flaky: Source = { name: "company:Bank AlJazira", run: async () => ({ kind: "error", message: "no job list found after 1 page" }) };
  const fine: Source = { name: "company:Example Co", run: async () => ({ kind: "ok", postings: [] }) };
  const followed = [{ name: "Example Co", careers_url: "https://jobs.example.com/careers" }, { name: "Bank AlJazira", careers_url: "https://careers.example-bank.sa/" }];
  const { app, json, post } = setup({ ranHoursAgo: 2, followed }, () => [flaky, fine]);
  await events(app, (e) => e.type === "refresh" && e.run.finished !== null, () => post("/refresh"));
  const before = (await json<Status>("/status")).body;
  expect(before.failures).toHaveLength(1);
  await json("/companies/Bank%20AlJazira", { method: "DELETE" });
  const after = (await json<Status>("/status")).body;
  expect(after.failures).toEqual([]);
  expect(after.lastRun!.ok).toBe(true);
});

// Seen on the owner's machine: the bar stayed red for days because three of 45 companies failed, and its "8 minutes ago"
// was the newest read of any source, not the failure.
test("the last look failed only when a board failed or every company did, and then its time is the failure's", async () => {
  let board = true;
  const slow = () => new Promise<void>((r) => setTimeout(r, 30));
  const portal: Source = { name: "linkedin-search", run: async () => (board ? { kind: "ok", postings: [] } : { kind: "error", message: "HTTP 429" }) };
  const a: Source = { name: "company:Example Co", run: async () => ({ kind: "ok", postings: [] }) };
  const b: Source = { name: "company:Bank AlJazira", run: async () => ({ kind: "error", message: "no job list found after 1 page" }) };
  // The board's failure comes first and a company's read after it, so the newest read is not the failure.
  const late: Source = { name: "company:Sample Health", run: async () => (await slow(), { kind: "ok", postings: [] }) };
  const followed = [
    { name: "Example Co", careers_url: "https://jobs.example.com/careers" }, { name: "Bank AlJazira", careers_url: "https://careers.example-bank.sa/" },
    { name: "Sample Health", careers_url: "https://careers.sample-health.sa/" },
  ];
  const { app, json, post } = setup({ ranHoursAgo: 2, followed }, () => [portal, a, b, late]);
  await events(app, (e) => e.type === "refresh" && e.run.finished !== null, () => post("/refresh"));
  expect((await json<Status>("/status")).body.lastRun!.ok).toBe(true);

  board = false;
  await events(app, (e) => e.type === "refresh" && e.run.finished !== null && e.run.id > 1, () => post("/refresh"));
  const red = (await json<Status>("/status")).body;
  expect(red.lastRun!.ok).toBe(false);
  const failedAt = red.failures.find((f) => f.kind === "source" && f.source === "linkedin-search")!.at;
  expect(red.lastRun!.at).toBe(failedAt);
});

test("a scoring run that failed is listed with what the AI program said until a later run works", async () => {
  const { ws, json } = setup();
  const store = open(ws.db, ws.repo);
  const failed = startScoreRun(store, { runtime: "claude", model: "haiku", effort: null, lang: "en", jobs: 8 });
  finishScoreRun(store, failed, { outcome: "error", error: "failed: Not logged in · Please run /login", durationMs: 3000, usage: null });
  expect((await json<Status>("/status")).body.failures).toMatchObject([{ kind: "scoring", problem: "failed", error: "Not logged in · Please run /login" }]);
  const worked = startScoreRun(store, { runtime: "claude", model: "haiku", effort: null, lang: "en", jobs: 8 });
  finishScoreRun(store, worked, { outcome: "ok", scored: 8, durationMs: 9000, usage: { model: null, costUsd: 0.09, tokensIn: 1, tokensOut: 1 } });
  store.db.close();
  expect((await json<Status>("/status")).body.failures).toEqual([]);
});

test("what scoring cost over the last 7 days is in the status, and only for runs that reported a price", async () => {
  const { ws, json } = setup();
  expect((await json<Status>("/status")).body.scoring.cost).toBeNull();
  const store = open(ws.db, ws.repo);
  for (const cost of [0.1, 0.2]) {
    const id = startScoreRun(store, { runtime: "claude", model: "haiku", effort: null, lang: "en", jobs: 8 });
    finishScoreRun(store, id, { outcome: "ok", scored: 8, durationMs: 1000, usage: { model: null, costUsd: cost, tokensIn: 1, tokensOut: 1 } });
  }
  // A run with no price, a run for another purpose, and one from long ago are left out.
  finishScoreRun(store, startScoreRun(store, { runtime: "claude", model: "haiku", effort: null, lang: "en", jobs: 8 }), { outcome: "ok", scored: 8, durationMs: 1, usage: null });
  finishScoreRun(store, startScoreRun(store, { purpose: "translate", runtime: "claude", model: "haiku", effort: null, lang: "en", jobs: 1 }), { outcome: "ok", durationMs: 1, usage: { model: null, costUsd: 5, tokensIn: 1, tokensOut: 1 } });
  const old = startScoreRun(store, { runtime: "claude", model: "haiku", effort: null, lang: "en", jobs: 8 });
  finishScoreRun(store, old, { outcome: "ok", scored: 8, durationMs: 1, usage: { model: null, costUsd: 9, tokensIn: 1, tokensOut: 1 } });
  store.db.query("UPDATE score_runs SET started_at = ? WHERE id = ?").run(new Date(Date.now() - 10 * 86_400_000).toISOString(), old);
  store.db.close();
  const cost = (await json<Status>("/status")).body.scoring.cost!;
  expect(cost.days).toBe(7);
  expect(cost.usd).toBeCloseTo(0.3, 5);
  expect(cost.scored).toBe(24);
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

test("Suggest companies answers at once as a task, finishes by event, and a second press joins it", async () => {
  const { ws } = setup();
  let release = () => {};
  let calls = 0;
  const api = createApi(ws, {
    ...fakeDeps(),
    suggest: async () => {
      calls++;
      await new Promise<void>((r) => (release = r));
      return [{ name: "Qiddiya", careersUrl: "https://qiddiya.com/careers", matches: 2, checkedAt: new Date().toISOString() }] as never;
    },
  });
  cleanups.push(() => api.close());
  const app = createApp({ api: api.routes });
  const start = () => app.request("/api/tasks", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ kind: "suggest" }) });
  const first = await start();
  expect(first.status).toBe(202);
  const task = (await first.json()) as Task;
  expect(task).toMatchObject({ kind: "suggest", finished: null });
  const seen = await events(app, (e) => e.type === "task" && e.task.finished !== null, async () => {
    expect(((await (await start()).json()) as Task).id).toBe(task.id);
    release();
  });
  expect(calls).toBe(1);
  const end = seen.findLast((e) => e.type === "task");
  expect(end?.type === "task" && end.task.finished).toMatchObject({ ok: true, result: { suggestions: [{ name: "Qiddiya" }] } });
  expect(((await (await app.request(`/api/tasks/${task.id}`)).json()) as Task).finished).toMatchObject({ ok: true });
  expect((await app.request("/api/tasks", { method: "POST", body: JSON.stringify({ kind: "dance" }) })).status).toBe(400);
});

test("a check's ending says where the jobs it found went, not only how many it found", async () => {
  const { ws } = setup({ scoring: { ...CHOICE, auto: false }, prefs: { roles: ["Data Analyst"], excludeTitleTerms: ["Intern"] } });
  // One job for the person, one off-target title, and one a hard filter leaves out of the list.
  const board: Source = {
    name: "company:Example Co",
    run: async () => ({ kind: "ok", postings: [withText(31), { ...withText(32), title: "Pastry Chef" }, { ...withText(33), title: "Data Analyst Intern" }] }),
  };
  const api = createApi(ws, { ...fakeDeps(() => [board]), texts: () => async () => ({ kind: "ok", text: TEXT, via: "detail" }) });
  cleanups.push(() => api.close());
  const app = createApp({ api: api.routes });
  await events(app, (e) => e.type === "activity" && e.activity.phase === "done", () => app.request("/api/refresh", { method: "POST" }));
  const status = (await (await app.request("/api/status")).json()) as Status;
  expect(status.activity).toMatchObject({ phase: "done", found: 3 });
  const landed = status.activity.phase === "done" ? status.activity.landed : null;
  // An AI is chosen and has not read it: it waits on its own, not among the matches.
  expect(landed).toMatchObject({ main: 0, unscored: 1 });
  expect(landed!.lower + landed!.setAside + landed!.notListed).toBe(2);
});

test("a check with scoring.auto off goes checking, reading postings, done, and its progress counts searches", async () => {
  const { ws } = setup({ scoring: { ...CHOICE, auto: false } });
  const sweep: Source = {
    name: "linkedin-search",
    searches: 3,
    run: async (_w, onSearch) => {
      for (let i = 0; i < 3; i++) onSearch?.();
      return { kind: "ok", postings: [fixtureJob(21)] };
    },
  };
  const board: Source = { name: "company:Example Co", run: async () => ({ kind: "ok", postings: [withText(22)] }) };
  const api = createApi(ws, {
    ...fakeDeps(() => [sweep, board]),
    texts: () => async () => ({ kind: "ok", text: TEXT, via: "detail" }),
  });
  cleanups.push(() => api.close());
  const app = createApp({ api: api.routes });
  const seen = await events(
    app,
    (e) => e.type === "activity" && e.activity.phase === "done",
    () => app.request("/api/refresh", { method: "POST" }),
  );
  const phases = seen.flatMap((e) => (e.type === "activity" ? [e.activity] : []));
  expect([...new Set(phases.map((a) => a.phase))]).toEqual(["checking", "reading", "done"]);
  const checking = phases.filter((a) => a.phase === "checking");
  expect(checking[0]).toMatchObject({ portals: ["linkedin-search"], companies: { done: 0, of: 1 }, searches: { done: 0, of: 4 } });
  expect(checking.map((a) => a.phase === "checking" && a.searches.done)).toEqual(expect.arrayContaining([1, 2, 3, 4]));
  // Both new jobs reached the list.
  expect(phases.at(-1)).toMatchObject({ phase: "done", ok: true, found: 2, read: 1, scored: 0, remaining: 2, waitingText: 0, landed: { main: 0, unscored: 2, lower: 0, setAside: 0, notListed: 0 } });
  const status = (await (await app.request("/api/status")).json()) as Status;
  expect(status.scoring.run).toBeNull();
});
