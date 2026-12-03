// The Windows Task Scheduler entry that runs `bun run refresh --notify`. It
// runs as the current user, only while they are logged on (a notification
// needs their desktop), with no admin rights and no stored password. Install
// and remove converge: installing twice leaves one task, removing twice is fine.
//
// Each copy of the app on a computer has its own task. A task belongs to the
// copy whose ui/ folder its action starts in, whatever its name, so an older
// task named before names carried the folder is still recognised. Install,
// remove and status act only on this copy's task; another copy's is reported
// and left alone. PowerShell only lists, registers and unregisters; which task
// is whose is decided here, where the tests can reach it.
import { createHash } from "node:crypto";
import { basename, dirname, resolve } from "node:path";
import { APP_ID } from "./notify.ts";
import type { Cadence, Schedule, TimeOfDay } from "./prefs.ts";
import type { RunPowerShell } from "./powershell.ts";

// An identifier, not a name shown as the product: every copy since the first looks its tasks up by this prefix, so it stays
// "Job search refresh" through the rename to AI Job Search. install re-registers this copy's task with -Force, which
// gives an already installed one the new description. Renaming it would need a second migration for no visible gain.
export const TASK_NAME = "Job search refresh";

export type Weekday = "Sunday" | "Monday" | "Tuesday" | "Wednesday" | "Thursday" | "Friday" | "Saturday";
export type Trigger = { kind: "daily"; every: 1 | 3 } | { kind: "weekly"; days: Weekday[] };

const TRIGGERS: Record<Cadence, Trigger> = {
  weekdays: { kind: "weekly", days: ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday"] },
  daily: { kind: "daily", every: 1 },
  every_3_days: { kind: "daily", every: 3 },
  weekly: { kind: "weekly", days: ["Thursday"] },
};

export interface TaskSpec {
  name: string;
  description: string;
  execute: string;
  arguments: string;
  workingDirectory: string;
  trigger: Trigger;
  at: TimeOfDay;
}

// A folder as Windows compares it: absolute, no trailing separator, any case.
const folderKey = (dir: string) => resolve(dir).replace(/[\\/]+$/, "").toLowerCase();

// This copy's task: the family name, the copy's folder, and a short mark of its full path so two folders with the
// same name stay apart ("Job search refresh (ai-job-search 3f2a9c)").
export function taskNameFor(uiDir: string): string {
  const repo = dirname(resolve(uiDir));
  return `${TASK_NAME} (${basename(repo)} ${createHash("sha1").update(folderKey(uiDir)).digest("hex").slice(0, 6)})`;
}

// Windows paths cannot hold a double quote, so quoting is only for spaces.
const quote = (arg: string) => (/\s/.test(arg) ? `"${arg}"` : arg);

// conhost --headless runs the console app without opening a window at 18:00.
// `root` is passed only when it is not the repo, so a test install can point
// the run at scratch data.
export function taskSpec(schedule: Schedule, { bun, uiDir, root }: { bun: string; uiDir: string; root?: string }): TaskSpec {
  const args = ["--headless", bun, "run", "refresh", "--notify", ...(root ? ["--root", root] : [])];
  return {
    name: taskNameFor(uiDir),
    description: `Checks job sources and notifies about new jobs that pass your filters. AI Job Search in ${dirname(resolve(uiDir))}.`,
    execute: "conhost.exe",
    arguments: args.map(quote).join(" "),
    workingDirectory: uiDir,
    trigger: TRIGGERS[schedule.cadence],
    at: schedule.time,
  };
}

// Every task whose name starts with the family name, wherever it is in Task Scheduler's folders.
const LIST_PS = `
$ErrorActionPreference = 'Stop'
$when = { param($d) if ($d -and $d.Year -gt 2000) { $d.ToString("yyyy-MM-dd'T'HH:mm:sszzz", [Globalization.CultureInfo]::InvariantCulture) } else { $null } }
$found = @(Get-ScheduledTask | Where-Object { $_.TaskName -like "$env:TASK_FAMILY*" })
$out = @(foreach ($t in $found) {
  $info = $t | Get-ScheduledTaskInfo -ErrorAction SilentlyContinue
  $a = @($t.Actions)[0]
  [pscustomobject]@{
    name = $t.TaskName
    path = $t.TaskPath
    workingDirectory = $a.WorkingDirectory
    arguments = $a.Arguments
    state = "$($t.State)"
    nextRun = & $when $info.NextRunTime
    lastRun = & $when $info.LastRunTime
    lastResult = [int64]$info.LastTaskResult
  }
})
ConvertTo-Json -InputObject $out -Compress -Depth 3
`;

const REGISTER_PS = `
$ErrorActionPreference = 'Stop'
$s = $env:TASK_SPEC | ConvertFrom-Json
$at = [datetime]::ParseExact($s.at, 'HH:mm', [Globalization.CultureInfo]::InvariantCulture)
if ($s.trigger.kind -eq 'daily') { $trigger = New-ScheduledTaskTrigger -Daily -DaysInterval $s.trigger.every -At $at }
else { $trigger = New-ScheduledTaskTrigger -Weekly -DaysOfWeek ([string[]]$s.trigger.days) -At $at }
$action = New-ScheduledTaskAction -Execute $s.execute -Argument $s.arguments -WorkingDirectory $s.workingDirectory
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Hours 1)
$principal = New-ScheduledTaskPrincipal -UserId ([Security.Principal.WindowsIdentity]::GetCurrent().Name) -LogonType Interactive -RunLevel Limited
Register-ScheduledTask -TaskName $s.name -Description $s.description -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Force | Out-Null
`;

const UNREGISTER_PS = `
$ErrorActionPreference = 'Stop'
Unregister-ScheduledTask -TaskName $env:TASK_NAME -TaskPath $env:TASK_PATH -Confirm:$false
`;

// The notification sender every copy shares. Forgetting it also clears its notifications from the Action Center and
// drops the entry Windows adds under Settings > Notifications on the first notification.
const FORGET_SENDER_PS = `
$ErrorActionPreference = 'Stop'
[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null
[Windows.UI.Notifications.ToastNotificationManager]::History.Clear($env:APP_ID)
$keys = "HKCU:\\Software\\Classes\\AppUserModelId\\$env:APP_ID", "HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Notifications\\Settings\\$env:APP_ID"
foreach ($key in $keys) { if (Test-Path $key) { Remove-Item -Path $key -Recurse -Force } }
`;

// The scripts by what they do, so a fake scheduler in the tests can answer each.
export const SCRIPTS = { list: LIST_PS, register: REGISTER_PS, unregister: UNREGISTER_PS, forgetSender: FORGET_SENDER_PS } as const;

// One task of the family as Task Scheduler lists it. Times are ISO 8601 local times with their UTC offset.
export type ScheduledTask = {
  name: string;
  path: string;
  workingDirectory: string | null;
  arguments: string;
  state: string;
  nextRun: string | null;
  lastRun: string | null;
  lastResult: number;
};

// Another copy's task: its name, and the folder of the copy it runs (null when its action names none).
export type OtherCopy = { name: string; folder: string | null };

export type TaskStatus =
  | { installed: false; others: OtherCopy[] }
  | { installed: true; name: string; state: string; arguments: string; nextRun: string | null; lastRun: string | null; lastResult: number; others: OtherCopy[] };

async function run(ps: RunPowerShell, script: string, env: Record<string, string>): Promise<string> {
  const r = await ps(script, env);
  if (r.code !== 0) throw new Error(r.stderr || `powershell exited ${r.code}`);
  return r.stdout;
}

async function list(ps: RunPowerShell): Promise<ScheduledTask[]> {
  const out = await run(ps, LIST_PS, { TASK_FAMILY: TASK_NAME });
  const raw: unknown = JSON.parse(out || "[]");
  if (!Array.isArray(raw) || !raw.every((t) => typeof t === "object" && t !== null && typeof (t as { name?: unknown }).name === "string")) {
    throw new Error(`unexpected task list: ${out.slice(0, 200)}`);
  }
  return raw as ScheduledTask[];
}

// The family's tasks split into this copy's and the others'.
function split(tasks: readonly ScheduledTask[], uiDir: string): { mine: ScheduledTask[]; others: OtherCopy[] } {
  const here = folderKey(uiDir);
  const isMine = (t: ScheduledTask) => !!t.workingDirectory && folderKey(t.workingDirectory) === here;
  return {
    mine: tasks.filter(isMine),
    others: tasks.filter((t) => !isMine(t)).map((t) => ({ name: t.name, folder: t.workingDirectory ? dirname(resolve(t.workingDirectory)) : null })),
  };
}

// Registers this copy's task, or moves it to the new schedule, and drops any older task of this copy under another
// name. Another copy's task is left as it is and named in the answer.
export async function install(ps: RunPowerShell, spec: TaskSpec): Promise<{ others: OtherCopy[] }> {
  const tasks = await list(ps);
  const { mine, others } = split(tasks, spec.workingDirectory);
  // Task Scheduler's names ignore case.
  const same = (t: ScheduledTask) => t.name.toLowerCase() === spec.name.toLowerCase();
  if (tasks.some((t) => same(t) && !mine.includes(t))) {
    throw new Error(`a task named "${spec.name}" belongs to another copy of AI Job Search; it was left alone`);
  }
  await run(ps, REGISTER_PS, { TASK_SPEC: JSON.stringify(spec) });
  for (const t of mine) if (!same(t)) await run(ps, UNREGISTER_PS, { TASK_NAME: t.name, TASK_PATH: t.path });
  return { others };
}

// Removes this copy's task. The notification sender goes too, unless another copy's task still needs it.
export async function remove(ps: RunPowerShell, uiDir: string): Promise<{ removed: boolean; others: OtherCopy[] }> {
  const { mine, others } = split(await list(ps), uiDir);
  for (const t of mine) await run(ps, UNREGISTER_PS, { TASK_NAME: t.name, TASK_PATH: t.path });
  if (others.length === 0) await run(ps, FORGET_SENDER_PS, { APP_ID });
  return { removed: mine.length > 0, others };
}

export async function status(ps: RunPowerShell, uiDir: string): Promise<TaskStatus> {
  const { mine, others } = split(await list(ps), uiDir);
  const t = mine.find((m) => m.name.toLowerCase() === taskNameFor(uiDir).toLowerCase()) ?? mine[0];
  if (!t) return { installed: false, others };
  return { installed: true, name: t.name, state: t.state, arguments: t.arguments, nextRun: t.nextRun, lastRun: t.lastRun, lastResult: t.lastResult, others };
}

// When this copy's task runs next, as Windows has it; null when it is not installed or has no next run.
export async function nextRun(ps: RunPowerShell, uiDir: string): Promise<string | null> {
  const s = await status(ps, uiDir);
  return s.installed ? s.nextRun : null;
}

// Task Scheduler's result codes that mean something to a user.
const RESULTS: Record<number, string> = {
  0: "finished",
  1: "finished, every source failed",
  0x41301: "running now",
  0x41303: "has not run yet",
};

// "2026-12-01T18:00:00+03:00" as "2026-12-01 18:00", the machine's local time.
const minutes = (iso: string) => iso.slice(0, 16).replace("T", " ");

// The plain line about other copies' tasks, which this copy never touches.
export function othersLine(others: readonly OtherCopy[]): string[] {
  return others.map((o) => `Another copy of AI Job Search${o.folder ? ` (${o.folder})` : ""} has its own scheduled task, "${o.name}". It was left alone.`);
}

export function describe(s: TaskStatus): string[] {
  if (!s.installed) return [`This copy's scheduled task is not installed. Run: bun run schedule install`, ...othersLine(s.others)];
  const result = RESULTS[s.lastResult] ?? `exit code 0x${s.lastResult.toString(16)}`;
  return [
    `"${s.name}" is installed (${s.state.toLowerCase()})`,
    `  next run: ${s.nextRun ? minutes(s.nextRun) : "none"}`,
    `  last run: ${s.lastRun ? `${minutes(s.lastRun)}, ${result}` : "never"}`,
    `  runs: conhost.exe ${s.arguments}`,
    ...othersLine(s.others),
  ];
}
