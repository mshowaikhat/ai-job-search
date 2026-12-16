// A careers list that a plain request reads as empty, check after check, gets one more look from the company's careers
// link through the hidden browser: a page that fills its list with JavaScript may tell a plain request it has no jobs.
import { expect, test } from "bun:test";
import { getCompanySource, open, setCompanySource, sourceRuns } from "../server/db/index.ts";
import type { Method } from "../server/discover/ats.ts";
import { EMPTY_LOOKS, followedSource, type CompanyDeps } from "../server/discover/company.ts";
import type { Discovery } from "../server/discover/discover.ts";
import type { ListRead } from "../server/fetch/list.ts";
import { parsePreferences, type Preferences } from "../server/prefs.ts";
import { refreshSource } from "../server/refresh.ts";
import { html, listRead } from "./fake_web.ts";

const NO_FILTERS = (parsePreferences({}) as { ok: true; prefs: Preferences }).prefs;
const ACME = { name: "Acme", careersUrl: "https://www.acme-bank.example/careers", robotsOverride: null };
const LIST: Extract<Method, { kind: "list" }> = { kind: "list", url: "https://www.acme-bank.example/careers/jobs.aspx", vendor: null };
const PORTAL: Extract<Method, { kind: "list" }> = { kind: "list", url: "https://jobs.acme-bank.example/en/openings", vendor: null };
const EMPTY = html(`<p>Sorry, no jobs are available right now.</p>`);
const JOBS = html(`<a href="/en/openings/job/riyadh-analyst-2001">Analyst</a><a href="/en/openings/job/dammam-engineer-2002">Engineer</a>`);

// The list a plain request reads as empty, as readList reports it.
const emptyAtPlain = (url: string): ListRead => ({
  outcome: { kind: "ok", rung: "plain", html: EMPTY, finalUrl: url },
  anchors: [],
  found: "plain",
  how: { start: "plain", remembered: true, steps: [{ rung: "plain", code: "found" }], pages: 1, claimed: null, capped: null, empty: true },
});

function deps(looks: (Method | null)[]) {
  const looked: string[] = [];
  const d: CompanyDeps = {
    discover: async () => ({ method: LIST, trail: [{ url: LIST.url, depth: 0, result: "ok", rung: "plain", jobLinks: 0, empty: true }] }),
    readReader: async () => ({ kind: "error", message: "no reader" }),
    // The list shows its jobs in the browser only; a plain request gets the page saying it has none.
    readList: async (url, _robots, start) => (url === PORTAL.url && start !== null && start !== "plain" ? listRead({ kind: "ok", rung: "headless", html: JOBS, finalUrl: url }) : emptyAtPlain(url)),
    async lookAgain(url) {
      looked.push(url);
      const method = looks.length ? looks.shift()! : { kind: "none" as const };
      if (method === null) return null;
      // The list was found on a page that landed on its address, so no step names it: its rung is the browser's.
      const trail = method.kind === "list" ? [{ url: ACME.careersUrl, depth: 0, result: "ok" as const, rung: "headless" as const, jobLinks: 2 }] : [];
      return { method, trail } satisfies Discovery;
    },
  };
  return { d, looked };
}

// How the run at `i` (negative from the end) was read.
const howOf = (store: ReturnType<typeof open>, i: number) => (sourceRuns(store, "company:Acme").at(i) as { how?: unknown }).how;

const check = (store: ReturnType<typeof open>, d: CompanyDeps) => refreshSource(store, followedSource(store, ACME, d), NO_FILTERS);

test("a list a plain request reads as empty for EMPTY_LOOKS checks in a row is looked for again once, through the browser", async () => {
  const store = open(":memory:");
  setCompanySource(store, "Acme", { startUrl: ACME.careersUrl, method: LIST, trail: [] });
  const { d, looked } = deps([PORTAL]);
  for (let n = 1; n < EMPTY_LOOKS; n++) await check(store, d);
  expect(looked).toEqual([]);

  const report = await check(store, d);
  expect(looked).toEqual([ACME.careersUrl]);
  expect(report).toMatchObject({ outcome: "ok", fetched: 2 });
  expect(howOf(store, -1)).toMatchObject({ lookedAgain: { jobs: 2 } });
  // The list the browser found is the one read from now on, starting at the rung that found it.
  expect(getCompanySource(store, "Acme")).toMatchObject({ method: PORTAL, rung: "headless" });
});

test("a look that finds nothing more is recorded, keeps the list, and is not repeated while the list stays empty", async () => {
  const store = open(":memory:");
  setCompanySource(store, "Acme", { startUrl: ACME.careersUrl, method: LIST, trail: [] });
  const { d, looked } = deps([]);
  for (let n = 0; n < EMPTY_LOOKS + 5; n++) await check(store, d);
  expect(looked).toEqual([ACME.careersUrl]);
  expect(howOf(store, EMPTY_LOOKS - 1)).toMatchObject({ empty: true, lookedAgain: { jobs: 0 } });
  expect(getCompanySource(store, "Acme")).toMatchObject({ method: LIST });
});

test("a look cut short by the read's time is not recorded, so the next check looks again", async () => {
  const store = open(":memory:");
  setCompanySource(store, "Acme", { startUrl: ACME.careersUrl, method: LIST, trail: [] });
  const { d, looked } = deps([null, PORTAL]);
  for (let n = 0; n < EMPTY_LOOKS + 1; n++) await check(store, d);
  expect(looked).toEqual([ACME.careersUrl, ACME.careersUrl]);
  expect(howOf(store, -1)).toMatchObject({ lookedAgain: { jobs: 2 } });
});
