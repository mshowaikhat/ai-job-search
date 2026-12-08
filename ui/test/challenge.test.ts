// A check a page runs in the background is not a captcha. It is told apart from a widget that asks a person to act, the
// retry reads the page that was flagged and never searches again from the name, and the Companies row says what to do.
// The pages are saved in test/fixtures/challenge (the first two as the sites served them to a plain request, the others
// as small stand-ins), and nothing here touches the network or opens a window: the browser is a fake.
import { describe, expect, test } from "bun:test";
import type { SourceRun } from "../server/db/index.ts";
import { discover, needsVisibleOf, type Discovery } from "../server/discover/discover.ts";
import { blockOf } from "../server/discover/company.ts";
import { BLOCK_ERROR, failureWhat, needsVisibleError } from "../server/discover/failure.ts";
import { challengeOf, judgePage } from "../server/fetch/detect.ts";
import { readList } from "../server/fetch/list.ts";
import { healthOf } from "../server/health.ts";
import { MESSAGES } from "../src/messages/index.ts";
import { PROBLEMS, rowState } from "../src/companies/model.ts";
import { answerOf, findCompany, readFlagged } from "../scripts/setup_companies.ts";
import { CAPTCHA, CF_CHALLENGE, fakeWeb, html, RECAPTCHA, TURNSTILE_SHELL } from "./fake_web.ts";

const JOBS = `<a href="/job/Riyadh-Analyst/10012345/">Analyst</a><a href="/job/Jeddah-Engineer/10012346/">Engineer</a>`;

describe("telling a background check from a captcha", () => {
  test.each([
    ["stc Channels: an app shell that loads Turnstile with render=explicit", TURNSTILE_SHELL, "background"],
    ["Sipchem: Cloudflare's managed challenge, 'Just a moment'", CF_CHALLENGE, "background"],
    ["a 'Checking your browser' interstitial", `<html><body><h1>Checking your browser before accessing the site.</h1></body></html>`, "background"],
    ["a Turnstile widget that shows only when it must", `<div class="cf-turnstile" data-sitekey="k" data-appearance="interaction-only"></div>`, "background"],
    ["a reCAPTCHA checkbox gate", RECAPTCHA, "interactive"],
    ["an hCaptcha gate", CAPTCHA, "interactive"],
    ["a Turnstile widget that waits for a click", `<main><p>Confirm to continue.</p><div class="cf-turnstile" data-sitekey="k"></div></main>`, "interactive"],
    ["a press-and-hold gate", `<div id="px-captcha"></div>`, "interactive"],
    ["a 'verify you are human' line with no Cloudflare page behind it", `<p>Please verify you are a human to continue.</p>`, "interactive"],
    ["a plain listing", html(JOBS), null],
  ])("%s", (_name, page, kind) => {
    expect(challengeOf(page)).toBe(kind as ReturnType<typeof challengeOf>);
  });

  test("the judge calls the first a request for a real browser and the second a captcha, whatever the status", () => {
    const at = (page: string, status: number) => judgePage({ status, finalUrl: "https://x.sa/", html: page });
    expect(at(CF_CHALLENGE, 403)).toEqual({ kind: "needs_visible" });
    expect(at(TURNSTILE_SHELL, 200)).toEqual({ kind: "needs_visible" });
    expect(at(RECAPTCHA, 200)).toEqual({ kind: "captcha" });
    expect(at(CAPTCHA, 403)).toEqual({ kind: "captcha" });
  });
});

// Both sites answer the plain request and the hidden browser with the check, and the window a person can see with the
// careers page.
const STC = "https://career.channels.com.sa/";
const site = (url: string) => ({ [url]: { plain: url === STC ? TURNSTILE_SHELL : CF_CHALLENGE, status: url === STC ? 200 : 403, browser: url === STC ? TURNSTILE_SHELL : CF_CHALLENGE, visible: html(`<title>Careers</title>${JOBS}`) } });

describe("a page that needs a window the person can see", () => {
  test("with only the hidden browser allowed, discovery ends on the page with a reason of its own, and no window opens", async () => {
    const web = fakeWeb(site(STC));
    const d = await discover({ url: STC }, { runner: web.runner, maxRung: "headless" });
    expect(d.method).toEqual({ kind: "none" });
    expect(needsVisibleOf(d)).toBe(STC);
    expect(d.trail.at(-1)).toMatchObject({ url: STC, result: "needs_visible" });
    expect(d.captcha).toBeUndefined();
    expect(web.opened).toEqual([STC]);
  });

  test("setup reports it as needsVisible, not captcha and not 'not found', with the page's own address", async () => {
    const web = fakeWeb(site(STC));
    const found = await findCompany("stc Channels", [], async () => discover({ url: STC }, { runner: web.runner, maxRung: "headless" }));
    const out = answerOf(["stc Channels"], [found]);
    expect(out.captcha).toEqual([]);
    expect(out.notFollowed).toEqual([]);
    expect(out.follow).toEqual([]);
    expect(out.needsVisible).toEqual([{
      name: "stc Channels", url: STC, reason: "its careers page checks for a real browser",
      retry: `./ui/scripts/bunrun.cmd scripts/setup_companies.ts --json --visible-url "${STC}" "stc Channels"`,
    }]);
  });

  test("the retry reads the flagged page in the window and never searches again from the name", async () => {
    const web = fakeWeb(site(STC));
    const search = (): never => { throw new Error("the retry must not search from the name"); };
    const r = await readFlagged("stc Channels", STC, [], (url) =>
      discover({ url }, { runner: web.runner, maxRung: "visible", minRung: "visible", profileDir: "p", search }));
    expect(r).toMatchObject({ name: "stc Channels", careersUrl: STC });
    // Only the flagged page was asked for, and only in the visible window: no plain request, no search page, no other site.
    expect(web.fetched).toEqual([]);
    expect(web.opened).toEqual([STC]);
  });

  test("the retry keeps a doubt the first find had, so the site is still asked about", async () => {
    const web = fakeWeb(site(STC));
    const r = await readFlagged("stc Channels", STC, ["STC Group"], (url) => discover({ url }, { runner: web.runner, maxRung: "visible", minRung: "visible", profileDir: "p" }));
    expect(r).toMatchObject({ careersUrl: STC, doubt: ["STC Group"] });
    expect(answerOf(["stc Channels"], [r]).confirm).toEqual([expect.objectContaining({ name: "stc Channels", doubt: ["STC Group"] })]);
  });

  test("a check still standing in the window is a captcha: the real flow, handed to the person", async () => {
    const web = fakeWeb({ [STC]: { plain: CF_CHALLENGE, status: 403, browser: CF_CHALLENGE } });
    const r = await readFlagged("Acme", STC, [], (url) => discover({ url }, { runner: web.runner, maxRung: "visible", minRung: "visible", profileDir: "p" }));
    expect(r).toMatchObject({ captcha: STC });
  });

  test("the retry after a passed captcha opens only the flagged page in the window, with no search and no other site", async () => {
    const GATE = "https://careers.qamarlighting.sa/jobs";
    const pages = { [GATE]: { plain: CAPTCHA, browser: CAPTCHA, visible: html(`<title>Qamar Lighting</title>${JOBS}`) } };
    const first = fakeWeb(pages);
    const flagged = await findCompany("Qamar Lighting", [], async () => discover({ url: GATE }, { runner: first.runner, maxRung: "headless" }));
    const entry = answerOf(["Qamar Lighting"], [flagged]).captcha[0]!;
    expect(entry.retry).toBe(`./ui/scripts/bunrun.cmd scripts/setup_companies.ts --json --visible-url "${GATE}" "Qamar Lighting"`);
    // The retry command's own read, as main() runs it.
    const again = fakeWeb(pages);
    const search = (): never => { throw new Error("the retry must not search from the name"); };
    const r = await readFlagged("Qamar Lighting", entry.url, [], (url) =>
      discover({ url }, { runner: again.runner, maxRung: "visible", minRung: "visible", profileDir: "p", search }));
    expect(r).toMatchObject({ careersUrl: GATE });
    expect(again.fetched).toEqual([]);
    expect(again.opened).toEqual([GATE]);
  });

  test("a captcha with a doubt carries it into its retry", async () => {
    const found = { name: "Qamar", captcha: "https://qamar.sa/", reason: "x", doubt: ["Qamar Group"] };
    expect(answerOf(["Qamar"], [found]).captcha[0]!.retry).toBe(
      './ui/scripts/bunrun.cmd scripts/setup_companies.ts --json --visible-url "https://qamar.sa/" --doubt "Qamar Group" "Qamar"');
  });

  test("a real captcha keeps its own outcome and commands", async () => {
    const web = fakeWeb({ "https://qamar.sa/": { plain: CAPTCHA } });
    const found = await findCompany("Qamar", [], async () => discover({ url: "https://qamar.sa/" }, { runner: web.runner, maxRung: "headless" }));
    const out = answerOf(["Qamar"], [found]);
    expect(out.needsVisible).toEqual([]);
    expect(out.captcha).toEqual([expect.objectContaining({ url: "https://qamar.sa/", retry: './ui/scripts/bunrun.cmd scripts/setup_companies.ts --json --visible-url "https://qamar.sa/" "Qamar"' })]);
  });
});

describe("the check after setup", () => {
  const SIPCHEM = "https://sipchem.com/en/careers/";

  test("with Browser window set to never open one, the read ends as needs_visible and no window opens", async () => {
    const web = fakeWeb(site(SIPCHEM));
    const read = await readList(SIPCHEM, { runner: web.runner, maxRung: "headless" });
    expect(read.outcome).toMatchObject({ kind: "needs_visible", url: SIPCHEM });
    expect(read.how.steps.map((s) => [s.rung, s.code])).toEqual([["plain", "needs_visible"], ["headless", "needs_visible"], ["visible", "not_allowed"]]);
    expect(web.opened.length).toBe(1);
  });

  test("with the window allowed, the visible rung reads the list as it does for any blocked page", async () => {
    const web = fakeWeb(site(SIPCHEM));
    const read = await readList(SIPCHEM, { runner: web.runner, maxRung: "visible", profileDir: "p" });
    expect(read.found).toBe("visible");
    expect(read.anchors).toHaveLength(2);
  });

  test("the row says it in plain words with the next step, and offers Settings first", () => {
    const error = needsVisibleError(SIPCHEM);
    expect(error.startsWith(BLOCK_ERROR.needs_visible)).toBe(true);
    expect(blockOf(error)).toBe("needs_visible");
    expect(failureWhat(error)).toEqual({ kind: "needs_visible", status: null });
    const run: SourceRun = { id: 1, source: "company:Sipchem", startedAt: "2026-12-01T08:00:00.000Z", outcome: "error", error };
    const health = healthOf({ startUrl: SIPCHEM, method: { kind: "list", url: SIPCHEM, vendor: null }, foundAt: run.startedAt, trail: [], rung: null }, [run]);
    expect(health).toMatchObject({ state: "blocked", why: "needs_visible" });
    const company = { name: "Sipchem", health, source: { linkedin: false }, inbox: 0 } as never;
    const state = rowState(company, { refresh: null, tasks: [] });
    expect(state).toMatchObject({ kind: "problem", problem: "needs_visible" });
    expect(PROBLEMS.needs_visible.fixes[0]).toBe("settings");
    // Line two says what is wrong; the setting that fixes it is the row's action, and its words sit behind the line.
    expect(MESSAGES.en["companies.problem.needs_visible"]).toBe("Its careers page shows its jobs only in a window you can see");
    expect(MESSAGES.en["companies.problem.needs_visible.how"]).toBe('In Settings, set Browser window to "Open one when needed".');
    expect(MESSAGES.ar["companies.problem.needs_visible.how"]).toContain("افتح نافذة عند الحاجة");
  });

  test("a discovery read back from the database still names the page that needs the window", () => {
    const d: Pick<Discovery, "method" | "trail"> = { method: { kind: "none" }, trail: [{ url: SIPCHEM, depth: 0, result: "needs_visible" }] };
    expect(needsVisibleOf(d)).toBe(SIPCHEM);
  });
});
