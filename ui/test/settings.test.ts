// The Settings routes over a made-up user: what they read and what they write into preferences.json. Every model list and
// schedule here is a fake. The check for updates is in update_check.test.ts.
import { afterEach, expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fakeDeps, fixtureWorkspace, FIXTURE_MODELS } from "../scripts/fixture_workspace.ts";
import { yearsLimit } from "../server/choices.ts";
import { createApi, type ApiDeps, type ModelList, type SettingsView } from "../server/api.ts";
import { createApp } from "../server/app.ts";
import { loadPreferences } from "../server/prefs.ts";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const c of cleanups.splice(0).reverse()) c();
});

function setup(options: Parameters<typeof fixtureWorkspace>[0] = {}, deps: Partial<ApiDeps> = {}) {
  const { ws, cleanup } = fixtureWorkspace(options);
  const api = createApi(ws, { ...fakeDeps(), ...deps });
  cleanups.push(cleanup, () => api.close());
  const app = createApp({ api: api.routes });
  const call = async <T>(path: string, method = "GET", body?: unknown) => {
    const res = await app.request(`/api${path}`, { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, body: (await res.json()) as T };
  };
  return { ws, app, call, raw: () => JSON.parse(readFileSync(ws.prefs, "utf8")) };
}

test("settings read the scoring choice, schedule, browser and filters, with nothing chosen for a new user", async () => {
  const { call } = setup();
  const { status, body } = await call<SettingsView>("/settings");
  expect(status).toBe(200);
  expect(body.scoring).toBeNull();
  expect(body.schedule).toEqual({ cadence: "weekdays", time: "18:00", notify: true } as SettingsView["schedule"]);
  expect(body.browser).toBe("headless");
  expect(body.filters).toEqual({ salaryMin: null, places: [], remote: true, workModes: [], employmentTypes: [], excludeTitleTerms: [], roles: [], experience: [], graduatePrograms: null, tamheer: null, maxYearsAsked: null });
  expect(body.installed).toEqual({ claude: true, opencode: true });
});

test("a change is merged into preferences.json, keeping what Settings does not show", async () => {
  const { ws, call, raw } = setup();
  writeFileSync(ws.prefs, JSON.stringify({ beginner: true, linkedin: { enabled: true }, salaryMin: { amount: 120000, currency: "SAR", period: "year" } }));
  expect((await call<SettingsView>("/settings")).body.filters.salaryMin).toBe(10000);
  const change = {
    scoring: { runtime: "opencode", model: "opencode/beam-free", effort: null },
    browser: "visible",
    filters: { salaryMin: 15000, places: ["Riyadh", " Jeddah ", "Riyadh"], employmentTypes: ["full_time"], excludeTitleTerms: ["intern"] },
  };
  const { status, body } = await call<SettingsView>("/settings", "PUT", change);
  expect(status).toBe(200);
  expect(body.scoring).toEqual(change.scoring as SettingsView["scoring"]);
  expect(body.filters).toEqual({ salaryMin: 15000, places: ["Riyadh", "Jeddah"], remote: true, workModes: [], employmentTypes: ["full_time"], excludeTitleTerms: ["intern"], roles: [], experience: [], graduatePrograms: null, tamheer: null, maxYearsAsked: null });
  const file = raw();
  expect(file.beginner).toBe(true);
  expect(file.linkedin).toEqual({ enabled: true });
  expect(file.salaryMin).toEqual({ amount: 15000, currency: "SAR", period: "month" });
  expect(file.browser).toEqual({ maxRung: "visible" });
  expect(loadPreferences(ws.prefs).ok).toBe(true);
  // The same change twice leaves the same file.
  const before = readFileSync(ws.prefs, "utf8");
  await call("/settings", "PUT", change);
  expect(readFileSync(ws.prefs, "utf8")).toBe(before);
  // No minimum takes the minimum out.
  await call("/settings", "PUT", { filters: { salaryMin: null } });
  expect(raw().salaryMin).toBeUndefined();
});

test("the years limit of the levels can be taken away, and given back", async () => {
  const { ws, call, raw } = setup();
  writeFileSync(ws.prefs, JSON.stringify({ experience: ["entry"] }));
  const save = async (maxYearsAsked: number | "none" | null) => {
    const { status, body } = await call<SettingsView>("/settings", "PUT", { filters: { maxYearsAsked } });
    const read = loadPreferences(ws.prefs);
    return [status, body.filters.maxYearsAsked, raw().maxYearsAsked, read.ok && yearsLimit(read.prefs)];
  };
  expect(await save("none")).toEqual([200, "none", "none", null]);
  expect(await save(4)).toEqual([200, 4, 4, 4]);
  expect(await save(null)).toEqual([200, null, undefined, 2]);
});

test("a change that is not a setting, or would not parse, is refused and nothing is written", async () => {
  const { ws, call } = setup();
  const before = readFileSync(ws.prefs, "utf8");
  for (const bad of [{}, { nationality: "x" }, { browser: "kiosk" }, { scoring: { runtime: "gpt", model: "x" } }, { filters: { salaryMin: -5 } }, { filters: { maxYearsAsked: 2.5 } }, { filters: { maxYearsAsked: 61 } }, { filters: { employmentTypes: ["gig"] } }, { schedule: { cadence: "hourly", time: "18:00", notify: true } }]) {
    expect((await call("/settings", "PUT", bad)).status).toBe(400);
  }
  expect(readFileSync(ws.prefs, "utf8")).toBe(before);
});

test("a schedule change saves at once, Task Scheduler follows in the background, and the last choice wins", async () => {
  const moved: unknown[] = [];
  let release = () => {};
  const { call, raw } = setup({}, {
    // Task Scheduler is slow: the first change is still being applied when the next two arrive.
    reschedule: (_ws, s) => new Promise<void>((resolve) => {
      moved.push(s);
      release = resolve;
    }),
  });
  const daily = { cadence: "daily", time: "07:30", notify: false, enabled: true };
  const weekly = { cadence: "weekly", time: "09:00", notify: true, enabled: true };
  const off = { ...weekly, enabled: false };
  for (const schedule of [daily, weekly, off]) expect((await call("/settings", "PUT", { schedule })).status).toBe(200);
  // Every save is in the file before Task Scheduler has answered once; off is a saved choice like any other.
  expect(raw().schedule).toEqual(off);
  expect(moved).toEqual([daily]);
  expect((await call<{ schedule: { saving: boolean } }>("/status")).body.schedule.saving).toBe(true);
  release();
  await Bun.sleep(10);
  // The two changes made while the first applied are applied once, as the file has them now.
  expect(moved).toEqual([daily, off]);
  release();
  await Bun.sleep(10);
  expect((await call<{ schedule: { saving: boolean } }>("/status")).body.schedule.saving).toBe(false);
  await call("/settings", "PUT", { browser: "visible" });
  expect(moved).toHaveLength(2);
});

test("a schedule change made while the task is read back after the last one is still applied", async () => {
  const moved: unknown[] = [];
  const reads: (() => void)[] = [];
  const { call } = setup({}, {
    reschedule: async (_ws, s) => void moved.push(s),
    // Reading the task back is slow; the user changes the time again meanwhile.
    taskState: () => new Promise((resolve) => reads.push(() => resolve({ installed: true, nextRun: null, otherCopies: [] }))),
  });
  const first = { cadence: "daily", time: "20:30", notify: true, enabled: true };
  const second = { ...first, time: "18:00" };
  await call("/settings", "PUT", { schedule: first });
  await Bun.sleep(10);
  expect(moved).toEqual([first]);
  await call("/settings", "PUT", { schedule: second });
  for (const read of reads.splice(0)) read();
  await Bun.sleep(10);
  expect(moved).toEqual([first, second]);
  for (const read of reads.splice(0)) read();
  await Bun.sleep(10);
  expect((await call<{ schedule: { saving: boolean } }>("/status")).body.schedule.saving).toBe(false);
});

test("the language chosen in Settings is saved where setup keeps it, for the launcher and the scheduled check", async () => {
  const { ws, call } = setup();
  const marker = join(dirname(ws.prefs), "setup.json");
  const before = JSON.parse(readFileSync(marker, "utf8"));
  expect((await call<{ saved: boolean }>("/language", "PUT", { lang: "ar" })).body).toEqual({ saved: true });
  expect(JSON.parse(readFileSync(marker, "utf8"))).toEqual({ ...before, language: "ar" });
  expect((await call("/language", "PUT", { lang: "fr" })).status).toBe(400);
  expect((await call("/language", "PUT")).status).toBe(400);

  // Before setup has finished there is no marker to hold it, and none is made.
  const fresh = setup({ setup: "needed" });
  expect((await fresh.call<{ saved: boolean }>("/language", "PUT", { lang: "ar" })).body).toEqual({ saved: false });
  expect(existsSync(join(dirname(fresh.ws.prefs), "setup.json"))).toBe(false);
});

test("status never waits on Task Scheduler", async () => {
  const { call } = setup({}, { taskState: () => new Promise(() => {}) });
  const started = Date.now();
  const status = await call<{ nextRun: string | null; schedule: { installed: boolean | null } }>("/status");
  expect(Date.now() - started).toBeLessThan(1000);
  expect(status.body).toMatchObject({ nextRun: null, schedule: { installed: null } });
});

test("models are listed live from the runtime's CLI, free ones marked, and a missing runtime says so", async () => {
  const { call } = setup({}, { models: async (r) => (r === "opencode" ? null : FIXTURE_MODELS.claude) });
  const claude = await call<ModelList>("/models/claude");
  expect(claude.body).toEqual({ installed: true, models: FIXTURE_MODELS.claude });
  expect(claude.body.models.every((m) => !m.free)).toBe(true);
  expect((await call<ModelList>("/models/opencode")).body).toEqual({ installed: false, models: [] });
  expect((await call("/models/gpt")).status).toBe(400);
  expect(FIXTURE_MODELS.opencode.filter((m) => m.free).map((m) => m.id)).toEqual(["opencode/beam-free", "opencode/big-pickle"]);
});

test("the app no longer has a way to merge an update itself", async () => {
  const { call } = setup();
  expect((await call("/update", "POST")).status).toBe(404);
  expect((await call("/update")).status).toBe(404);
});
