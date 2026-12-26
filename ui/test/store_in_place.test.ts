// A user who chose places has only the jobs in them stored: a global board's jobs abroad are never stored, listed or
// scored, and the company keeps two true numbers, the jobs on its board and the jobs in the places. A job whose place
// the app does not know waits for it before it can be scored. The class: any board read whole or asked for the
// country, any user with places, any place text.
import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  evaluateJobs, getFilterResult, getJob, inboxGroups, open, saveFacts, saveText, scoringQueue, setCompanySource, setStatus, skip, sourceRuns, textQueue, upsertJob, type JobInput, type Store,
} from "../server/db/index.ts";
import type { Method } from "../server/discover/ats.ts";
import { followedSource, type CompanyDeps } from "../server/discover/company.ts";
import { applyFilters } from "../server/filters.ts";
import { followedViews } from "../server/health.ts";
import { parsePreferences, type Preferences } from "../server/prefs.ts";
import { refreshSource, type SourceResult } from "../server/refresh.ts";
import { parseSearchOutput } from "../server/sources.ts";
import { normalizeLocation } from "../server/text.ts";
import { readNotes } from "../src/companies/model.ts";
import { counted } from "../src/lib/i18n.tsx";

function prefs(allowed: string[]): Preferences {
  const parsed = parsePreferences({ roles: ["Data Analyst"], locations: { allowed } });
  if (!parsed.ok) throw new Error(parsed.errors.join("; "));
  return parsed.prefs;
}

const BOARD = "https://boards.greenhouse.io/acme";
const READER: Method = { kind: "reader", vendor: "greenhouse", board: "acme", url: BOARD };
const ACME = { name: "Acme", aliases: [], careersUrl: BOARD, robotsOverride: null };
const TEXT = "Data Analyst. Build dashboards, write SQL, and work with the operations team on weekly reporting. ".repeat(6);

type Job = { id: number; location: string | null; title?: string };
const input = ({ id, location, title = "Data Analyst" }: Job): JobInput => ({ source: "ats-search", url: `${BOARD}/jobs/${id}`, title, company: "Acme", location, description: TEXT });

// A followed company whose reader answers `answer` at each look; `rediscovered` counts the looks for it again.
function company(store: Store, answer: () => SourceResult) {
  setCompanySource(store, "Acme", { startUrl: BOARD, method: READER, trail: [] });
  const seen = { rediscovered: 0 };
  const deps: CompanyDeps = {
    discover: async () => {
      seen.rediscovered++;
      return { method: READER, trail: [] };
    },
    readReader: async () => answer(),
    readList: async () => ({ kind: "error", message: "no list" } as never),
  };
  const look = (allowed: string[]) => refreshSource(store, followedSource(store, ACME, deps), prefs(allowed));
  const view = () => followedViews(store, [ACME], { inbox: [], linkedinOn: false })[0]!;
  return { look, view, seen };
}
const whole = (jobs: Job[]) => (): SourceResult => ({ kind: "ok", postings: jobs.map(input) });
const locations = (store: Store) => store.db.query<{ location: string | null }, []>("SELECT location FROM jobs").all().map((j) => j.location ?? "(none)").sort();
const en = (store: Store, view: ReturnType<ReturnType<typeof company>["view"]>) => readNotes(view).map((n) => counted("en", n.key, n.n ?? 0, n.vars));

// Two in Riyadh, three abroad: one in a country the app names, one written as a job system's lower-case country code,
// and one in South Australia, whose "SA" is not Saudi Arabia.
const FIVE: Job[] = [
  { id: 1, location: "Riyadh, Saudi Arabia" }, { id: 2, location: "Olaya, Riyadh" }, { id: 3, location: "Dubai, United Arab Emirates" },
  { id: 4, location: "Manama, bh" }, { id: 5, location: "Adelaide, SA, AU" },
];

test("a board of five with two in the places: two are stored, and the row reads five on the board and two in the places", async () => {
  const store = open(":memory:");
  const { look, view } = company(store, whole(FIVE));
  expect(await look(["Riyadh"])).toMatchObject({ outcome: "ok", fetched: 5, new: 2, board: 5, inPlaces: 2 });
  expect(locations(store)).toEqual(["Olaya, Riyadh", "Riyadh, Saudi Arabia"]);
  expect(view().health).toMatchObject({ state: "working", onBoard: 5, board: 5, inPlaces: 2, openJobs: 2, setAside: 0 });
  expect(en(store, view())).toEqual(["5 jobs on its board, 2 in your places. 2 for you, 0 set aside."]);
  expect(readNotes(view()).map((n) => counted("ar", n.key, n.n ?? 0, n.vars))).toEqual(["في قائمة وظائفها 5 وظائف، منها 2 في أماكنك. 2 لك و0 وُضعت جانبًا."]);
});

test("with no places every job is stored and counted as before", async () => {
  const store = open(":memory:");
  const { look, view } = company(store, whole(FIVE));
  await look([]);
  expect(locations(store)).toHaveLength(5);
  expect(en(store, view())).toEqual(["Read 5 jobs. 5 for you, 0 set aside."]);
});

test("a board with jobs, none in the places, reads as that, never as a board that found none, and is not looked for again", async () => {
  // Asked for the country through its own search, the board answers none in it and states its size.
  const cli = (results: Job[], total: number) => () =>
    parseSearchOutput("ats-search", JSON.stringify({
      meta: { companies: [{ company: "Acme", status: "ok", count: results.length, places: "country", board_total: total }] },
      results: results.map((j) => ({ title: "Data Analyst", url: `${BOARD}/jobs/${j.id}`, location: j.location })),
    }));
  let answer = cli([{ id: 1, location: "Riyadh, Saudi Arabia" }], 762);
  const store = open(":memory:");
  const { look, view, seen } = company(store, () => answer());
  await look(["Riyadh"]);
  answer = cli([], 762);
  const second = await look(["Riyadh"]);
  expect(second).toMatchObject({ outcome: "ok", fetched: 0, board: 762, inPlaces: 0, needsAttention: false, rediscovered: false });
  expect(seen.rediscovered).toBe(0);
  expect(view().health).toMatchObject({ state: "working", board: 762, inPlaces: 0, openJobs: 0 });
  expect(en(store, view())).toEqual(["762 jobs on its board, none in your places."]);
  expect(readNotes(view()).map((n) => counted("ar", n.key, n.n ?? 0, n.vars))).toEqual(["في قائمة وظائفها 762 وظيفة، وليست أي منها في أماكنك."]);

  // A board read whole with every job abroad is the same.
  const other = open(":memory:");
  const abroad = company(other, whole(FIVE.slice(2)));
  await abroad.look(["Riyadh"]);
  expect(await abroad.look(["Riyadh"])).toMatchObject({ outcome: "ok", fetched: 3, new: 0, needsAttention: false });
  expect(abroad.view().health).toMatchObject({ state: "working", onBoard: 3, inPlaces: 0 });
  expect(locations(other)).toEqual([]);
});

test("a change of places brings the jobs now in them at the next check", async () => {
  const store = open(":memory:");
  const { look } = company(store, whole([...FIVE, { id: 6, location: "Jeddah, Saudi Arabia" }]));
  await look(["Riyadh"]);
  expect(locations(store)).toEqual(["Olaya, Riyadh", "Riyadh, Saudi Arabia"]);
  expect(await look(["Riyadh", "Jeddah"])).toMatchObject({ new: 1, inPlaces: 3 });
  expect(locations(store)).toEqual(["Jeddah, Saudi Arabia", "Olaya, Riyadh", "Riyadh, Saudi Arabia"]);
});

test("a job the user acted on survives a change of places; so does an untouched one, set aside", async () => {
  const store = open(":memory:");
  const jobs: Job[] = [{ id: 1, location: "Jeddah" }, { id: 2, location: "Jeddah" }, { id: 3, location: "Jeddah" }, { id: 4, location: "Jeddah" }];
  const { look } = company(store, whole(jobs));
  await look(["Riyadh", "Jeddah"]);
  const [saved, removed, untouched, broughtBack] = jobs.map((j) => getJob(store, store.db.query<{ id: string }, [string]>("SELECT id FROM jobs WHERE url = ?").get(input(j).url)!.id)!);
  setStatus(store, saved!.id, "saved");
  skip(store, removed!.id, ["other"]);
  skip(store, broughtBack!.id, ["other"]);
  setStatus(store, broughtBack!.id, "new");
  await look(["Riyadh"]);
  expect(getJob(store, saved!.id)).not.toBeNull();
  expect(getJob(store, removed!.id)).not.toBeNull();
  expect(getJob(store, broughtBack!.id)).not.toBeNull();
  expect(getJob(store, untouched!.id)).not.toBeNull();
  // They are set aside for their place.
  for (const j of [saved, untouched]) expect(getFilterResult(store, j!.id).failed).toEqual(["location"]);
  expect(inboxGroups(store).setAside.map((j) => j.id)).toContain(untouched!.id);
  // Its place chosen again, it is back, and it was never new twice.
  expect(await look(["Riyadh", "Jeddah"])).toMatchObject({ new: 0 });
  expect(inboxGroups(store).main.map((j) => j.id)).toContain(untouched!.id);
});

test("a job that states no place, from a board read whole, is not scored or on target until its page is read and says where it is", async () => {
  const store = open(":memory:");
  const { look } = company(store, whole([{ id: 1, location: "Riyadh" }, { id: 2, location: null }, { id: 3, location: "2 Locations" }]));
  await look(["Riyadh"]);
  const id = (n: number) => store.db.query<{ id: string }, [string]>("SELECT id FROM jobs WHERE url = ?").get(`${BOARD}/jobs/${n}`)!.id;
  expect(scoringQueue(store).map((j) => j.id)).toEqual([id(1)]);
  expect(getFilterResult(store, id(2)).labels).toContain("location_unknown");
  const tier = (n: number) => store.db.query<{ tier: string }, [string]>("SELECT tier FROM job_relevance WHERE job_id = ?").get(id(n))!.tier;
  expect([tier(1), tier(2), tier(3)]).toEqual(["on_target", "maybe", "maybe"]);
  // The board gave their text but not their place: their pages are read for it, once.
  expect(textQueue(store).map((j) => j.id).sort()).toEqual([id(2), id(3)].sort());
  saveText(store, id(2), `${TEXT} Location: Riyadh.`, "detail");
  saveText(store, id(3), `${TEXT} Location: Dubai.`, "detail");
  expect(textQueue(store)).toEqual([]);
  // Its page says where: in Riyadh it is queued, and on target; the "2 Locations" one's page names Dubai, and it is out.
  saveFacts(store, id(2), { location: "Riyadh, Saudi Arabia" });
  saveFacts(store, id(3), { location: "Dubai, United Arab Emirates" });
  evaluateJobs(store, prefs(["Riyadh"]), [id(2), id(3)]);
  expect(scoringQueue(store).map((j) => j.id).sort()).toEqual([id(1), id(2)].sort());
  expect(tier(2)).toBe("on_target");
  expect(getFilterResult(store, id(3)).failed).toEqual(["location"]);
});

test("a job whose place names nothing the app knows is kept and waits for its page, and such a re-read keeps a known place", async () => {
  const store = open(":memory:");
  const jobs: Job[] = [
    { id: 1, location: "KAFD" }, { id: 2, location: "Head Office", title: "Senior Data Analyst" }, { id: 3, location: "SA-RUH-01", title: "Lead Data Analyst" },
    { id: 4, location: "Riyadh, Saudi Arabia" },
  ];
  const { look } = company(store, whole(jobs));
  await look(["Riyadh"]);
  await look(["Riyadh"]);
  expect(locations(store)).toEqual(["Head Office", "KAFD", "Riyadh, Saudi Arabia", "SA-RUH-01"]);
  const id = (n: number) => store.db.query<{ id: string }, [string]>("SELECT id FROM jobs WHERE url = ?").get(`${BOARD}/jobs/${n}`)!.id;
  // Not scored until its page says where it is.
  expect(scoringQueue(store).map((j) => j.id)).toEqual([id(4)]);
  expect(getFilterResult(store, id(1)).labels).toContain("location_unknown");
  expect(textQueue(store).map((j) => j.id).sort()).toEqual([id(1), id(2), id(3)].sort());
  saveText(store, id(1), `${TEXT} Location: Riyadh.`, "detail");
  saveFacts(store, id(1), { location: "Riyadh, Saudi Arabia" });
  evaluateJobs(store, prefs(["Riyadh"]), [id(1)]);
  expect(getJob(store, id(1))!.location).toBe("Riyadh, Saudi Arabia");
  expect(scoringQueue(store).map((j) => j.id).sort()).toEqual([id(1), id(4)].sort());
  // The board still writes "KAFD": that does not undo the place the page gave.
  await look(["Riyadh"]);
  expect(getJob(store, id(1))!.location).toBe("Riyadh, Saudi Arabia");
});

test("a job that states no place, from a board asked for the places, is in place and scored", async () => {
  const store = open(":memory:");
  const { look } = company(store, () => ({ kind: "ok", postings: [input({ id: 1, location: null })], inPlaces: true }));
  await look(["Riyadh"]);
  expect(scoringQueue(store)).toHaveLength(1);
  expect(getFilterResult(store, scoringQueue(store)[0]!.id).labels).toContain("location_not_stated");
});

test("a re-read that gives a different place updates the stored one, unless it only says less", async () => {
  const store = open(":memory:");
  let place = "Riyadh, Saudi Arabia";
  const { look } = company(store, () => ({ kind: "ok", postings: [input({ id: 1, location: place })] }));
  const allowed = ["Riyadh", "Al Khobar"];
  await look(allowed);
  place = "Al Khobar, Saudi Arabia";
  await look(allowed);
  expect(locations(store)).toEqual(["Al Khobar, Saudi Arabia"]);
  // A list that gives only the country around it does not undo the city.
  place = "Saudi Arabia";
  await look(allowed);
  expect(locations(store)).toEqual(["Al Khobar, Saudi Arabia"]);
  // Moved abroad, it stays, set aside for its place.
  place = "Dubai, United Arab Emirates";
  await look(allowed);
  expect(locations(store)).toEqual(["Dubai, United Arab Emirates"]);
  expect(inboxGroups(store)).toMatchObject({ main: [], setAside: [{ setAside: { kind: "filter", filters: ["location"] } }] });
});

test("a job is dropped only when it was never in the places, and new counts what was kept", async () => {
  const store = open(":memory:");
  let place: string | null = null;
  const { look } = company(store, () => ({ kind: "ok", postings: [input({ id: 1, location: place })] }));
  expect(await look(["Riyadh"])).toMatchObject({ new: 1 });
  place = "Dubai, United Arab Emirates";
  expect(await look(["Riyadh"])).toMatchObject({ new: 0 });
  expect(locations(store)).toEqual([]);
  // A job stored before the app noted that a job was in the places is kept.
  await look(["Dubai"]);
  store.db.exec("UPDATE jobs SET was_in_place = NULL");
  await look(["Riyadh"]);
  expect(locations(store)).toEqual([place]);
});

test("the place rule reads a job system's country codes, lower case and only as the last part, and a count of places as no place", () => {
  // As the location filter words it: in, only the country around a place (labelled), outside, or no place stated.
  const verdict = (location: string | null, allowed = ["Riyadh"]) => {
    const { failed, labels } = applyFilters({ title: "Data Analyst", location, salaryMin: null, salaryMax: null, salaryCurrency: null }, prefs(allowed));
    return failed.includes("location") ? "out" : labels.includes("location_not_specific") ? "broad" : labels.includes("location_not_stated") ? "unknown" : "in";
  };
  expect(verdict("Riyadh, sa")).toBe("in");
  expect(verdict("Gas Plant 7, sa")).toBe("broad");
  expect(verdict("Gas Plant 7, SA", ["Saudi Arabia"])).toBe("in");
  expect(verdict("Manama, bh")).toBe("out");
  expect(verdict("Adelaide, SA, AU")).toBe("out");
  expect(verdict("2 Locations")).toBe("unknown");
  expect(verdict("Multiple Locations")).toBe("unknown");
  expect(verdict(null)).toBe("unknown");
  // A site's own name for a place names none the app can read: not known, never out. A country, by name or code, is.
  expect(verdict("KAFD")).toBe("unknown");
  expect(verdict("Head Office")).toBe("unknown");
  expect(verdict("SA-RUH-01")).toBe("unknown");
  expect(verdict("London, United Kingdom")).toBe("out");
  expect(verdict("Cairo Egypt")).toBe("out");
  expect(verdict("Paris, FR")).toBe("out");
  expect(verdict("Dubai Internet City")).toBe("out");
  // A place the CLI spelled out stays spelled out.
  expect(normalizeLocation("Manama, Bahrain")).toBe("Manama, Bahrain");
});

test("an older store gains the place columns: its company jobs may be anywhere, and its runs read as before", () => {
  const dir = mkdtempSync(join(tmpdir(), "store-in-place-"));
  const path = join(dir, "jobs.db");
  try {
    const made = open(path);
    upsertJob(made, { source: "company:Acme", url: `${BOARD}/jobs/1`, title: "Data Analyst", company: "Acme", location: null });
    upsertJob(made, { source: "linkedin-search", url: "https://www.linkedin.com/jobs/view/1", title: "Data Analyst", company: "Acme", location: "Riyadh" });
    made.db.close();
    const old = new Database(path);
    old.exec("ALTER TABLE jobs DROP COLUMN spans_places; ALTER TABLE source_runs DROP COLUMN board; ALTER TABLE source_runs DROP COLUMN in_places");
    old.exec("INSERT INTO source_runs (source, started_at, finished_at, outcome, fetched, new, merged, hidden) VALUES ('company:Acme', '2026-12-01T09:00:00.000Z', '2026-12-01T09:01:00.000Z', 'ok', 4, 0, 0, 0)");
    old.close();
    const store = open(path);
    expect(store.db.query("SELECT source, spans_places AS spans FROM jobs ORDER BY source").all()).toEqual([
      { source: "company:Acme", spans: 1 }, { source: "linkedin-search", spans: 0 },
    ]);
    expect(sourceRuns(store, "company:Acme").at(-1)).toMatchObject({ outcome: "ok", fetched: 4, board: null, inPlaces: null });
    const [view] = followedViews(store, [ACME], { inbox: [], linkedinOn: false });
    expect(view!.health).toMatchObject({ state: "working", onBoard: 4, inPlaces: null });
    store.db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
