import { expect, test } from "bun:test";
import type { PsResult, RunPowerShell } from "../server/powershell.ts";
import { parsePreferences, type Preferences, type Schedule } from "../server/prefs.ts";
import { describe, install, nextRun, remove, SCRIPTS, status, TASK_NAME, taskNameFor, taskSpec, type ScheduledTask } from "../server/schedule.ts";

const schedule = (raw: object): Schedule => (parsePreferences({ schedule: raw }) as { ok: true; prefs: Preferences }).prefs.schedule;
const UI = "C:\\repo\\ui";
const OTHER_UI = "C:\\Users\\a\\ai-job-search-test\\ui";
const PATHS = { bun: "C:\\Users\\a b\\bun.exe", uiDir: UI };

test("each cadence maps to its trigger, with weekdays as the Saudi working week", () => {
  expect(taskSpec(schedule({}), PATHS)).toMatchObject({
    name: taskNameFor(UI),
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

test("each copy's task carries its folder in its name and description, and two folders never share a name", () => {
  expect(taskNameFor(UI)).toMatch(/^Job search refresh \(repo [0-9a-f]{6}\)$/);
  expect(taskNameFor("C:\\Repo\\UI\\").toLowerCase()).toBe(taskNameFor(UI).toLowerCase());
  expect(taskNameFor("D:\\repo\\ui")).not.toBe(taskNameFor(UI));
  expect(taskSpec(schedule({}), PATHS).description).toContain("AI Job Search in C:\\repo.");
});

// Task Scheduler in memory: it answers the module's four scripts and records every change made to it.
function fakeScheduler(tasks: ScheduledTask[], fail: Partial<PsResult> | null = null) {
  const changes: string[] = [];
  let sender = true;
  const ps: RunPowerShell = async (script, env = {}) => {
    if (fail) return { code: 1, stdout: "", stderr: "", ...fail };
    if (script === SCRIPTS.list) return { code: 0, stdout: JSON.stringify(tasks.filter((t) => t.name.toLowerCase().startsWith(env.TASK_FAMILY!.toLowerCase()))), stderr: "" };
    if (script === SCRIPTS.register) {
      const spec = JSON.parse(env.TASK_SPEC!);
      const task: ScheduledTask = { name: spec.name, path: "\\", workingDirectory: spec.workingDirectory, arguments: spec.arguments, state: "Ready", nextRun: "2026-12-03T18:00:00+03:00", lastRun: null, lastResult: 0x41303 };
      tasks = [...tasks.filter((t) => t.name !== spec.name), task];
      changes.push(`register ${spec.name}`);
    } else if (script === SCRIPTS.unregister) {
      tasks = tasks.filter((t) => !(t.name === env.TASK_NAME && t.path === env.TASK_PATH));
      changes.push(`unregister ${env.TASK_NAME}`);
    } else if (script === SCRIPTS.forgetSender) {
      sender = false;
      changes.push("forget sender");
    } else throw new Error("unknown script");
    return { code: 0, stdout: "", stderr: "" };
  };
  return { ps, changes, tasks: () => tasks, sender: () => sender };
}

const task = (name: string, workingDirectory: string | null, over: Partial<ScheduledTask> = {}): ScheduledTask => ({
  name, path: "\\", workingDirectory, arguments: "--headless bun run refresh --notify", state: "Ready",
  nextRun: "2026-12-01T18:00:00+03:00", lastRun: "2026-11-30T18:00:00+03:00", lastResult: 0, ...over,
});

test("off removes only this copy's task, says another copy's is left alone, and keeps the notification sender it needs", async () => {
  const other = task(taskNameFor(OTHER_UI), OTHER_UI);
  const s = fakeScheduler([task(taskNameFor(UI), UI), other]);
  expect(await remove(s.ps, UI)).toEqual({ removed: true, others: [{ name: other.name, folder: "C:\\Users\\a\\ai-job-search-test" }] });
  expect(s.changes).toEqual([`unregister ${taskNameFor(UI)}`]);
  expect(s.tasks()).toEqual([other]);
  expect(s.sender()).toBe(true);

  // Off again: nothing of this copy's is left, and the other copy's task is still untouched.
  expect(await remove(s.ps, UI)).toMatchObject({ removed: false });
  expect(s.tasks()).toEqual([other]);
});

test("off with no other copy removes the task and the notification sender", async () => {
  const s = fakeScheduler([task(taskNameFor(UI), UI)]);
  expect(await remove(s.ps, UI)).toEqual({ removed: true, others: [] });
  expect(s.changes).toEqual([`unregister ${taskNameFor(UI)}`, "forget sender"]);
});

test("an older task named before names carried the folder is this copy's when it starts in this folder", async () => {
  // The task an earlier version registered, here for another copy: it is not this one's to remove.
  const legacyOther = task("Job search refresh", OTHER_UI);
  const s = fakeScheduler([legacyOther]);
  expect(await remove(s.ps, UI)).toMatchObject({ removed: false, others: [{ name: "Job search refresh" }] });
  expect(s.tasks()).toEqual([legacyOther]);

  // This copy's own older task moves to the new name when the schedule changes.
  const mine = fakeScheduler([task("Job search refresh", UI), legacyOther].slice(0, 1));
  await install(mine.ps, taskSpec(schedule({ cadence: "daily" }), PATHS));
  expect(mine.changes).toEqual([`register ${taskNameFor(UI)}`, "unregister Job search refresh"]);
  expect(mine.tasks().map((t) => t.name)).toEqual([taskNameFor(UI)]);
});

test("a task installed before the rename to AI Job Search keeps its name and gets the new description in place", async () => {
  // The name is the identifier every copy finds its task by, so it does not change; a task a pre-rename copy made is
  // registered again under the same name (Register-ScheduledTask -Force replaces its description), not duplicated.
  expect(TASK_NAME).toBe("Job search refresh");
  const s = fakeScheduler([task(taskNameFor(UI), UI)]);
  const spec = taskSpec(schedule({}), PATHS);
  await install(s.ps, spec);
  expect(s.changes).toEqual([`register ${taskNameFor(UI)}`]);
  expect(spec.description).toContain("AI Job Search in C:\\repo.");
  expect(SCRIPTS.register).toContain("-Description $s.description");
  expect(SCRIPTS.register).toMatch(/Register-ScheduledTask [^\n]*-Force/);
});

test("a change moves only this copy's task, and a name another copy holds is refused, not overwritten", async () => {
  const other = task(taskNameFor(OTHER_UI), OTHER_UI);
  const s = fakeScheduler([other]);
  const spec = taskSpec(schedule({ cadence: "weekly" }), PATHS);
  expect(await install(s.ps, spec)).toEqual({ others: [{ name: other.name, folder: "C:\\Users\\a\\ai-job-search-test" }] });
  expect(s.changes).toEqual([`register ${spec.name}`]);
  expect(s.tasks().find((t) => t.name === other.name)).toEqual(other);

  const squatted = fakeScheduler([task(spec.name.toUpperCase(), OTHER_UI)]);
  await expect(install(squatted.ps, spec)).rejects.toThrow("belongs to another copy");
  expect(squatted.changes).toEqual([]);
});

test("status reads this copy's task and names the others plainly", async () => {
  const other = task(taskNameFor(OTHER_UI), OTHER_UI);
  const none = await status(fakeScheduler([other]).ps, UI);
  expect(none).toMatchObject({ installed: false });
  expect(describe(none)).toEqual([
    "This copy's scheduled task is not installed. Run: bun run schedule install",
    `Another copy of AI Job Search (C:\\Users\\a\\ai-job-search-test) has its own scheduled task, "${other.name}". It was left alone.`,
  ]);

  const ran = await status(fakeScheduler([task(taskNameFor(UI), UI)]).ps, UI);
  expect(describe(ran)).toEqual([
    `"${taskNameFor(UI)}" is installed (ready)`,
    "  next run: 2026-12-01 18:00",
    "  last run: 2026-11-30 18:00, finished",
    "  runs: conhost.exe --headless bun run refresh --notify",
  ]);
  expect(await nextRun(fakeScheduler([task(taskNameFor(UI), UI)]).ps, UI)).toBe("2026-12-01T18:00:00+03:00");
  expect(await nextRun(fakeScheduler([other]).ps, UI)).toBeNull();
});

test("PowerShell's error is surfaced, and the spec reaches it as JSON data", async () => {
  await expect(install(fakeScheduler([], { stderr: "Access is denied." }).ps, taskSpec(schedule({}), PATHS))).rejects.toThrow("Access is denied.");
  const s = fakeScheduler([]);
  const spec = taskSpec(schedule({}), PATHS);
  await install(s.ps, spec);
  expect(s.tasks()[0]).toMatchObject({ name: spec.name, workingDirectory: UI });
});

test("forgetting the sender clears its notifications and its Windows notification settings entry", () => {
  expect(SCRIPTS.forgetSender).toContain("History.Clear($env:APP_ID)");
  expect(SCRIPTS.forgetSender).toContain("Classes\\AppUserModelId\\$env:APP_ID");
  expect(SCRIPTS.forgetSender).toContain("Notifications\\Settings\\$env:APP_ID");
});
