// Jobs the user removed: where they are found again, how they come back, when they leave the view, and that leaving
// the view never makes the app forget a posting.
import { expect, test } from "bun:test";
import { inboxDetailOf, inboxGroups, inboxJobs, open, setStatus, skip, textMissing, textQueue, TIDY_DAYS, upsertJob, type JobInput, type Store } from "../server/db/index.ts";

let n = 0;
const posting = (title: string, over: Partial<JobInput> = {}): JobInput => ({
  source: "fixture", url: `https://jobs.example.com/set-aside/${++n}`, company: "Example Co", title, location: "Riyadh, Saudi Arabia", ...over,
});
const add = (store: Store, title: string, over?: Partial<JobInput>) => upsertJob(store, posting(title, over)).id;
const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
const removedAt = (store: Store, id: string, at: string) => store.db.query("UPDATE job_status SET updated_at = ? WHERE job_id = ?").run(at, id);

test("a removed job is listed under Set aside as removed by the user, the latest first, and comes back as new", () => {
  const store = open(":memory:");
  const [first, second, kept] = [add(store, "Data Analyst"), add(store, "BI Developer"), add(store, "Data Engineer")];
  skip(store, first, ["other"]);
  skip(store, second, ["other"]);
  removedAt(store, first, daysAgo(2));

  const { main, setAside } = inboxGroups(store);
  expect(main.map((j) => j.id)).toEqual([kept]);
  expect(setAside.map((j) => [j.title, j.setAside])).toEqual([["BI Developer", { kind: "removed" }], ["Data Analyst", { kind: "removed" }]]);
  // It opens like any Inbox job, and the counts of the list itself leave it out.
  expect(inboxDetailOf(store, first)).toMatchObject({ group: "set_aside", setAside: { kind: "removed" } });
  expect(inboxJobs(store).map((j) => j.id)).toEqual([kept]);

  setStatus(store, first, "new");
  const after = inboxGroups(store);
  expect(after.main.map((j) => j.id).sort()).toEqual([first, kept].sort());
  expect(after.setAside.map((j) => j.id)).toEqual([second]);
});

test("the tidy: a removed job leaves the view after TIDY_DAYS or when its posting closes, and is never found as new again", () => {
  const store = open(":memory:");
  const old = posting("Old Role");
  const [recent, stale, closed] = [add(store, "Recent Role"), upsertJob(store, old).id, add(store, "Closed Role")];
  for (const id of [recent, stale, closed]) skip(store, id, ["other"]);
  removedAt(store, recent, daysAgo(TIDY_DAYS - 1));
  removedAt(store, stale, daysAgo(TIDY_DAYS + 1));
  textMissing(store, closed, "gone", null);

  expect(inboxGroups(store).setAside.map((j) => j.title)).toEqual(["Recent Role"]);
  // The same posting, found again by a later check: still the job the user removed, not a new one.
  expect(upsertJob(store, old)).toEqual({ id: stale, created: false, moved: false });
  const groups = inboxGroups(store);
  expect([...groups.main, ...groups.lower, ...groups.setAside].map((j) => j.title)).toEqual(["Recent Role"]);
  expect(store.db.query<{ n: number }, []>("SELECT count(*) AS n FROM jobs").get()!.n).toBe(3);
});

test("the tidy also clears jobs the app set aside itself once they are old", () => {
  const store = open(":memory:");
  const [fresh, old] = [add(store, "Sales Executive"), add(store, "Sales Manager")];
  for (const id of [fresh, old]) store.db.query("INSERT INTO job_relevance (job_id, tier, why_code, why_term) VALUES (?, 'off_target', 'other_field', 'sales')").run(id);
  store.db.query("UPDATE jobs SET first_seen = ? WHERE id = ?").run(daysAgo(TIDY_DAYS + 5), old);
  expect(inboxGroups(store).setAside.map((j) => j.id)).toEqual([fresh]);
  // The view is as of the day it is read.
  expect(inboxGroups(store, new Date(Date.now() + (TIDY_DAYS + 1) * 86_400_000)).setAside).toEqual([]);
});

test("a saved job with no posting text is first in line to have it read", () => {
  const store = open(":memory:");
  const [listed, saved] = [add(store, "Data Analyst"), add(store, "BI Developer")];
  setStatus(store, saved, "saved");
  expect(textQueue(store).map((j) => j.id)).toEqual([saved, listed]);
});
