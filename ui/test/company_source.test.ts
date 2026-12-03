import { expect, test } from "bun:test";
import { getCompanySource, open, setCompanySource, sourceRuns, type JobInput } from "../server/db/index.ts";
import type { Method } from "../server/discover/ats.ts";
import { followedSource, type CompanyDeps } from "../server/discover/company.ts";
import type { Discovery } from "../server/discover/discover.ts";
import type { Outcome, RobotsOverride, Rung } from "../server/fetch/ladder.ts";
import { parsePreferences, type Preferences } from "../server/prefs.ts";
import { refreshSource, type SourceResult } from "../server/refresh.ts";
import { html, listRead } from "./fake_web.ts";

const NO_FILTERS = (parsePreferences({}) as { ok: true; prefs: Preferences }).prefs;
const ACME = { name: "Acme", careersUrl: "https://www.acme.sa/careers", robotsOverride: null };
const READER: Method = { kind: "reader", vendor: "oracle", board: "acme.fa.ocs.oraclecloud.com/CX_1", url: "https://acme.fa.ocs.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_1/jobs" };
const LIST: Method = { kind: "list", url: "https://jobs.acme.sa/search/", vendor: null };
const LIST_PAGE = html(`<a href="/job/Riyadh-Analyst/2001/">Analyst</a><a href="/job/Jeddah-Engineer/2002/">Engineer</a>`);

const posting = (n: number): JobInput => ({ source: "ats-search", url: `https://acme.fa.ocs.oraclecloud.com/job/${n}`, title: `Role ${n}`, company: null });

// Discovery and reading answer from scripts, one entry per call.
function deps(found: Method[], reads: SourceResult[], pages: Record<string, Outcome> = {}) {
  const starts: string[] = [];
  const overrides: (RobotsOverride | null)[] = [];
  const listStarts: (Rung | null)[] = [];
  const d: CompanyDeps = {
    async discover(start, robotsOverride) {
      starts.push("url" in start ? start.url : start.name);
      overrides.push(robotsOverride);
      const method = found.shift() ?? { kind: "none" };
      return { method, trail: [{ url: ACME.careersUrl, depth: 0, result: "ok", jobLinks: 0 }] } satisfies Discovery;
    },
    readReader: async () => reads.shift() ?? { kind: "error", message: "script ran out" },
    readList: async (url, robotsOverride, start) => {
      overrides.push(robotsOverride);
      listStarts.push(start);
      return listRead(pages[url] ?? { kind: "error", rung: "plain", message: "HTTP 404" });
    },
  };
  return { d, starts, overrides, listStarts };
}

test("the first refresh discovers the source, stores it, and reads through it", async () => {
  const store = open(":memory:");
  const { d, starts } = deps([READER], [{ kind: "ok", postings: [posting(1), posting(2)] }]);
  const report = await refreshSource(store, followedSource(store, ACME, d), NO_FILTERS);

  expect(report).toMatchObject({ source: "company:Acme", outcome: "ok", fetched: 2, needsAttention: false, rediscovered: false });
  expect(starts).toEqual([ACME.careersUrl]);
  expect(getCompanySource(store, "Acme")).toMatchObject({ startUrl: ACME.careersUrl, method: READER, trail: [{ result: "ok" }] });
});

test("a later refresh uses the stored method without discovering again", async () => {
  const store = open(":memory:");
  const { d, starts } = deps([READER], [{ kind: "ok", postings: [posting(1)] }, { kind: "ok", postings: [posting(1), posting(3)] }]);
  const source = followedSource(store, ACME, d);
  await refreshSource(store, source, NO_FILTERS);
  expect(await refreshSource(store, source, NO_FILTERS)).toMatchObject({ outcome: "ok", fetched: 2, new: 1 });
  expect(starts).toHaveLength(1);
});

test("a broken source is found again from the start URL, and the run reads the new one", async () => {
  const store = open(":memory:");
  const { d, starts } = deps([READER, LIST], [{ kind: "ok", postings: [posting(1)] }, { kind: "ok", postings: [] }], {
    [LIST.url]: { kind: "ok", rung: "headless", html: LIST_PAGE, finalUrl: LIST.url },
  });
  const source = followedSource(store, ACME, d);
  await refreshSource(store, source, NO_FILTERS);

  const report = await refreshSource(store, source, NO_FILTERS);
  expect(report).toMatchObject({ outcome: "ok", fetched: 2, new: 2, rediscovered: true, needsAttention: false });
  expect(starts).toEqual([ACME.careersUrl, ACME.careersUrl]);
  expect(getCompanySource(store, "Acme")!.method).toEqual(LIST);
  expect(sourceRuns(store, "company:Acme").map((r) => r.outcome === "ok" && r.fetched)).toEqual([1, 2]);
});

test("a doubt about whose site the link is survives a rediscovery from the same link", async () => {
  const store = open(":memory:");
  const doubt = { url: READER.url, depth: 0, result: "name_unsure" as const, names: ["Other Co"] };
  setCompanySource(store, "Acme", { startUrl: ACME.careersUrl, method: READER, trail: [doubt] });
  const { d } = deps([LIST], [{ kind: "error", message: "fetch_error" }], { [LIST.url]: { kind: "ok", rung: "plain", html: LIST_PAGE, finalUrl: LIST.url } });
  const source = followedSource(store, ACME, d);
  await refreshSource(store, source, NO_FILTERS);
  expect(getCompanySource(store, "Acme")).toMatchObject({ method: LIST, trail: [doubt, { result: "ok" }] });
});

test("rediscovery that finds nothing keeps the old method and leaves the company flagged", async () => {
  const store = open(":memory:");
  const { d } = deps([READER, { kind: "none" }], [{ kind: "ok", postings: [posting(1)] }, { kind: "error", message: "fetch_error" }]);
  const source = followedSource(store, ACME, d);
  await refreshSource(store, source, NO_FILTERS);

  expect(await refreshSource(store, source, NO_FILTERS)).toMatchObject({ outcome: "error", rediscovered: false, needsAttention: true });
  expect(getCompanySource(store, "Acme")!.method).toEqual(READER);
});

test("a company discovery could not place needs attention, with /add-ats as the next step", async () => {
  const store = open(":memory:");
  const { d, starts } = deps([{ kind: "none" }], []);
  const report = await refreshSource(store, followedSource(store, ACME, d), NO_FILTERS);
  expect(report).toMatchObject({ outcome: "error", needsAttention: true, rediscovered: false });
  expect(report.outcome === "error" && report.error).toBe("no job list found for Acme after 1 page; run /add-ats for Acme");
  expect(starts).toHaveLength(1);
});

test("a list source stores each linked posting under the company", async () => {
  const store = open(":memory:");
  const { d } = deps([LIST], [], { [LIST.url]: { kind: "ok", rung: "plain", html: LIST_PAGE, finalUrl: LIST.url } });
  expect(await refreshSource(store, followedSource(store, ACME, d), NO_FILTERS)).toMatchObject({ outcome: "ok", fetched: 2, new: 2 });
  const titles = store.db.query<{ title: string; name: string }, []>("SELECT j.title, c.name FROM jobs j JOIN companies c ON c.id = j.company_id ORDER BY j.title").all();
  expect(titles).toEqual([{ title: "Analyst", name: "Acme" }, { title: "Engineer", name: "Acme" }]);
});

test("a changed careers URL starts discovery over", async () => {
  const store = open(":memory:");
  const first = deps([READER], [{ kind: "ok", postings: [posting(1)] }]);
  await refreshSource(store, followedSource(store, ACME, first.d), NO_FILTERS);
  const moved = { ...ACME, careersUrl: "https://www.acme.sa/en/join" };
  const second = deps([LIST], [], { [LIST.url]: { kind: "ok", rung: "plain", html: LIST_PAGE, finalUrl: LIST.url } });
  await refreshSource(store, followedSource(store, moved, second.d), NO_FILTERS);
  expect(second.starts).toEqual([moved.careersUrl]);
  expect(getCompanySource(store, "Acme")).toMatchObject({ startUrl: moved.careersUrl, method: LIST });
});

test("a company's robots override reaches both discovery and the list climb", async () => {
  const store = open(":memory:");
  const robotsOverride = { since: "2026-11-30T09:00:00.000Z", covers: [ACME.careersUrl, LIST.url] };
  const { d, overrides } = deps([LIST], [], { [LIST.url]: { kind: "ok", rung: "headless", html: LIST_PAGE, finalUrl: LIST.url } });
  expect(await refreshSource(store, followedSource(store, { ...ACME, robotsOverride }, d), NO_FILTERS)).toMatchObject({ outcome: "ok", fetched: 2 });
  expect(overrides).toEqual([robotsOverride, robotsOverride]);
});
