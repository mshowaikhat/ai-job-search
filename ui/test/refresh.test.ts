import { describe, expect, test } from "bun:test";
import { getFilterResult, getJob, open, pendingPairs, sourceRuns, type JobInput, type Store } from "../server/db/index.ts";
import { parsePreferences, type Preferences } from "../server/prefs.ts";
import { needsAttention, refreshSource, windowFor, type Source, type SourceResult, type Window } from "../server/refresh.ts";

const NO_FILTERS = (parsePreferences({}) as { ok: true; prefs: Preferences }).prefs;

// A source that answers each run with the next scripted result and records the window it was given.
function scripted(results: SourceResult[], name = "fixture"): Source & { windows: Window[] } {
  const windows: Window[] = [];
  return {
    name,
    windows,
    async run(window) {
      windows.push(window);
      return results.shift() ?? { kind: "error", message: "script ran out" };
    },
  };
}

const posting = (n: number, over: Partial<JobInput> = {}): JobInput => ({
  source: "fixture",
  url: `https://boards.greenhouse.io/acme/jobs/${1000 + n}`,
  company: "Acme",
  title: `Role ${n}`,
  location: "Riyadh",
  ...over,
});
const ok = (postings: JobInput[]): SourceResult => ({ kind: "ok", postings });
const jobCount = (store: Store) => store.db.query<{ n: number }, []>("SELECT count(*) AS n FROM jobs").get()!.n;

test("12 postings then 0 flags the source as needing attention", async () => {
  const store = open(":memory:");
  const source = scripted([ok(Array.from({ length: 12 }, (_, i) => posting(i))), ok([])]);

  const first = await refreshSource(store, source, NO_FILTERS);
  expect(first).toMatchObject({ outcome: "ok", fetched: 12, new: 12, merged: 0, hidden: 0, needsAttention: false });

  const second = await refreshSource(store, source, NO_FILTERS);
  expect(second).toMatchObject({ outcome: "ok", fetched: 0, needsAttention: true });
  expect(sourceRuns(store, "fixture").map((r) => r.outcome === "ok" && r.fetched)).toEqual([12, 0]);
});

test("an error flags the source and a later good run clears it", async () => {
  const store = open(":memory:");
  const source = scripted([ok([posting(1)]), { kind: "error", message: "board_not_found" }, ok([posting(1)])]);
  await refreshSource(store, source, NO_FILTERS);

  const broken = await refreshSource(store, source, NO_FILTERS);
  expect(broken).toMatchObject({ outcome: "error", error: "board_not_found", needsAttention: true });
  expect(sourceRuns(store, "fixture").at(-1)).toMatchObject({ outcome: "error", error: "board_not_found" });

  expect((await refreshSource(store, source, NO_FILTERS)).needsAttention).toBe(false);
});

test("a source that throws is recorded as an error, not lost", async () => {
  const store = open(":memory:");
  const source: Source = { name: "thrower", run: async () => { throw new Error("socket hang up"); } };
  expect(await refreshSource(store, source, NO_FILTERS)).toMatchObject({ outcome: "error", error: "socket hang up", needsAttention: true });
});

test("a posting that cannot be stored rolls the whole run back", async () => {
  const store = open(":memory:");
  const source = scripted([ok([posting(1), posting(2, { url: "not a url" })])]);
  expect(await refreshSource(store, source, NO_FILTERS)).toMatchObject({ outcome: "error" });
  expect(jobCount(store)).toBe(0);
});

describe("windowFor", () => {
  const now = new Date("2026-11-30T09:00:00Z");
  const daysAgo = (d: number) => new Date(now.getTime() - d * 86_400_000);

  test("the last success plus two days of overlap", () => expect(windowFor(daysAgo(5), now)).toEqual({ days: 7 }));
  test("a part day counts as a whole one", () => expect(windowFor(daysAgo(0.25), now)).toEqual({ days: 3 }));
  test("never fewer than 2 days", () => expect(windowFor(daysAgo(-1), now)).toEqual({ days: 2 }));
  test("never more than 30 days", () => expect(windowFor(daysAgo(90), now)).toEqual({ days: 30 }));
  test("14 days on the first run", () => expect(windowFor(null, now)).toEqual({ days: 14 }));
  test("--days overrides it", () => {
    expect(windowFor(daysAgo(5), now, 30)).toEqual({ days: 30 });
    expect(windowFor(null, now, 7)).toEqual({ days: 7 });
  });

  test("refreshSource starts the window from the last successful run", async () => {
    const store = open(":memory:");
    const source = scripted([ok([posting(1)]), { kind: "error", message: "down" }, ok([])]);
    await refreshSource(store, source, NO_FILTERS);
    const later = new Date(Date.parse(sourceRuns(store, "fixture")[0]!.startedAt) + 9 * 86_400_000);
    await refreshSource(store, source, NO_FILTERS, { now: later });
    await refreshSource(store, source, NO_FILTERS, { now: later, days: 7 });
    expect(source.windows).toEqual([{ days: 14 }, { days: 11 }, { days: 7 }]);
  });
});

test("needsAttention ignores a run that never finished", () => {
  const base = { source: "s", startedAt: "2026-11-30T00:00:00Z" };
  const counts = { new: 0, merged: 0, hidden: 0 };
  expect(needsAttention([
    { ...base, id: 1, outcome: "ok", fetched: 4, ...counts },
    { ...base, id: 2, outcome: null },
  ])).toBe(false);
  expect(needsAttention([])).toBe(false);
});

test("the same posting from two runs merges into one job", async () => {
  const store = open(":memory:");
  // The second copy comes through tracking noise and a retitled listing; the vendor id is the same.
  const again = posting(1, { url: "https://job-boards.greenhouse.io/acme/jobs/1001?gh_src=li", title: "Role One" });
  const source = scripted([ok([posting(1)]), ok([again])]);
  await refreshSource(store, source, NO_FILTERS);
  const second = await refreshSource(store, source, NO_FILTERS);
  expect(second).toMatchObject({ outcome: "ok", fetched: 1, new: 0, merged: 1 });
  expect(jobCount(store)).toBe(1);
});

test("one title at one company posted in two cities is two new jobs", async () => {
  const store = open(":memory:");
  const city = (n: number, location: string) => posting(n, { company: "Delivery Hero", title: "Sales Executive", location });
  const report = await refreshSource(store, scripted([ok([city(1, "Riyadh"), city(2, "Dhahran")])]), NO_FILTERS);
  expect(report).toMatchObject({ outcome: "ok", fetched: 2, new: 2, merged: 0, likelyPairs: 0 });
  expect(jobCount(store)).toBe(2);
});

test("a filtered-out job is stored, hidden by the filters it failed, with its labels", async () => {
  const store = open(":memory:");
  const prefs = (parsePreferences({ locations: { allowed: ["Riyadh"], remote: false }, excludeTitleTerms: ["Intern"], employmentTypes: ["full_time"] }) as
    { ok: true; prefs: Preferences }).prefs;
  const source = scripted([ok([posting(1, { title: "Data Intern", location: "Jeddah" }), posting(2, { employmentType: "full_time" })])]);

  expect(await refreshSource(store, source, prefs)).toMatchObject({ new: 2, hidden: 1 });
  const [hidden, shown] = ["greenhouse:1001", "greenhouse:1002"];
  expect(getJob(store, hidden)).not.toBeNull();
  // "Intern" in the title makes it an internship, which full time only leaves out; remote off picks on-site and
  // hybrid, which neither posting states.
  expect(getFilterResult(store, hidden)).toEqual({ failed: ["employment_type", "location", "title_terms"], labels: ["work_mode_not_stated"] });
  expect(getFilterResult(store, shown)).toEqual({ failed: [], labels: ["work_mode_not_stated"] });
});

test("an Arabic and an English posting of one company, via an alias, come out as a likely pair", async () => {
  const store = open(":memory:");
  const en = posting(1, { company: "Tamara", title: "Data Analyst", location: "Riyadh, Saudi Arabia" });
  const ar = posting(2, { company: "تمارا", title: "محلل بيانات", location: "الرياض", url: "https://www.bayt.com/ar/saudi-arabia/jobs/910233/" });
  await refreshSource(store, scripted([ok([en])], "ats-search"), NO_FILTERS);
  store.db.exec(`INSERT INTO company_aliases (company_id, alias, language) SELECT id, 'تمارا', 'ar' FROM companies WHERE name = 'Tamara'`);

  const report = await refreshSource(store, scripted([ok([ar])], "bayt"), NO_FILTERS);
  expect(report).toMatchObject({ outcome: "ok", likelyPairs: 1 });
  expect(pendingPairs(store)).toHaveLength(1);
  const [a, b] = pendingPairs(store)[0]!;
  expect([getJob(store, a)!.company, getJob(store, b)!.company].sort()).toEqual(["Tamara", "تمارا"]);

  const again = await refreshSource(store, scripted([ok([ar])], "bayt"), NO_FILTERS);
  expect(again).toMatchObject({ outcome: "ok", merged: 1, likelyPairs: 0 });
  expect(pendingPairs(store)).toHaveLength(1);
});
