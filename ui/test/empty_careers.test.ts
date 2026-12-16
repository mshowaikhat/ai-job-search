// A careers page that says it has no jobs ("Sorry, no posted jobs yet", seen on a Bayt-platform page) is a list that is
// empty right now, not "no job list found": discovery keeps the page, every look reads it alone, and the row says so calmly.
import { expect, test } from "bun:test";
import { getCompanySource, open, sourceRuns } from "../server/db/index.ts";
import { discover } from "../server/discover/discover.ts";
import { followedSource, type CompanyDeps } from "../server/discover/company.ts";
import { emptyStatement } from "../server/fetch/detect.ts";
import { readList } from "../server/fetch/list.ts";
import { followedViews, healthOf } from "../server/health.ts";
import { parsePreferences, type Preferences } from "../server/prefs.ts";
import { needsAttention, refreshSource } from "../server/refresh.ts";
import { fakeWeb, html, SHELL } from "./fake_web.ts";

const CAREERS = "https://careers.acme.sa/en/";
const NAV = `<nav><a href="/en/about">About us</a><a href="/en/life">Life at Acme</a><a href="/en/jobs">Jobs</a></nav>`;
// What the Bayt-platform page looked like: a menu, then one line.
const EMPTY_PAGE = html(`${NAV}<div class="list"><h2>Open positions</h2><p>Sorry, no posted jobs yet</p></div>`);
const NO_FILTERS = (parsePreferences({}) as { ok: true; prefs: Preferences }).prefs;

test.each([
  ["Sorry, no posted jobs yet", true],
  ["There are currently no open positions.", true],
  ["No vacancies at the moment", true],
  ["We do not have any open roles right now", true],
  ["لا توجد وظائف حاليا", true],
  ["لا توجد وظائف شاغرة في الوقت الحالي", true],
  ["لا يوجد شواغر", true],
  ["No results found", false],
  ["Search jobs by title or place", false],
  ["Filter: no experience needed", false],
  // A sentence in a paragraph is not the page's statement.
  [`${"Our teams are growing across the Kingdom and we like to hear from people. ".repeat(3)}We have no vacancies in Dubai.`, false],
])("an empty-list statement is found: %s", (text, found) => {
  expect(emptyStatement(`<html><body>${NAV}<div><p>${text}</p></div></body></html>`) !== null).toBe(found);
});

// A job system's search answers an empty list with a line of its own, in English or Arabic. A plain page may say the same
// before its script fills the list in, so these count only on a page the browser rendered. A filter's own search box
// ("No results found for \"\"") is no such line.
test.each([
  ["No Results Found", true],
  ["No results found.", true],
  ["Sorry, no results found", true],
  ["لا توجد نتائج", true],
  ["لم يتم العثور على نتائج", true],
  ['No results found for ""', false],
  ["No results found for Riyadh, try another city", false],
])("a rendered list's no-results line counts as empty: %s", (text, found) => {
  const page = `<html><body>${NAV}<div><p>${text}</p></div></body></html>`;
  expect(emptyStatement(page, true) !== null).toBe(found);
  expect(emptyStatement(page)).toBeNull();
});

test("a job system list that renders No Results Found is an empty list, read in the browser", async () => {
  const rendered = html(`${NAV}<aside><h4>Location</h4><p>No Results Found</p><h4>Company</h4><p>No results found for ""</p></aside><main><p>No Results Found</p></main>`);
  const web = fakeWeb({ [CAREERS]: { plain: SHELL, browser: rendered } });
  const read = await readList(CAREERS, { runner: web.runner, maxRung: "headless" });
  expect(read.anchors).toEqual([]);
  expect(read.found).toBe("headless");
  expect(read.how.empty).toBe(true);
  const d = await discover({ url: CAREERS }, { runner: fakeWeb({ [CAREERS]: { plain: SHELL, browser: rendered } }).runner, maxRung: "headless", sessionPrefix: "empty-test" });
  expect(d.method).toEqual({ kind: "list", url: CAREERS, vendor: null });
  expect(d.trail.at(-1)).toMatchObject({ result: "ok", empty: true });
});

test("a plain page that says No Results Found is opened in the browser, where its jobs may appear", async () => {
  const jobs = `<a href="/en/jobs/2001">Data Analyst</a><a href="/en/jobs/2002">Cloud Engineer</a>`;
  const web = fakeWeb({ [CAREERS]: { plain: html(`${NAV}<p>No Results Found</p>`), browser: html(`${NAV}${jobs}`) } });
  const read = await readList(CAREERS, { runner: web.runner, maxRung: "headless" });
  expect(read.anchors).toHaveLength(2);
  expect(read.how.empty).toBeUndefined();
});

test("the statement is read from visible text only, not from a script or a hidden template", () => {
  expect(emptyStatement(`<script>var m = "No vacancies"</script><template><p>no posted jobs</p></template><p>Hello</p>`)).toBeNull();
});

test("discovery keeps the careers page that says it lists no jobs, in one page, as an empty list", async () => {
  const web = fakeWeb({ [CAREERS]: { plain: EMPTY_PAGE } });
  const d = await discover({ url: CAREERS }, { runner: web.runner, maxRung: "headless", sessionPrefix: "empty-test" });
  expect(d.method).toEqual({ kind: "list", url: CAREERS, vendor: null });
  expect(d.trail).toHaveLength(1);
  expect(d.trail[0]).toMatchObject({ result: "ok", empty: true, jobLinks: 0 });
  expect(d.trail[0]!.note).toContain("no posted jobs yet");
  // The plain request was the whole answer: no browser was started to look again.
  expect(web.fetched).toEqual([CAREERS]);
  expect(web.opened).toEqual([]);
});

test("a page reached from the company's home that says it is empty ends the search there", async () => {
  const web = fakeWeb({
    "https://www.acme.sa/": { plain: html(`<a href="/careers">Careers</a><a href="/about">About</a>`) },
    "https://www.acme.sa/careers": { plain: EMPTY_PAGE.replace("Sorry, no posted jobs yet", "لا توجد وظائف حاليا") },
  });
  const d = await discover({ url: "https://www.acme.sa/" }, { runner: web.runner, maxRung: "headless", sessionPrefix: "empty-test" });
  expect(d.method).toEqual({ kind: "list", url: "https://www.acme.sa/careers", vendor: null });
  expect(d.trail.at(-1)).toMatchObject({ depth: 1, empty: true });
});

test("a page with no jobs and no such statement is still no job list found", async () => {
  const web = fakeWeb({ [CAREERS]: { plain: html(`${NAV}<p>Welcome to Acme.</p>`) }, "https://careers.acme.sa/en/jobs": { plain: SHELL } });
  const d = await discover({ url: CAREERS }, { runner: web.runner, maxRung: "plain", sessionPrefix: "empty-test" });
  expect(d.method).toEqual({ kind: "none" });
});

test("a page with jobs on it is a list even if some line says there are none in a place", async () => {
  const jobs = `<a href="/job/Riyadh-Analyst/2001/">Analyst</a><a href="/job/Jeddah-Engineer/2002/">Engineer</a>`;
  const web = fakeWeb({ [CAREERS]: { plain: html(`${NAV}<p>No vacancies in Dubai</p>${jobs}`) } });
  const read = await readList(CAREERS, { runner: web.runner, maxRung: "headless" });
  expect(read.anchors).toHaveLength(2);
  expect(read.how.empty).toBeUndefined();
});

test("reading an empty careers list is an empty read on the plain rung, saying so", async () => {
  const web = fakeWeb({ [CAREERS]: { plain: EMPTY_PAGE } });
  const read = await readList(CAREERS, { runner: web.runner, maxRung: "headless" });
  expect(read.outcome.kind).toBe("ok");
  expect(read.anchors).toEqual([]);
  expect(read.found).toBe("plain");
  expect(read.how).toMatchObject({ empty: true, pages: 1, steps: [{ rung: "plain", code: "found" }] });
  expect(web.opened).toEqual([]);
});

test("looks after the first do not discover again, and the row shows an empty list, not a problem", async () => {
  const store = open(":memory:");
  const web = fakeWeb({ [CAREERS]: { plain: EMPTY_PAGE } });
  let discoveries = 0;
  const deps: CompanyDeps = {
    discover: async (start) => {
      discoveries++;
      return discover(start, { runner: web.runner, maxRung: "headless", sessionPrefix: "empty-test" });
    },
    readReader: async () => ({ kind: "error", message: "no reader" }),
    readList: (url, _override, _start) => readList(url, { runner: web.runner, maxRung: "headless" }),
  };
  const acme = { name: "Acme", careersUrl: CAREERS, robotsOverride: null };
  const source = followedSource(store, acme, deps);
  for (let look = 0; look < 3; look++) await refreshSource(store, source, NO_FILTERS);
  expect(discoveries).toBe(1);
  expect(getCompanySource(store, "Acme")!.method).toEqual({ kind: "list", url: CAREERS, vendor: null });
  const runs = sourceRuns(store, "company:Acme");
  expect(runs.map((r) => r.outcome)).toEqual(["ok", "ok", "ok"]);
  expect(needsAttention(runs)).toBe(false);
  const [view] = followedViews(store, [{ name: "Acme", aliases: [], careersUrl: CAREERS, robotsOverride: null }], { inbox: [], linkedinOn: false });
  expect(view!.health).toMatchObject({ state: "empty" });
  // With LinkedIn on it is read beside the page, whatever the page did.
  const [withLinkedIn] = followedViews(store, [{ name: "Acme", aliases: [], careersUrl: CAREERS, robotsOverride: null }], { inbox: [], linkedinOn: true });
  expect(withLinkedIn!.source).toEqual({ why: "empty", careers: true, linkedin: true, optedOut: false });
});

test("a page that lists nothing and says nothing stays a page to look at", () => {
  const run = (how?: object) => [{ id: 1, source: "company:Acme", startedAt: "2026-12-03T08:00:00.000Z", outcome: "ok" as const, fetched: 0, new: 0, merged: 0, hidden: 0, ...(how && { how }) }];
  const source = { startUrl: CAREERS, method: { kind: "list" as const, url: CAREERS, vendor: null }, foundAt: "x", trail: [], rung: null };
  expect(healthOf(source, run() as never)).toMatchObject({ state: "needs_look", reason: "found_none" });
  expect(healthOf(source, run({ start: "plain", remembered: false, steps: [], empty: true }) as never)).toEqual({ state: "empty", checkedAt: "2026-12-03T08:00:00.000Z" });
});
