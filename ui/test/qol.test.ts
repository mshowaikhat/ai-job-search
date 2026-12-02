// The quality-of-life batch on the server, over made-up users in temp folders: a check that looks further back once,
// and pausing scheduled checks. Every
// source, schedule and scorer here is a fake; the scheduled run is the real script with no source installed.
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fakeDeps, fixtureWorkspace } from "../scripts/fixture_workspace.ts";
import { createApi, type LiveEvent, type SettingsView, type Status } from "../server/api.ts";
import { createApp } from "../server/app.ts";
import { localDay, parsePreferences, pausedOn, type Schedule } from "../server/prefs.ts";
import type { Source } from "../server/refresh.ts";
import type { Workspace } from "../server/workspace.ts";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const c of cleanups.splice(0).reverse()) c();
});

function setup(options: Parameters<typeof fixtureWorkspace>[0] = {}, sources?: (ws: Workspace) => Source[]) {
  const { ws, cleanup } = fixtureWorkspace(options);
  const api = createApi(ws, fakeDeps(sources));
  cleanups.push(cleanup, () => api.close());
  const app = createApp({ api: api.routes });
  const call = async <T>(path: string, method = "GET", body?: unknown) => {
    const res = await app.request(`/api${path}`, { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, body: (res.status === 204 ? null : await res.json()) as T };
  };
  return { ws, app, call };
}

// Reads /api/events until a refresh ends, after `act` starts one.
async function untilRefreshEnds(app: ReturnType<typeof createApp>, act: () => unknown) {
  const controller = new AbortController();
  const res = await app.request("/api/events", { signal: controller.signal });
  const reader = res.body!.getReader();
  const deadline = setTimeout(() => controller.abort(), 3000);
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    await act();
    while (true) {
      const { value, done } = await reader.read();
      if (done) return;
      buffer += decoder.decode(value, { stream: true });
      const blocks = buffer.split("\n\n");
      buffer = blocks.pop()!;
      for (const block of blocks) {
        const data = block.split("\n").find((l) => l.startsWith("data: "));
        const event = data && (JSON.parse(data.slice(6)) as LiveEvent);
        if (event && event.type === "refresh" && event.run.finished) return;
      }
    }
  } catch {
    // aborted at the deadline
  } finally {
    clearTimeout(deadline);
    controller.abort();
  }
}

test("a check asked to look further back reads that window once, and the next check goes back to its usual one", async () => {
  const windows: number[] = [];
  const source: Source = { name: "company:Example Co", run: async ({ days }) => (windows.push(days), { kind: "ok", postings: [] }) };
  const { app, call } = setup({ ranHoursAgo: 2 }, () => [source]);
  await untilRefreshEnds(app, () => call("/refresh", "POST", { days: 30 }));
  await untilRefreshEnds(app, () => call("/refresh", "POST", {}));
  expect(windows[0]).toBe(30);
  // The usual window: from the last read that worked (moments ago), with two days of overlap.
  expect(windows[1]).toBeLessThan(7);
  expect((await call("/refresh", "POST", { days: 45 })).status).toBe(400);
});

test("a paused schedule stops scheduled checks until its day and runs them again from it", () => {
  const parsed = parsePreferences({ schedule: { cadence: "daily", time: "18:00", notify: true, pausedUntil: "2026-12-10" } });
  if (!parsed.ok) throw new Error(parsed.errors.join("\n"));
  const schedule: Schedule = parsed.prefs.schedule;
  expect(pausedOn(schedule, new Date(2026, 11, 9, 23, 59))).toBe(true);
  expect(pausedOn(schedule, new Date(2026, 11, 10, 0, 1))).toBe(false);
  expect(pausedOn({ ...schedule, pausedUntil: undefined }, new Date(2026, 11, 9))).toBe(false);
  expect(localDay(new Date(2026, 0, 5))).toBe("2026-01-05");
  expect(parsePreferences({ schedule: { pausedUntil: "next week" } }).ok).toBe(false);
});

test("Settings pauses until a day and resumes, and refuses a day that is not one", async () => {
  const { ws, call } = setup();
  const base = { cadence: "daily", time: "18:00", notify: true };
  expect((await call<SettingsView>("/settings", "PUT", { schedule: { ...base, pausedUntil: "2026-12-24" } })).body.schedule.pausedUntil).toBe("2026-12-24");
  expect(JSON.parse(readFileSync(ws.prefs, "utf8")).schedule.pausedUntil).toBe("2026-12-24");
  expect((await call<SettingsView>("/settings", "PUT", { schedule: { ...base, pausedUntil: null } })).body.schedule.pausedUntil).toBeUndefined();
  expect(JSON.parse(readFileSync(ws.prefs, "utf8")).schedule).not.toHaveProperty("pausedUntil");
  expect((await call("/settings", "PUT", { schedule: { ...base, pausedUntil: "soon" } })).status).toBe(400);
});

test("pausing and resuming leave this computer's scheduled task alone; a new time still moves it", async () => {
  const { ws, cleanup } = fixtureWorkspace();
  const moved: unknown[] = [];
  const api = createApi(ws, { ...fakeDeps(), reschedule: async (_ws, s) => void moved.push(s) });
  cleanups.push(cleanup, () => api.close());
  const app = createApp({ api: api.routes });
  const put = (schedule: unknown) => app.request("/api/settings", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ schedule }) });
  const base = JSON.parse(readFileSync(ws.prefs, "utf8")).schedule;
  expect((await put({ ...base, pausedUntil: localDay(new Date(Date.now() + 7 * 86_400_000)) })).status).toBe(200);
  expect((await put({ ...base, pausedUntil: null })).status).toBe(200);
  await Bun.sleep(10);
  expect(moved).toEqual([]);
  expect((await put({ ...base, time: "07:00" })).status).toBe(200);
  await Bun.sleep(10);
  expect(moved).toHaveLength(1);
});

test("Find new jobs pressed during a pause still checks", async () => {
  const read: string[] = [];
  const source: Source = { name: "company:Example Co", run: async () => (read.push("read"), { kind: "ok", postings: [] }) };
  const { app, call } = setup({ ranHoursAgo: 2, pausedForDays: 9 }, () => [source]);
  expect((await call<SettingsView>("/settings")).body.schedule.pausedUntil).toBeDefined();
  await untilRefreshEnds(app, () => call("/refresh", "POST", {}));
  expect(read).toEqual(["read"]);
});

// Starts the refresh script twice as its own Bun process.
test("the scheduled run reads nothing while paused and says so in its log; a run the user starts is not paused", () => {
  const root = mkdtempSync(join(tmpdir(), "paused-"));
  try {
    mkdirSync(join(root, "profile"));
    writeFileSync(join(root, "profile", "preferences.json"), JSON.stringify({ schedule: { cadence: "daily", time: "18:00", notify: true, pausedUntil: "2999-01-01" } }));
    const script = join(import.meta.dir, "..", "scripts", "refresh.ts");
    const run = (...args: string[]) => Bun.spawnSync([process.execPath, script, "--root", root, ...args], { stdout: "pipe", stderr: "pipe", windowsHide: true });
    const scheduled = run("--notify");
    expect(scheduled.exitCode).toBe(0);
    expect(readFileSync(join(root, "profile", "schedule.log"), "utf8")).toContain("paused until 2999-01-01; nothing checked");
    // Without --notify it plans a check, and with no source installed in this folder it says so and fails.
    const own = run();
    expect(own.stdout.toString() + own.stderr.toString()).not.toContain("paused");
    expect(own.exitCode).toBe(1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 30000);
