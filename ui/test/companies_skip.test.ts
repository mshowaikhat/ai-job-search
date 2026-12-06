// Skipping on the Companies screen: a suggested company and a register-interest task the person will not act on. A
// skip is kept on disk, so it holds through a new search, a new discovery and a restart, and taking it back restores it.
import { afterEach, expect, test } from "bun:test";
import { fakeDeps, FIXTURE_SUGGESTIONS, fixtureWorkspace } from "../scripts/fixture_workspace.ts";
import { createApi, type Followed, type SuggestionsView, type Task } from "../server/api.ts";
import { createApp } from "../server/app.ts";
import { open, setCompanyDoors } from "../server/db/index.ts";
import type { Door } from "../server/discover/doors.ts";
import type { Workspace } from "../server/workspace.ts";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const c of cleanups.splice(0).reverse()) c();
});

// One server over the workspace; a second call over the same folder is the app after a restart.
function serve(ws: Workspace, deps = fakeDeps()) {
  const api = createApi(ws, deps);
  cleanups.push(() => api.close());
  const app = createApp({ api: api.routes });
  const post = async <T>(path: string, body: unknown) => {
    const res = await app.request(`/api${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    return { status: res.status, body: (await res.json()) as T };
  };
  const get = async <T>(path: string) => (await (await app.request(`/api${path}`)).json()) as T;
  // Runs "suggest companies" to its end, as the page does.
  const search = async () => {
    let task = (await post<Task>("/tasks", { kind: "suggest" })).body;
    for (let i = 0; i < 500 && !task.finished; i++) {
      await Bun.sleep(2);
      task = await get<Task>(`/tasks/${task.id}`);
    }
    if (task.kind !== "suggest" || !task.finished?.ok) throw new Error(`the search did not finish: ${JSON.stringify(task)}`);
    return task.finished.result;
  };
  return { post, get, search };
}

function workspaceFor(options: Parameters<typeof fixtureWorkspace>[0]) {
  const { ws, cleanup } = fixtureWorkspace(options);
  cleanups.push(cleanup);
  return ws;
}

const names = (found: SuggestionsView | null) => found?.suggestions.map((s) => s.name) ?? [];

test("a skipped suggestion does not come back when the suggestions are found again, after a restart, or under another spelling", async () => {
  const ws = workspaceFor({ followed: [] });
  const app = serve(ws);
  await app.search();
  const skipped = await app.post<SuggestionsView>("/suggestions/skip", { name: "Sample Bank", skipped: true });
  expect(skipped.status).toBe(200);
  expect(names(skipped.body)).toEqual(["مثال القابضة", "Example Logistics", "Sample Pay"]);
  expect(skipped.body.skipped).toEqual(["Sample Bank"]);

  expect(names(await app.search())).not.toContain("Sample Bank");
  expect(names(await serve(ws).get<SuggestionsView>("/suggestions"))).not.toContain("Sample Bank");

  // A later search that writes the name another way, or names the same careers link, is the same company.
  const respelled = FIXTURE_SUGGESTIONS.map((s) => (s.name === "Sample Bank" ? { ...s, name: "SAMPLE  bank" } : s));
  expect(names(await serve(ws, fakeDeps(undefined, respelled)).search())).toEqual(["مثال القابضة", "Example Logistics", "Sample Pay"]);
  const renamed = FIXTURE_SUGGESTIONS.map((s) => (s.name === "Sample Bank" ? { ...s, name: "Sample Bank Group" } : s));
  expect(names(await serve(ws, fakeDeps(undefined, renamed)).search())).not.toContain("Sample Bank Group");
});

test("undoing a skipped suggestion puts it back where it was, and skipping twice is one skip", async () => {
  const ws = workspaceFor({ followed: [] });
  const app = serve(ws);
  const before = names(await app.search());
  await app.post("/suggestions/skip", { name: "Example Logistics", skipped: true });
  await app.post("/suggestions/skip", { name: "Example Logistics", skipped: true });
  const back = await app.post<SuggestionsView>("/suggestions/skip", { name: "Example Logistics", skipped: false });
  expect(names(back.body)).toEqual(before);
  expect(back.body.skipped).toEqual([]);
  expect(names(await serve(ws).get<SuggestionsView>("/suggestions"))).toEqual(before);
});

test("a skip without a name is refused", async () => {
  const app = serve(workspaceFor({ followed: [] }));
  expect((await app.post("/suggestions/skip", { skipped: true })).status).toBe(400);
  expect((await app.post("/suggestions/skip", { name: "Sample Bank" })).status).toBe(400);
});

const NESR = "https://nesr.com/careers/";
const FORM: Door = { program: "jobs", how: "form", url: NESR, label: "NESR - Careers" };
const BOX: Door = { program: "jobs", how: "mailbox", url: "mailto:careers@nesr.com", label: "careers@nesr.com" };

test("a skipped register-interest task stays skipped through a restart and a new discovery of the same door, and undo restores it", async () => {
  const ws = workspaceFor({ followed: [{ name: "NESR", careers_url: NESR }], found: { NESR: { kind: "none" } }, doors: { NESR: [FORM, BOX] } });
  const app = serve(ws);
  const tasks = (list: Followed[]) => list.find((c) => c.name === "NESR")!.interest.map((t) => [t.url, t.state]);

  const skipped = await app.post<Followed>("/companies/NESR/interest", { url: BOX.url, skipped: true });
  expect(skipped.status).toBe(200);
  expect(tasks([skipped.body])).toEqual([[NESR, "todo"], [BOX.url, "skipped"]]);

  expect(tasks(await serve(ws).get<Followed[]>("/companies"))).toEqual([[NESR, "todo"], [BOX.url, "skipped"]]);
  const store = open(ws.db, ws.repo);
  setCompanyDoors(store, "NESR", [FORM, BOX]);
  store.db.close();
  expect(tasks(await app.get<Followed[]>("/companies"))).toEqual([[NESR, "todo"], [BOX.url, "skipped"]]);

  const undone = await app.post<Followed>("/companies/NESR/interest", { url: BOX.url, skipped: false });
  expect(tasks([undone.body])).toEqual([[NESR, "todo"], [BOX.url, "todo"]]);
  expect(tasks(await serve(ws).get<Followed[]>("/companies"))).toEqual([[NESR, "todo"], [BOX.url, "todo"]]);
});

test("a task marked done is done, and skipping refuses a task the company does not have", async () => {
  const ws = workspaceFor({ followed: [{ name: "NESR", careers_url: NESR }], found: { NESR: { kind: "none" } }, doors: { NESR: [FORM] } });
  const app = serve(ws);
  expect((await app.post<Followed>("/companies/NESR/interest", { url: NESR, done: true })).body.interest[0]!.state).toBe("done");
  expect((await app.post("/companies/NESR/interest", { url: "mailto:other@nesr.com", skipped: true })).status).toBe(404);
  expect((await app.post("/companies/Nobody/interest", { url: NESR, skipped: true })).status).toBe(404);
});
