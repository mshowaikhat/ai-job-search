// A job outside the user's places is not stored (refresh.ts storePostings), so a check keeps what it learned of it in a
// small memory instead: a job page opened once to learn the job's place is not opened again at every check. The class:
// any followed company read from its list, any user with places, any job page that names a place outside them.
import { expect, test } from "bun:test";
import { dropOutOfPlace, evaluateJobs, getFilterResult, getJob, inboxJobs, jobId, open, saveFacts, SEEN_OUTSIDE_DAYS, setStatus, syncVerdicts, type Store } from "../server/db/index.ts";
import type { Method } from "../server/discover/ats.ts";
import { followedSource, type CompanyDeps } from "../server/discover/company.ts";
import type { JobAnchor } from "../server/fetch/detect.ts";
import type { PostingFill } from "../server/fetch/fill.ts";
import { parsePreferences, type Preferences } from "../server/prefs.ts";
import { refreshSource } from "../server/refresh.ts";

function prefs(allowed: string[]): Preferences {
  const parsed = parsePreferences({ roles: ["Data Analyst"], locations: { allowed } });
  if (!parsed.ok) throw new Error(parsed.errors.join("; "));
  return parsed.prefs;
}

const CAREERS = "https://www.example-co.sa/careers";
const LIST_URL = "https://jobs.example-co.sa/search/";
const LIST: Method = { kind: "list", url: LIST_URL, vendor: null };
const URL_1 = "https://jobs.example-co.sa/job/2001/";
const TEXT = "Data Analyst. Build dashboards, write SQL, and work with the operations team on weekly reporting. ".repeat(6);
const page = (location: string): PostingFill => ({ text: TEXT, location, locationFrom: "structured", postedAt: null });

// A followed company whose list gives `rows` and whose job pages answer from `pages`; `opened` is every job page read.
function company(store: Store, rows: () => JobAnchor[], pages: Record<string, PostingFill>) {
  const opened: string[] = [];
  const deps: CompanyDeps = {
    discover: async () => ({ method: LIST, trail: [{ url: CAREERS, depth: 0, result: "ok", jobLinks: 1 }] }),
    readReader: async () => ({ kind: "error", message: "no reader" }),
    readList: async () => ({ outcome: { kind: "ok", rung: "plain", html: "", finalUrl: LIST_URL }, anchors: rows(), found: "plain", how: { start: "plain", remembered: false, steps: [] } }),
    worth: () => true,
    readPosting: async (url) => {
      opened.push(url);
      return pages[url] ?? { missing: "failed", error: "could not be read" };
    },
  };
  const look = (allowed: string[]) => refreshSource(store, followedSource(store, { name: "Example Co", careersUrl: CAREERS, robotsOverride: null }, { ...deps, allowed }), prefs(allowed));
  return { look, opened };
}

const stored = (store: Store) => store.db.query<{ url: string; location: string | null }, []>("SELECT url, location FROM jobs").all();

test("a row with no place whose page names a place outside the user's places has its page opened once, not at every check", async () => {
  const store = open(":memory:");
  const { look, opened } = company(store, () => [{ url: URL_1, title: "Data Analyst" }], { [URL_1]: page("Jeddah, Saudi Arabia") });
  await look(["Riyadh"]);
  await look(["Riyadh"]);
  await look(["Riyadh"]);
  expect(opened).toEqual([URL_1]);
  expect(stored(store)).toEqual([]);
});

test("a row that states a place outside the user's places has its page opened once, and is not stored", async () => {
  const store = open(":memory:");
  const { look, opened } = company(store, () => [{ url: URL_1, title: "Data Analyst", place: "Dubai, United Arab Emirates" }], { [URL_1]: page("Dubai, United Arab Emirates") });
  expect(await look(["Riyadh"])).toMatchObject({ outcome: "ok", fetched: 1, new: 0 });
  await look(["Riyadh"]);
  await look(["Riyadh"]);
  expect(opened).toEqual([URL_1]);
  expect(stored(store)).toEqual([]);
});

test("a row that states a place outside the user's places is kept when its page says the job is remote", async () => {
  const store = open(":memory:");
  const remote: PostingFill = { text: `${TEXT} This is a fully remote position.`, location: "Dubai, United Arab Emirates", locationFrom: "structured", postedAt: null };
  const { look, opened } = company(store, () => [{ url: URL_1, title: "Data Analyst", place: "Dubai, United Arab Emirates" }], { [URL_1]: remote });
  expect(await look(["Riyadh"])).toMatchObject({ new: 1 });
  expect(opened).toEqual([URL_1]);
  expect(stored(store)).toHaveLength(1);
});

test("a job page that could not be read is tried again at the next check", async () => {
  const store = open(":memory:");
  const { look, opened } = company(store, () => [{ url: URL_1, title: "Data Analyst", place: "Dubai, United Arab Emirates" }], {});
  await look(["Riyadh"]);
  await look(["Riyadh"]);
  expect(opened).toEqual([URL_1, URL_1]);
});

test("a job a check took out for its place has its page opened no more at the checks after", async () => {
  const store = open(":memory:");
  let place: string | undefined = "KAFD";
  const { look, opened } = company(store, () => [{ url: URL_1, title: "Data Analyst", place }], { [URL_1]: page("KAFD") });
  await look(["Riyadh"]);
  expect(stored(store)).toEqual([{ url: URL_1, location: "KAFD" }]);
  place = "Jeddah, Saudi Arabia";
  await look(["Riyadh"]);
  expect(stored(store)).toEqual([]);
  place = undefined;
  expect(stored(store)).toEqual([]);
  await look(["Riyadh"]);
  await look(["Riyadh"]);
  expect(opened).toEqual([URL_1]);
});

test("a change of places makes the memory not apply: the page is opened again and the job, now in them, is stored", async () => {
  const store = open(":memory:");
  const { look, opened } = company(store, () => [{ url: URL_1, title: "Data Analyst" }], { [URL_1]: page("Jeddah, Saudi Arabia") });
  await look(["Riyadh"]);
  await look(["Riyadh", "Jeddah"]);
  expect(opened).toEqual([URL_1, URL_1]);
  expect(stored(store)).toEqual([{ url: URL_1, location: "Jeddah, Saudi Arabia" }]);
});

test("a remembered job whose row now states a place in the user's places is stored: the row's own place wins", async () => {
  const store = open(":memory:");
  let rows: JobAnchor[] = [{ url: URL_1, title: "Data Analyst" }];
  const { look } = company(store, () => rows, { [URL_1]: page("Jeddah, Saudi Arabia") });
  await look(["Riyadh"]);
  expect(stored(store)).toEqual([]);
  rows = [{ url: URL_1, title: "Data Analyst", place: "Riyadh, Saudi Arabia" }];
  expect(await look(["Riyadh"])).toMatchObject({ new: 1 });
  expect(stored(store)).toEqual([{ url: URL_1, location: "Riyadh, Saudi Arabia" }]);
});

test("a job not seen for SEEN_OUTSIDE_DAYS is forgotten: when a list shows it again, its page is opened again", async () => {
  const store = open(":memory:");
  let rows: JobAnchor[] = [{ url: URL_1, title: "Data Analyst" }];
  const { look, opened } = company(store, () => rows, { [URL_1]: page("Jeddah, Saudi Arabia") });
  await look(["Riyadh"]);
  const long = new Date(Date.now() - (SEEN_OUTSIDE_DAYS + 1) * 86_400_000).toISOString();
  store.db.query("UPDATE seen_outside SET seen_at = ?").run(long);
  rows = [];
  await look(["Riyadh"]);
  rows = [{ url: URL_1, title: "Data Analyst" }];
  await look(["Riyadh"]);
  expect(opened).toEqual([URL_1, URL_1]);
});

// The owner's rule for dropOutOfPlace: it takes only jobs the location filter set aside that
// were never in the places, never one the Inbox lists.
test("dropOutOfPlace removes only jobs set aside for their place; every job the Inbox lists stays", async () => {
  const store = open(":memory:");
  const rows: JobAnchor[] = [
    { url: "https://jobs.example-co.sa/job/1/", title: "Data Analyst", place: "Riyadh, Saudi Arabia" },
    { url: "https://jobs.example-co.sa/job/2/", title: "Data Analyst", place: "Jeddah, Saudi Arabia" },
    { url: "https://jobs.example-co.sa/job/3/", title: "Data Analyst", place: "Jeddah, Saudi Arabia" },
    { url: "https://jobs.example-co.sa/job/4/", title: "Data Analyst" },
    { url: "https://jobs.example-co.sa/job/5/", title: "Data Analyst" },
  ];
  const { look } = company(store, () => rows, {});
  await look(["Riyadh", "Jeddah"]);
  const [inPlace, untouched, saved, unplaced, elsewhere] = rows.map((r) => jobId({ source: "company:Example Co", url: r.url, title: r.title, company: "Example Co" }));
  setStatus(store, saved!, "saved");
  // Jeddah leaves the places: the stored verdicts follow, and the Inbox lists what is still in them.
  syncVerdicts(store, prefs(["Riyadh"]));
  // One of the jobs that states no place turns out to be in Jeddah.
  saveFacts(store, elsewhere!, { location: "Jeddah, Saudi Arabia" });
  evaluateJobs(store, prefs(["Riyadh"]), [elsewhere!]);
  const listed = inboxJobs(store).map((j) => j.id);
  expect(listed).toContain(inPlace!);
  const all = store.db.query<{ id: string }, []>("SELECT id FROM jobs").all().map((j) => j.id);
  const setAside = new Set(all.filter((id) => getFilterResult(store, id).failed.includes("location")));
  expect(dropOutOfPlace(store, ["Riyadh"])).toBe(1);
  for (const id of listed) expect(getJob(store, id)).not.toBeNull();
  const gone = all.filter((id) => getJob(store, id) === null);
  expect(gone).toEqual([elsewhere!]);
  expect(setAside.has(untouched!)).toBe(true);
  for (const id of gone) expect(setAside.has(id)).toBe(true);
  expect(getJob(store, saved!)).not.toBeNull();
  // A job waiting for its place is not set aside for it, and stays.
  expect(getJob(store, unplaced!)).not.toBeNull();
});
