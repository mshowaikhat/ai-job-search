// What's new after an update: which questions a user is asked, given what they saw, answered and have set. No network.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sourceName } from "../server/discover/company.ts";
import { open, finishRun, markDoorDone, setCompanySource, startRun } from "../server/db/index.ts";
import { parsePreferences, type Preferences } from "../server/prefs.ts";
import { markerPath, readMarker } from "../server/setup_marker.ts";
import { skipInterest } from "../server/skipped.ts";
import {
  answer, CAP, compareVersions, holds, loadFacts, loadManifest, loadState, markSeen, MANIFEST_PATH, parseManifest, statePath, whatsNew,
  type Condition, type Entry, type Facts, type Manifest, type State,
} from "../server/whats_new.ts";
import { workspace } from "../server/workspace.ts";
import { apply } from "../scripts/setup_apply.ts";
import { fixtureWorkspace } from "../scripts/fixture_workspace.ts";
import { cli } from "../scripts/whats_new.ts";

const text = (en: string) => ({ en, ar: `${en} (ar)` });
const entry = (id: string, version: string, over: Partial<Entry> = {}): Entry => ({
  id, version, ask: text(`Ask ${id}?`), when: { is: "pref_unset", key: "student" }, apply: `/setup --section ${id}`, replaces: [], rank: 10, draft: false, ...over,
});
const manifest = (entries: Entry[], current = "1.3.0"): Manifest => ({
  current,
  releaseUrl: "https://example.test/releases/{version}",
  releases: ["1.1.0", "1.2.0", "1.3.0"].map((version) => ({ version, summary: text(`Release ${version}`), draft: false })),
  entries,
});
const prefs = (raw: object = {}): Preferences => {
  const parsed = parsePreferences(raw);
  if (!parsed.ok) throw new Error(parsed.errors.join("\n"));
  return parsed.prefs;
};
// Facts for a user who finished setup with no preference set beyond `raw`.
const facts = (raw: Record<string, unknown> = {}, more: Partial<Facts> = {}): Facts => ({
  prefs: prefs(raw), raw, followed: ["stc"], notFollowed: [], readErrors: () => [], needsWindow: () => [], interestWaiting: () => [], recheckWaiting: () => false, ...more,
});
const state = (over: Partial<State> = {}): State => ({ seen: null, later: [], never: [], yes: [], ...over });
const ids = (found: ReturnType<typeof whatsNew>) => found.questions.map((q) => q.id);

test("a jump across three releases asks about every release since the one seen and lists each release", () => {
  const m = manifest([entry("a", "1.1.0", { rank: 3 }), entry("b", "1.2.0", { rank: 1 }), entry("c", "1.3.0", { rank: 2 }), entry("old", "1.0.0")]);
  const found = whatsNew(m, state({ seen: "1.0.0" }), facts());
  expect(ids(found)).toEqual(["b", "c", "a"]);
  expect(found.releases).toEqual([
    { version: "1.1.0", summary: text("Release 1.1.0"), url: "https://example.test/releases/1.1.0" },
    { version: "1.2.0", summary: text("Release 1.2.0"), url: "https://example.test/releases/1.2.0" },
    { version: "1.3.0", summary: text("Release 1.3.0"), url: "https://example.test/releases/1.3.0" },
  ]);
  expect(found.more).toBe(0);
});

test("a user on the current version is asked nothing and sees no releases", () => {
  const found = whatsNew(manifest([entry("a", "1.3.0")]), state({ seen: "1.3.0" }), facts());
  expect(found.questions).toEqual([]);
  expect(found.releases).toEqual([]);
});

test("a feature the user already has on is not asked", () => {
  const m = manifest([entry("linkedin", "1.2.0", { when: { is: "linkedin_on_followed_off" } })]);
  const off = facts({ linkedin: { enabled: true, followedCompanies: false } });
  const on = facts({ linkedin: { enabled: true, followedCompanies: true } });
  expect(ids(whatsNew(m, state({ seen: "1.1.0" }), off))).toEqual(["linkedin"]);
  expect(ids(whatsNew(m, state({ seen: "1.1.0" }), on))).toEqual([]);
});

test("an entry a newer applicable entry replaces is not asked, and is asked when the newer one does not apply", () => {
  const m = manifest([
    entry("old", "1.1.0", { rank: 1 }),
    entry("new", "1.3.0", { rank: 2, replaces: ["old"], when: { is: "pref_unset", key: "tamheer" } }),
  ]);
  expect(ids(whatsNew(m, state({ seen: "1.0.0" }), facts()))).toEqual(["new"]);
  expect(ids(whatsNew(m, state({ seen: "1.0.0" }), facts({ tamheer: true })))).toEqual(["old"]);
});

test("a replacement chain asks only the newest, and a never on the newest keeps the older ones quiet too", () => {
  const m = manifest([entry("a", "1.1.0"), entry("b", "1.2.0", { replaces: ["a"] }), entry("c", "1.3.0", { replaces: ["b"] })]);
  expect(ids(whatsNew(m, state(), facts()))).toEqual(["c"]);
  expect(ids(whatsNew(m, state({ never: ["c"] }), facts()))).toEqual([]);
});

test("at most five are asked, lowest rank first, and the rest are counted", () => {
  const many = Array.from({ length: 7 }, (_, i) => entry(`e${i}`, "1.2.0", { rank: 7 - i }));
  const found = whatsNew(manifest(many), state({ seen: "1.1.0" }), facts());
  expect(CAP).toBe(5);
  expect(ids(found)).toEqual(["e6", "e5", "e4", "e3", "e2"]);
  expect(found.more).toBe(2);
  const all = whatsNew(manifest(many), state({ seen: "1.1.0" }), facts(), { all: true });
  expect(all.questions).toHaveLength(7);
  expect(all.more).toBe(0);
});

test("a copy with no saved version is before every entry, and the conditions keep it to what applies", () => {
  const m = manifest([entry("a", "1.0.0"), entry("b", "1.2.0", { when: { is: "pref_unset", key: "tamheer" } })]);
  expect(ids(whatsNew(m, state(), facts({ tamheer: false })))).toEqual(["a"]);
  expect(whatsNew(m, state(), facts()).releases.map((r) => r.version)).toEqual(["1.1.0", "1.2.0", "1.3.0"]);
});

test("draft entries and draft releases are never asked or listed", () => {
  const m = manifest([entry("real", "1.2.0"), entry("placeholder", "1.2.0", { draft: true })]);
  m.releases[1]!.draft = true;
  const found = whatsNew(m, state({ seen: "1.1.0" }), facts());
  expect(ids(found)).toEqual(["real"]);
  expect(found.releases.map((r) => r.version)).toEqual(["1.3.0"]);
});

test("the answers are kept: later is asked again, never and yes are not, and the last answer wins", () => {
  const m = manifest([entry("a", "1.1.0"), entry("b", "1.2.0"), entry("c", "1.3.0")]);
  let s = state({ seen: "1.2.0" });
  s = answer(answer(answer(s, "a", "later"), "b", "never"), "c", "yes");
  // `a` is older than what was seen, and still comes back because it was put off.
  expect(ids(whatsNew(m, s, facts()))).toEqual(["a"]);
  s = answer(s, "a", "never");
  expect(s).toEqual({ seen: "1.2.0", later: [], never: ["b", "a"], yes: ["c"] });
  expect(ids(whatsNew(m, s, facts()))).toEqual([]);
  s = answer(s, "b", "later");
  expect(ids(whatsNew(m, s, facts()))).toEqual(["b"]);
});

test("a saved version never goes back", () => {
  expect(markSeen(state({ seen: "1.2.0" }), "1.1.0").seen).toBe("1.2.0");
  expect(markSeen(state({ seen: "1.2.0" }), "1.10.0").seen).toBe("1.10.0");
  expect(markSeen(state(), "1.2.0").seen).toBe("1.2.0");
  expect(compareVersions("1.9.0", "1.10.0")).toBeLessThan(0);
});

// The conditions.
const ctx = (when: Condition, f: Facts) => holds(when, f);

test("linkedin_on_followed_off needs LinkedIn on, a followed company and the search for followed companies off", () => {
  const when: Condition = { is: "linkedin_on_followed_off" };
  expect(ctx(when, facts({ linkedin: { enabled: true, followedCompanies: false } }))).toBe(true);
  expect(ctx(when, facts({ linkedin: { enabled: false, followedCompanies: false } }))).toBe(false);
  expect(ctx(when, facts({ linkedin: { enabled: true, followedCompanies: true } }))).toBe(false);
  expect(ctx(when, facts({ linkedin: { enabled: true, followedCompanies: false } }, { followed: [] }))).toBe(false);
});

test("no_careers_page_linkedin_on needs LinkedIn on and a company set aside for having no careers page", () => {
  const when: Condition = { is: "no_careers_page_linkedin_on" };
  const left = [{ name: "Qamar", reason: "no careers page was found and you chose to skip it" }];
  const on = { linkedin: { enabled: true } };
  expect(ctx(when, facts(on, { notFollowed: left }))).toBe(true);
  expect(ctx(when, facts({ linkedin: { enabled: false } }, { notFollowed: left }))).toBe(false);
  expect(ctx(when, facts(on, { notFollowed: [{ name: "Qamar", reason: "its careers page is behind a captcha and you chose not to open it" }] }))).toBe(false);
  expect(ctx(when, facts(on))).toBe(false);
});

test("followed_read_errors holds when any followed company's last read failed", () => {
  const when: Condition = { is: "followed_read_errors" };
  expect(ctx(when, facts({}, { readErrors: () => ["stc"] }))).toBe(true);
  expect(ctx(when, facts({}, { readErrors: () => [] }))).toBe(false);
});

test("needs_window_headless holds only while the Browser window is in the background and a followed page needs a window", () => {
  const when: Condition = { is: "needs_window_headless" };
  const needs = { needsWindow: () => ["Example Airlines"] };
  expect(ctx(when, facts({}, needs))).toBe(true);
  expect(ctx(when, facts({ browser: { maxRung: "headless" } }, needs))).toBe(true);
  // Already allowed: nothing to ask. No such company: nothing to ask.
  expect(ctx(when, facts({ browser: { maxRung: "visible" } }, needs))).toBe(false);
  expect(ctx(when, facts({}, { needsWindow: () => [] }))).toBe(false);
});

test("interest_tasks_waiting holds while any register-interest task is still to do", () => {
  const when: Condition = { is: "interest_tasks_waiting" };
  expect(ctx(when, facts({}, { interestWaiting: () => ["NESR"] }))).toBe(true);
  expect(ctx(when, facts({}, { interestWaiting: () => [] }))).toBe(false);
});

test("pref_unset holds for a key missing from preferences.json, reads dotted keys, and is false with no file", () => {
  const when: Condition = { is: "pref_unset", key: "tamheer" };
  expect(ctx(when, facts({}))).toBe(true);
  expect(ctx(when, facts({ tamheer: false }))).toBe(false);
  expect(ctx({ is: "pref_unset", key: "linkedin.followedCompanies" }, facts({ linkedin: { enabled: true } }))).toBe(true);
  expect(ctx({ is: "pref_unset", key: "linkedin.followedCompanies" }, facts({ linkedin: { followedCompanies: false } }))).toBe(false);
  expect(ctx(when, { ...facts({}), raw: null })).toBe(false);
});

test("the shipped list parses, has no draft, and every entry names a release it belongs to", () => {
  const loaded = loadManifest(MANIFEST_PATH);
  if (!loaded.ok) throw new Error(loaded.errors.join("\n"));
  const { entries, releases, current } = loaded.manifest;
  expect(entries.length).toBeGreaterThan(0);
  expect(entries.filter((e) => e.draft)).toEqual([]);
  expect(releases.filter((r) => r.draft)).toEqual([]);
  for (const e of entries) {
    expect(releases.some((r) => r.version === e.version)).toBe(true);
    expect(`${e.ask.en} ${e.ask.ar}`).not.toMatch(/DRAFT|مسودة/);
  }
  for (const r of releases) expect(`${r.summary.en} ${r.summary.ar}`).not.toMatch(/DRAFT|مسودة/);
  // The release line is one plain line in each language.
  expect(releases.find((r) => r.version === current)!.summary.en).not.toContain("\n");
  expect(entries.map((e) => e.id)).toEqual(["linkedin-for-followed", "linkedin-for-skipped-companies", "browser-window-for-hidden-pages", "register-interest-tasks", "check-again-after-fixes"]);
  expect(releases.some((r) => r.version === current)).toBe(true);
  const example = entries.find((e) => e.id === "linkedin-for-followed");
  expect(example).toMatchObject({ when: { is: "linkedin_on_followed_off" }, draft: false });
});

test("the shipped release link names a tag this edition publishes", () => {
  const loaded = loadManifest(MANIFEST_PATH);
  if (!loaded.ok) throw new Error(loaded.errors.join("\n"));
  // Releases since 1.1.0 are tagged saudi-v; a ksa-v link for them is a 404.
  expect(loaded.manifest.releaseUrl).toBe("https://github.com/mshowaikhat/ai-job-search/releases/tag/saudi-v{version}");
});

test("the list refuses a condition that is code, an unknown field and an entry newer than the release", () => {
  const base = JSON.parse(readFileSync(MANIFEST_PATH, "utf8"));
  const bad = (change: (m: typeof base) => void) => {
    const copy = structuredClone(base);
    change(copy);
    const parsed = parseManifest(copy);
    return parsed.ok ? [] : parsed.errors;
  };
  expect(bad((m) => (m.entries[0].when = { is: "eval", code: "1" }))[0]).toContain("must name a condition");
  expect(bad((m) => (m.entries[0].extra = 1))[0]).toContain("is not a field");
  expect(bad((m) => (m.entries[0].version = "9.0.0"))[0]).toContain("newer than current");
  expect(bad((m) => (m.entries[0].replaces = ["nope"]))[0]).toContain("which is not an entry");
});

// The script against a user's folder.
let repo: string;
let list: string;
beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), "whats-new-"));
  list = join(repo, "list.json");
  const m = manifest([entry("a", "1.1.0", { rank: 2 }), entry("b", "1.2.0", { rank: 1 }), entry("c", "1.3.0", { rank: 3 })]);
  writeFileSync(list, JSON.stringify({
    current: m.current, releaseUrl: m.releaseUrl, releases: Object.fromEntries(m.releases.map((r) => [r.version, { summary: r.summary }])),
    entries: m.entries.map(({ draft: _, ...e }) => e),
  }));
  const ws = workspace(repo);
  mkdirSync(join(repo, "profile"), { recursive: true });
  writeFileSync(ws.prefs, JSON.stringify({ roles: ["Engineer"] }));
});
afterEach(() => rmSync(repo, { recursive: true, force: true }));

const run = (args: Parameters<typeof cli>[0]) => cli(args, workspace(repo), list);

test("the script lists the questions of a three-release jump as JSON and as text, changing nothing", () => {
  const ws = workspace(repo);
  writeFileSync(statePath(ws), JSON.stringify({ seen: "1.0.0", later: [], never: [], yes: [] }));
  const before = readFileSync(statePath(ws), "utf8");
  const json = JSON.parse(run({ json: true }).out);
  expect(json.questions.map((q: { id: string }) => q.id)).toEqual(["b", "a", "c"]);
  expect(json.releases).toHaveLength(3);
  const out = run({ lang: "ar" }).out;
  expect(out).toContain("Ask b? (ar)");
  expect(out).toContain("https://example.test/releases/1.2.0");
  expect(readFileSync(statePath(ws), "utf8")).toBe(before);
});

test("questions past the cap come back at the next update: 7 apply, 5 are answered, --seen keeps the other 2", () => {
  const ws = workspace(repo);
  const many = Array.from({ length: 7 }, (_, i) => entry(`e${i}`, "1.2.0", { rank: i }));
  const m = manifest(many);
  writeFileSync(list, JSON.stringify({
    current: m.current, releaseUrl: m.releaseUrl, releases: Object.fromEntries(m.releases.map((r) => [r.version, { summary: r.summary }])),
    entries: many.map(({ draft: _, ...e }) => e),
  }));
  writeFileSync(statePath(ws), JSON.stringify({ seen: "1.1.0", later: [], never: [], yes: [] }));
  const first = JSON.parse(run({ json: true }).out);
  expect(first.questions.map((q: { id: string }) => q.id)).toEqual(["e0", "e1", "e2", "e3", "e4"]);
  expect(first.more).toBe(2);
  run({ answer: first.questions.map((q: { id: string }, i: number) => `${q.id}=${i % 2 ? "never" : "yes"}`) });
  run({ seen: "current" });
  expect(loadState(statePath(ws))).toMatchObject({ seen: "1.3.0", later: ["e5", "e6"] });
  // No new release: the two come back, and no release is listed again.
  const next = JSON.parse(run({ json: true }).out);
  expect(next.questions.map((q: { id: string }) => q.id)).toEqual(["e5", "e6"]);
  expect(next.releases).toEqual([]);
});

// The update steps (.claude/rules/privacy.md) run the list, and stop there when it has no question. Seen on the owner's
// install: the 1.2.x updates had no question, so the version was never saved, and the 1.3.0 update listed every
// release since the start.
test("an update whose list has no question saves the version, so the next update lists only newer releases", () => {
  const ws = workspace(repo);
  writeFileSync(ws.prefs, JSON.stringify({ roles: ["Engineer"], student: false }));
  const writeList = (current: string) => {
    const m = manifest([entry("a", "1.1.0")], current);
    writeFileSync(list, JSON.stringify({
      current, releaseUrl: m.releaseUrl,
      releases: Object.fromEntries(m.releases.filter((r) => compareVersions(r.version, current) <= 0).map((r) => [r.version, { summary: r.summary }])),
      entries: m.entries.map(({ draft: _, ...e }) => e),
    }));
  };
  writeList("1.2.0");
  const first = JSON.parse(run({ json: true }).out);
  expect(first.questions).toEqual([]);
  expect(first.releases.map((r: { version: string }) => r.version)).toEqual(["1.1.0", "1.2.0"]);
  expect(loadState(statePath(ws)).seen).toBe("1.2.0");
  writeList("1.3.0");
  expect(JSON.parse(run({ json: true }).out).releases.map((r: { version: string }) => r.version)).toEqual(["1.3.0"]);
});

test("--seen with --fresh keeps nothing to ask about, for a fresh install", () => {
  const ws = workspace(repo);
  run({ seen: "current", fresh: true });
  expect(loadState(statePath(ws))).toEqual({ seen: "1.3.0", later: [], never: [], yes: [] });
});

test("--answer records later and never, and --seen saves the version, in profile/whats_new.json", () => {
  const ws = workspace(repo);
  expect(run({ answer: ["a=later", "b=never", "c=yes"] })).toEqual({ out: "Recorded a: later.\nRecorded b: never.\nRecorded c: yes.", code: 0 });
  expect(loadState(statePath(ws))).toEqual({ seen: null, later: ["a"], never: ["b"], yes: ["c"] });
  expect(run({ seen: "current" }).out).toBe("Saved 1.3.0 as the version you have seen.");
  expect(loadState(statePath(ws))).toEqual({ seen: "1.3.0", later: ["a"], never: ["b"], yes: ["c"] });
  // Everything is seen, and only the one put off comes back.
  const next = JSON.parse(run({ json: true }).out);
  expect(next.questions.map((q: { id: string }) => q.id)).toEqual(["a"]);
  expect(next.releases).toEqual([]);
});

test("the script refuses an unknown id, a wrong answer and a bad version, and saves nothing", () => {
  const ws = workspace(repo);
  expect(run({ answer: ["zzz=yes"] }).code).toBe(1);
  expect(run({ answer: ["a=maybe"] }).code).toBe(1);
  expect(run({ seen: "soon" }).code).toBe(1);
  expect(() => readFileSync(statePath(ws), "utf8")).toThrow();
});

test("the facts come from the user's files: preferences, followed companies, setup's notFollowed and the last reads", async () => {
  const ws = workspace(repo);
  writeFileSync(ws.prefs, JSON.stringify({ linkedin: { enabled: true, followedCompanies: false } }));
  writeFileSync(ws.companies, JSON.stringify([{ name: "Acme", careers_url: "https://careers.acme.test/" }]));
  const report = await apply(repo, {
    companies: { named: ["Acme", "Qamar"], follow: [], notFollowed: [{ name: "Qamar", reason: "no careers page was found and you chose to skip it" }] },
  }, { system: false });
  expect(report.problems).toEqual([]);
  expect(readMarker(markerPath(ws))?.notFollowed).toEqual([{ name: "Qamar", reason: "no careers page was found and you chose to skip it" }]);
  const store = open(ws.db, repo);
  const id = startRun(store, sourceName("Acme"));
  finishRun(store, id, { outcome: "error", error: "timed out" });
  store.db.close();
  const f = loadFacts(ws);
  expect(f.followed).toEqual(["Acme"]);
  expect(f.notFollowed.map((n) => n.name)).toEqual(["Qamar"]);
  expect(f.readErrors()).toEqual(["Acme"]);
  expect(holds({ is: "linkedin_on_followed_off" }, f)).toBe(true);
  expect(holds({ is: "no_careers_page_linkedin_on" }, f)).toBe(true);
  expect(holds({ is: "followed_read_errors" }, f)).toBe(true);
  expect(f.needsWindow()).toEqual([]);
  expect(f.interestWaiting()).toEqual([]);
});

test("the facts see a followed page that needs a window and a register-interest task still to do", () => {
  const ws = workspace(repo);
  writeFileSync(ws.prefs, JSON.stringify({}));
  writeFileSync(ws.companies, JSON.stringify([
    { name: "Example Airlines", careers_url: "https://careers.example-airlines.test/" },
    { name: "NESR", careers_url: "https://nesr.test/careers" },
    { name: "Barq", linkedin_only: true },
  ]));
  const store = open(ws.db, repo);
  const id = startRun(store, sourceName("Example Airlines"));
  finishRun(store, id, { outcome: "error", error: 'needs a window you can see at https://careers.example-airlines.test/jobs; set Browser window to "Open one when needed" in Settings' });
  const form = { program: "jobs" as const, how: "form" as const, url: "https://nesr.test/careers", label: "NESR - Careers" };
  setCompanySource(store, "NESR", { startUrl: "https://nesr.test/careers", method: { kind: "none" }, trail: [], doors: [form] });
  store.db.close();
  const f = loadFacts(ws);
  expect(f.needsWindow()).toEqual(["Example Airlines"]);
  expect(f.interestWaiting()).toEqual(["NESR"]);
  expect(holds({ is: "needs_window_headless" }, f)).toBe(true);
  expect(holds({ is: "interest_tasks_waiting" }, f)).toBe(true);
  // Allowing a window, or marking the task done or skipping it, ends each question.
  writeFileSync(ws.prefs, JSON.stringify({ browser: { maxRung: "visible" } }));
  expect(holds({ is: "needs_window_headless" }, loadFacts(ws))).toBe(false);
  skipInterest(ws.skipped, form.url, true);
  expect(loadFacts(ws).interestWaiting()).toEqual([]);
  skipInterest(ws.skipped, form.url, false);
  expect(loadFacts(ws).interestWaiting()).toEqual(["NESR"]);
  const again = open(ws.db, repo);
  markDoorDone(again, "NESR", form.url, true);
  again.db.close();
  expect(loadFacts(ws).interestWaiting()).toEqual([]);
});

test("setup stores notFollowed even when the list is empty, so a later setup run does not lose the record", async () => {
  const ws = workspace(repo);
  const report = await apply(repo, { companies: { named: [], follow: [], notFollowed: [] } }, { system: false });
  expect(report.problems).toEqual([]);
  expect(readMarker(markerPath(ws))?.notFollowed).toEqual([]);
  expect(loadFacts(ws).notFollowed).toEqual([]);
});

test("the check-again entry is asked while an older version's mistakes wait, and not once they were checked again", () => {
  const { ws, cleanup } = fixtureWorkspace({ updated: true, followed: [{ name: "Several Cities Co", careers_url: "https://jobs.example.com/several" }], history: { "Several Cities Co": [{ fetched: 9, removed: 2 }, { fetched: 9, removed: 2 }] } });
  try {
    const when = { is: "recheck_waiting" } as const;
    expect(holds(when, loadFacts(ws))).toBe(true);
    const store = open(ws.db, ws.repo);
    finishRun(store, startRun(store, "company:Several Cities Co"), { outcome: "ok", fetched: 9, new: 0, merged: 9, hidden: 0 });
    store.db.close();
    expect(holds(when, loadFacts(ws))).toBe(false);
  } finally {
    cleanup();
  }
});
