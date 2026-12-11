// A check end to end in the store: what the Inbox groups hold, why a job is set aside, which copies merge without a
// question, what a Settings change does to jobs already stored, and how posting texts are fetched.
import { expect, test } from "bun:test";
import {
  getJob, inboxDetailOf, inboxGroups, inboxJobs, matchingJobs, open, pendingPairs, saveScores, sourceRuns, startScoreRun,
  redoMerge, syncVerdicts, textQueue, undoMerge, upsertJob, type JobInput, type Store,
} from "../server/db/index.ts";
import { enrichTexts, type Fetcher, type TextTarget } from "../server/enrich.ts";
import { healthOf } from "../server/health.ts";
import { parsePreferences, type Preferences } from "../server/prefs.ts";
import { refreshSource, type Source, type SourceResult } from "../server/refresh.ts";

function prefs(raw: object): Preferences {
  const parsed = parsePreferences(raw);
  if (!parsed.ok) throw new Error(parsed.errors.join("; "));
  return parsed.prefs;
}

// An entry-level software and cloud profile in the Eastern Province and Riyadh, on-site or hybrid.
const OWNER = prefs({
  roles: ["Cloud Engineer", "DevOps Engineer", "Software Engineer", "Python Developer"],
  experience: ["intern", "entry"],
  locations: { allowed: ["Eastern Province", "Riyadh", "Saudi Arabia"] },
  workModes: ["onsite", "hybrid"],
  excludeTitleTerms: ["Senior"],
});

let n = 0;
const posting = (title: string, over: Partial<JobInput> = {}): JobInput => ({
  source: "fixture", url: `https://www.linkedin.com/jobs/view/${4_000_000 + ++n}`, company: "Acme", title, location: "Riyadh, Saudi Arabia", ...over,
});
const once = (postings: JobInput[], name = "fixture"): Source => {
  let given = false;
  return { name, run: async (): Promise<SourceResult> => (given ? { kind: "ok", postings: [] } : ((given = true), { kind: "ok", postings })) };
};
const check = (store: Store, postings: JobInput[], p = OWNER, name?: string) => refreshSource(store, once(postings, name), p);
const titles = (list: { title: string }[]) => list.map((j) => j.title).sort();

test("the Inbox groups: relevant jobs in main, middling scores lower, the rest set aside with a reason, none outside the places kept", async () => {
  const store = open(":memory:");
  await check(store, [
    posting("Cloud Engineer"), posting("Java Developer"), posting("Sales Executive"), posting("Senior Cloud Engineer"),
    posting("Python Developer", { location: "Jeddah, Saudi Arabia" }), posting("Software Engineer"), posting("DevOps Engineer"),
  ]);
  const ids = Object.fromEntries(inboxGroups(store).main.concat(inboxGroups(store).setAside).map((j) => [j.title, j.id]));
  const run = startScoreRun(store, { runtime: "claude", model: "m", effort: null, lang: "en", jobs: 2 });
  const scored = (title: string, aiScore: number) => ({ jobId: ids[title]!, aiScore, reasons: [], gaps: [], summary: "", lang: "en" as const, guard: "clean" });
  saveScores(store, run, [scored("Software Engineer", 40), scored("DevOps Engineer", 12)]);

  const { main, lower, setAside } = inboxGroups(store);
  expect(titles(main)).toEqual(["Cloud Engineer", "Java Developer"]);
  expect(main[0]).toMatchObject({ title: "Cloud Engineer", tier: "on_target", why: { code: "role" }, setAside: null });
  expect(titles(lower)).toEqual(["Software Engineer"]);
  const reasons = Object.fromEntries(setAside.map((j) => [j.title, j.setAside]));
  expect(reasons).toEqual({
    "Sales Executive": { kind: "off_target", why: { code: "other_field", term: "sales" } },
    "Senior Cloud Engineer": { kind: "filter", filters: ["title_terms"] },
    "DevOps Engineer": { kind: "low_score", score: 12 },
  });
  // Jeddah is outside the places: the job was never stored.
  expect(store.db.query("SELECT 1 FROM jobs WHERE title = 'Python Developer'").all()).toEqual([]);
  // The one-list Inbox the older screens read is main then lower; a set-aside job still opens.
  expect(inboxJobs(store).map((j) => j.title)).toEqual(["Cloud Engineer", "Java Developer", "Software Engineer"]);
  expect(inboxDetailOf(store, ids["Sales Executive"]!)).toMatchObject({ group: "set_aside", description: null });
});

test("a Settings change applies to the jobs already stored, and the next check brings the ones now in the places", async () => {
  const store = open(":memory:");
  const jeddah = posting("Cloud Engineer", { location: "Jeddah, Saudi Arabia" });
  await check(store, [posting("Data Analyst"), jeddah]);
  expect(inboxJobs(store)).toHaveLength(0);
  const wider = prefs({ ...OWNER, roles: [...OWNER.roles, "Data Analyst"], locations: { allowed: ["Riyadh", "Jeddah"] } });
  expect(syncVerdicts(store, wider)).toBe(true);
  expect(titles(inboxJobs(store))).toEqual(["Data Analyst"]);
  // The same preferences again recompute nothing.
  expect(syncVerdicts(store, wider)).toBe(false);
  // The Jeddah job was never stored: the next check that lists it stores it, as new.
  await check(store, [jeddah], wider);
  expect(titles(inboxJobs(store))).toEqual(["Cloud Engineer", "Data Analyst"]);
});

test("one remote job posted in several countries is one row of Set aside, and a Settings change folds its places again", async () => {
  const store = open(":memory:");
  const tabby = (id: string, location: string) =>
    posting("Cloud Engineer", { company: "Tabby", url: `https://tabby.pinpointhq.com/en/postings/${id}`, location, remote: true });
  await check(store, [tabby("a1", "Portugal, Remote/Portugal"), tabby("b2", "Spain, Remote/Spain"), tabby("c3", "Tbilisi, Remote/Georgia")]);
  const aside = inboxGroups(store).setAside;
  expect(aside).toHaveLength(1);
  expect(aside[0]).toMatchObject({ setAside: { kind: "filter" }, places: ["Spain, Remote/Spain", "Tbilisi, Remote/Georgia"] });

  // Remote allowed: the three are shown, still as one job with its places.
  const remote = prefs({ ...OWNER, workModes: ["onsite", "hybrid", "remote"], locations: { allowed: [] } });
  expect(syncVerdicts(store, remote)).toBe(true);
  expect(inboxGroups(store).setAside).toHaveLength(0);
  expect(inboxJobs(store).map((j) => [j.title, j.places.length])).toEqual([["Cloud Engineer", 2]]);
});

// Enough text to score from (db MIN_POSTING_CHARS).
const LONG_TEXT = `The posting. ${"Build and run the platform. ".repeat(20)}`;

test("identical copies merge silently, other cities group as one job, and only uncertain pairs of listed jobs ask", async () => {
  const store = open(":memory:");
  const report = await check(store, [
    posting("Cloud Engineer", { company: "Tabby", location: "Riyadh, Riyadh, Saudi Arabia" }),
    posting("Cloud Engineer", { company: "Tabby", location: "Riyadh, KSA" }),
    posting("Cloud Engineer", { company: "Tabby", url: "https://tabby.pinpointhq.com/en/postings/9f1", location: "Riyadh", description: LONG_TEXT }),
    posting("Platform Engineer", { company: "Datamatics", location: "Riyadh, Saudi Arabia" }),
    posting("Platform Engineer", { company: "Datamatics", location: "Dammam, Eastern, Saudi Arabia" }),
    // Set aside, so never asked about, though their titles are alike.
    posting("Senior Analyst, Vendor Management", { company: "Tabby" }),
    posting("Senior Analyst Vendor Management KSA", { company: "Tabby" }),
    // Listed and alike: the one question left.
    posting("Cloud Engineer", { company: "Mozn" }),
    posting("Cloud Engineer Saudization", { company: "Mozn" }),
  ]);
  expect(report).toMatchObject({ outcome: "ok", new: 9, silentMerges: 3, likelyPairs: 1 });
  const listed = inboxJobs(store);
  const tabby = listed.find((j) => j.company === "Tabby")!;
  expect(tabby.id).toBe("pinpoint:tabby/9f1");
  expect(tabby.copies).toHaveLength(2);
  expect(tabby.text.state).toBe("ready");
  expect(listed.find((j) => j.company === "Datamatics")!.places).toEqual(["Dammam, Saudi Arabia"]);
  expect(pendingPairs(store).map((p) => p.map((id) => getJob(store, id)!.title).sort())).toEqual([["Cloud Engineer", "Cloud Engineer Saudization"]]);

  // A silent merge comes undone, and the pair is not merged again on the next check.
  const copy = tabby.copies[0]!.id;
  expect(tabby.merged).toEqual(tabby.copies.map((c) => ({ id: c.id, kind: "identical" })));
  expect(undoMerge(store, copy)).toBe(true);
  await check(store, []);
  expect(inboxJobs(store).some((j) => j.id === copy)).toBe(true);

  // Undo of that: the job joins the one it was split from, once.
  expect(redoMerge(store, copy, tabby.id, "identical")).toBe(true);
  expect(redoMerge(store, copy, tabby.id, "identical")).toBe(false);
  expect(redoMerge(store, "nope", tabby.id, "identical")).toBe(false);
  expect(inboxJobs(store).some((j) => j.id === copy)).toBe(false);
  expect(inboxJobs(store).find((j) => j.id === tabby.id)!.copies).toHaveLength(2);
  await check(store, []);
  expect(inboxJobs(store).some((j) => j.id === copy)).toBe(false);
});

test("a re-read fills in a posting text the first read lacked", () => {
  const store = open(":memory:");
  const job = posting("Cloud Engineer");
  const { id } = upsertJob(store, job);
  expect(getJob(store, id)!.description).toBeNull();
  upsertJob(store, { ...job, description: "  Build the platform.  ", portalId: "4000001" });
  expect(getJob(store, id)).toMatchObject({ description: "Build the platform.", descriptionSource: "list", portalId: "4000001" });
  upsertJob(store, { ...job, description: "Something else" });
  expect(getJob(store, id)!.description).toBe("Build the platform.");
});

test("posting texts are fetched for listed jobs only, failures are kept per job, and the next run resumes", async () => {
  const store = open(":memory:");
  await check(store, [posting("Cloud Engineer"), posting("DevOps Engineer"), posting("Software Engineer"), posting("Sales Executive")]);
  expect(textQueue(store).map((j) => j.title).sort()).toEqual(["Cloud Engineer", "DevOps Engineer", "Software Engineer"]);
  const asked: string[] = [];
  const fetcher: Fetcher = async (job: TextTarget) => {
    asked.push(job.title);
    if (job.title === "DevOps Engineer") return { kind: "gone", error: "NOT_FOUND" };
    if (job.title === "Software Engineer") throw new Error("socket hang up");
    return { kind: "ok", text: `Build and run the cloud. ${"You will own the platform. ".repeat(20)}`, via: "detail" };
  };
  const first = await enrichTexts(store, fetcher, { concurrency: 2 });
  expect(first).toMatchObject({ tried: 3, fetched: 1, missing: { gone: 1, failed: 1 }, left: 0 });
  const state = Object.fromEntries(inboxJobs(store).map((j) => [j.title, j.text.state]));
  // A posting taken down leaves the list.
  expect(state).toEqual({ "Cloud Engineer": "ready", "Software Engineer": "failed" });
  // Only the failure is tried again; a closed posting and a fetched one are done.
  asked.length = 0;
  await enrichTexts(store, fetcher);
  expect(asked).toEqual(["Software Engineer"]);
  // Past its deadline the step takes no job: the check never waits on it.
  expect(await enrichTexts(store, fetcher, { deadline: 0 })).toMatchObject({ tried: 0, left: 1 });
});

test("every posting a board lists is stored, the ones the gate does not keep are set aside with their reason, and the run counts all of them", async () => {
  const store = open(":memory:");
  const source = "company:Tabby";
  const board: Source = {
    name: source,
    run: async () => ({
      kind: "ok",
      postings: [
        posting("Cloud Engineer", { source }), posting("Sales Executive", { source }), posting("Customer Service Representative", { source }),
      ],
    }),
  };
  const report = await refreshSource(store, board, OWNER);
  expect(report).toMatchObject({ outcome: "ok", fetched: 3, new: 3 });
  const { main, setAside } = inboxGroups(store);
  expect(titles(main)).toEqual(["Cloud Engineer"]);
  expect(titles(setAside)).toEqual(["Customer Service Representative", "Sales Executive"]);
  expect(setAside.every((j) => j.setAside?.kind === "off_target")).toBe(true);
  // Found, kept and set aside, as the Companies row says them.
  const health = healthOf(null, sourceRuns(store, source), (since) => matchingJobs(store, source, since));
  expect(health).toMatchObject({ state: "working", onBoard: 3, openJobs: 1, setAside: 2 });
});

test("a company's open jobs are the ones the user would see, and its health is judged on the whole board", async () => {
  const store = open(":memory:");
  const source = "company:Acme";
  const board: Source = {
    name: source,
    run: async () => ({ kind: "ok", postings: [posting("Cloud Engineer", { source }), posting("Senior Cloud Engineer", { source })], read: 40 }),
  };
  await refreshSource(store, board, OWNER);
  const runs = sourceRuns(store, source);
  // Of the 40 on the board, the two it gave are in the places; one is for the user, one set aside for its title.
  expect(healthOf(null, runs, (since) => matchingJobs(store, source, since))).toMatchObject({ state: "working", openJobs: 1, onBoard: 40, board: 40, inPlaces: 2, setAside: 1 });
});

test("a page that lists no jobs needs a look on the first read as much as on the tenth, and says what it said", () => {
  const run = (id: number, fetched: number) => ({ id, source: "company:Acme", startedAt: `2026-12-0${id}T09:00:00.000Z`, outcome: "ok" as const, fetched, new: 0, merged: 0, hidden: 0 });
  expect(healthOf(null, [run(1, 0)])).toMatchObject({ state: "needs_look", reason: "found_none" });
  expect(healthOf(null, [run(1, 0), run(2, 0), run(3, 0)])).toMatchObject({ state: "needs_look", reason: "found_none" });
  expect(healthOf(null, [run(1, 3), run(2, 0)])).toMatchObject({ state: "needs_look", reason: "found_none" });
  expect(healthOf(null, [run(1, 0), run(2, 4)])).toMatchObject({ state: "working", onBoard: 4 });
  const failed = { id: 4, source: "company:Acme", startedAt: "2026-12-04T09:00:00.000Z", outcome: "error" as const, error: "timed out after 120s" };
  expect(healthOf(null, [run(1, 3), failed])).toMatchObject({ state: "cant_reach", error: "timed out after 120s" });
});
