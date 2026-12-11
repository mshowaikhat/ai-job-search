import { describe, expect, test } from "bun:test";
import { hasCaptcha, jobLinks, judgePage, type Page } from "../server/fetch/detect.ts";
import { climb, USER_AGENT, type Proc, type Runner } from "../server/fetch/ladder.ts";
import { parsePreferences } from "../server/prefs.ts";
import { BROWSER_PROFILE, ladderFor } from "../server/run.ts";
import { PYTHON } from "../server/python.ts";
import { CAPTCHA, CF_CHALLENGE, RECAPTCHA, TURNSTILE_SHELL } from "./fake_web.ts";

const URL_ = "https://careers.example.sa/jobs";
const LISTING = `<html><body><h1>Open roles</h1><p>${"We are hiring across Riyadh and Jeddah. ".repeat(10)}</p>
<a href="/job/Riyadh-Data-Analyst/10012345/">Data Analyst</a>
<a href="/job/Jeddah-Engineer/10012346/">Engineer</a>
<a href="/careers/students">Students</a></body></html>`;
// The saved pages: a real captcha, Cloudflare's managed challenge (sipchem.com, HTTP 403) and an app shell that loads Turnstile on demand (career.channels.com.sa).
const SHELL = `<html><body><div id="root"></div><script src="/app.js"></script></body></html>`;

// landed: the URL `open` reports it navigated to (default: the URL it was given).
// relaunched: the command after `open` could not reach the daemon, so agent-browser launched a new daemon and
// browser and left the old pair running (what it does on a failed loopback connect).
// close: "unreachable" reports closed and forgets the daemon without ending it, as agent-browser does when it
// cannot connect; "timeout" never answers.
type Script = {
  plain: Page | Error;
  browser?: Partial<Record<"headless" | "visible", Page>>;
  robots?: number;
  landed?: string;
  relaunched?: boolean;
  close?: "ok" | "unreachable" | "timeout";
};

// A daemon of some other agent-browser session on the same machine.
const OTHER_DAEMON = 9001;

function fakeRunner(s: Script) {
  const calls: string[][] = [];
  const headers: Record<string, string>[] = [];
  const ok = (data: object): Proc => ({ code: 0, stdout: JSON.stringify({ success: true, data, error: null }), stderr: "" });
  let mode: "headless" | "visible" = "headless";
  // The agent-browser daemons running, each with its browser, and the one the session's pid file names.
  const running = new Set([OTHER_DAEMON]);
  let pidFile: number | null = null;
  let nextPid = 4101;
  const launch = () => {
    pidFile = nextPid++;
    running.add(pidFile);
  };
  const runner: Runner = {
    async exec(cmd) {
      calls.push(cmd);
      if (cmd[0] === PYTHON) {
        return { code: s.robots ?? 0, stdout: s.robots ? "DISALLOWED for * - do not retry" : "ALLOWED", stderr: "" };
      }
      if (cmd[0] !== "agent-browser") {
        for (const pid of running) if (new RegExp(`\\b${pid}\\b`).test(cmd.join(" "))) running.delete(pid);
        return { code: 0, stdout: "", stderr: "" };
      }
      if (cmd.includes("close")) {
        if (s.close === "timeout") return { code: -1, stdout: "", stderr: "timed out" };
        if (s.close !== "unreachable" && pidFile !== null) running.delete(pidFile);
        pidFile = null;
        return ok({ closed: true });
      }
      if (pidFile === null) launch();
      if (cmd.includes("open")) {
        mode = cmd.includes("--headed") ? "visible" : "headless";
        return ok({ url: s.landed ?? cmd.at(-1) });
      }
      if (cmd.includes("wait") && s.relaunched) {
        launch();
        return ok({ lifecycle: { launched: true, relaunchedBrowser: true } });
      }
      if (cmd.includes("eval")) {
        const page = s.browser?.[mode];
        if (!page) return { code: 1, stdout: JSON.stringify({ success: false, error: "net::ERR_TIMED_OUT" }), stderr: "" };
        return ok({ result: JSON.stringify({ url: page.finalUrl, status: page.status, html: page.html }) });
      }
      return ok({});
    },
    async http(_url, init) {
      headers.push(init.headers);
      if (s.plain instanceof Error) throw s.plain;
      return s.plain;
    },
    daemonPid: () => pidFile,
  };
  const browserOpens = () => calls.filter((c) => c[0] === "agent-browser" && c.includes("open"));
  return { runner, calls, headers, browserOpens, running };
}

const page = (html: string, status: number | null = 200): Page => ({ status, finalUrl: URL_, html });

describe("climb", () => {
  test("stops at ok on the plain rung, with an honest UA and no browser", async () => {
    const f = fakeRunner({ plain: page(LISTING) });
    const out = await climb(URL_, { maxRung: "headless", runner: f.runner });
    expect(out).toMatchObject({ kind: "ok", rung: "plain" });
    expect(f.headers[0]!["User-Agent"]).toBe(USER_AGENT);
    expect(f.calls).toEqual([]);
  });

  test("a 403 escalates to headless", async () => {
    const f = fakeRunner({ plain: page("<html>Forbidden</html>", 403), browser: { headless: page(LISTING) } });
    expect(await climb(URL_, { maxRung: "headless", runner: f.runner })).toMatchObject({ kind: "ok", rung: "headless" });
    expect(f.browserOpens()).toHaveLength(1);
  });

  test("a captcha on rung 1 does not escalate", async () => {
    const f = fakeRunner({ plain: page(CAPTCHA), browser: { headless: page(LISTING) } });
    expect(await climb(URL_, { maxRung: "visible", runner: f.runner, profileDir: "C:/p" })).toEqual({ kind: "captcha", rung: "plain", url: URL_ });
    expect(f.calls).toEqual([]);
  });

  test("a captcha on headless stops before the visible window", async () => {
    const f = fakeRunner({ plain: page(SHELL), browser: { headless: page(CAPTCHA), visible: page(LISTING) } });
    expect(await climb(URL_, { maxRung: "visible", runner: f.runner, profileDir: "C:/p" })).toMatchObject({ kind: "captcha", rung: "headless" });
    expect(f.browserOpens()).toHaveLength(1);
  });

  describe("a check run in the background", () => {
    test("is not a captcha on any rung but the visible one: the climb goes on to the visible window and reads the page there", async () => {
      const f = fakeRunner({ plain: page(CF_CHALLENGE, 403), browser: { headless: page(CF_CHALLENGE), visible: page(LISTING) } });
      const out = await climb(URL_, { maxRung: "visible", runner: f.runner, profileDir: "C:/p" });
      expect(out).toMatchObject({ kind: "ok", rung: "visible" });
      expect(f.browserOpens().map((c) => c.includes("--headed"))).toEqual([false, true]);
    });

    test("with no visible window allowed, the climb ends as needs_visible, not as a captcha, and opens no window", async () => {
      const f = fakeRunner({ plain: page(CF_CHALLENGE, 403), browser: { headless: page(CF_CHALLENGE), visible: page(LISTING) } });
      const out = await climb(URL_, { maxRung: "headless", runner: f.runner });
      expect(out).toEqual({ kind: "needs_visible", rung: "headless", url: URL_ });
      expect(f.browserOpens().some((c) => c.includes("--headed"))).toBe(false);
    });

    test("an app shell that loads Turnstile on demand is the same: nothing to solve", async () => {
      const f = fakeRunner({ plain: page(TURNSTILE_SHELL), browser: { headless: page(TURNSTILE_SHELL) } });
      expect(await climb(URL_, { maxRung: "headless", runner: f.runner })).toMatchObject({ kind: "needs_visible" });
    });

    test("that is still standing in the visible window is a captcha, handed to the person", async () => {
      const f = fakeRunner({ plain: page(CF_CHALLENGE, 403), browser: { headless: page(CF_CHALLENGE), visible: page(CF_CHALLENGE) } });
      expect(await climb(URL_, { maxRung: "visible", runner: f.runner, profileDir: "C:/p" })).toEqual({ kind: "captcha", rung: "visible", url: URL_ });
    });
  });

  test("a robots disallow skips rungs 2 and 3", async () => {
    const f = fakeRunner({ plain: page("", 403), robots: 1, browser: { headless: page(LISTING) } });
    expect(await climb(URL_, { maxRung: "visible", runner: f.runner, profileDir: "C:/p" })).toMatchObject({ kind: "robots_disallowed", url: URL_ });
    expect(f.browserOpens()).toEqual([]);
  });

  test("maxRung plain never reads robots.txt or opens a browser", async () => {
    const f = fakeRunner({ plain: page("", 503), browser: { headless: page(LISTING) } });
    expect(await climb(URL_, { maxRung: "plain", runner: f.runner })).toEqual({ kind: "blocked", rung: "plain", reason: "status", status: 503 });
    expect(f.calls).toEqual([]);
  });

  test("maxRung headless ends blocked without the visible window", async () => {
    const f = fakeRunner({ plain: page(SHELL), browser: { headless: page(SHELL), visible: page(LISTING) } });
    expect(await climb(URL_, { maxRung: "headless", runner: f.runner })).toMatchObject({ kind: "blocked", rung: "headless", reason: "thin" });
  });

  // The ladder the refresh and discovery build from the user's saved answer.
  const savedLadder = (browser: object | undefined, runner: Runner) => {
    const parsed = parsePreferences(browser === undefined ? {} : { browser });
    if (!parsed.ok) throw new Error(parsed.errors.join("\n"));
    return ladderFor(parsed.prefs.browser, runner);
  };

  test("with no browser answer saved, the ladder stops at headless and never opens a window", async () => {
    const f = fakeRunner({ plain: page(SHELL), browser: { headless: page(SHELL), visible: page(LISTING) } });
    expect(await climb(URL_, savedLadder(undefined, f.runner))).toMatchObject({ kind: "blocked", rung: "headless" });
    expect(f.browserOpens()).toHaveLength(1);
    expect(f.calls.flat()).not.toContain("--headed");
  });

  test("when the user allows a window, the ladder reaches it on the dedicated profile", async () => {
    const f = fakeRunner({ plain: page(SHELL), browser: { headless: page(SHELL), visible: page(LISTING) } });
    expect(await climb(URL_, savedLadder({ maxRung: "visible" }, f.runner))).toMatchObject({ kind: "ok", rung: "visible" });
    expect(f.browserOpens()[1]).toEqual(expect.arrayContaining(["--headed", "--profile", BROWSER_PROFILE]));
  });

  test("the visible rung opens a headed window on the given profile and reads robots.txt once", async () => {
    const f = fakeRunner({ plain: new Error("timeout"), browser: { visible: page(LISTING) } });
    expect(await climb(URL_, { maxRung: "visible", runner: f.runner, profileDir: "C:/p" })).toMatchObject({ kind: "ok", rung: "visible" });
    expect(f.browserOpens()[1]).toEqual(expect.arrayContaining(["--headed", "--profile", "C:/p"]));
    expect(f.calls.filter((c) => c[0] === PYTHON)).toHaveLength(1);
  });

  // The SNB-read-Elm case: the visible rung opened one site and read a page from the site before it.
  test("a page from another site is an error, not ok", async () => {
    const elm = { status: 200, finalUrl: "https://career.elm.sa/elm/search/", html: LISTING };
    const f = fakeRunner({ plain: page(SHELL), browser: { visible: elm } });
    expect(await climb(URL_, { maxRung: "visible", runner: f.runner, profileDir: "C:/p" })).toMatchObject({
      kind: "error",
      rung: "visible",
      message: expect.stringContaining("career.elm.sa"),
    });
  });

  test("a browser that restarted after open is an error, even on the right site", async () => {
    const f = fakeRunner({ plain: page(SHELL), browser: { visible: page(LISTING) }, relaunched: true });
    expect(await climb(URL_, { maxRung: "visible", runner: f.runner, profileDir: "C:/p" })).toMatchObject({ kind: "error", rung: "visible" });
  });

  // Each case leaves only the other session's daemon running. The visible rung matters most: a browser left on the
  // persistent profile holds its lock, and every later visible page fails until that browser ends.
  test.each([
    ["a read that ends normally", {}],
    ["a daemon replaced mid-page", { relaunched: true }],
    ["a close that cannot reach its daemon", { close: "unreachable" }],
    ["a close that times out", { close: "timeout" }],
    ["a daemon replaced mid-page and a close that cannot reach the new one", { relaunched: true, close: "unreachable" }],
  ] as const)("%s leaves no browser of the ladder running", async (_name, script) => {
    for (const maxRung of ["headless", "visible"] as const) {
      const f = fakeRunner({ plain: page(SHELL), browser: { headless: page(SHELL), visible: page(LISTING) }, ...script });
      await climb(URL_, { maxRung, runner: f.runner, profileDir: "C:/p" });
      expect([...f.running]).toEqual([OTHER_DAEMON]);
    }
  });

  test("every browser command tells its daemon to end itself when left idle", async () => {
    const f = fakeRunner({ plain: page(SHELL), browser: { headless: page(SHELL), visible: page(LISTING) } });
    await climb(URL_, { maxRung: "visible", runner: f.runner, profileDir: "C:/p" });
    const commands = f.calls.filter((c) => c[0] === "agent-browser" && !c.includes("close"));
    expect(commands).toHaveLength(6);
    for (const c of commands) expect(c).toContain("--idle-timeout");
  });

  test.each([
    ["a same-site redirect", "https://www.example.sa/en/jobs", undefined],
    ["a cross-site redirect that open reported", "https://example.taleo.net/careers", "https://example.taleo.net/careers"],
  ])("%s still reads ok", async (_name, finalUrl, landed) => {
    const f = fakeRunner({ plain: page(SHELL), browser: { visible: { status: 200, finalUrl, html: LISTING } }, landed });
    expect(await climb(URL_, { maxRung: "visible", runner: f.runner, profileDir: "C:/p" })).toMatchObject({ kind: "ok", rung: "visible", finalUrl });
  });

  test("every browser session it opens is closed, under its ladder-<host> name", async () => {
    const f = fakeRunner({ plain: page(SHELL) });
    expect(await climb(URL_, { maxRung: "headless", runner: f.runner })).toMatchObject({ kind: "error", rung: "headless" });
    const closes = f.calls.filter((c) => c.includes("close"));
    expect(closes).toEqual([["agent-browser", "--session", "ladder-careers-example-sa", "close"]]);
  });
});

describe("climb with a robots override", () => {
  const SINCE = "2026-11-30T09:00:00.000Z";
  const overrideFor = (careersUrl: string) => ({ since: SINCE, covers: [careersUrl] });
  const REASON = "DISALLOWED for * - do not retry";

  test("off: a robots disallow still skips the browser rungs", async () => {
    const f = fakeRunner({ plain: page("", 403), robots: 1, browser: { headless: page(LISTING) } });
    expect(await climb(URL_, { maxRung: "headless", runner: f.runner })).toEqual({ kind: "robots_disallowed", url: URL_, reason: REASON });
    expect(f.browserOpens()).toEqual([]);
  });

  test("on: the browser rung opens the page and the outcome says robots was overridden", async () => {
    const f = fakeRunner({ plain: page("", 403), robots: 1, browser: { headless: page(LISTING) } });
    const out = await climb(URL_, { maxRung: "headless", runner: f.runner, robotsOverride: overrideFor("https://careers.example.sa/") });
    expect(out).toMatchObject({ kind: "ok", rung: "headless", robotsOverridden: { reason: REASON, since: SINCE } });
    expect(f.browserOpens()).toHaveLength(1);
  });

  test("on: plain fetch still sends the honest User-Agent and carries no override flag", async () => {
    const f = fakeRunner({ plain: page(LISTING), robots: 1 });
    const out = await climb(URL_, { maxRung: "headless", runner: f.runner, robotsOverride: overrideFor(URL_) });
    expect(out).toEqual({ kind: "ok", rung: "plain", html: LISTING, finalUrl: URL_ });
    expect(f.headers[0]!["User-Agent"]).toBe(USER_AGENT);
  });

  test.each([
    ["another company's site", "https://careers.other.sa/jobs"],
    ["another board on the same ATS host", "https://careers.example.sa/jobsboard"],
  ])("on for company A does not cover %s", async (_name, otherUrl) => {
    const f = fakeRunner({ plain: page("", 403), robots: 1, browser: { headless: page(LISTING) } });
    const out = await climb(otherUrl, { maxRung: "headless", runner: f.runner, robotsOverride: overrideFor(URL_) });
    expect(out).toEqual({ kind: "robots_disallowed", url: otherUrl, reason: REASON });
    expect(f.browserOpens()).toEqual([]);
  });

  test("on: a captcha still ends the climb before the visible window", async () => {
    const f = fakeRunner({ plain: page(SHELL), robots: 1, browser: { headless: page(CAPTCHA), visible: page(LISTING) } });
    const out = await climb(URL_, { maxRung: "visible", runner: f.runner, profileDir: "C:/p", robotsOverride: overrideFor(URL_) });
    expect(out).toEqual({ kind: "captcha", rung: "headless", url: URL_, robotsOverridden: { reason: REASON, since: SINCE } });
    expect(f.browserOpens()).toHaveLength(1);
  });

  test("on: an allowed page carries no override flag", async () => {
    const f = fakeRunner({ plain: page("", 403), browser: { headless: page(LISTING) } });
    const out = await climb(URL_, { maxRung: "headless", runner: f.runner, robotsOverride: overrideFor(URL_) });
    expect(out).toMatchObject({ kind: "ok", rung: "headless" });
    expect(out).not.toHaveProperty("robotsOverridden");
  });
});

describe("detectors", () => {
  test.each([
    ["Cloudflare challenge", CF_CHALLENGE],
    ["reCAPTCHA checkbox frame", `<iframe src="https://www.google.com/recaptcha/api2/anchor?k=x&size=normal"></iframe>${LISTING}`],
    ["hCaptcha widget", `<div class="h-captcha" data-sitekey="x"></div>${LISTING}`],
    ["Turnstile frame", `<iframe src="https://challenges.cloudflare.com/cdn-cgi/challenge-platform/turnstile"></iframe>`],
    ["human check text", `<p>Please verify you are a human to continue.</p>`],
    ["captcha script on an empty page", `<script src="https://www.google.com/recaptcha/api.js"></script>`],
  ])("captcha: %s", (_name, html) => {
    expect(hasCaptcha(html)).toBe(true);
  });

  test.each([
    ["invisible reCAPTCHA v3 on a listing", `<script src="https://www.google.com/recaptcha/api.js?render=k"></script><iframe src="https://www.google.com/recaptcha/api2/anchor?k=x&size=invisible"></iframe>${LISTING}`],
    ["invisible reCAPTCHA response field on a listing", `<textarea name="g-recaptcha-response" class="g-recaptcha-response" style="display: none"></textarea>${LISTING}`],
    ["Cloudflare bot script on a listing", `<script src="/cdn-cgi/challenge-platform/scripts/jsd/main.js"></script>${LISTING}`],
    // Seen on a bank's job page (read plain, 79 KB): the whole posting, and a reCAPTCHA checkbox widget for the sign-in form.
    ["reCAPTCHA widget of a sign-in form on a page that holds a whole posting", `<div class="c g-recaptcha" data-sitekey="k" data-callback="done"></div><html><body><h1>Branch Teller</h1>${"<p>The role serves customers at the branch and handles cash.</p>".repeat(40)}</body></html>`],
  ])("not a captcha: %s", (_name, html) => {
    expect(hasCaptcha(html)).toBe(false);
  });

  test.each([
    [page("", 401), { kind: "blocked", reason: "status", status: 401 }],
    [page("x", 429), { kind: "blocked", reason: "status", status: 429 }],
    [page(`<h1>Access Denied</h1><p>You don't have permission.</p><p>Reference #18.1234</p>${LISTING}`), { kind: "blocked", reason: "waf" }],
    [page(`<p>Request unsuccessful. Incapsula incident ID: 123</p>${LISTING}`), { kind: "blocked", reason: "waf" }],
    [page(SHELL), { kind: "blocked", reason: "thin" }],
    [page(LISTING, 404), { kind: "error", message: "HTTP 404" }],
    [page(LISTING, null), { kind: "ok" }],
  ])("judgePage %#", (p, verdict) => {
    expect(judgePage(p)).toEqual(verdict as ReturnType<typeof judgePage>);
  });

  test("job links need a job word and an id, counted once each", () => {
    expect(jobLinks(LISTING + `<a href="/job/Riyadh-Data-Analyst/10012345/">again</a>`, URL_).size).toBe(2);
  });

  test("on a jobs host the path needs only a full id, so Ashby and Lever boards list their postings", () => {
    const board = `<a href="/acme/c91018c7-8c82-4c05-83e3-821ae9ade49c">Software Engineer</a><a href="/acme">All jobs</a><a href="/acme/2024">News</a>`;
    expect([...jobLinks(board, "https://jobs.ashbyhq.com/acme")]).toEqual(["https://jobs.ashbyhq.com/acme/c91018c7-8c82-4c05-83e3-821ae9ade49c"]);
    expect(jobLinks(board, "https://jobs.lever.co/acme").size).toBe(1);
    expect(jobLinks(board, "https://www.acme.sa/acme").size).toBe(0);
  });
});
