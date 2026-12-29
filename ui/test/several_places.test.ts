// A job open in several places is in the person's places when any of them is, however the source says it: one row for
// each place under one id, one text that lists them, or another source that reads the same job in another place.
import { describe, expect, test } from "bun:test";
import { grouper, inboxEntries, inboxGroups, open, upsertJob, type JobInput, type Store } from "../server/db/index.ts";
import { followedSource, type CompanyDeps } from "../server/discover/company.ts";
import { jobAnchors } from "../server/fetch/detect.ts";
import type { Rule } from "../server/less.ts";
import { parsePreferences, type Preferences } from "../server/prefs.ts";
import { onePerJob, refreshSource, type Source } from "../server/refresh.ts";
import { normalizeLocation, placeFit } from "../server/text.ts";

const wants = (...allowed: string[]): Preferences => {
  const parsed = parsePreferences({ roles: ["Data Analyst"], locations: { allowed } });
  if (!parsed.ok) throw new Error(parsed.errors.join("; "));
  return parsed.prefs;
};
const TEXT = "Data Analyst. Build dashboards, write SQL, and work with the operations team on weekly reporting. ".repeat(6);
const RIYADH = "Riyadh, Saudi Arabia";
const JEDDAH = "Jeddah, Saudi Arabia";
const DUBAI = "Dubai, United Arab Emirates";

type Row = { id: number; location: string | null } & Partial<JobInput>;
const row = ({ id, ...rest }: Row): JobInput => ({
  source: "company:Example Co", url: `https://jobs.example.com/job/${id}/`, title: "Data Analyst", company: "Example Co", description: TEXT, ...rest,
});
const source = (rows: readonly Row[], name = "company:Example Co"): Source => ({ name, run: async () => ({ kind: "ok", postings: rows.map((r) => ({ ...row(r), source: name })) }) });
const check = (store: Store, prefs: Preferences, rows: readonly Row[], name?: string) => refreshSource(store, source(rows, name), prefs);
const seen = (store: Store) => inboxEntries(store).map(({ group, location, places }) => ({ group, location, places }));

describe("a source that lists one job once for each city", () => {
  test.each([
    ["the chosen city last", [JEDDAH, RIYADH]],
    ["the chosen city first", [RIYADH, JEDDAH]],
    ["the chosen city in the middle", [DUBAI, RIYADH, JEDDAH]],
  ])("keeps the job, shown in the chosen city, with the others beside it: %s", async (_, cities) => {
    const store = open(":memory:");
    expect(await check(store, wants("Riyadh"), cities.map((location) => ({ id: 1, location })))).toMatchObject({ new: 1, merged: 0, inPlaces: 1 });
    expect(seen(store)).toEqual([{ group: "main", location: RIYADH, places: cities.filter((c) => c !== RIYADH) }]);
    // The next check reads the rows the other way round: nothing is new and nothing is lost.
    expect(await check(store, wants("Riyadh"), cities.toReversed().map((location) => ({ id: 1, location })))).toMatchObject({ new: 0, merged: 1 });
    expect(seen(store).map((j) => [j.group, j.location])).toEqual([["main", RIYADH]]);
  });

  test("leaves the job out when no city is a chosen one", async () => {
    const store = open(":memory:");
    expect(await check(store, wants("Riyadh"), [{ id: 1, location: JEDDAH }, { id: 1, location: DUBAI }])).toMatchObject({ new: 0, inPlaces: 0 });
    expect(seen(store)).toEqual([]);
  });

  test("keeps what any row says of the job", () => {
    const [job] = onePerJob([row({ id: 1, location: DUBAI, description: null }), row({ id: 1, location: RIYADH, remote: true, closesOn: "2027-01-31" })]);
    expect(job).toMatchObject({ location: `${DUBAI}; ${RIYADH}`, description: TEXT, remote: true, closesOn: "2027-01-31" });
  });

  test("a web page's list with a row for each city gives them all", () => {
    const item = (city: string, id = 2001) => `<li><a href="/job/Data-Analyst/${id}/">Data Analyst</a><span>${city}</span></li>`;
    const anchors = jobAnchors(`<ul>${item(JEDDAH)}${item(RIYADH)}${item(DUBAI, 2002)}</ul>`, "https://jobs.example.com/");
    expect(anchors.map((a) => a.place)).toEqual([`${JEDDAH}; ${RIYADH}`, DUBAI]);
  });

  test("a followed company's list with a job in two rows opens its page once and keeps both places", async () => {
    const store = open(":memory:");
    const url = "https://jobs.example.com/job/1/";
    const opened: string[] = [];
    const deps: CompanyDeps = {
      discover: async () => ({ method: { kind: "list", url: "https://jobs.example.com/", vendor: null }, trail: [{ url: "https://example.com/careers", depth: 0, result: "ok", jobLinks: 1 }] }),
      readReader: async () => ({ kind: "error", message: "no reader" }),
      readList: async () => ({
        outcome: { kind: "ok", rung: "plain", html: "", finalUrl: "https://jobs.example.com/" }, found: "plain", how: { start: "plain", remembered: false, steps: [] },
        anchors: [{ url, title: "Data Analyst", place: `${DUBAI}; ${RIYADH}` }],
      }),
      worth: () => true,
      // The job's own page names one city only.
      readPosting: async (u) => (opened.push(u), { text: TEXT, location: DUBAI, locationFrom: "structured", postedAt: null }),
      allowed: ["Riyadh"],
    };
    await refreshSource(store, followedSource(store, { name: "Example Co", careersUrl: "https://example.com/careers", robotsOverride: null }, deps), wants("Riyadh"));
    expect(seen(store)).toEqual([{ group: "main", location: RIYADH, places: [DUBAI] }]);
    expect(opened).toEqual([url]);
  });
});

test("a job moves when its own source says so, and another source only adds the place it reads", async () => {
  const store = open(":memory:");
  const both = wants("Riyadh", "Jeddah");
  await check(store, both, [{ id: 1, location: RIYADH }]);
  await check(store, both, [{ id: 1, location: JEDDAH }]);
  expect(seen(store)).toEqual([{ group: "main", location: JEDDAH, places: [] }]);

  await check(store, wants("Jeddah"), [{ id: 1, location: DUBAI }], "ats-search");
  expect(seen(store)).toEqual([{ group: "main", location: JEDDAH, places: [DUBAI] }]);
});

test("a change of places shows the job in the place that is now chosen", async () => {
  const store = open(":memory:");
  await check(store, wants("Riyadh"), [{ id: 1, location: RIYADH }, { id: 1, location: JEDDAH }]);
  await check(store, wants("Jeddah"), []);
  expect(seen(store)).toEqual([{ group: "main", location: JEDDAH, places: [RIYADH] }]);
});

describe("one text that lists several places", () => {
  test.each([
    ["Riyadh; Dubai", "yes"], ["Dubai; Riyadh", "yes"], [`${DUBAI}; ${RIYADH}`, "yes"], ["دبي؛ الرياض", "yes"], ["Jeddah; Dubai", "no"],
    ["Jeddah; Saudi Arabia", "broad"], ["Jeddah; Head Office", "unknown"],
  ] as const)("%s meets Riyadh as its best place does", (location, fit) => {
    expect(placeFit(location, ["Riyadh"])).toBe(fit);
  });

  test("loses no place when it is tidied", () => {
    expect(normalizeLocation("Jeddah, Makkah Region; Riyadh, Riyadh, Saudi Arabia; Dubai, UAE")).toBe("Jeddah; Riyadh, Saudi Arabia; Dubai, UAE");
    expect(normalizeLocation("Dammam, Eastern Province; Riyadh")).toBe("Dammam; Riyadh");
  });

  test("a rule against one of its places does not cover it", async () => {
    const store = open(":memory:");
    await check(store, wants(), [{ id: 1, location: `${JEDDAH}; ${RIYADH}` }, { id: 2, location: JEDDAH, title: "Data Analyst II" }]);
    const rule = { id: 1, match: { location: ["Jeddah"] }, state: "approved", enabled: true } as unknown as Rule;
    const group = grouper(store)(wants(), [rule]);
    const of = (url: string) => group.get(store.db.query<{ id: string }, [string]>("SELECT id FROM jobs WHERE url = ?").get(url)!.id);
    expect([of(row({ id: 1, location: null }).url), of(row({ id: 2, location: null }).url)]).toEqual(["main", "set_aside"]);
  });
});

test("a copy in a chosen place is not hidden behind the job it was merged into once that job leaves the places", async () => {
  const store = open(":memory:");
  const linkedin = { source: "linkedin-search", url: "https://www.linkedin.com/jobs/view/1", title: "Data Analyst", company: "Example Co", description: TEXT };
  await check(store, wants("Riyadh"), [{ id: 1, location: RIYADH }]);
  const copy = upsertJob(store, { ...linkedin, location: RIYADH }).id;
  await check(store, wants("Riyadh"), [{ id: 1, location: RIYADH }]);
  expect(inboxEntries(store)).toHaveLength(1);
  // The careers page's job has a score, so it is kept when its page says Dubai. LinkedIn still says Riyadh.
  const head = inboxEntries(store)[0]!.id;
  store.db.exec("INSERT INTO score_runs (id, runtime, model, lang, jobs, started_at) VALUES (1, 'claude', 'fake', 'en', 1, '2026-12-01')");
  store.db.query("INSERT INTO job_scores (job_id, run_id, ai_score, score, reasons, gaps, guard, summary_lang, scored_at, years_read) VALUES (?, 1, 80, 80, '[]', '[]', 'clean', 'en', '2026-12-01', 0)").run(head);
  await check(store, wants("Riyadh"), [{ id: 1, location: DUBAI }]);
  const { main } = inboxGroups(store);
  expect(main.map((j) => [j.id, j.location])).toEqual([[copy, RIYADH]]);
});
