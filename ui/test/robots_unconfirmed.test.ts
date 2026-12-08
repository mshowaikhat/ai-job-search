// A robots.txt the tool could not confirm (a server error twice, a timeout, a network failure) is neither a yes nor a
// no. The app does not open the site in this run, does not call it a robots refusal, and keeps nothing: the next look
// asks again. A real Disallow is still a refusal.
import { expect, test } from "bun:test";
import { liveWeb, searchWeb } from "../server/discover/careers_web.ts";
import { BLOCK_ERROR, failureWhat } from "../server/discover/failure.ts";
import { blockOf } from "../server/discover/company.ts";
import { checkRobots, renderAll, robotsOnce, type Proc, type Runner } from "../server/fetch/ladder.ts";
import { readList } from "../server/fetch/list.ts";
import { fakeWeb, html, SHELL } from "./fake_web.ts";

const LIST = "https://www.acme.sa/careers/jobs";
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

test("an unconfirmed robots.txt stops the browser rungs and is an error, not a robots refusal", async () => {
  const web = fakeWeb({ [LIST]: { plain: SHELL, browser: JOBS, unconfirmed: true } });
  const read = await readList(LIST, { runner: web.runner, maxRung: "headless" });
  expect(web.opened).toEqual([]);
  expect(read.outcome.kind).toBe("error");
  expect(read.outcome).toMatchObject({ rung: "headless" });
  const message = (read.outcome as { message: string }).message;
  expect(message).toContain("could not be confirmed");
  expect(blockOf(message)).toBeNull();
  expect(message.startsWith(BLOCK_ERROR.robots)).toBe(false);
  expect(failureWhat(message).kind).not.toBe("robots");
  expect(read.how.steps.map((s) => [s.rung, s.code])).toEqual([["plain", "empty"], ["headless", "failed"], ["visible", "not_allowed"]]);
});

test("nothing is remembered: the next read asks again and opens the site when the answer is yes", async () => {
  const web = fakeWeb({ [LIST]: { plain: SHELL, browser: JOBS } });
  let asked = 0;
  const runner: Runner = {
    ...web.runner,
    exec: async (cmd) => {
      if (cmd[0] === "python" || cmd[0] === "python3") return ++asked === 1 ? { code: 3, stdout: "UNCONFIRMED (timed out)", stderr: "" } : { code: 0, stdout: "ALLOWED", stderr: "" };
      return web.runner.exec(cmd, 1000);
    },
  };
  const first = await readList(LIST, { runner, maxRung: "headless" });
  expect(first.outcome.kind).toBe("error");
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
    exec: async (cmd) => (cmd[0] === "python" ? (asked++, { code: 3, stdout: "UNCONFIRMED (HTTP 500)", stderr: "" }) : web.runner.exec(cmd, 1000)),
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

test("the careers finder's page read says unconfirmed, apart from disallowed, and asks again next time", async () => {
  const web = fakeWeb({ [LIST]: { plain: SHELL, unconfirmed: true } });
  const careers = liveWeb(web.runner);
  expect(await careers.page(LIST, false)).toMatchObject({ status: "robots unconfirmed" });
  expect(web.fetched).toEqual([]);
  const blocked = fakeWeb({ [LIST]: { plain: SHELL, disallowed: true } });
  expect(await liveWeb(blocked.runner).page(LIST, false)).toMatchObject({ status: "robots disallowed" });
});

test("the careers finder's web search is refused with the reason, not as a disallow", async () => {
  const runner: Runner = { ...answering(3, "UNCONFIRMED (HTTP 500)") };
  expect(await searchWeb("acme careers", runner)).toEqual({ kind: "refused", why: "robots.txt could not be confirmed" });
});
