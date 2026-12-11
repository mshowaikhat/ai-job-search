// Which followed companies a full check reads (rotation.ts): a check the person starts reads every company; a scheduled
// one reads every light-lane company each time and the browser lane's companies checked longest ago first up to the
// check's target; a company that keeps failing is read once a day, a read that ran out of time is not a failure, and
// none is left behind for good.
import { afterEach, expect, test } from "bun:test";
import { checkRecord, finishRun, open, startRun, type CheckRecord, type Store } from "../server/db/index.ts";
import { busyError, slowError } from "../server/discover/failure.ts";
import { COMPANY_CAP_MS, planRefresh, RunError } from "../server/run.ts";
import { AT_ONCE, type Lane, type Source } from "../server/refresh.ts";
import { FAILING_GAP_MS, planPress, PRESS_TARGET_MS } from "../server/rotation.ts";
import { followedViews } from "../server/health.ts";
import { loadCompanies } from "../server/companies.ts";
import { fixtureWorkspace } from "../scripts/fixture_workspace.ts";

const HOUR = 3_600_000;
const NOW = new Date("2026-12-07T15:00:00.000Z");
const ago = (ms: number) => new Date(NOW.getTime() - ms).toISOString();
const LIGHT: Lane = { kind: "light", host: null };
const BROWSER: Lane = { kind: "browser", host: null };
const company = (name: string, lane: Lane): Pick<Source, "name" | "lane" | "capMs"> => ({ name: `company:${name}`, lane, capMs: COMPANY_CAP_MS });
const checked = (lastAt: string | null, lastMs: number | null = 30_000, failedTwice = false): CheckRecord => ({ lastAt, lastMs, failedTwice });
const names = (list: readonly { name: string }[]) => list.map((s) => s.name.replace("company:", ""));
const SCHEDULED = { scheduled: true };

test("every light-lane company and every source outside the lanes is read on every check, however many there are", () => {
  const light = Array.from({ length: 150 }, (_, i) => company(`L${i}`, LIGHT));
  const sweep = { name: "linkedin-search" };
  const plan = planPress([...light, sweep], () => checked(ago(HOUR), COMPANY_CAP_MS), NOW);
  expect(plan.check).toHaveLength(151);
  expect(plan.held).toEqual([]);
});

test("the browser lane takes the companies checked longest ago first, until their last times fill the lane for the check's target", () => {
  // Each took its whole minute last time: the lane's three browsers for five minutes hold fifteen.
  const browser = Array.from({ length: 30 }, (_, i) => company(`B${i}`, BROWSER));
  const lastAt = (name: string) => ago((Number(name.replace("company:B", "")) + 1) * HOUR);
  const plan = planPress(browser, (name) => checked(lastAt(name), COMPANY_CAP_MS), NOW, SCHEDULED);
  const budget = AT_ONCE.browser * PRESS_TARGET_MS / COMPANY_CAP_MS;
  expect(budget).toBe(15);
  expect(names(plan.check)).toEqual(Array.from({ length: 15 }, (_, i) => `B${i + 15}`));
  expect(plan.held).toEqual(Array.from({ length: 15 }, (_, i) => ({ source: `company:B${14 - i}`, why: "later" })));
});

test("browser companies that took less last time let more into the check", () => {
  const browser = Array.from({ length: 60 }, (_, i) => company(`B${i}`, BROWSER));
  const plan = planPress(browser, () => checked(ago(HOUR), 20_000), NOW, SCHEDULED);
  expect(plan.check).toHaveLength(AT_ONCE.browser * PRESS_TARGET_MS / 20_000);
});

test("a company never checked goes before every company that was, and the oldest is read even when it alone fills the lane", () => {
  // Fifteen fit: the new one and the fourteen checked longest ago.
  const browser = [...Array.from({ length: 16 }, (_, i) => company(`B${i}`, BROWSER)), company("New", BROWSER)];
  const plan = planPress(browser, (name) => (name === "company:New" ? checked(null, null) : checked(ago((Number(name.slice(9)) + 1) * HOUR), COMPANY_CAP_MS)), NOW, SCHEDULED);
  expect(names(plan.check)).toContain("New");
  expect(plan.held).toEqual([{ source: "company:B1", why: "later" }, { source: "company:B0", why: "later" }]);
  const huge = { ...company("Huge", BROWSER), capMs: 10 * PRESS_TARGET_MS };
  const alone = planPress([huge, company("Next", BROWSER)], (name) => checked(name === "company:Huge" ? ago(48 * HOUR) : ago(HOUR), 10 * PRESS_TARGET_MS), NOW, SCHEDULED);
  expect(names(alone.check)).toEqual(["Huge"]);
  expect(alone.held).toEqual([{ source: "company:Next", why: "later" }]);
});

test("a company whose last two checks failed is held back until a day has passed since the last, in either lane", () => {
  const sources = [company("Reader", LIGHT), company("Site", BROWSER), company("Once", LIGHT), company("Yesterday", BROWSER)];
  const records: Record<string, CheckRecord> = {
    "company:Reader": checked(ago(2 * HOUR), 20_000, true),
    "company:Site": checked(ago(FAILING_GAP_MS - HOUR), 60_000, true),
    // One failure is not two.
    "company:Once": checked(ago(HOUR), 20_000, false),
    "company:Yesterday": checked(ago(FAILING_GAP_MS + HOUR), 60_000, true),
  };
  const plan = planPress(sources, (name) => records[name]!, NOW);
  expect(names(plan.check)).toEqual(["Once", "Yesterday"]);
  expect(plan.held).toEqual([{ source: "company:Reader", why: "failing" }, { source: "company:Site", why: "failing" }]);
});

// A store and a clock for a run of checks, each check recorded the way refreshSource records it.
function presses(store: Store) {
  const back = store.db.query("UPDATE source_runs SET started_at = ?, finished_at = ? WHERE id = ?");
  return (source: string, at: Date, ms: number, ok: boolean, error = "HTTP 503") => {
    const id = startRun(store, source);
    finishRun(store, id, ok ? { outcome: "ok", fetched: 1, new: 0, merged: 1, hidden: 0 } : { outcome: "error", error });
    back.run(at.toISOString(), new Date(at.getTime() + ms).toISOString(), id);
  };
}

test("no company starves: over 30 days of checks every three hours, each browser company is read within ⌈browser companies / 15⌉ checks, a failing one once a day, and every other company on every check", () => {
  const store = open(":memory:");
  const record = presses(store);
  // 200 companies as the replay draws them: 120 light, 60 browser that take up to a minute, 10 browser that always
  // run out of time, and 10 readers that always fail.
  const light = Array.from({ length: 120 }, (_, i) => company(`L${i}`, LIGHT));
  const browser = Array.from({ length: 70 }, (_, i) => company(`B${i}`, BROWSER));
  const failing = Array.from({ length: 10 }, (_, i) => company(`F${i}`, LIGHT));
  const sources = [...light, ...browser, ...failing];
  const took = (name: string) => (name.startsWith("company:B") ? (Number(name.slice(9)) < 10 ? COMPANY_CAP_MS : 20_000 + (Number(name.slice(9)) * 7919) % 40_000) : 9_000);
  const bound = Math.ceil(browser.length / (AT_ONCE.browser * PRESS_TARGET_MS / COMPANY_CAP_MS));
  const checks = new Map<string, number[]>();
  const start = NOW.getTime();
  const PRESSES = 30 * 8;
  for (let p = 0; p < PRESSES; p++) {
    const at = new Date(start + p * 3 * HOUR);
    const plan = planPress(sources, (name) => checkRecord(store, name), at, SCHEDULED);
    for (const s of plan.check) {
      record(s.name, at, took(s.name), !s.name.startsWith("company:F"));
      checks.set(s.name, [...(checks.get(s.name) ?? []), p]);
    }
  }
  for (const s of light) expect(checks.get(s.name)).toHaveLength(PRESSES);
  for (const s of browser) {
    const seen = checks.get(s.name)!;
    const gaps = [seen[0]! + 1, ...seen.slice(1).map((p, i) => p - seen[i]!), PRESSES - seen.at(-1)!];
    expect(Math.max(...gaps)).toBeLessThanOrEqual(bound);
  }
  for (const s of failing) {
    const seen = checks.get(s.name)!;
    const gaps = seen.slice(2).map((p, i) => (p - seen[i + 1]!) * 3 * HOUR);
    // Checked on the next check a day after the last failure, never sooner: every 21 hours with checks three hours apart.
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(FAILING_GAP_MS);
    expect(Math.max(...gaps)).toBeLessThanOrEqual(FAILING_GAP_MS + 3 * HOUR);
  }
});

test("a company that fails twice is checked once a day until it reads again, then on every check", () => {
  const store = open(":memory:");
  const record = presses(store);
  const reader = [company("Flaky", LIGHT)];
  const read: number[] = [];
  for (let p = 0; p < 24; p++) {
    const at = new Date(NOW.getTime() + p * 3 * HOUR);
    if (planPress(reader, (name) => checkRecord(store, name), at).check.length === 0) continue;
    read.push(p);
    // It fails until its check on the second day, and reads from then on.
    record("company:Flaky", at, 9_000, p >= 15);
  }
  expect(read).toEqual([0, 1, 8, 15, 16, 17, 18, 19, 20, 21, 22, 23]);
});

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const c of cleanups.splice(0).reverse()) c();
});

test("a full check records whom it held back and why, the Companies rows say it, and a company read since says nothing", () => {
  const followed = [
    { name: "Down", careers_url: "https://jobs.down.example/careers" },
    ...Array.from({ length: 20 }, (_, i) => ({ name: `Site ${i}`, careers_url: `https://careers.site${i}.example/jobs` })),
  ];
  const { ws, cleanup } = fixtureWorkspace({ followed });
  cleanups.push(cleanup);
  const store = open(ws.db, ws.repo);
  cleanups.push(() => store.db.close());
  const record = presses(store);
  // Down failed its last two checks this morning; the sites were never read, so each waits in the browser lane.
  record("company:Down", new Date(NOW.getTime() - 30 * HOUR), 9_000, false);
  record("company:Down", new Date(NOW.getTime() - 6 * HOUR), 9_000, false);
  const plan = planRefresh(ws, { now: NOW, scheduled: true });
  plan.store.db.close();
  const list = loadCompanies(ws.companies, "followed");
  if (!list.ok) throw new Error("the fixture's list did not load");
  const rows = followedViews(store, list.companies, { inbox: [], linkedinOn: false });
  const held = Object.fromEntries(rows.map((r) => [r.name, r.held]));
  expect(held.Down).toBe("failing");
  const later = rows.filter((r) => r.held === "later").map((r) => r.name);
  expect(later).toHaveLength(20 - plan.sources.length);
  expect(later.length).toBeGreaterThan(0);
  expect(names(plan.sources)).not.toContain("Down");
  // "Look now" on a held company reads it, and its row no longer says it was held back.
  const one = planRefresh(ws, { only: "company:Down", now: NOW });
  one.store.db.close();
  expect(names(one.sources)).toEqual(["Down"]);
  record("company:Down", new Date(NOW.getTime() + 60_000), 9_000, true);
  expect(followedViews(store, list.companies, { inbox: [], linkedinOn: false }).find((r) => r.name === "Down")!.held).toBeNull();
});

test("a full check with every company held back for failing says so, and reads nothing", () => {
  const { ws, cleanup } = fixtureWorkspace({ followed: [{ name: "Down", careers_url: "https://jobs.down.example/careers" }] });
  cleanups.push(cleanup);
  const store = open(ws.db, ws.repo);
  cleanups.push(() => store.db.close());
  const record = presses(store);
  record("company:Down", new Date(NOW.getTime() - 30 * HOUR), 9_000, false);
  record("company:Down", new Date(NOW.getTime() - 6 * HOUR), 9_000, false);
  expect(() => planRefresh(ws, { now: NOW })).toThrow(RunError);
  expect(() => planRefresh(ws, { now: NOW })).toThrow(/failed its last two checks/);
});

// Twenty companies never read: each waits in the browser lane, since finding its list may take the browser.
const twenty = Array.from({ length: 20 }, (_, i) => ({ name: `Site ${i}`, careers_url: `https://careers.site${i}.example/jobs` }));

test("a check the person starts reads every followed company, twenty never read in the browser lane included, and holds none back", () => {
  const { ws, cleanup } = fixtureWorkspace({ followed: twenty });
  cleanups.push(cleanup);
  const plan = planRefresh(ws, { now: NOW });
  plan.store.db.close();
  expect(plan.sources.filter((s) => s.lane?.kind === "browser")).toHaveLength(20);
  expect(plan.held).toEqual([]);
});

test("a scheduled check still reads the browser lane by turns, and says whom it left for the next", () => {
  const { ws, cleanup } = fixtureWorkspace({ followed: twenty });
  cleanups.push(cleanup);
  const plan = planRefresh(ws, { now: NOW, scheduled: true });
  plan.store.db.close();
  const budget = AT_ONCE.browser * PRESS_TARGET_MS / COMPANY_CAP_MS;
  expect(plan.sources).toHaveLength(budget);
  expect(plan.held).toHaveLength(20 - budget);
  expect(plan.held.every((h) => h.why === "later")).toBe(true);
});

test("a read that ran out of its time, alone or beside others, is not a failure: two in a row do not hold a company back a day", () => {
  const store = open(":memory:");
  const record = presses(store);
  record("company:Slow", new Date(NOW.getTime() - 6 * HOUR), COMPANY_CAP_MS, false, busyError(COMPANY_CAP_MS));
  record("company:Slow", new Date(NOW.getTime() - HOUR), COMPANY_CAP_MS, false, slowError(COMPANY_CAP_MS));
  record("company:Down", new Date(NOW.getTime() - 6 * HOUR), 9_000, false);
  record("company:Down", new Date(NOW.getTime() - HOUR), 9_000, false);
  expect(checkRecord(store, "company:Slow").failedTwice).toBe(false);
  const plan = planPress([company("Slow", BROWSER), company("Down", BROWSER)], (name) => checkRecord(store, name), NOW);
  expect(names(plan.check)).toEqual(["Slow"]);
  expect(plan.held).toEqual([{ source: "company:Down", why: "failing" }]);
});
