// Reading a job list page by page, and the one decision of which rung reads it, on made-up careers sites shaped like
// the ones the owner met: a list that fills in with JavaScript and shows ten jobs a page.
import { expect, test } from "bun:test";
import { claimedTotal, nextPages, readList } from "../server/fetch/list.ts";
import { howOf, readPage, rungOrder } from "../server/fetch/read.ts";
import { CAPTCHA, fakeWeb, html } from "./fake_web.ts";

const LIST = "https://careers.sample-bank.example/en/job-search-results/";

// A page of a list of `total` jobs that shows `size` of them, as a careers site renders it.
function listPage(page: number, { total, size = 10, says = true }: { total: number; size?: number; says?: boolean }): string {
  const from = (page - 1) * size;
  const jobs = Array.from({ length: Math.max(0, Math.min(size, total - from)) }, (_, i) => from + i + 1)
    .map((n) => `<article><a href="/en/saudi-arabia/jobs/analyst-${1000 + n}/">Analyst ${n}</a><p>Saudi Arabia</p></article>`)
    .join("");
  return html(`${says ? `<h2>We found ${total} jobs</h2>` : ""}${jobs}`);
}
// A page with a header, a footer and an empty app: it loads, and the jobs are not in it until a browser fills them in.
const NO_LIST = html(`<div id="root"></div>`);
const at = (page: number) => (page === 1 ? LIST : `${LIST}?page=${page}`);

// The plain fetch gets an empty shell and the browser gets the list, page by page.
function spa(total: number, opts: { size?: number; says?: boolean } = {}) {
  const size = opts.size ?? 10;
  const pages = Math.ceil(total / size);
  return fakeWeb(Object.fromEntries(Array.from({ length: pages }, (_, i) => [at(i + 1), { plain: NO_LIST, browser: listPage(i + 1, { total, ...opts }) }])));
}

const ALLOW = { maxRung: "headless" as const };

test("a page that states its total is read page by page until the total is reached", async () => {
  const web = spa(25);
  const read = await readList(LIST, { runner: web.runner, ...ALLOW });
  expect(read.anchors).toHaveLength(25);
  expect(read.how).toMatchObject({ pages: 3, claimed: 25, capped: null });
  expect(web.opened).toEqual([at(1), at(2), at(3)]);
});

test("a first page is not mistaken for the whole board", async () => {
  // The one-read behaviour this replaces: a single page of ten, though the page says 42.
  const web = spa(42);
  const read = await readList(LIST, { runner: web.runner, ...ALLOW });
  expect(read.anchors).toHaveLength(42);
});

test("a site that ignores the page number ends the list at the first repeat and says it read less than the page claims", async () => {
  const same = listPage(1, { total: 25 });
  const web = fakeWeb({ [LIST]: { plain: NO_LIST, browser: same }, [at(2)]: { plain: NO_LIST, browser: same } });
  const read = await readList(LIST, { runner: web.runner, ...ALLOW });
  expect(read.anchors).toHaveLength(10);
  expect(read.how).toMatchObject({ pages: 1, claimed: 25, capped: "partial" });
});

test("a list on Bayt's Talentera, whose robots.txt keeps tools off the search address's page numbers, is read on to its last page", async () => {
  // The owner's five-page list gave page one only: ?page=2 of the search address is disallowed, and the same list of
  // every place, /en/international/jobs/, takes the page number.
  const OPEN = "https://careers.sample-bank.example/en/international/jobs/";
  const bayt = (page: number) => listPage(page, { total: 45 }).replace("</body>", `<footer>POWERED BY a Product of Bayt.com</footer></body>`);
  const web = fakeWeb({
    [LIST]: { plain: NO_LIST, browser: bayt(1) },
    ...Object.fromEntries([2, 3, 4, 5].flatMap((n) => [[`${LIST}?page=${n}`, { plain: NO_LIST, disallowed: true }], [`${OPEN}?page=${n}`, { plain: NO_LIST, browser: bayt(n) }]])),
  });
  const read = await readList(LIST, { runner: web.runner, ...ALLOW });
  expect(read.anchors).toHaveLength(45);
  expect(read.how).toMatchObject({ pages: 5, claimed: 45, capped: null });
  expect(web.opened).toEqual([LIST, `${OPEN}?page=2`, `${OPEN}?page=3`, `${OPEN}?page=4`, `${OPEN}?page=5`]);
});

test("a list of exactly a page's worth with no stated total is flagged as maybe longer", async () => {
  const web = spa(10, { says: false });
  const read = await readList(LIST, { runner: web.runner, ...ALLOW });
  expect(read.anchors).toHaveLength(10);
  expect(read.how).toMatchObject({ pages: 1, claimed: null, capped: "round" });
});

test("a list of an odd length with no stated total is not flagged", async () => {
  const web = spa(7, { says: false });
  expect((await readList(LIST, { runner: web.runner, ...ALLOW })).how.capped).toBeNull();
});

test("the page budget stops a very long list and says so", async () => {
  const web = spa(100);
  const read = await readList(LIST, { runner: web.runner, ...ALLOW, maxPages: 3 });
  expect(read.anchors).toHaveLength(30);
  expect(read.how).toMatchObject({ pages: 3, claimed: 100, capped: "partial" });
});

test("the next pages are followed from the page's own links, with no number guessed", () => {
  const page = `<a href="/en/jobs/?page=1">1</a><a href="/en/jobs/?page=2">2</a><a href="/en/jobs/?page=3">3</a>`;
  expect(nextPages(page, "https://x.example/en/jobs/?page=1", false)).toEqual(["https://x.example/en/jobs/?page=2"]);
  expect(nextPages(`<link rel="next" href="/en/jobs/2">`, "https://x.example/en/jobs/", false)).toEqual(["https://x.example/en/jobs/2"]);
  expect(nextPages(`<a class="pg" href="/en/jobs/next-token-9">Next</a>`, "https://x.example/en/jobs/", false)).toEqual(["https://x.example/en/jobs/next-token-9"]);
  expect(nextPages(`<a href="https://ads.example/more" aria-label="Next page">x</a>`, "https://x.example/en/jobs/", false)).toEqual([]);
});

test("the page number is guessed only when the page says it lists more than it shows", () => {
  expect(nextPages("<p>nothing</p>", "https://x.example/en/jobs/", false)).toEqual([]);
  expect(nextPages("<p>nothing</p>", "https://x.example/en/jobs/", true)).toEqual(["https://x.example/en/jobs/?page=2"]);
  expect(nextPages("<p>nothing</p>", "https://x.example/en/jobs/?pageno=4", true)).toEqual(["https://x.example/en/jobs/?pageno=5"]);
});

test("a total is read from the words a careers page uses, in either script", () => {
  expect(claimedTotal("<h2>We found 25 jobs</h2>")).toBe(25);
  expect(claimedTotal("<p>Showing 1 - 10 of 1,204 results</p>")).toBe(1204);
  expect(claimedTotal("<p>42 jobs found</p>")).toBe(42);
  expect(claimedTotal("<p>تم العثور على ٣٧ وظيفة</p>")).toBe(37);
  expect(claimedTotal("<p>Join us. 10 reasons to work here.</p>")).toBeNull();
});

test("a plain fetch that shows the list is the whole read, and the reason is the first rung", async () => {
  const web = fakeWeb({ [LIST]: { plain: listPage(1, { total: 4 }) } });
  const read = await readList(LIST, { runner: web.runner, ...ALLOW });
  expect(read.anchors).toHaveLength(4);
  expect(read.found).toBe("plain");
  expect(read.how.steps).toEqual([{ rung: "plain", code: "found" }]);
  expect(howOf(read.how)).toEqual({ via: "plain", why: "first" });
  expect(web.opened).toEqual([]);
});

test("a plain fetch that loads without the list climbs to the browser, because the page needs JavaScript", async () => {
  const web = spa(4);
  const read = await readList(LIST, { runner: web.runner, ...ALLOW });
  expect(read.found).toBe("headless");
  expect(read.how.steps).toEqual([{ rung: "plain", code: "empty" }, { rung: "headless", code: "found" }]);
  expect(howOf(read.how)).toEqual({ via: "browser", why: "needs_js" });
});

test("a refused plain fetch climbs too, with a different reason", async () => {
  const web = fakeWeb({ [LIST]: { plain: listPage(1, { total: 4 }), status: 403, browser: listPage(1, { total: 4 }) } });
  const read = await readList(LIST, { runner: web.runner, ...ALLOW });
  expect(read.how.steps.map((s) => [s.rung, s.code])).toEqual([["plain", "blocked"], ["headless", "found"]]);
  expect(howOf(read.how)).toEqual({ via: "browser", why: "refused" });
});

test("the rung that worked last time is tried first, and the cheap ones only after it fails", async () => {
  expect(rungOrder("visible", "headless")).toEqual(["headless", "plain", "visible"]);
  expect(rungOrder("headless", "visible")).toEqual(["plain", "headless"]);
  expect(rungOrder("headless", null)).toEqual(["plain", "headless"]);

  const web = spa(4);
  const read = await readList(LIST, { runner: web.runner, ...ALLOW, start: "headless" });
  expect(web.fetched).toEqual([]);
  expect(read.how).toMatchObject({ start: "headless", remembered: true });
  expect(howOf(read.how)).toEqual({ via: "browser", why: "remembered" });

  // The browser no longer shows the list but a plain fetch does: the cheap rung gets its turn.
  const changed = fakeWeb({ [LIST]: { plain: listPage(1, { total: 4 }), browser: NO_LIST } });
  const again = await readList(LIST, { runner: changed.runner, ...ALLOW, start: "headless" });
  expect(again.anchors).toHaveLength(4);
  expect(again.how.steps.map((s) => [s.rung, s.code])).toEqual([["headless", "empty"], ["plain", "found"]]);
});

test("a list nothing shows is a loaded page with no jobs, not an error, and notes the visible rung was not allowed", async () => {
  const web = fakeWeb({ [LIST]: { plain: NO_LIST, browser: NO_LIST } });
  const read = await readList(LIST, { runner: web.runner, ...ALLOW });
  expect(read.anchors).toEqual([]);
  expect(read.found).toBeNull();
  expect(read.outcome.kind).toBe("ok");
  expect(read.how.steps.map((s) => [s.rung, s.code])).toEqual([["plain", "empty"], ["headless", "empty"], ["visible", "not_allowed"]]);
});

test("a captcha ends the climb and hands the page back", async () => {
  const web = fakeWeb({ [LIST]: { plain: CAPTCHA } });
  const read = await readPage(LIST, { runner: web.runner, ...ALLOW, worth: () => true });
  expect(read.outcome).toMatchObject({ kind: "captcha", rung: "plain" });
  expect(read.how.steps).toEqual([{ rung: "plain", code: "captcha", detail: LIST }]);
});

test("robots.txt stops the browser rungs", async () => {
  const web = fakeWeb({ [LIST]: { plain: NO_LIST, disallowed: true } });
  const read = await readPage(LIST, { runner: web.runner, ...ALLOW, worth: (p) => p.html.includes("Analyst") });
  expect(read.outcome.kind).toBe("robots_disallowed");
  expect(read.how.steps.map((s) => [s.rung, s.code])).toEqual([["plain", "empty"], ["headless", "robots"]]);
});
