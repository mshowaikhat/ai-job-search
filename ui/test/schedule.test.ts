import { expect, test } from "bun:test";
import type { PsResult } from "../server/powershell.ts";
import { parsePreferences, type Preferences, type Schedule } from "../server/prefs.ts";
import { describe, install, nextRun, remove, status, taskSpec, TASK_NAME } from "../server/schedule.ts";

const schedule = (raw: object): Schedule => (parsePreferences({ schedule: raw }) as { ok: true; prefs: Preferences }).prefs.schedule;
const PATHS = { bun: "C:\\Users\\a b\\bun.exe", uiDir: "C:\\repo\\ui" };

test("each cadence maps to its trigger, with weekdays as the Saudi working week", () => {
  expect(taskSpec(schedule({}), PATHS)).toMatchObject({
    name: "Job search refresh",
    at: "18:00",
    trigger: { kind: "weekly", days: ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday"] },
  });
  expect(taskSpec(schedule({ cadence: "daily" }), PATHS).trigger).toEqual({ kind: "daily", every: 1 });
  expect(taskSpec(schedule({ cadence: "every_3_days" }), PATHS).trigger).toEqual({ kind: "daily", every: 3 });
  expect(taskSpec(schedule({ cadence: "weekly", time: "09:15" }), PATHS)).toMatchObject({ at: "09:15", trigger: { kind: "weekly", days: ["Thursday"] } });
});

test("the task runs the notifying refresh from ui/ without a window, and names a scratch root only when given one", () => {
  expect(taskSpec(schedule({}), PATHS)).toMatchObject({
    execute: "conhost.exe",
    arguments: `--headless "C:\\Users\\a b\\bun.exe" run refresh --notify`,
    workingDirectory: "C:\\repo\\ui",
  });
  expect(taskSpec(schedule({}), { ...PATHS, root: "C:\\tmp\\scratch root" }).arguments)
    .toBe(`--headless "C:\\Users\\a b\\bun.exe" run refresh --notify --root "C:\\tmp\\scratch root"`);
});

const fakePs = (out: PsResult) => {
  const envs: Record<string, string>[] = [];
  return { envs, ps: async (_script: string, env: Record<string, string> = {}) => (envs.push(env), out) };
};

test("install hands the spec to PowerShell as JSON data and surfaces its error", async () => {
  const ok = fakePs({ code: 0, stdout: "", stderr: "" });
  const spec = taskSpec(schedule({}), PATHS);
  await install(ok.ps, spec);
  expect(JSON.parse(ok.envs[0]!.TASK_SPEC!)).toEqual(spec);
  const denied = fakePs({ code: 1, stdout: "", stderr: "Access is denied." });
  await expect(install(denied.ps, spec)).rejects.toThrow("Access is denied.");
});

test("remove says whether there was a task, and status reads not installed and installed", async () => {
  expect(await remove(fakePs({ code: 0, stdout: "removed", stderr: "" }).ps)).toBe("removed");
  expect(await remove(fakePs({ code: 0, stdout: "absent", stderr: "" }).ps)).toBe("absent");

  const none = await status(fakePs({ code: 0, stdout: '{"installed":false}', stderr: "" }).ps);
  expect(describe(none)).toEqual([`"${TASK_NAME}" is not installed. Run: bun run schedule install`]);

  const ran = await status(fakePs({
    code: 0,
    stdout: '{"installed":true,"state":"Ready","arguments":"--headless bun run refresh --notify","nextRun":"2026-12-01T18:00:00+03:00","lastRun":"2026-11-30T18:00:00+03:00","lastResult":0}',
    stderr: "",
  }).ps);
  expect(describe(ran)).toEqual([
    `"${TASK_NAME}" is installed (ready)`,
    "  next run: 2026-12-01 18:00",
    "  last run: 2026-11-30 18:00, finished",
    "  runs: conhost.exe --headless bun run refresh --notify",
  ]);
});

test("remove also clears the sender's notifications and its Windows notification settings entry", async () => {
  const scripts: string[] = [];
  const envs: Record<string, string>[] = [];
  await remove(async (script, env = {}) => (scripts.push(script), envs.push(env), { code: 0, stdout: "removed", stderr: "" }));
  expect(envs[0]).toMatchObject({ TASK_NAME, APP_ID: "JobSearch.Refresh" });
  expect(scripts[0]).toContain("History.Clear($env:APP_ID)");
  expect(scripts[0]).toContain("Classes\\AppUserModelId\\$env:APP_ID");
  expect(scripts[0]).toContain("Notifications\\Settings\\$env:APP_ID");
});

test("the next run is the installed task's own, and null when there is no task", async () => {
  const installed = '{"installed":true,"state":"Ready","arguments":"","nextRun":"2026-12-01T18:00:00+03:00","lastRun":null,"lastResult":267011}';
  expect(await nextRun(fakePs({ code: 0, stdout: installed, stderr: "" }).ps)).toBe("2026-12-01T18:00:00+03:00");
  expect(await nextRun(fakePs({ code: 0, stdout: '{"installed":false}', stderr: "" }).ps)).toBeNull();
});
