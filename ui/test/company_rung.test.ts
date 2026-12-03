// Which rung read a followed company's job list, remembered per company, and the reason in each run's record.
import { expect, test } from "bun:test";
import { getCompanySource, open, sourceRuns, type JobInput } from "../server/db/index.ts";
import type { Method } from "../server/discover/ats.ts";
import { followedSource, type CompanyDeps } from "../server/discover/company.ts";
import type { Outcome, Rung } from "../server/fetch/ladder.ts";
import { parsePreferences, type Preferences } from "../server/prefs.ts";
import { refreshSource, type SourceResult } from "../server/refresh.ts";
import { html, listRead } from "./fake_web.ts";

const NO_FILTERS = (parsePreferences({}) as { ok: true; prefs: Preferences }).prefs;
const ACME = { name: "Acme", careersUrl: "https://www.acme.sa/careers", robotsOverride: null };
const READER: Method = { kind: "reader", vendor: "oracle", board: "acme.fa.ocs.oraclecloud.com/CX_1", url: "https://acme.fa.ocs.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_1/jobs" };
const LIST: Method = { kind: "list", url: "https://jobs.acme.sa/search/", vendor: null };
const LIST_PAGE = html(`<a href="/job/Riyadh-Analyst/2001/">Analyst</a><a href="/job/Jeddah-Engineer/2002/">Engineer</a>`);
const posting = (n: number): JobInput => ({ source: "ats-search", url: `https://acme.fa.ocs.oraclecloud.com/job/${n}`, title: `Role ${n}`, company: null });

function deps(method: Method, answer: Outcome, reads: SourceResult[] = []) {
  const listStarts: (Rung | null)[] = [];
  const d: CompanyDeps = {
    discover: async () => ({ method, trail: [{ url: ACME.careersUrl, depth: 0, result: "ok", jobLinks: 0 }] }),
    readReader: async () => reads.shift() ?? { kind: "error", message: "script ran out" },
    readList: async (_url, _override, start) => {
      listStarts.push(start);
      return listRead(answer);
    },
  };
  return { d, listStarts };
}

test("the rung that held a company's list is remembered, and its next read starts there", async () => {
  const store = open(":memory:");
  const { d, listStarts } = deps(LIST, { kind: "ok", rung: "headless", html: LIST_PAGE, finalUrl: LIST.url });
  const source = followedSource(store, ACME, d);
  await refreshSource(store, source, NO_FILTERS);
  expect(getCompanySource(store, "Acme")!.rung).toBe("headless");
  await refreshSource(store, source, NO_FILTERS);
  expect(listStarts).toEqual([null, "headless"]);
});

test("a run records how the list was read, and a reader's run says it was a reader", async () => {
  const store = open(":memory:");
  const { d } = deps(LIST, { kind: "ok", rung: "headless", html: LIST_PAGE, finalUrl: LIST.url });
  await refreshSource(store, followedSource(store, ACME, d), NO_FILTERS);
  expect(sourceRuns(store, "company:Acme")[0]).toMatchObject({ outcome: "ok", how: { start: "headless", steps: [{ rung: "headless", code: "found" }] } });

  const other = open(":memory:");
  const reader = deps(READER, { kind: "error", rung: "plain", message: "unused" }, [{ kind: "ok", postings: [posting(1)] }]);
  await refreshSource(other, followedSource(other, ACME, reader.d), NO_FILTERS);
  expect(sourceRuns(other, "company:Acme")[0]).toMatchObject({ how: { reader: "oracle" } });
});

test("a failed read keeps its record too, so the reason is there when the company needs attention", async () => {
  const store = open(":memory:");
  const { d } = deps(LIST, { kind: "blocked", rung: "headless", reason: "status", status: 403 });
  await refreshSource(store, followedSource(store, ACME, d), NO_FILTERS);
  expect(sourceRuns(store, "company:Acme")[0]).toMatchObject({ outcome: "error", how: { steps: [{ rung: "headless", code: "failed" }] } });
});
