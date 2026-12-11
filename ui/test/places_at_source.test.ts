// A followed company whose job system can be asked for the person's places (ats-search --place) is asked for them: the
// app sends the person's places in every spelling it knows, with the country they live in; a board that was asked
// lists only jobs of those places, and one that states no place is in place by that fact. Whatever a board answers,
// the app's own place rule decides what is stored, and the Companies row and Preferences say how it was read.
import { expect, test } from "bun:test";
import { getFilterResult, open, placesAsked, setCompanySource, sourceRuns, type JobInput, type Store } from "../server/db/index.ts";
import type { Method } from "../server/discover/ats.ts";
import { followedSource, type CompanyDeps } from "../server/discover/company.ts";
import { followedViews } from "../server/health.ts";
import { parsePreferences, type Preferences } from "../server/prefs.ts";
import { refreshSource } from "../server/refresh.ts";
import { readerArgs } from "../server/run.ts";
import { parseSearchOutput } from "../server/sources.ts";
import { placeTerms } from "../server/text.ts";
import { html, listRead } from "./fake_web.ts";

test("a Saudi profile's places, in every spelling the app knows, a region with its cities, and the country", () => {
  const terms = placeTerms(["Dammam", "Eastern Province", "Riyadh"], "Saudi Arabia");
  for (const name of ["Dammam", "الدمام", "Eastern Province", "المنطقة الشرقية", "Dhahran", "Al Khobar", "khobar", "Jubail", "Riyadh", "الرياض", "Saudi Arabia"]) {
    expect(terms).toContain(name);
  }
  // A city the person did not choose, outside every region they did, is not asked for.
  expect(terms).not.toContain("Jeddah");
  expect(new Set(terms).size).toBe(terms.length);
});

test("a German profile's places are asked as the person wrote them, with their country; no place asks nothing", () => {
  expect(placeTerms(["Munich", "Hamburg"], "Germany")).toEqual(["Munich", "Hamburg", "Germany"]);
  expect(placeTerms([], "Germany")).toEqual([]);
});

test("the reader is given each place to ask for; with none its arguments are as before", () => {
  const board = "https://acme.wd5.myworkdayjobs.com/Careers";
  expect(readerArgs(board, ["Munich", "Germany"])).toEqual([
    "--company", board, "-q", "", "--location", "any", "--with-description", "--place", "Munich", "--place", "Germany",
  ]);
  expect(readerArgs(board, [])).toEqual(readerArgs(board));
});

const output = (places: string | undefined) =>
  JSON.stringify({ meta: { companies: [{ company: "Acme", status: "ok", count: 1, ...(places && { places }) }] }, results: [{ title: "Engineer", url: "https://acme.example/jobs/1", location: "Bavaria" }] });

test("a board the CLI says it asked for the places is read in places; one read whole, or with no word, is not", () => {
  expect(parseSearchOutput("ats-search", output("asked"))).toMatchObject({ kind: "ok", inPlaces: true });
  expect(parseSearchOutput("ats-search", output("whole"))).not.toHaveProperty("inPlaces");
  expect(parseSearchOutput("ats-search", output(undefined))).not.toHaveProperty("inPlaces");
});

test("a board asked for the places or their country gives its whole size when it states one; one read whole gives none", () => {
  const sized = (places: string, total?: number) =>
    JSON.stringify({ meta: { companies: [{ company: "Acme", status: "ok", count: 0, places, ...(total !== undefined && { board_total: total }) }] }, results: [] });
  expect(parseSearchOutput("ats-search", sized("country", 762))).toMatchObject({ kind: "ok", postings: [], board: 762 });
  expect(parseSearchOutput("ats-search", sized("asked", 40))).toMatchObject({ kind: "ok", inPlaces: true, board: 40 });
  // Asked, with no size stated: the board's size is not known.
  expect(parseSearchOutput("ats-search", sized("country"))).toMatchObject({ kind: "ok", board: null });
  expect(parseSearchOutput("ats-search", sized("whole"))).not.toHaveProperty("board");
});

function prefs(raw: object): Preferences {
  const parsed = parsePreferences(raw);
  if (!parsed.ok) throw new Error(parsed.errors.join("; "));
  return parsed.prefs;
}

const BOARD = "https://northwind.wd5.myworkdayjobs.com/Careers";
const getJobs = (store: Store) => store.db.query<{ id: string }, []>("SELECT id FROM jobs").all().map((j) => j.id);
const READER: Method = { kind: "reader", vendor: "workday", board: "northwind.wd5.myworkdayjobs.com/northwind/Careers", url: BOARD };

// One look at a Workday company whose reader answers `postings`, asked for the places (`inPlaces`) or read whole.
async function look(postings: { title: string; location: string }[], inPlaces: boolean) {
  const store = open(":memory:");
  setCompanySource(store, "Northwind", { startUrl: BOARD, method: READER, trail: [] });
  const deps: CompanyDeps = {
    discover: async () => ({ method: READER, trail: [] }),
    readReader: async () => ({
      kind: "ok",
      postings: postings.map((p, i): JobInput => ({ source: "ats-search", url: `${BOARD}/job/${i}`, title: p.title, company: "Northwind", location: p.location })),
      ...(inPlaces && { inPlaces: true as const }),
    }),
    readList: async () => ({ kind: "error", message: "no list" } as never),
  };
  await refreshSource(store, followedSource(store, { name: "Northwind", careersUrl: BOARD, robotsOverride: null }, deps), prefs({ locations: { allowed: ["Dammam", "Eastern Province", "Riyadh"] } }));
  const [view] = followedViews(store, [{ name: "Northwind", aliases: [], careersUrl: BOARD, robotsOverride: null }], { inbox: [], linkedinOn: false });
  const run = sourceRuns(store, "company:Northwind").at(-1)!;
  if (run.outcome === null) throw new Error("the look did not finish");
  return { store, run, view: view! };
}

test("a board asked for the places: its '2 Locations' job, now in its matched place, is for the person, and the read says how", async () => {
  // As the CLI gives them: a job the board lists as "2 Locations" carries the value it came back from.
  const { run, view, store } = await look([{ title: "Field Engineer", location: "Eastern Province" }, { title: "Analyst", location: "SA-DAMMAM-2ND INDUSTRIAL CITY" }], true);
  expect(run).toMatchObject({ outcome: "ok", fetched: 2, inPlaces: 2 });
  expect(run.how).toMatchObject({ reader: "workday", places: "asked" });
  // The board stated no size of its own here, so the row gives the jobs in the places alone.
  expect(view.health).toMatchObject({ state: "working", onBoard: 2, board: null, inPlaces: 2, setAside: 0 });
  expect(view.read).toMatchObject({ via: "reader", places: true });
  expect(placesAsked(store, ["company:Northwind", "company:Other"])).toBe(1);
});

// A careers page with a long list, followed by a person whose places are `terms`; `filter` is what its own place filter
// gives (fetch/place_filter.ts), null when it has none.
const CAREERS = "https://careers.northwind-energy.example/jobs";
const LIST: Method = { kind: "list", url: CAREERS, vendor: null };
const FILTERED = `${CAREERS}?filter%5Bcountry%5D%5B0%5D=Saudi+Arabia`;
const DOOR = "https://careers.northwind-energy.example/early-careers";
function careers(filter: string | null, door = false) {
  const store = open(":memory:");
  setCompanySource(store, "Northwind", { startUrl: CAREERS, method: LIST, trail: [], ...(door && { doors: [{ program: "graduate", how: "list", url: DOOR, label: "Early careers" }] }) });
  const calls: string[] = [];
  const page = (url: string, where: string) => ({
    ...listRead({ kind: "ok", html: html(`<p>${where}</p>`), finalUrl: url, rung: "plain" } as never),
    anchors: [{ url: `${CAREERS}/engineer-${where}`, title: "Engineer" }],
  });
  const deps = (terms: string[]): CompanyDeps => ({
    discover: async () => ({ method: LIST, trail: [] }),
    readReader: async () => ({ kind: "error", message: "no reader" }),
    readList: async (url, _o, _s, keepQuery) => {
      calls.push(`list ${url}${keepQuery ? " keeping its query" : ""}`);
      // The door lists the filtered list's job, with no place.
      return page(url, url === CAREERS ? "Houston" : "Dammam");
    },
    placeTerms: terms,
    findPlaceFilter: async (url) => {
      calls.push(`find ${url}`);
      return filter ? { url: filter, place: "Saudi Arabia", list: page(filter, "Dammam") } : null;
    },
  });
  const look = async (terms: string[]) => {
    await refreshSource(store, followedSource(store, { name: "Northwind", careersUrl: CAREERS, robotsOverride: null }, deps(terms)), prefs({ locations: { allowed: ["Dammam"] } }));
    return sourceRuns(store, "company:Northwind").at(-1)!;
  };
  return { store, calls, look };
}

test("a careers page's own place filter is looked for once per set of places, and its list read at every look after", async () => {
  const { store, calls, look } = careers(FILTERED);
  const saudi = placeTerms(["Dammam"], "Saudi Arabia");
  const first = await look(saudi);
  expect(first).toMatchObject({ outcome: "ok", how: { places: "asked" } });
  await look(saudi);
  expect(calls).toEqual([`find ${CAREERS}`, `list ${FILTERED} keeping its query`]);
  // Its list gives no place, so the job takes the place the filter asked for.
  expect(store.db.query("SELECT location FROM jobs").all()).toEqual([{ location: "Saudi Arabia" }]);
  const [view] = followedViews(store, [{ name: "Northwind", aliases: [], careersUrl: CAREERS, robotsOverride: null }], { inbox: [], linkedinOn: false });
  expect(view!.read).toMatchObject({ via: "plain", places: true });
  expect(placesAsked(store, ["company:Northwind"])).toBe(1);
  // New places: the filter is looked for again at the next look.
  await look(placeTerms(["Munich"], "Germany"));
  expect(calls.at(-1)).toBe(`find ${CAREERS}`);
});

test("a job the filtered list and a door both list keeps the filter's place", async () => {
  const { store, look } = careers(FILTERED, true);
  await look(placeTerms(["Dammam"], "Saudi Arabia"));
  expect(store.db.query("SELECT location, door FROM jobs").all()).toEqual([{ location: "Saudi Arabia", door: "graduate" }]);
});

test("a careers page with no place filter that holds is read whole, and not searched for one again until the places change", async () => {
  const { calls, look } = careers(null);
  const saudi = placeTerms(["Dammam"], "Saudi Arabia");
  const first = await look(saudi);
  expect(first).toMatchObject({ outcome: "ok" });
  expect(first.outcome === "ok" && first.how).not.toHaveProperty("places");
  await look(saudi);
  expect(calls).toEqual([`find ${CAREERS}`, `list ${CAREERS}`, `list ${CAREERS}`]);
  // No places: nothing is looked for.
  await look([]);
  expect(calls.at(-1)).toBe(`list ${CAREERS}`);
  expect(calls).toHaveLength(4);
});

test("the same board read whole: its '2 Locations' job waits for its place, its Houston job is not stored, and none is in the places", async () => {
  const { run, view, store } = await look([{ title: "Field Engineer", location: "2 Locations" }, { title: "Driller", location: "US-Texas-Houston" }], false);
  expect(run.how).not.toHaveProperty("places");
  expect(store.db.query("SELECT title, location FROM jobs").all()).toEqual([{ title: "Field Engineer", location: "2 Locations" }]);
  expect(getFilterResult(store, getJobs(store)[0]!)).toMatchObject({ failed: [], labels: expect.arrayContaining(["location_unknown"]) });
  expect(view.health).toMatchObject({ state: "working", onBoard: 2, board: 2, inPlaces: 0, openJobs: 0, setAside: 0 });
  expect(view.read).toMatchObject({ places: false });
  expect(placesAsked(store, ["company:Northwind"])).toBe(0);
});
