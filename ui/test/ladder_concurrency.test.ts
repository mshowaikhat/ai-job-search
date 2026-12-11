// Two pages read at once must not share one browser: the visible rung's single persistent profile cannot be opened by
// two Chrome windows, and a session name is one daemon, so a second page on the same host would end the first's.
import { expect, test } from "bun:test";
import { attempt, BROWSERS_AT_ONCE, robotsOnce, type Proc, type Runner } from "../server/fetch/ladder.ts";
import { readList } from "../server/fetch/list.ts";
import { readPage } from "../server/fetch/read.ts";
import { PYTHON } from "../server/python.ts";

const HTML = `<html><body><p>${"We hire across the Kingdom. ".repeat(12)}</p><a href="/job/Riyadh-Analyst/10012345/">Analyst</a></body></html>`;

// A runner that opens pages slowly. A page opened on a profile or a session another open page holds is a clash, which
// agent-browser reports as "No active page"; `most` is how many pages were open at once.
function slowBrowser() {
  const held = new Map<string, string>();
  const at = new Map<string, string>();
  let most = 0;
  let clashes = 0;
  const ok = (data: object): Proc => ({ code: 0, stdout: JSON.stringify({ success: true, data, error: null }), stderr: "" });
  const runner: Runner = {
    async exec(cmd) {
      if (cmd[0] === PYTHON) return { code: 0, stdout: "ALLOWED", stderr: "" };
      const session = cmd[cmd.indexOf("--session") + 1]!;
      await new Promise((r) => setTimeout(r, 5));
      if (cmd.includes("open")) {
        const key = cmd.includes("--profile") ? cmd[cmd.indexOf("--profile") + 1]! : session;
        if (held.has(key)) {
          clashes++;
          return { code: 1, stdout: JSON.stringify({ success: false, error: "No active page" }), stderr: "" };
        }
        held.set(key, session);
        at.set(session, cmd.at(-1)!);
        most = Math.max(most, held.size);
        return ok({ url: cmd.at(-1) });
      }
      if (cmd.includes("close")) {
        for (const [key, s] of held) if (s === session) held.delete(key);
        return ok({ closed: true });
      }
      if (cmd.includes("eval")) return ok({ result: JSON.stringify({ url: at.get(session), status: 200, html: HTML }) });
      return ok({});
    },
    async http(url) {
      return { status: 403, finalUrl: url, html: "<html>Forbidden</html>" };
    },
    daemonPid: () => null,
  };
  return { runner, most: () => most, clashes: () => clashes };
}

const run = (rung: "headless" | "visible", urls: string[], runner: Runner) =>
  Promise.all(urls.map((u) => attempt(rung, u, { runner, profileDir: "profile-dir", sessionPrefix: "t", robots: robotsOnce(u, runner) })));

test("pages on the visible rung's one profile are read one at a time", async () => {
  const web = slowBrowser();
  const out = await run("visible", ["https://a.example.sa/jobs", "https://b.example.sa/jobs", "https://c.example.sa/jobs"], web.runner);
  expect(out.map((o) => o.kind)).toEqual(["ok", "ok", "ok"]);
  expect(web.clashes()).toBe(0);
  expect(web.most()).toBe(1);
});

test("two pages on one host never share a headless session, and pages on other hosts still run side by side", async () => {
  const same = slowBrowser();
  expect((await run("headless", ["https://a.example.sa/one", "https://a.example.sa/two"], same.runner)).map((o) => o.kind)).toEqual(["ok", "ok"]);
  expect(same.clashes()).toBe(0);
  const apart = slowBrowser();
  expect((await run("headless", ["https://a.example.sa/one", "https://b.example.sa/two"], apart.runner)).map((o) => o.kind)).toEqual(["ok", "ok"]);
  expect(apart.most()).toBe(2);
});

// The queue guards the browser page, not the function that opens it: the reads company-reading added (a list page by
// page, a job's own page filled several at a time) open pages through the same rungs.
test("a list read and several job pages read at once still open the visible profile one page at a time", async () => {
  const web = slowBrowser();
  const opts = { runner: web.runner, maxRung: "visible" as const, profileDir: "profile-dir", sessionPrefix: "t", start: "visible" as const };
  const pages = ["https://a.example.sa/jobs/1", "https://a.example.sa/jobs/2", "https://b.example.sa/jobs/3", "https://c.example.sa/jobs/4"];
  const [list, ...jobs] = await Promise.all([
    readList("https://a.example.sa/jobs", opts),
    ...pages.map((u) => readPage(u, { ...opts, worth: () => true })),
  ]);
  expect(list.outcome.kind).toBe("ok");
  expect(jobs.map((j) => j.outcome.kind)).toEqual(["ok", "ok", "ok", "ok"]);
  expect(web.clashes()).toBe(0);
  expect(web.most()).toBe(1);
});

test("pages on six hosts read at once open no more than three hidden browsers, and every page is read", async () => {
  const web = slowBrowser();
  const urls = ["a", "b", "c", "d", "e", "f"].map((h) => `https://${h}.example.sa/jobs`);
  const out = await run("headless", urls, web.runner);
  expect(out.map((o) => o.kind)).toEqual(["ok", "ok", "ok", "ok", "ok", "ok"]);
  expect(BROWSERS_AT_ONCE).toBe(3);
  expect(web.most()).toBe(3);
});
