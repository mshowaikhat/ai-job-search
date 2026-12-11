// A robots.txt the tool could not confirm (a server error twice, a timeout, a network failure) is neither a yes nor a
// no. The app does not open the site in this run, does not call it a robots refusal, and keeps nothing: the next look
// asks again. A real Disallow is still a refusal.
import { expect, test } from "bun:test";
import { open, sourceRuns } from "../server/db/index.ts";
import { liveSources, liveWeb, searchWeb } from "../server/discover/careers_web.ts";
import { blockOf, followedSource, type CompanyDeps } from "../server/discover/company.ts";
import { failureWhat } from "../server/discover/failure.ts";
import { readJobPage } from "../server/enrich.ts";
import { checkRobots, renderAll, robotsOnce, unconfirmedError, type Outcome, type Proc, type Runner } from "../server/fetch/ladder.ts";
import { readList } from "../server/fetch/list.ts";
import { parsePreferences, type Preferences } from "../server/prefs.ts";
import { refreshSource } from "../server/refresh.ts";
import { PYTHON } from "../server/python.ts";
import { fakeWeb, html, listRead, SHELL } from "./fake_web.ts";

const NO_FILTERS = (parsePreferences({}) as { ok: true; prefs: Preferences }).prefs;
const LIST = "https://www.acme.sa/careers/jobs";
// A page with a header, a footer and an empty app: it loads, and the jobs are not in it until a browser fills them in.
const NO_LIST = html(`<div id="root"></div>`);
const JOBS = html(`<a href="/job/Riyadh-Data-Analyst/10012345/">Data Analyst</a><a href="/job/Jeddah-Engineer/10012346/">Engineer</a>`);

const answering = (code: number, stdout = ""): Runner => ({
  exec: async (): Promise<Proc> => ({ code, stdout, stderr: "" }),
  http: async () => ({ status: 200, finalUrl: LIST, html: "" }),
  daemonPid: () => null,
});

test("the tool's exit codes become allowed, disallowed, unconfirmed or an error", async () => {
  expect(await checkRobots(LIST, answering(0))).toEqual({ kind: "allowed" });
  expect(await checkRobots(LIST, answering(1, "DISALLOWED for * - do not retry\n"))).toEqual({ kind: "disallowed", reason: "DISALLOWED for * - do not retry" });
  expect(await checkRobots(LIST, answering(3, "UNCONFIRMED (HTTP 503) - not opened in this run\n"))).toEqual({
    kind: "unconfirmed",
    reason: "UNCONFIRMED (HTTP 503) - not opened in this run",
  });
  expect(await checkRobots(LIST, answering(2, "usage"))).toMatchObject({ kind: "error" });
  expect(await checkRobots(LIST, answering(-1))).toMatchObject({ kind: "error" });
});

test("the tool is asked for the RFC 9309 reading, with the URL last", async () => {
  const seen: string[][] = [];
  const runner: Runner = { ...answering(0), exec: async (cmd) => (seen.push(cmd), { code: 0, stdout: "", stderr: "" }) };
  await checkRobots(LIST, runner);
  expect(seen[0]!.slice(2)).toEqual(["--rfc9309", LIST]);
});

test("an unconfirmed robots.txt stops the browser rungs, and a plain page with no list does not read as no jobs", async () => {
  const web = fakeWeb({ [LIST]: { plain: NO_LIST, browser: JOBS, unconfirmed: true } });
  const read = await readList(LIST, { runner: web.runner, maxRung: "visible", profileDir: "C:/p" });
  expect(web.opened).toEqual([]);
  expect(read.outcome).toEqual({ kind: "robots_unconfirmed", url: LIST, reason: "UNCONFIRMED (HTTP 503) - not opened in this run" });
  expect(read.found).toBeNull();
  expect(read.how.steps.map((s) => [s.rung, s.code])).toEqual([["plain", "empty"], ["headless", "failed"]]);
});

test("a followed company whose robots.txt could not be confirmed has an error run that is no robots block, and the next run reads", async () => {
  const store = open(":memory:");
  let answer: Outcome = { kind: "robots_unconfirmed", url: LIST, reason: "UNCONFIRMED (timed out)" };
  const d: CompanyDeps = {
    discover: async () => ({ method: { kind: "list", url: LIST, vendor: null }, trail: [{ url: LIST, depth: 0, result: "ok", jobLinks: 0 }] }),
    readReader: async () => ({ kind: "error", message: "no reader" }),
    readList: async () => listRead(answer),
  };
  const source = followedSource(store, { name: "Acme", careersUrl: LIST, robotsOverride: null }, d);
  expect(await refreshSource(store, source, NO_FILTERS)).toMatchObject({ outcome: "error" });
  const run = sourceRuns(store, "company:Acme")[0]!;
  if (run.outcome !== "error") throw new Error("the run should have failed");
  const error = run.error;
  expect(error).toBe(unconfirmedError("UNCONFIRMED (timed out)"));
  expect(blockOf(error)).toBeNull();
  expect(failureWhat(error).kind).toBe("other");
  answer = { kind: "ok", rung: "headless", html: JOBS, finalUrl: LIST };
  expect(await refreshSource(store, source, NO_FILTERS)).toMatchObject({ outcome: "ok", fetched: 2 });
});

test("nothing is remembered: the next read asks again and opens the site when the answer is yes", async () => {
  const web = fakeWeb({ [LIST]: { plain: SHELL, browser: JOBS } });
  let asked = 0;
  const runner: Runner = {
    ...web.runner,
    exec: async (cmd) => {
      if (cmd[0] === PYTHON) return ++asked === 1 ? { code: 3, stdout: "UNCONFIRMED (timed out)", stderr: "" } : { code: 0, stdout: "ALLOWED", stderr: "" };
      return web.runner.exec(cmd, 1000);
    },
  };
  const first = await readList(LIST, { runner, maxRung: "headless" });
  expect(first.outcome.kind).toBe("robots_unconfirmed");
  expect(web.opened).toEqual([]);
  const second = await readList(LIST, { runner, maxRung: "headless" });
  expect(asked).toBe(2);
  expect(second.outcome.kind).toBe("ok");
  expect(second.anchors).toHaveLength(2);
});

test("one read asks once, however many rungs would", async () => {
  let asked = 0;
  const web = fakeWeb({ [LIST]: { plain: SHELL, browser: JOBS } });
  const runner: Runner = {
    ...web.runner,
    exec: async (cmd) => (cmd[0] === PYTHON ? (asked++, { code: 3, stdout: "UNCONFIRMED (HTTP 500)", stderr: "" }) : web.runner.exec(cmd, 1000)),
  };
  await readList(LIST, { runner, maxRung: "visible", profileDir: "C:/p" });
  expect(asked).toBe(1);
});

test("a real Disallow is still a robots refusal", async () => {
  const web = fakeWeb({ [LIST]: { plain: SHELL, browser: JOBS, disallowed: true } });
  const read = await readList(LIST, { runner: web.runner, maxRung: "headless" });
  expect(read.outcome.kind).toBe("robots_disallowed");
});

test("rendering a page for the careers finder says why it did not", async () => {
  const web = fakeWeb({ [LIST]: { plain: SHELL, browser: JOBS, unconfirmed: true } });
  const ctx = { runner: web.runner, robots: robotsOnce(LIST, web.runner) };
  await expect(renderAll(LIST, ctx)).rejects.toThrow(/could not be confirmed/);
  const blocked = fakeWeb({ [LIST]: { plain: SHELL, browser: JOBS, disallowed: true } });
  await expect(renderAll(LIST, { runner: blocked.runner, robots: robotsOnce(LIST, blocked.runner) })).rejects.toThrow("robots.txt disallows it");
});

test("the careers finder's page read says unconfirmed, apart from disallowed, and the next finder asks again", async () => {
  const web = fakeWeb({ [LIST]: { plain: SHELL, unconfirmed: true } });
  let asked = 0;
  const runner: Runner = { ...web.runner, exec: async (cmd, ms) => (cmd[0] === PYTHON ? (asked++, web.runner.exec(cmd, ms)) : web.runner.exec(cmd, ms)) };
  expect(await liveWeb(runner).page(LIST, false)).toMatchObject({ status: "robots unconfirmed" });
  expect(await liveWeb(runner).page(LIST, false)).toMatchObject({ status: "robots unconfirmed" });
  expect(asked).toBe(2);
  expect(web.fetched).toEqual([]);
  const blocked = fakeWeb({ [LIST]: { plain: SHELL, disallowed: true } });
  expect(await liveWeb(blocked.runner).page(LIST, false)).toMatchObject({ status: "robots disallowed" });
});

test("a description's page read says unconfirmed, apart from disallowed, opens nothing and keeps nothing", async () => {
  const web = fakeWeb({ [LIST]: { plain: SHELL, unconfirmed: true } });
  expect(await liveSources(web.runner).read(LIST, true)).toEqual({
    kind: "unread", url: LIST, why: unconfirmedError("UNCONFIRMED (HTTP 503) - not opened in this run"), fetches: 0,
  });
  expect(web.fetched).toEqual([]);
  const blocked = fakeWeb({ [LIST]: { plain: SHELL, disallowed: true } });
  expect(await liveSources(blocked.runner).read(LIST, true)).toMatchObject({ kind: "unread", why: "robots.txt", fetches: 0 });
});

test("the careers finder's web search is refused with the reason, not as a disallow", async () => {
  const runner: Runner = { ...answering(3, "UNCONFIRMED (HTTP 500)") };
  expect(await searchWeb("acme careers", runner)).toEqual({ kind: "refused", why: "robots.txt could not be confirmed" });
});

test("a job page that could not be opened for want of a robots.txt is a failure to try again, never a block", async () => {
  const web = fakeWeb({ [LIST]: { plain: SHELL, browser: JOBS, unconfirmed: true } });
  const read = await readJobPage(LIST, { runner: web.runner, maxRung: "headless" });
  expect(read).toEqual({ missing: "failed", error: unconfirmedError("UNCONFIRMED (HTTP 503) - not opened in this run") });
});
