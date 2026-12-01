// "Same job?": likely duplicates as refresh finds them, served for the card, and the user's answer remembered.
import { afterEach, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { fakeDeps, fixtureWorkspace } from "../scripts/fixture_workspace.ts";
import { createApi, type InboxDetail, type InboxJob, type Status } from "../server/api.ts";
import { createApp } from "../server/app.ts";
import {
  getHistory, getJob, getStatus, open, setStatus, unscoredJobs, type DuplicatePair, type DuplicateResult, type JobInput, type Store,
} from "../server/db/index.ts";
import { keeper } from "../server/dedup.ts";
import { parsePreferences, type Preferences } from "../server/prefs.ts";
import { refreshSource } from "../server/refresh.ts";

const NO_FILTERS = (parsePreferences({}) as { ok: true; prefs: Preferences }).prefs;

// One job posted in English on the company's board and in Arabic on a job site; the alias list ties the two names.
const ENGLISH: JobInput = {
  source: "fixture", url: "https://boards.greenhouse.io/tamara/jobs/1001", company: "Tamara", title: "Data Analyst",
  location: "Riyadh, Saudi Arabia", description: "We are hiring a data analyst in Riyadh. You will build dashboards in SQL and Power BI.",
};
const ARABIC: JobInput = {
  source: "fixture", url: "https://www.bayt.com/ar/saudi-arabia/jobs/910233/", company: "تمارا", title: "محلل بيانات",
  location: "الرياض", description: "محلل بيانات في الرياض.",
};

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const c of cleanups.splice(0).reverse()) c();
});

function setup() {
  const { ws, cleanup } = fixtureWorkspace();
  writeFileSync(ws.prefs, JSON.stringify({}));
  const store = open(ws.db, ws.repo);
  store.db.exec("INSERT INTO companies (name) VALUES ('Tamara')");
  store.db.exec("INSERT INTO company_aliases (company_id, alias, language) SELECT id, 'تمارا', 'ar' FROM companies WHERE name = 'Tamara'");
  const server = createApi(ws, fakeDeps());
  cleanups.push(cleanup, () => store.db.close(), () => server.close());
  const app = createApp({ api: server.routes });
  const call = async <T>(method: string, path: string, body?: unknown) => {
    const res = await app.request(`/api${path}`, {
      method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json()) as T & { code?: string } };
  };
  // A refresh that finds `postings`, through the same code `bun run refresh` and the Refresh button run.
  const refresh = (postings: JobInput[]) => refreshSource(store, { name: "fixture", run: async () => ({ kind: "ok", postings }) }, NO_FILTERS);
  return { store, call, refresh };
}

const ids = (store: Store) => store.db.query<{ id: string }, []>("SELECT id FROM jobs ORDER BY id").all().map((r) => r.id);

test("an Arabic and an English posting of one job come back as one pair, naming the job Same would keep", async () => {
  const { store, call, refresh } = setup();
  expect(await refresh([ENGLISH, ARABIC])).toMatchObject({ outcome: "ok", likelyPairs: 1 });
  const { body } = await call<DuplicatePair[]>("GET", "/duplicates");
  expect(body).toHaveLength(1);
  const [en] = ids(store).filter((id) => id.startsWith("greenhouse:"));
  expect(body[0]!.keep).toBe(en!);
  expect(body[0]!.id).toMatch(/^[0-9a-f]{16}$/);
  expect(body[0]!.jobs.map((j) => [j.company, j.title, j.status]).sort()).toEqual([
    ["Tamara", "Data Analyst", "new"],
    ["تمارا", "محلل بيانات", "new"],
  ]);
});

test("Same keeps the most complete posting; the other stays in the database with its history, out of the Inbox and scoring", async () => {
  const { store, call, refresh } = setup();
  await refresh([ENGLISH, ARABIC]);
  expect((await call<Status>("GET", "/status")).body.newJobs).toBe(1); // the second of the pair is held out of the list (and the count) until answered
  const [pair] = (await call<DuplicatePair[]>("GET", "/duplicates")).body;
  const ar = pair!.jobs.find((j) => j.company === "تمارا")!.id;
  const historyBefore = getHistory(store, ar);

  const answered = await call<DuplicateResult>("POST", `/duplicates/${pair!.id}`, { answer: "same" });
  expect(answered).toEqual({ status: 200, body: { answer: "same", kept: pair!.keep, merged: ar } });

  expect(getJob(store, ar)).toMatchObject({ title: "محلل بيانات", description: ARABIC.description });
  expect(getStatus(store, ar)).toBe("new");
  expect(getHistory(store, ar)).toEqual(historyBefore);
  expect((await call<Status>("GET", "/status")).body.newJobs).toBe(1);
  expect(unscoredJobs(store).map((j) => j.id)).toEqual([pair!.keep]);
  expect((await call<DuplicatePair[]>("GET", "/duplicates")).body).toEqual([]);

  // Seen again by the next refresh, the merged job stays merged and is not paired again.
  expect(await refresh([ENGLISH, ARABIC])).toMatchObject({ merged: 2, likelyPairs: 0 });
  expect((await call<Status>("GET", "/status")).body.newJobs).toBe(1);

  // A second tap gives the first result; changing the answer is refused.
  expect((await call<DuplicateResult>("POST", `/duplicates/${pair!.id}`, { answer: "same" })).body).toEqual(answered.body);
  expect(await call("POST", `/duplicates/${pair!.id}`, { answer: "different" })).toMatchObject({ status: 409, body: { code: "bad_request" } });
});

test("a merged job leaves the Inbox list and its detail is not found; the kept job stays in both", async () => {
  const { call, refresh } = setup();
  await refresh([ENGLISH, ARABIC]);
  const [pair] = (await call<DuplicatePair[]>("GET", "/duplicates")).body;
  const ar = pair!.jobs.find((j) => j.company === "تمارا")!.id;
  expect((await call<InboxJob[]>("GET", "/inbox")).body.map((j) => j.id).sort()).toEqual([pair!.keep, ar].sort());

  await call("POST", `/duplicates/${pair!.id}`, { answer: "same" });
  expect((await call<InboxJob[]>("GET", "/inbox")).body.map((j) => j.id)).toEqual([pair!.keep]);
  expect(await call("GET", `/jobs/${encodeURIComponent(ar)}`)).toMatchObject({ status: 404, body: { code: "not_found" } });
  expect(await call<InboxDetail>("GET", `/jobs/${encodeURIComponent(pair!.keep)}`)).toMatchObject({ status: 200, body: { id: pair!.keep } });
});

test("Different keeps the pair from coming back after the next refresh, and both jobs stay in the Inbox", async () => {
  const { call, refresh } = setup();
  await refresh([ENGLISH, ARABIC]);
  const [pair] = (await call<DuplicatePair[]>("GET", "/duplicates")).body;
  expect((await call<DuplicateResult>("POST", `/duplicates/${pair!.id}`, { answer: "different" })).body).toEqual({ answer: "different" });
  expect((await call<DuplicatePair[]>("GET", "/duplicates")).body).toEqual([]);

  expect(await refresh([ENGLISH, ARABIC])).toMatchObject({ outcome: "ok", likelyPairs: 0 });
  expect((await call<DuplicatePair[]>("GET", "/duplicates")).body).toEqual([]);
  expect((await call<Status>("GET", "/status")).body.newJobs).toBe(2);
  expect(await call("POST", `/duplicates/${pair!.id}`, { answer: "same" })).toMatchObject({ status: 409 });
});

test("a saved job merged into a new one leaves the kept job saved", async () => {
  const { store, call, refresh } = setup();
  await refresh([ENGLISH, ARABIC]);
  const [pair] = (await call<DuplicatePair[]>("GET", "/duplicates")).body;
  const ar = pair!.jobs.find((j) => j.company === "تمارا")!.id;
  setStatus(store, ar, "saved");
  await call("POST", `/duplicates/${pair!.id}`, { answer: "same" });
  expect([getStatus(store, pair!.keep), getStatus(store, ar)]).toEqual(["saved", "saved"]);
  expect(getHistory(store, pair!.keep).map((h) => h.to)).toEqual(["new", "saved"]);
});

test("a pending pair whose job was merged elsewhere is no longer offered", async () => {
  const { call, refresh } = setup();
  const job = (n: number, title: string, description: string): JobInput => ({
    source: "fixture", url: `https://site${n}.example/jobs/${n}`, company: "Tamara", title, location: "Riyadh", description,
  });
  // Three titles alike but not equal: equal ones merge silently, and a stage word ("Senior") makes another job.
  const [a, b, c] = [job(1, "Data Analyst", "A long and complete posting."), job(2, "Data Analyst Saudization", "Short."), job(3, "Analyst, Data", "")];
  expect(await refresh([a, b, c])).toMatchObject({ likelyPairs: 3 });
  const pairs = (await call<DuplicatePair[]>("GET", "/duplicates")).body;
  const ab = pairs.find((p) => p.jobs.every((j) => j.url !== c.url))!;
  expect(await call<DuplicateResult>("POST", `/duplicates/${ab.id}`, { answer: "same" })).toMatchObject({ body: { kept: "url:https://site1.example/jobs/1" } });

  const left = (await call<DuplicatePair[]>("GET", "/duplicates")).body;
  expect(left.map((p) => p.jobs.map((j) => j.id).sort())).toEqual([["url:https://site1.example/jobs/1", "url:https://site3.example/jobs/3"]]);
  const bc = pairs.find((p) => p.jobs.every((j) => j.url !== a.url))!;
  expect(await call("POST", `/duplicates/${bc.id}`, { answer: "same" })).toMatchObject({ status: 409 });
});

test("an unknown pair is not found and an answer other than same or different is refused", async () => {
  const { call, refresh } = setup();
  await refresh([ENGLISH, ARABIC]);
  const [pair] = (await call<DuplicatePair[]>("GET", "/duplicates")).body;
  expect(await call("POST", "/duplicates/0123456789abcdef", { answer: "same" })).toMatchObject({ status: 404, body: { code: "not_found" } });
  expect(await call("POST", `/duplicates/${pair!.id}`, { answer: "maybe" })).toMatchObject({ status: 400, body: { code: "bad_request" } });
  expect((await call<DuplicatePair[]>("GET", "/duplicates")).body).toHaveLength(1);
});

test("Same keeps the longer posting, then the one first seen earliest, then the lower id", () => {
  const at = (day: number) => `2026-11-0${day}T00:00:00.000Z`;
  expect(keeper({ id: "b", description: "long posting", firstSeen: at(2) }, { id: "a", description: "short", firstSeen: at(1) })).toBe("b");
  expect(keeper({ id: "b", description: "same", firstSeen: at(1) }, { id: "a", description: "same", firstSeen: at(2) })).toBe("b");
  expect(keeper({ id: "b", description: null, firstSeen: at(1) }, { id: "a", description: "  ", firstSeen: at(1) })).toBe("a");
});
