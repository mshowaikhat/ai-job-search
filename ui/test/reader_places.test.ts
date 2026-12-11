// A followed company's board, read by ats-search, is read whole. The CLI's own default place filter (Saudi Arabia, remote
// or unplaced) used to drop a job in another country before the app counted it, so the Companies row's numbers did not
// add up to the board and a user who allows any place never saw it. The app's place rule decides: a user who chose
// places has only the jobs in them stored, and the row counts the board and the jobs in the places.
import { expect, test } from "bun:test";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { open, setCompanySource, sourceRuns, type JobInput, type Store } from "../server/db/index.ts";
import type { Method } from "../server/discover/ats.ts";
import { followedSource, type CompanyDeps } from "../server/discover/company.ts";
import { followedViews } from "../server/health.ts";
import { parsePreferences, type Preferences } from "../server/prefs.ts";
import { refreshSource } from "../server/refresh.ts";
import { readerArgs } from "../server/run.ts";

// The CLI's own code, loaded by path so the UI's type check does not take its sources in.
type Posting = { id: string; title: string; company: string | null; location: string | null; date: string | null; url: string; vendor: string; job_id: string; remote: boolean; employment_type: null; description: null };
const CLI_SEARCH = join(import.meta.dir, "..", "..", ".agents", "skills", "ats-search", "cli", "src", "commands", "search.ts");
const { locationMatches } = (await import(pathToFileURL(CLI_SEARCH).href)) as { locationMatches: (posting: Posting, location: string | undefined) => boolean };

const BOARD = "https://boards.greenhouse.io/acme";
const READER: Method = { kind: "reader", vendor: "greenhouse", board: "acme", url: BOARD };
const posting = (id: number, location: string | null, remote = false): Posting => ({
  id: `greenhouse:acme:${id}`, title: `Data Analyst ${id}`, company: "Acme", location, date: null, url: `${BOARD}/jobs/${id}`,
  vendor: "greenhouse", job_id: String(id), remote, employment_type: null, description: null,
});
const BOARD_JOBS = [posting(1, "Riyadh, Saudi Arabia"), posting(2, "Dubai, United Arab Emirates"), posting(3, "Berlin, Germany"), posting(4, null), posting(5, "Remote", true)];

// What the CLI does with the arguments the app gives it: the place filter it applies, from the real CLI code.
const cliKeeps = (args: string[], jobs: Posting[]) => {
  const at = args.indexOf("--location");
  const location = at >= 0 ? args[at + 1] : undefined;
  return jobs.filter((p) => locationMatches(p, location));
};

test("the app asks for the whole board, and decides by its own rule: the CLI's default would have dropped the jobs in other countries", () => {
  expect(cliKeeps(["--company", BOARD, "-q", ""], BOARD_JOBS).map((p) => p.job_id)).toEqual(["1", "4", "5"]);
  expect(cliKeeps(readerArgs(BOARD), BOARD_JOBS).map((p) => p.job_id)).toEqual(["1", "2", "3", "4", "5"]);
  expect(readerArgs(BOARD)).toEqual(["--company", BOARD, "-q", "", "--location", "any", "--with-description"]);
});

function prefs(raw: object): Preferences {
  const parsed = parsePreferences(raw);
  if (!parsed.ok) throw new Error(parsed.errors.join("; "));
  return parsed.prefs;
}

// The board as the app stores it: what the CLI keeps with the arguments the app gives it.
async function lookAt(allowed: string[], args: (url: string) => string[]) {
  const store = open(":memory:");
  const acme = { name: "Acme", careersUrl: BOARD, robotsOverride: null };
  setCompanySource(store, "Acme", { startUrl: BOARD, method: READER, trail: [] });
  const deps: CompanyDeps = {
    discover: async () => ({ method: READER, trail: [] }),
    readReader: async (method) => ({
      kind: "ok",
      postings: cliKeeps(args(method.url), BOARD_JOBS).map((p): JobInput => ({ source: "ats-search", url: p.url, title: p.title, company: "Acme", location: p.location, remote: p.remote })),
    }),
    readList: async () => ({ kind: "error", message: "no list" } as never),
  };
  const preferences = prefs({ locations: { allowed } });
  await refreshSource(store, followedSource(store, acme, deps), preferences);
  const [view] = followedViews(store, [{ name: "Acme", aliases: [], careersUrl: BOARD, robotsOverride: null }], { inbox: [], linkedinOn: false });
  return { store, run: sourceRuns(store, "company:Acme").at(-1)!, health: view!.health };
}

const stored = (store: Store) => store.db.query<{ location: string | null }, []>("SELECT location FROM jobs").all().map((j) => j.location ?? "(none)").sort();

test("a user who allows Riyadh sees the whole board counted, and only its jobs in Riyadh and its placeless one stored", async () => {
  const { health, run, store } = await lookAt(["Riyadh, Saudi Arabia"], readerArgs);
  expect(run).toMatchObject({ outcome: "ok", fetched: 5, board: 5, inPlaces: 2 });
  // Dubai and Berlin are not stored. The one that states no place may be anywhere on a board read whole: it is kept,
  // waiting for its place, and not counted in the places until its posting says where it is.
  expect(stored(store)).toEqual(["(none)", "Remote", "Riyadh, Saudi Arabia"]);
  expect(health).toMatchObject({ state: "working", onBoard: 5, board: 5, inPlaces: 2, openJobs: 2, setAside: 0 });
});

test("a user who allows any place sees every job on the board", async () => {
  const { health, store } = await lookAt([], readerArgs);
  expect(stored(store)).toHaveLength(5);
  expect(health).toMatchObject({ state: "working", onBoard: 5, inPlaces: null, openJobs: 5, setAside: 0 });
});

test("with the CLI's default filter on, the row said three jobs for a board of five: the failure this fixes", async () => {
  const { health } = await lookAt([], (url) => ["--company", url, "-q", ""]);
  expect(health).toMatchObject({ state: "working", onBoard: 3 });
});
