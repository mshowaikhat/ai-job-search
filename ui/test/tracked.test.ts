// The Tracker's routes: what it lists (jobs saved from the Inbox and the rows of the tracker CSV, as one list), how a
// job moves through its stages, what Remove does, and that Undo puts the file and the job back exactly.
import { afterEach, expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fakeDeps, fixtureWorkspace, type FixtureApplication, type FixtureJob } from "../scripts/fixture_workspace.ts";
import { createApi, type ApiErrorBody, type TrackChange, type Tracked, type TrackedDetail } from "../server/api.ts";
import { createApp } from "../server/app.ts";
import { readGroups } from "./inbox_read.ts";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const c of cleanups.splice(0).reverse()) c();
});

const POSTING = "We are hiring a data analyst in Riyadh. ".repeat(20);
const JOBS: FixtureJob[] = [
  { title: "Data Analyst", company: "Example Co", location: "Riyadh", postedDaysAgo: 1, foundDaysAgo: 0, description: POSTING },
  { title: "Senior Manager, Data", company: "Sample Bank", location: "Jeddah", postedDaysAgo: 2, foundDaysAgo: 0 },
  { title: "BI Developer", company: "Sample Health", location: "Riyadh", postedDaysAgo: 3, foundDaysAgo: 1 },
];

function setup(tracker?: FixtureApplication[]) {
  const { ws, cleanup } = fixtureWorkspace({ ranHoursAgo: 2, inbox: JOBS, tracker });
  const api = createApi(ws, fakeDeps());
  cleanups.push(cleanup, () => api.close());
  const app = createApp({ api: api.routes });
  const call = async <T>(method: string, path: string, body?: unknown) => {
    const res = await app.request(`/api${path}`, { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, body: (res.status === 204 ? null : await res.json()) as T & ApiErrorBody };
  };
  const csvPath = join(ws.repo, "job_search_tracker.csv");
  const inbox = () => readGroups(async (path) => (await call("GET", path)).body);
  return {
    call,
    inbox,
    csv: () => (existsSync(csvPath) ? readFileSync(csvPath, "utf8") : null),
    writeCsv: (text: string) => writeFileSync(csvPath, text),
    list: async () => (await call("GET", "/tracker")).body as unknown as Tracked[],
    // The id of the Inbox job with this title.
    async id(title: string) {
      const g = await inbox();
      return [...g.main, ...g.lower, ...g.setAside].find((j) => j.title === title)!.id;
    },
    async save(title: string) {
      const id = await this.id(title);
      expect((await call("POST", `/jobs/${encodeURIComponent(id)}/status`, { status: "saved" })).status).toBe(204);
      return id;
    },
    ref: (item: Tracked) => ({ company: item.company, role: item.role, from: item.status }),
    path: (item: Tracked) => `/tracker/${encodeURIComponent(item.key)}`,
  };
}

test("lists saved jobs to review first, then the CSV's rows by stage, each with the stored job it is about", async () => {
  const t = setup([
    { company: "Sample Health", role: "BI Developer", status: "applied", daysAgo: 12 },
    { company: "Elsewhere Ltd", role: "Accountant", status: "interview", daysAgo: 20 },
    { company: "Sample Bank", role: "Teller", status: "rejected", daysAgo: 40 },
    { company: "Old Co", role: "Clerk", status: "drafted", daysAgo: 2 },
  ]);
  const id = await t.save("Data Analyst");
  const list = await t.list();
  expect(list.map((i) => [i.stage, i.role])).toEqual([
    ["saved", "Data Analyst"], ["drafted", "Clerk"], ["applied", "BI Developer"], ["interview", "Accountant"], ["ended", "Teller"],
  ]);
  expect(list[0]).toMatchObject({ key: `job:${id}`, status: "saved", company: "Example Co", job: { id, location: "Riyadh" } });
  // The applied row is the BI Developer job the app found; the accountant application was made elsewhere.
  expect(list[2]!.job).toMatchObject({ title: "BI Developer", company: "Sample Health" });
  expect(list[3]!.job).toBeNull();

  const detail = await t.call<TrackedDetail>("GET", t.path(list[0]!));
  expect(detail.body.job!.description).toBe(POSTING.trim());
  expect((await t.call("GET", "/tracker/row-99")).body.code).toBe("not_found");
});

test("a saved job that already has an open row in the CSV shows once, as that row", async () => {
  const t = setup([{ company: "Example Co", role: "Data Analyst", status: "drafted", daysAgo: 0 }]);
  await t.save("Data Analyst");
  expect((await t.list()).map((i) => [i.key, i.stage])).toEqual([["row-1", "drafted"]]);
});

test("starting an application writes the job's row to the CSV, and Undo takes the row out and saves the job again", async () => {
  const t = setup();
  const id = await t.save("Senior Manager, Data");
  const [saved] = await t.list();
  expect(t.csv()).toBeNull();

  const moved = await t.call<TrackChange>("PUT", t.path(saved!), { ...t.ref(saved!), to: "drafted" });
  expect(moved.body.item).toMatchObject({ key: "row-1", stage: "drafted", company: "Sample Bank", role: "Senior Manager Data", job: { id } });
  expect(t.csv()!.split("\n")[1]).toMatch(/^\d{4}-\d{2}-\d{2},Sample Bank,,Senior Manager Data,,,drafted,.*https:\/\/jobs\.example\.com\/postings\/2,$/);
  expect((await t.list()).map((i) => i.stage)).toEqual(["drafted"]);
  // The old key is gone, so a second press of the same button changes nothing.
  expect((await t.call<TrackChange>("PUT", t.path(saved!), { ...t.ref(saved!), to: "drafted" })).status).toBe(404);

  const undone = await t.call<{ item: Tracked | null }>("POST", "/tracker/undo", { undo: moved.body.undo });
  expect(undone.body.item).toMatchObject({ key: `job:${id}`, stage: "saved" });
  expect(t.csv()!.trim().split("\n")).toHaveLength(1);
  expect((await t.call("POST", "/tracker/undo", { undo: moved.body.undo })).status).toBe(404);
});

test("a saved job can go straight to a later stage, and one Undo takes all of it back", async () => {
  const t = setup();
  const id = await t.save("Data Analyst");
  const [saved] = await t.list();
  const moved = await t.call<TrackChange>("PUT", t.path(saved!), { ...t.ref(saved!), to: "interview" });
  expect(moved.body.item).toMatchObject({ key: "row-1", stage: "interview", history: [{ kind: "moved", to: "interview" }] });
  await t.call("POST", "/tracker/undo", { undo: moved.body.undo });
  expect((await t.list()).map((i) => [i.key, i.stage])).toEqual([[`job:${id}`, "saved"]]);
});

test("a row moves between stages, back to review while it is not sent, and each Undo restores the file byte for byte", async () => {
  const t = setup([{ company: "Example Co", role: "Data Analyst", status: "drafted", daysAgo: 3, deadlineIn: 5 }]);
  const before = t.csv();
  const [row] = await t.list();
  const id = row!.job!.id;

  const applied = await t.call<TrackChange>("PUT", t.path(row!), { ...t.ref(row!), to: "applied" });
  expect(applied.body.item).toMatchObject({ stage: "applied", status: "applied" });
  const ended = await t.call<TrackChange>("PUT", t.path(row!), { ...t.ref(applied.body.item!), to: "no_response" });
  expect(ended.body.item).toMatchObject({ stage: "ended", status: "no_response" });
  await t.call("POST", "/tracker/undo", { undo: ended.body.undo });
  await t.call("POST", "/tracker/undo", { undo: applied.body.undo });
  expect(t.csv()).toBe(before);

  // Back to "To review": the row leaves the file and the job is saved in the DB.
  const back = await t.call<TrackChange>("PUT", t.path(row!), { ...t.ref(row!), to: "saved" });
  expect(back.body.item).toMatchObject({ key: `job:${id}`, stage: "saved" });
  expect(t.csv()!.trim().split("\n")).toHaveLength(1);
  await t.call("POST", "/tracker/undo", { undo: back.body.undo });
  expect(t.csv()).toBe(before);
  // The job was listed as new in the Inbox before; Undo leaves it as it was.
  expect((await t.inbox()).main.some((j) => j.id === id)).toBe(true);
});

test("Remove takes a saved job out of the Tracker and sets it aside in the Inbox, and Undo brings it back", async () => {
  const t = setup();
  const id = await t.save("Data Analyst");
  const [saved] = await t.list();
  const removed = await t.call<TrackChange>("DELETE", t.path(saved!), t.ref(saved!));
  expect(removed.body.item).toBeNull();
  expect(await t.list()).toEqual([]);
  expect((await t.inbox()).setAside[0]).toMatchObject({ id, setAside: { kind: "removed" } });

  await t.call("POST", "/tracker/undo", { undo: removed.body.undo });
  expect((await t.list()).map((i) => i.key)).toEqual([`job:${id}`]);
  expect((await t.inbox()).setAside.some((j) => j.id === id)).toBe(false);
});

test("Remove takes out an application that was never sent, and refuses one that was", async () => {
  const t = setup();
  const id = await t.save("Data Analyst");
  const [saved] = await t.list();
  const drafted = (await t.call<TrackChange>("PUT", t.path(saved!), { ...t.ref(saved!), to: "drafted" })).body.item!;
  const before = t.csv();

  const removed = await t.call<TrackChange>("DELETE", t.path(drafted), t.ref(drafted));
  expect(removed.status).toBe(200);
  expect(await t.list()).toEqual([]);
  expect(t.csv()!.trim().split("\n")).toHaveLength(1);
  expect((await t.inbox()).setAside[0]).toMatchObject({ id, setAside: { kind: "removed" } });

  await t.call("POST", "/tracker/undo", { undo: removed.body.undo });
  expect(t.csv()).toBe(before);
  expect((await t.list()).map((i) => [i.key, i.stage])).toEqual([["row-1", "drafted"]]);
  expect((await t.inbox()).setAside.some((j) => j.id === id)).toBe(false);

  const applied = (await t.call<TrackChange>("PUT", t.path(drafted), { ...t.ref(drafted), to: "applied" })).body.item!;
  expect((await t.call("DELETE", t.path(applied), t.ref(applied))).body.code).toBe("changed");
  expect((await t.list()).map((i) => i.stage)).toEqual(["applied"]);
});

test("a follow-up, an interview day and a note are added to the row, and Undo takes one back", async () => {
  const t = setup([{ company: "Example Co", role: "Data Analyst", status: "applied", daysAgo: 40 }]);
  const [row] = await t.list();
  const note = (body: unknown) => t.call<TrackChange>("POST", `${t.path(row!)}/notes`, { ...t.ref(row!), note: body });

  const followed = await note({ kind: "followed_up" });
  expect(followed.body.item).toMatchObject({ followUps: 1, history: [{ kind: "followed_up" }] });
  expect((await note({ kind: "interview", on: "2027-01-12" })).body.item).toMatchObject({ interviewOn: "2027-01-12" });
  const said = await note({ kind: "note", text: "They reply within two weeks" });
  expect(said.body.item!.history.at(-1)).toMatchObject({ kind: "note", text: "They reply within two weeks" });

  await t.call("POST", "/tracker/undo", { undo: said.body.undo });
  expect((await t.list())[0]!.history.map((h) => h.kind)).toEqual(["followed_up", "interview"]);

  expect((await note({ kind: "interview", on: "next week" })).status).toBe(400);
  expect((await note({ kind: "note", text: "  " })).status).toBe(400);
});

test("a change is refused when the item has changed or gone since the page read it, and Undo when the row has", async () => {
  const t = setup([{ company: "Example Co", role: "Data Analyst", status: "applied", daysAgo: 4 }]);
  const [row] = await t.list();
  expect((await t.call("PUT", t.path(row!), { ...t.ref(row!), to: "ended" })).status).toBe(400);
  expect((await t.call("PUT", t.path(row!), { company: "Example Co", role: "Data Analyst", from: "offer", to: "hired" })).body.code).toBe("changed");
  expect((await t.call("PUT", t.path(row!), { company: "Other Co", role: "Data Analyst", from: "applied", to: "interview" })).body.code).toBe("not_found");
  expect((await t.call("PUT", t.path(row!), { ...t.ref(row!), to: "saved" })).status).toBe(400);
  expect((await t.call("POST", "/tracker/undo", { undo: "nothing" })).body.code).toBe("not_found");

  const moved = await t.call<TrackChange>("PUT", t.path(row!), { ...t.ref(row!), to: "interview" });
  // /outcome in the terminal rewrites the row before Undo is pressed.
  const edited = t.csv()!.replace(",interview,", ",offer,");
  t.writeCsv(edited);
  expect((await t.call("POST", "/tracker/undo", { undo: moved.body.undo })).body.code).toBe("changed");
  expect(t.csv()).toBe(edited);
});
