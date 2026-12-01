// The Windows Task Scheduler entry that runs `bun run refresh --notify`. It
// runs as the current user, only while they are logged on (a notification
// needs their desktop), with no admin rights and no stored password. Install
// and remove converge: installing twice leaves one task, removing twice is fine.
import { APP_ID } from "./notify.ts";
import type { Cadence, Schedule, TimeOfDay } from "./prefs.ts";
import type { RunPowerShell } from "./powershell.ts";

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
  execute: string;
  arguments: string;
  workingDirectory: string;
  trigger: Trigger;
  at: TimeOfDay;
}

// Windows paths cannot hold a double quote, so quoting is only for spaces.
const quote = (arg: string) => (/\s/.test(arg) ? `"${arg}"` : arg);

// conhost --headless runs the console app without opening a window at 18:00.
// `root` is passed only when it is not the repo, so a test install can point
// the run at scratch data.
export function taskSpec(schedule: Schedule, { bun, uiDir, root }: { bun: string; uiDir: string; root?: string }): TaskSpec {
  const args = ["--headless", bun, "run", "refresh", "--notify", ...(root ? ["--root", root] : [])];
  return {
    name: TASK_NAME,
    execute: "conhost.exe",
    arguments: args.map(quote).join(" "),
    workingDirectory: uiDir,
    trigger: TRIGGERS[schedule.cadence],
    at: schedule.time,
  };
}

const INSTALL_PS = `
$ErrorActionPreference = 'Stop'
$s = $env:TASK_SPEC | ConvertFrom-Json
$at = [datetime]::ParseExact($s.at, 'HH:mm', [Globalization.CultureInfo]::InvariantCulture)
if ($s.trigger.kind -eq 'daily') { $trigger = New-ScheduledTaskTrigger -Daily -DaysInterval $s.trigger.every -At $at }
else { $trigger = New-ScheduledTaskTrigger -Weekly -DaysOfWeek ([string[]]$s.trigger.days) -At $at }
$action = New-ScheduledTaskAction -Execute $s.execute -Argument $s.arguments -WorkingDirectory $s.workingDirectory
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Hours 1)
$principal = New-ScheduledTaskPrincipal -UserId ([Security.Principal.WindowsIdentity]::GetCurrent().Name) -LogonType Interactive -RunLevel Limited
Register-ScheduledTask -TaskName $s.name -Description 'Checks job sources and notifies about new jobs that pass your filters.' -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Force | Out-Null
`;

const REMOVE_PS = `
$ErrorActionPreference = 'Stop'
$task = Get-ScheduledTask -TaskName $env:TASK_NAME -ErrorAction SilentlyContinue
if ($task) { Unregister-ScheduledTask -TaskName $env:TASK_NAME -Confirm:$false; 'removed' } else { 'absent' }
[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null
[Windows.UI.Notifications.ToastNotificationManager]::History.Clear($env:APP_ID)
$keys = "HKCU:\\Software\\Classes\\AppUserModelId\\$env:APP_ID", "HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Notifications\\Settings\\$env:APP_ID"
foreach ($key in $keys) { if (Test-Path $key) { Remove-Item -Path $key -Recurse -Force } }
`;

const STATUS_PS = `
$ErrorActionPreference = 'Stop'
$task = Get-ScheduledTask -TaskName $env:TASK_NAME -ErrorAction SilentlyContinue
if (-not $task) { '{"installed":false}'; exit 0 }
$info = $task | Get-ScheduledTaskInfo
$when = { param($d) if ($d -and $d.Year -gt 2000) { $d.ToString("yyyy-MM-dd'T'HH:mm:sszzz", [Globalization.CultureInfo]::InvariantCulture) } else { $null } }
[pscustomobject]@{
  installed = $true
  state = "$($task.State)"
  arguments = $task.Actions[0].Arguments
  nextRun = & $when $info.NextRunTime
  lastRun = & $when $info.LastRunTime
  lastResult = $info.LastTaskResult
} | ConvertTo-Json -Compress
`;

// nextRun and lastRun are ISO 8601 local times with their UTC offset.
export type TaskStatus =
  | { installed: false }
  | { installed: true; state: string; arguments: string; nextRun: string | null; lastRun: string | null; lastResult: number };

async function run(ps: RunPowerShell, script: string, env: Record<string, string>): Promise<string> {
  const r = await ps(script, env);
  if (r.code !== 0) throw new Error(r.stderr || `powershell exited ${r.code}`);
  return r.stdout;
}

export async function install(ps: RunPowerShell, spec: TaskSpec): Promise<void> {
  await run(ps, INSTALL_PS, { TASK_SPEC: JSON.stringify(spec) });
}

// Also unregisters the notification sender, clears its notifications from the
// Action Center and drops the sender entry Windows adds under Settings >
// Notifications on its first notification, so nothing is left behind.
export async function remove(ps: RunPowerShell): Promise<"removed" | "absent"> {
  return (await run(ps, REMOVE_PS, { TASK_NAME, APP_ID })) === "removed" ? "removed" : "absent";
}

export async function status(ps: RunPowerShell): Promise<TaskStatus> {
  const out = await run(ps, STATUS_PS, { TASK_NAME });
  const raw: unknown = JSON.parse(out);
  if (typeof raw !== "object" || raw === null || typeof (raw as { installed?: unknown }).installed !== "boolean") {
    throw new Error(`unexpected task status: ${out.slice(0, 200)}`);
  }
  return raw as TaskStatus;
}

// When the installed task runs next, as Windows has it; null when it is not
// installed or has no next run.
export async function nextRun(ps: RunPowerShell): Promise<string | null> {
  const s = await status(ps);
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

export function describe(s: TaskStatus): string[] {
  if (!s.installed) return [`"${TASK_NAME}" is not installed. Run: bun run schedule install`];
  const result = RESULTS[s.lastResult] ?? `exit code 0x${s.lastResult.toString(16)}`;
  return [
    `"${TASK_NAME}" is installed (${s.state.toLowerCase()})`,
    `  next run: ${s.nextRun ? minutes(s.nextRun) : "none"}`,
    `  last run: ${s.lastRun ? `${minutes(s.lastRun)}, ${result}` : "never"}`,
    `  runs: conhost.exe ${s.arguments}`,
  ];
}
