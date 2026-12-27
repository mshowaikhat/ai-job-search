// What the last look found stays readable in the Inbox after the status line has moved on, and leads to those jobs, the
// ones it set aside included.
import { afterEach, expect, test } from "bun:test";
import { createApi, type AsidePage, type InboxView, type Status } from "../server/api.ts";
import type { InboxEntry } from "../src/lib/api.ts";
import { holdOf, holdOrder, lookOnly, viewRemoved, viewWithout } from "../src/inbox/model.ts";
import type { SourceResult } from "../server/refresh.ts";
import { fakeDeps, fixtureJob, fixtureWorkspace } from "../scripts/fixture_workspace.ts";
import { open } from "../server/db/index.ts";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const c of cleanups.splice(0).reverse()) c();
});

const TEXT = "A data analyst role building SQL models and dashboards for the retail team. ".repeat(8);

function served(answers: SourceResult[]) {
  const { ws, cleanup } = fixtureWorkspace({ jobs: 2, prefs: { roles: ["Data Analyst"] } });
  const api = createApi(ws, fakeDeps(() => [{ name: "company:Example Co", run: async () => answers.shift()! }]));
  cleanups.push(cleanup, () => api.close());
  const get = async <T>(path: string) => (await (await api.routes.request(path)).json()) as T;
  const look = async () => {
    await api.routes.request("/refresh", { method: "POST" });
    for (let i = 0; i < 300 && (await get<Status>("/status")).activity.phase !== "done"; i++) await Bun.sleep(10);
  };
  return { ws, get, look, inbox: () => get<InboxView>("/inbox/groups"), aside: (ask: string) => get<AsidePage>(`/inbox/aside?${ask}`) };
}

const analyst = { ...fixtureJob(90), title: "Data Analyst", company: "Look Co", description: TEXT };
const nurse = { ...fixtureJob(91), title: "Registered Nurse", company: "Look Co" };
const found = (...postings: ReturnType<typeof fixtureJob>[]): SourceResult => ({ kind: "ok", postings });

test("the last look is told by where its jobs are, a job set aside is a press away, and older jobs are not among them", async () => {
  const s = served([found(analyst, nurse)]);
  const before = await s.inbox();
  expect(before.last).toBeNull();
  await s.look();
  const { last, main, unscored, lower } = await s.inbox();
  expect(last).toMatchObject({ main: 1, unscored: 0, lower: 0, setAside: 1, repeats: 0 });
  expect(lookOnly({ main, unscored, lower, setAside: [] }, last).main.map((j) => j.title)).toEqual(["Data Analyst"]);
  expect((await s.aside("look=1")).jobs.map((j) => j.title)).toEqual(["Registered Nurse"]);
  expect((await s.aside("")).total).toBeGreaterThanOrEqual(1);
});

test("a look that finds nothing says so in place of the one before, and one that could not read keeps what is there", async () => {
  const s = served([found(analyst), { kind: "error", message: "down" }, found(analyst)]);
  await s.look();
  const first = (await s.inbox()).last;
  await s.look();
  expect((await s.inbox()).last).toEqual(first);
  await s.look();
  expect((await s.inbox()).last).toMatchObject({ main: 0, unscored: 0, lower: 0, setAside: 0, repeats: 0 });
});

test("a copy of a job already known is counted as repeated, and the job it was folded into is among the look's", async () => {
  const s = served([found(analyst), found({ ...analyst, url: `${analyst.url}-copy` })]);
  await s.look();
  await s.look();
  const { last, main, unscored, lower } = await s.inbox();
  expect(last).toMatchObject({ main: 0, repeats: 1 });
  expect(lookOnly({ main, unscored, lower, setAside: [] }, last).main.map((j) => j.title)).toEqual(["Data Analyst"]);
});

const job = (id: string, over: Partial<InboxEntry> = {}) => ({ id, title: id, company: null, firstSeen: "2026-12-02T09:00:30.000Z", group: "main", program: null, ...over }) as InboxEntry;
const LAST = { since: "2026-12-02T09:00:00.000Z", until: "2026-12-02T09:01:00.000Z", main: 1, unscored: 0, lower: 0, setAside: 0, repeats: 0, into: [] };

test("a look that cannot be written down still ends, and the next press starts another", async () => {
  const s = served([found(analyst), found(nurse)]);
  const store = open(s.ws.db);
  store.db.run("CREATE TRIGGER stuck BEFORE INSERT ON last_look BEGIN SELECT RAISE(ABORT, 'database is locked'); END");
  await s.look();
  const first = (await s.get<Status>("/status")).refresh!;
  expect(first.finished).toMatchObject({ ok: true });
  await s.look();
  expect((await s.get<Status>("/status")).refresh!.id).not.toBe(first.id);
  store.db.close();
});

test("saving or removing a job of the last look moves it in the line at once", () => {
  const view: InboxView = { main: [job("a"), job("old", { firstSeen: "2026-11-01T00:00:00.000Z" })], unscored: [], lower: [], setAside: { count: 0, programs: { graduate: 0, tamheer: 0 } }, last: LAST };
  expect(viewWithout(view, view.main[0]!).last).toMatchObject({ main: 0, setAside: 0 });
  expect(viewRemoved(view, view.main[0]!).last).toMatchObject({ main: 0, setAside: 1 });
  expect(viewRemoved(view, view.main[1]!).last).toEqual(LAST);
});

test("scores that come while the list is read move no row, and the best order is back once it is let go", () => {
  const before = { main: [job("a"), job("b")], unscored: [], lower: [], setAside: [] };
  const scored = { ...before, main: [job("b"), job("a")] };
  expect(holdOrder(scored, holdOf(before)).main.map((j) => j.id)).toEqual(["a", "b"]);
  expect(holdOrder(scored, null).main.map((j) => j.id)).toEqual(["b", "a"]);
});
