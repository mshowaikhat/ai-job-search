// After a scheduled refresh: one Windows notification when the run stored new
// jobs that passed the hard filters, and none otherwise. Deciding is pure;
// sending goes through an injected sender so tests can count the calls.
import type { Schedule } from "./prefs.ts";
import { runPowerShell, type RunPowerShell } from "./powershell.ts";
import type { RunReport } from "./refresh.ts";
import type { Lang } from "./scoring/score.ts";

// The sender Windows shows on the notification, registered per user. The id is an identifier, not a name: it stays
// "JobSearch.Refresh" so a sender registered by an earlier copy is the same one. Only the display name changes, and
// TOAST_PS writes it on every send, so an old registration is renamed by the next notification.
export const APP_ID = "JobSearch.Refresh";
export const APP_NAME = "AI Job Search";
const UI_PORT = 5180;

// New jobs the run stored that the hard filters did not hide.
export function newPassed(reports: readonly RunReport[]): number {
  return reports.reduce((n, r) => (r.outcome === "ok" ? n + r.new - r.hidden : n), 0);
}

export type Decision = { kind: "none"; why: "silent" | "nothing new" } | { kind: "notify"; count: number; digest: boolean };

export function decide(passed: number, schedule: Schedule): Decision {
  if (!schedule.notify) return { kind: "none", why: "silent" };
  if (passed <= 0) return { kind: "none", why: "nothing new" };
  return { kind: "notify", count: passed, digest: schedule.cadence === "weekly" };
}

const escapeXml = (s: string) => s.replace(/[<>&"']/g, (c) => `&#${c.charCodeAt(0)};`);

// `open` is the UI page listing the run's new jobs, or null when the UI is not
// running; then the notification only says how many there are.
// The toast in the user's language. Arabic counts by its own forms: one, two, three to ten, then eleven and up.
const TOAST: Record<Lang, { jobs(n: number): string; week(jobs: string): string; hint(n: number): string }> = {
  en: {
    jobs: (n) => `${n} new job${n === 1 ? "" : "s"} passed your filters`,
    week: (jobs) => `This week: ${jobs}`,
    hint: (n) => `Select to see ${n === 1 ? "it" : "them"}.`,
  },
  ar: {
    jobs: (n) => (n === 1 ? "وظيفة جديدة تطابق شروطك" : n === 2 ? "وظيفتان جديدتان تطابقان شروطك" : n <= 10 ? `${n} وظائف جديدة تطابق شروطك` : `${n} وظيفة جديدة تطابق شروطك`),
    week: (jobs) => `هذا الأسبوع: ${jobs}`,
    hint: () => "اختر لعرضها.",
  },
};

export function toastXml({ count, digest }: Extract<Decision, { kind: "notify" }>, open: string | null, lang: Lang = "en"): string {
  const text = TOAST[lang];
  const jobs = text.jobs(count);
  const title = digest ? text.week(jobs) : jobs;
  const launch = open ? ` activationType="protocol" launch="${escapeXml(open)}"` : "";
  const hint = open ? `<text>${escapeXml(text.hint(count))}</text>` : "";
  return `<toast${launch}><visual><binding template="ToastGeneric"><text>${escapeXml(title)}</text>${hint}</binding></visual></toast>`;
}

// The UI lists jobs first seen at or after `since`, the run's start, in the language the toast spoke.
export const openUrl = (ui: string, since: string, lang: Lang = "en") => `${ui}/?since=${encodeURIComponent(since)}&lang=${lang}`;

export type SendResult = { delivered: true } | { delivered: false; reason: string };

export interface NotifyDeps {
  // The UI's address when its server answers, else null.
  findUi(): Promise<string | null>;
  send(xml: string): Promise<SendResult>;
}

// Returns one line for the run log.
export async function notifyRun(passed: number, schedule: Schedule, since: string, deps: NotifyDeps, lang: Lang = "en"): Promise<string> {
  const decision = decide(passed, schedule);
  if (decision.kind === "none") return `notification: none (${decision.why})`;
  const ui = await deps.findUi();
  const sent = await deps.send(toastXml(decision, ui && openUrl(ui, since, lang), lang));
  const what = `${decision.count} new${decision.digest ? ", weekly digest" : ""}, ${ui ? `opens ${ui}` : "UI not running"}`;
  return sent.delivered ? `notification: sent (${what})` : `notification: not delivered (${what}): ${sent.reason}`;
}

export async function findUi(port = UI_PORT): Promise<string | null> {
  const base = `http://localhost:${port}`;
  try {
    const res = await fetch(`${base}/api/health`, { signal: AbortSignal.timeout(1500) });
    return res.ok ? base : null;
  } catch {
    return null;
  }
}

// Registers the sender under HKCU (no admin, no Start-menu shortcut), shows the
// toast, then reads Windows' notification history to confirm it was kept. One
// tag, so a newer notification replaces an unread older one.
const TOAST_PS = `
$ErrorActionPreference = 'Stop'
$key = "HKCU:\\Software\\Classes\\AppUserModelId\\$env:TOAST_APP_ID"
New-Item -Path $key -Force | Out-Null
New-ItemProperty -Path $key -Name DisplayName -Value $env:TOAST_APP_NAME -PropertyType String -Force | Out-Null
[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null
[Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom, ContentType = WindowsRuntime] | Out-Null
$xml = New-Object Windows.Data.Xml.Dom.XmlDocument
$xml.LoadXml($env:TOAST_XML)
$toast = [Windows.UI.Notifications.ToastNotification]::new($xml)
$toast.Tag = 'refresh'
[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($env:TOAST_APP_ID).Show($toast)
Start-Sleep -Milliseconds 300
@([Windows.UI.Notifications.ToastNotificationManager]::History.GetHistory($env:TOAST_APP_ID) | Where-Object { $_.Tag -eq 'refresh' }).Count
`;

export function windowsToast(ps: RunPowerShell = runPowerShell): (xml: string) => Promise<SendResult> {
  return async (xml) => {
    if (process.platform !== "win32") return { delivered: false, reason: "notifications need Windows" };
    const r = await ps(TOAST_PS, { TOAST_APP_ID: APP_ID, TOAST_APP_NAME: APP_NAME, TOAST_XML: xml });
    if (r.code !== 0) return { delivered: false, reason: r.stderr.split("\n")[0] || `powershell exited ${r.code}` };
    return r.stdout.endsWith("1")
      ? { delivered: true }
      : { delivered: false, reason: `Windows did not keep it; notifications may be off for "${APP_NAME}" in Settings > System > Notifications` };
  };
}
