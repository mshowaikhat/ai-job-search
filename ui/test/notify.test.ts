import { expect, test } from "bun:test";
import { open, type JobInput } from "../server/db/index.ts";
import { decide, newPassed, notifyRun, toastXml, windowsToast, type NotifyDeps } from "../server/notify.ts";
import { parsePreferences, type Preferences, type Schedule } from "../server/prefs.ts";
import { refreshSource, type RunReport, type Source } from "../server/refresh.ts";

const prefsFrom = (raw: object) => (parsePreferences(raw) as { ok: true; prefs: Preferences }).prefs;
const PREFS = prefsFrom({ excludeTitleTerms: ["Intern"] });
const WEEKDAYS = PREFS.schedule;
const SINCE = "2026-11-30T15:00:00.000Z";

const posting = (n: number, title = `Analyst ${n}`): JobInput => ({
  source: "fixture",
  url: `https://boards.greenhouse.io/acme/jobs/${1000 + n}`,
  company: "Acme",
  title,
  location: "Riyadh",
});
const fixture = (postings: JobInput[]): Source => ({ name: "fixture", run: async () => ({ kind: "ok", postings }) });

// A sender that records each notification, and a UI that may or may not answer.
function deps(ui: string | null = "http://localhost:5180"): NotifyDeps & { sent: string[] } {
  const sent: string[] = [];
  return { sent, findUi: async () => ui, send: async (xml) => (sent.push(xml), { delivered: true }) };
}

async function scheduledRun(store: ReturnType<typeof open>, postings: JobInput[], schedule: Schedule = WEEKDAYS, d = deps()) {
  const report = await refreshSource(store, fixture(postings), PREFS);
  return { line: await notifyRun(newPassed([report]), schedule, SINCE, d), sent: d.sent };
}

test("a scheduled run whose fixture source has one new job raises exactly one notification, and one with none raises none", async () => {
  const store = open(":memory:");
  const first = await scheduledRun(store, [posting(1)]);
  expect(first.sent).toHaveLength(1);
  expect(first.sent[0]).toContain("1 new job passed your filters");
  expect(first.sent[0]).toContain(`launch="http://localhost:5180/?since=${encodeURIComponent(SINCE)}&#38;lang=en"`);
  expect(first.line).toBe("notification: sent (1 new, opens http://localhost:5180)");

  // The same posting again merges: nothing new.
  const second = await scheduledRun(store, [posting(1)]);
  expect(second.sent).toHaveLength(0);
  expect(second.line).toBe("notification: none (nothing new)");
});

test("new jobs the filters hid raise no notification", async () => {
  const { sent } = await scheduledRun(open(":memory:"), [posting(1, "Data Intern"), posting(2, "Intern, Finance")]);
  expect(sent).toHaveLength(0);
});

test("silent raises none, whatever the run found", async () => {
  const { sent, line } = await scheduledRun(open(":memory:"), [posting(1), posting(2)], { ...WEEKDAYS, notify: false });
  expect(sent).toHaveLength(0);
  expect(line).toBe("notification: none (silent)");
});

test("the weekly digest sends one summary of the run", async () => {
  const { sent } = await scheduledRun(open(":memory:"), [posting(1), posting(2), posting(3)], { ...WEEKDAYS, cadence: "weekly" });
  expect(sent).toHaveLength(1);
  expect(sent[0]).toContain("This week: 3 new jobs passed your filters");
});

test("with the UI not running, the notification only says how many are new", async () => {
  const d = deps(null);
  const { sent, line } = await scheduledRun(open(":memory:"), [posting(1), posting(2)], WEEKDAYS, d);
  expect(sent).toEqual([`<toast><visual><binding template="ToastGeneric"><text>2 new jobs passed your filters</text></binding></visual></toast>`]);
  expect(line).toBe("notification: sent (2 new, UI not running)");
});

test("only stored, unhidden jobs from sources that worked count as new", () => {
  const ok = (n: number, hidden: number): RunReport => ({
    source: "s", window: { days: 2 }, needsAttention: false, rediscovered: false,
    outcome: "ok", fetched: n, new: n, merged: 0, hidden, likelyPairs: 0, silentMerges: 0, warnings: [],
  });
  const error: RunReport = { source: "e", window: { days: 2 }, needsAttention: true, rediscovered: false, outcome: "error", error: "x" };
  expect(newPassed([ok(3, 1), error, ok(2, 2)])).toBe(2);
  expect(decide(0, WEEKDAYS)).toEqual({ kind: "none", why: "nothing new" });
});

test("the toast speaks the user's language, with Arabic's own counted forms", () => {
  const ar = (count: number, digest = false) => toastXml({ kind: "notify", count, digest }, "http://localhost:5180/", "ar");
  expect(ar(1)).toContain("<text>وظيفة جديدة تطابق شروطك</text><text>اختر لعرضها.</text>");
  expect(ar(2)).toContain("وظيفتان جديدتان تطابقان شروطك");
  expect(ar(3)).toContain("3 وظائف جديدة تطابق شروطك");
  expect(ar(11)).toContain("11 وظيفة جديدة تطابق شروطك");
  expect(ar(4, true)).toContain("هذا الأسبوع: 4 وظائف جديدة تطابق شروطك");
  expect(toastXml({ kind: "notify", count: 2, digest: false }, null)).toContain("2 new jobs passed your filters");
});

test("text that reaches the toast XML is escaped", () => {
  const xml = toastXml({ kind: "notify", count: 1, digest: false }, `http://localhost:5180/?since=a&b="c"`);
  expect(xml).toContain(`launch="http://localhost:5180/?since=a&#38;b=&#34;c&#34;"`);
});

test.skipIf(process.platform !== "win32")("the Windows sender passes the XML as data and reports whether Windows kept the notification", async () => {
  const calls: Record<string, string>[] = [];
  const scripts: string[] = [];
  const ps = (out: string, code = 0) => async (script: string, env: Record<string, string> = {}) => {
    scripts.push(script);
    calls.push(env);
    return { code, stdout: out, stderr: code ? "Exception calling Show" : "" };
  };
  const xml = "<toast/>";
  expect(await windowsToast(ps("1"))(xml)).toEqual({ delivered: true });
  expect(calls[0]).toMatchObject({ TOAST_APP_ID: "JobSearch.Refresh", TOAST_APP_NAME: "AI Job Search", TOAST_XML: xml });
  // A sender an earlier copy registered as "Job search" is renamed by the next send: the id stays, the display name is
  // written every time and never only when the key is new.
  expect(scripts[0]).toMatch(/New-ItemProperty -Path \$key -Name DisplayName -Value \$env:TOAST_APP_NAME [^\n]*-Force/);
  expect(scripts[0]).not.toMatch(/if \(-not \(Test-Path \$key\)\)/);
  expect(await windowsToast(ps("0"))(xml)).toMatchObject({ delivered: false });
  expect(await windowsToast(ps("", 1))(xml)).toEqual({ delivered: false, reason: "Exception calling Show" });
});
