// setup_apply.ts against a scratch repo: what a user's answers leave on disk, and that running again changes nothing.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { loadCompanies } from "../server/companies.ts";
import { open, placeRank, setCompanySource } from "../server/db/index.ts";
import { followedViews } from "../server/health.ts";
import { loadPreferences } from "../server/prefs.ts";
import { readMarker, setupState } from "../server/setup_marker.ts";
import { workspace } from "../server/workspace.ts";
import { apply, parseAnswers, placeholdersIn, storedPlace, type Answers, type Companies } from "../scripts/setup_apply.ts";
import { QUESTION_IDS } from "../scripts/setup_questions.ts";

const SETUP = readFileSync(join(import.meta.dir, "..", "..", ".claude", "commands", "setup.md"), "utf8").replace(/\r\n/g, "\n");
const persona = (): Answers => {
  const parsed = parseAnswers(JSON.parse(/```json answers\n([\s\S]*?)```/.exec(SETUP)![1]!));
  if (!parsed.ok) throw new Error(parsed.errors.join("\n"));
  const { profile: _, ...rest } = parsed.answers;
  return rest;
};

let repo: string;
beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), "setup-apply-"));
});
afterEach(() => rmSync(repo, { recursive: true, force: true }));

// Every file under the repo with its bytes, so two runs can be compared exactly.
function snapshot(dir = repo): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (name === ".git") continue;
    if (statSync(path).isDirectory()) Object.assign(out, snapshot(path));
    else out[path] = readFileSync(path, "latin1");
  }
  return out;
}

test("the answers become preferences and follows the app accepts, and a second run writes nothing", async () => {
  const first = await apply(repo, persona(), { system: false });
  expect(first.problems).toEqual([]);
  const ws = workspace(repo);
  const prefs = loadPreferences(ws.prefs);
  if (!prefs.ok) throw new Error(prefs.errors.join("\n"));
  expect(prefs.prefs).toMatchObject({
    experience: ["intern", "entry"], workModes: ["onsite", "hybrid"], employmentTypes: ["full_time", "internship", "coop"],
    locations: { allowed: ["Riyadh", "Eastern Province"] }, salaryMin: { amount: 8000, currency: "SAR", period: "month" },
    excludeTitleTerms: ["sales", "marketing"], linkedin: { enabled: true, followedCompanies: true }, browser: { maxRung: "headless", browseExtension: false },
    schedule: { enabled: true, cadence: "weekdays", time: "18:00", notify: true },
    scoring: { runtime: "claude", model: "sonnet", effort: "medium", auto: true },
  });
  // The limit of 24 that setup answers saved before now hold is one nobody named: it is not stored.
  expect(JSON.parse(readFileSync(ws.prefs, "utf8")).scoring).not.toHaveProperty("perCheck");
  const companies = loadCompanies(ws.companies, "followed");
  expect(companies.ok && companies.companies.map((c) => c.name)).toEqual(["stc", "Tabby", "Example Startup"]);
  expect(companies.ok && companies.companies.map((c) => c.careersUrl)).toEqual(["https://careers.stc.com.sa/?company=stc", "https://tabby.pinpointhq.com/", null]);
  expect(first.done).toContain("Now following on LinkedIn only, since they have no careers page: Example Startup.");
  expect(first.done).toContain("Not followed: Example Holding, because no careers page was found and you chose to skip it.");
  expect(first.done.some((l) => l.startsWith("Would install automatic checks, Sunday to Thursday at 18:00"))).toBe(true);
  expect(setupState(ws)).toBe("needed");

  const before = snapshot();
  const second = await apply(repo, persona(), { system: false });
  expect(second.problems).toEqual([]);
  expect(snapshot()).toEqual(before);
  expect(second.done).toContain("Already following: stc, Tabby, Example Startup.");
});

test("finishing refuses while a question is open and names it, then marks setup done once", async () => {
  const { shortcut: _, ...most } = persona();
  const early = await apply(repo, most, { system: false, finish: true });
  expect(early.problems).toEqual(["setup is not complete: still to ask profile, shortcut"]);
  const ws = workspace(repo);
  expect(setupState(ws)).toBe("needed");

  const done = await apply(repo, { shortcut: false, profile: { files: {} } }, { system: false, finish: true });
  expect(done.problems).toEqual([]);
  expect(done.done).toContain("Setup is complete.");
  expect(setupState(ws)).toBe("done");
  const marker = readMarker(join(repo, "profile", "setup.json"))!;
  expect([...marker.answered].sort()).toEqual([...QUESTION_IDS].sort());
  expect(marker.language).toBe("ar");

  const again = await apply(repo, {}, { system: false, finish: true });
  expect(again.problems).toEqual([]);
  expect(readMarker(join(repo, "profile", "setup.json"))!.completedAt).toBe(marker.completedAt);
});

test("a company the user named is never dropped without a reason", () => {
  const parsed = parseAnswers({ companies: { named: ["stc", "Aramco"], follow: [{ name: "stc", careersUrl: "https://careers.stc.com.sa/" }], notFollowed: [] } });
  expect(parsed).toEqual({ ok: false, errors: ["companies: Aramco was named but is neither followed nor reported in notFollowed with a reason"] });
  const byAlias = parseAnswers({ companies: { named: ["Saudi Telecom"], follow: [{ name: "stc", careersUrl: "https://careers.stc.com.sa/", named: "Saudi Telecom" }], notFollowed: [] } });
  expect(byAlias.ok).toBe(true);
});

const barq = { named: ["Barq", "Thmanyah"], follow: [{ name: "Barq", linkedinOnly: true as const }, { name: "Thmanyah", careersUrl: "https://thmanyah.example/careers" }], notFollowed: [] };
const followedNames = () => {
  const list = loadCompanies(workspace(repo).companies, "followed");
  return list.ok ? list.companies.map((c) => [c.name, c.careersUrl]) : list.errors;
};

test("a company with no careers page is followed on LinkedIn alone when the same answers turn LinkedIn on with followed companies", async () => {
  const r = await apply(repo, { linkedin: { enabled: true, followedCompanies: true }, companies: barq }, { system: false });
  expect(r.problems).toEqual([]);
  expect(r.done).toContain("Now following on LinkedIn only, since they have no careers page: Barq.");
  expect(followedNames()).toEqual([["Barq", null], ["Thmanyah", "https://thmanyah.example/careers"]]);
  expect(JSON.parse(readFileSync(workspace(repo).companies, "utf8"))[0]).toEqual({ name: "Barq", linkedin_only: true });
});

test("it is refused with the way to fix it when the same answers leave LinkedIn off, and the companies with links are still followed", async () => {
  const r = await apply(repo, { linkedin: { enabled: false }, companies: barq }, { system: false });
  expect(r.problems).toEqual([expect.stringContaining("Barq was not followed: with no careers page it can only be followed on LinkedIn")]);
  expect(r.problems[0]).toContain("/setup --section linkedin");
  expect(followedNames()).toEqual([["Thmanyah", "https://thmanyah.example/careers"]]);

  // On, but with the search of followed companies off, it is just as unread.
  const noSearch = await apply(repo, { linkedin: { enabled: true, followedCompanies: false }, companies: barq }, { system: false });
  expect(noSearch.problems).toHaveLength(1);
  expect(followedNames()).toEqual([["Thmanyah", "https://thmanyah.example/careers"]]);
});

test("the Settings LinkedIn already holds count when the answers do not give LinkedIn again", async () => {
  expect((await apply(repo, { companies: barq }, { system: false })).problems).toHaveLength(1);
  await apply(repo, { linkedin: { enabled: true } }, { system: false });
  const r = await apply(repo, { companies: barq }, { system: false });
  expect(r.problems).toEqual([]);
  expect(followedNames()).toEqual([["Thmanyah", "https://thmanyah.example/careers"], ["Barq", null]]);
});

test("a follow entry may carry the company's LinkedIn page, which is stored, and a link that is not a LinkedIn company page is refused", async () => {
  const sirar = "https://www.linkedin.com/company/sirarbystc";
  const answers = (follow: Companies["follow"]) => ({ named: ["Sirar by stc", "Thmanyah"], follow, notFollowed: [] });
  const r = await apply(
    repo,
    { linkedin: { enabled: true, followedCompanies: true }, companies: answers([{ name: "Sirar by stc", linkedinOnly: true, linkedinUrl: sirar }, { name: "Thmanyah", careersUrl: "https://thmanyah.example/careers", linkedinUrl: "https://www.linkedin.com/company/thmanyah" }]) },
    { system: false },
  );
  expect(r.problems).toEqual([]);
  expect(JSON.parse(readFileSync(workspace(repo).companies, "utf8"))).toEqual([
    { name: "Sirar by stc", linkedin_only: true, linkedin_url: sirar },
    { name: "Thmanyah", careers_url: "https://thmanyah.example/careers", linkedin_url: "https://www.linkedin.com/company/thmanyah" },
  ]);
  expect(loadCompanies(workspace(repo).companies, "followed")).toMatchObject({ ok: true, companies: [{ linkedinUrl: sirar }, { linkedinUrl: "https://www.linkedin.com/company/thmanyah" }] });

  const entry = (follow: unknown) => parseAnswers({ companies: answers([follow as Companies["follow"][number], { name: "Thmanyah", careersUrl: "https://thmanyah.example/careers" }]) });
  expect(entry({ name: "Sirar by stc", linkedinOnly: true, linkedinUrl: sirar }).ok).toBe(true);
  expect(entry({ name: "Sirar by stc", linkedinOnly: true, linkedinUrl: "https://example.com/company/sirar" }).ok).toBe(false);
  expect(entry({ name: "Sirar by stc", linkedinOnly: true, linkedinUrl: 7 }).ok).toBe(false);
});

test("a follow entry is a link or linkedinOnly, never both and never neither", () => {
  const entry = (follow: unknown) => parseAnswers({ companies: { named: ["Barq"], follow: [follow], notFollowed: [] } });
  expect(entry({ name: "Barq", linkedinOnly: true }).ok).toBe(true);
  expect(entry({ name: "Barq", linkedinOnly: true, careersUrl: "https://barq.example/jobs" }).ok).toBe(false);
  expect(entry({ name: "Barq", linkedinOnly: false }).ok).toBe(false);
  expect(entry({ name: "Barq" }).ok).toBe(false);
  expect(entry({ name: "Barq", careersUrl: "https://barq.example/jobs", linkedinOnly: true }).ok).toBe(false);
});

test("an answer the app would reject writes nothing, and a key no answer names is kept", async () => {
  mkdirSync(join(repo, "profile"));
  const prefsPath = join(repo, "profile", "preferences.json");
  writeFileSync(prefsPath, JSON.stringify({ schedule: { cadence: "daily", time: "07:00", notify: false, pausedUntil: "2099-01-01" } }));
  expect(parseAnswers({ experience: ["guru"] }).ok).toBe(false);
  const bad = await apply(repo, { pay: { amount: -5, currency: "SAR", period: "month" } }, { system: false });
  expect(bad.problems[0]).toStartWith("preferences: salaryMin.amount must be a positive number");
  expect(readMarker(join(repo, "profile", "setup.json"))).toBeNull();

  const ok = await apply(repo, { schedule: "off", roles: ["Accountant"] }, { system: false });
  expect(ok.problems).toEqual([]);
  expect(JSON.parse(readFileSync(prefsPath, "utf8"))).toEqual({
    schedule: { cadence: "daily", time: "07:00", notify: false, pausedUntil: "2099-01-01", enabled: false }, roles: ["Accountant"],
  });
  expect(ok.done).toContain("Would remove the automatic checks (skipped: --no-system).");
});

test("scoring after checks waits for an AI to be chosen, then is written with it", async () => {
  const early = await apply(repo, { scoring: null, scheduledScoring: { auto: false } }, { system: false });
  expect(early.done).toContain("Your answer on scoring after each check applies once you choose an AI for scoring.");
  expect(readMarker(join(repo, "profile", "setup.json"))!.pending).toEqual({ scheduledScoring: { auto: false } });

  const later = await apply(repo, { scoring: { runtime: "opencode", model: "x/y", effort: null } }, { system: false });
  expect(later.problems).toEqual([]);
  const prefs = loadPreferences(workspace(repo).prefs);
  expect(prefs.ok && prefs.prefs.scoring).toEqual({ runtime: "opencode", model: "x/y", effort: null, auto: false });
  expect(readMarker(join(repo, "profile", "setup.json"))!.pending).toBeUndefined();
});

const git = (...args: string[]) => spawnSync("git", args, { cwd: repo, encoding: "utf8", windowsHide: true });

// Starts git five times and privacy.py through Python.
test("profile drafts land in the private copies with the template's line endings; the tracked file stays the template", async () => {
  git("init", "-q");
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "t");
  // Every overlay path is a tracked template, as in the real repo; privacy.py protect marks them all.
  const overlay = JSON.parse(readFileSync(join(import.meta.dir, "..", "scripts", "profile_overlay.json"), "utf8")) as { paths: string[] };
  for (const path of overlay.paths) {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), "[YOUR_NAME]\n");
  }
  writeFileSync(join(repo, "CLAUDE.md"), "# Profile\r\n- **Name:** [YOUR_NAME]\r\n- **City:** [YOUR_CITY]\r\n");
  git("add", ".");
  git("commit", "-qm", "template");
  mkdirSync(join(repo, "profile", "drafts"), { recursive: true });
  writeFileSync(join(repo, "profile", "drafts", "CLAUDE.md"), "# Profile\n- **Name:** Sara Example\n- **City:** [YOUR_CITY]\n");

  const r = await apply(repo, { profile: { files: { "CLAUDE.md": "profile/drafts/CLAUDE.md" } } }, { system: false });
  expect(r.problems).toEqual([]);
  expect(r.done).toContain("CLAUDE.md still has placeholders: [YOUR_CITY].");
  expect(readFileSync(join(repo, "profile", "CLAUDE.md"), "utf8")).toBe("# Profile\r\n- **Name:** Sara Example\r\n- **City:** [YOUR_CITY]\r\n");
  expect(readFileSync(join(repo, "CLAUDE.md"), "utf8")).toContain("[YOUR_NAME]");
  expect(Object.keys(JSON.parse(readFileSync(join(repo, "profile", ".base.json"), "utf8")) as object)).toContain("CLAUDE.md");
  expect(git("status", "--porcelain", "--untracked-files=no").stdout).toBe("");

  const again = await apply(repo, { profile: { files: { "CLAUDE.md": "profile/drafts/CLAUDE.md" } } }, { system: false });
  expect(again.done).toContain("Unchanged profile files: CLAUDE.md.");

  // A clean finish removes the drafts and the source texts in them; the same answers again find the profile written,
  // not a draft or a source missing, with or without --finish.
  writeFileSync(join(repo, "profile", "drafts", "cv-text.txt"), "Sara Example");
  const all = { ...persona(), profile: { files: { "CLAUDE.md": "profile/drafts/CLAUDE.md" }, sources: ["profile/drafts/cv-text.txt"] } };
  const finished = await apply(repo, all, { system: false, finish: true });
  expect(finished.problems).toEqual([]);
  expect(existsSync(join(repo, "profile", "drafts"))).toBe(false);
  expect(readFileSync(join(repo, "profile", "CLAUDE.md"), "utf8")).toContain("Sara Example");
  for (const finish of [true, false]) {
    const rerun = await apply(repo, { ...all, browser: "visible" }, { system: false, finish });
    expect(rerun.problems).toEqual([]);
    expect(rerun.done).toContain("Unchanged profile files: CLAUDE.md.");
    expect(rerun.done).toContain("Not checked against your CV text again: setup removed profile/drafts/cv-text.txt when it finished.");
  }
}, 30000);

test("a setup that ends with problems keeps its drafts", async () => {
  mkdirSync(join(repo, "profile", "drafts"), { recursive: true });
  const r = await apply(repo, { ...persona(), profile: { files: { "nope.md": "profile/drafts/nope.md" } } }, { system: false, finish: true });
  expect(r.problems.length).toBeGreaterThan(0);
  expect(existsSync(join(repo, "profile", "drafts"))).toBe(true);
});

test("a careers page setup was not sure of and the user confirmed is stored without the doubt, also over an earlier run's", async () => {
  const url = "https://careers.acme-samples.com/jobs";
  const doubt = { url, depth: 0, result: "name_unsure" as const, names: ["Acme Samples"] };
  const search = { url: "https://www.example.com/search", depth: 0, result: "search" as const };
  const found = { method: { kind: "list", url, vendor: null }, trail: [doubt, search] };
  // A `confirm` entry the user said yes to, moved into `follow` as setup.md says: its `found` still opens with the doubt.
  const answers = { companies: { named: ["Acme Sample"], follow: [{ name: "Acme Sample", careersUrl: url, how: "found by searching, not sure", found }], notFollowed: [] } };
  const parsed = parseAnswers(answers);
  if (!parsed.ok) throw new Error(parsed.errors.join("\n"));
  const page = () => {
    const store = open(workspace(repo).db, repo);
    const views = followedViews(store, [{ name: "Acme Sample", aliases: [], careersUrl: url, robotsOverride: null }], { inbox: [], linkedinOn: false });
    store.db.close();
    return views[0]!.page;
  };
  const r = await apply(repo, parsed.answers, { system: false });
  expect(r.problems).toEqual([]);
  expect(r.done.join("\n")).not.toContain("Not sure");
  expect(page()?.state).not.toBe("unsure");

  // A source an earlier version stored with the doubt is stored again without it on the next run.
  const store = open(workspace(repo).db, repo);
  setCompanySource(store, "Acme Sample", { startUrl: url, method: { kind: "list", url, vendor: null }, trail: [doubt, search] });
  store.db.close();
  expect(page()).toEqual({ state: "unsure", host: "careers.acme-samples.com", waiting: 0, doubt: null });
  const again = await apply(repo, parsed.answers, { system: false });
  expect(again.problems).toEqual([]);
  expect(page()?.state).not.toBe("unsure");
  expect(parseAnswers({ companies: { ...answers.companies, follow: [{ name: "Acme Sample", careersUrl: url, found: { method: "list" } }] } }).ok).toBe(false);
});

test("a company with no job list, only a form, is listed with its task and the person is told where to register", async () => {
  const url = "https://www.nesr-samples.com/careers.html";
  const found = {
    method: { kind: "none" },
    trail: [{ url, depth: 0, result: "ok", jobLinks: 0 }],
    doors: [{ program: "jobs", how: "form", url, label: "NESR - Careers" }, { program: "graduate", how: "skipped", url: `${url}#grad`, label: "Graduates" }],
  };
  const answers = { companies: { named: ["NESR Sample", "Tabby"], follow: [{ name: "Tabby", careersUrl: "https://careers.tabby.example/jobs" }], interest: [{ name: "NESR Sample", careersUrl: url, found }], notFollowed: [] } };
  const parsed = parseAnswers(answers);
  if (!parsed.ok) throw new Error(parsed.errors.join("\n"));
  const r = await apply(repo, parsed.answers, { system: false });
  expect(r.problems).toEqual([]);
  expect(r.done).toContain("No job list to follow at: NESR Sample. They only take a profile, so they are listed with that task.");
  expect(r.done).toContain(`  NESR Sample: ${url}`);
  const list = loadCompanies(workspace(repo).companies, "followed");
  expect(list.ok && list.companies.map((c) => c.name)).toEqual(["Tabby", "NESR Sample"]);
  const store = open(workspace(repo).db, repo);
  const views = followedViews(store, list.ok ? list.companies : [], { inbox: [], linkedinOn: false });
  store.db.close();
  expect(views.find((v) => v.name === "NESR Sample")).toMatchObject({ health: { state: "interest" }, interest: [{ url, how: "form", state: "todo" }] });
  // A company the person named is accounted for in `interest` as it is in `follow`.
  const lost = parseAnswers({ companies: { ...answers.companies, interest: [] } });
  expect(lost).toEqual({ ok: false, errors: ["companies: NESR Sample was named but is neither followed nor reported in notFollowed with a reason"] });
});

test("Claude Code chosen before it is signed in waits, and the first run that finds it signed in switches it on", async () => {
  const claude = { scoring: { runtime: "claude", model: "sonnet", effort: null }, scheduledScoring: { auto: true, perCheck: 10 } };
  const out = () => ({ ok: false, message: "Claude Code is not signed in. Fix: run claude auth login." });
  const marker = () => readMarker(join(repo, "profile", "setup.json"))!;
  const waits = await apply(repo, claude, { system: false, signIn: out });
  expect(waits.problems).toEqual([]);
  expect(waits.done).toContain("Saved Claude Code for scoring; it is switched on once Claude Code is signed in. Claude Code is not signed in. Fix: run claude auth login.");
  const prefsPath = workspace(repo).prefs;
  expect(JSON.parse(readFileSync(prefsPath, "utf8")).scoring).toBeUndefined();
  // The choice is made, so setup can finish; it waits in the marker with the answer on scoring after checks.
  expect(marker().answered).toContain("scoring");
  expect(marker().pending).toEqual({ scoring: claude.scoring, scheduledScoring: claude.scheduledScoring });

  // A run for another answer, still signed out, keeps it waiting.
  expect((await apply(repo, { browser: "headless" }, { system: false, signIn: out })).problems).toEqual([]);
  expect(marker().pending).toMatchObject({ scoring: claude.scoring });

  const signedIn = await apply(repo, { browser: "headless" }, { system: false, signIn: () => ({ ok: true, message: "" }) });
  expect(signedIn.problems).toEqual([]);
  expect(signedIn.done).toContain("Claude Code is signed in now, so scoring with it is on.");
  expect(JSON.parse(readFileSync(prefsPath, "utf8")).scoring).toEqual({ runtime: "claude", model: "sonnet", effort: null, auto: true, perCheck: 10, perCheckSet: true });
  expect(marker().pending).toBeUndefined();

  // A new answer replaces a waiting one.
  await apply(repo, claude, { system: false, signIn: out });
  expect((await apply(repo, { scoring: null }, { system: false, signIn: out })).problems).toEqual([]);
  expect(marker().pending).toBeUndefined();

  // Another AI, or deciding later, never asks Claude Code anything.
  const never = () => {
    throw new Error("the sign-in check must not run");
  };
  expect((await apply(repo, { scoring: { runtime: "opencode", model: "x/y", effort: null } }, { system: false, signIn: never })).problems).toEqual([]);
  expect((await apply(repo, { scoring: null }, { system: false, signIn: never })).problems).toEqual([]);
});

test("the student answer and the ranked places are saved as the app's own preferences", async () => {
  const r = await apply(repo, { student: true, places: ["Dammam", "Eastern Province", "dammam", "Riyadh"] }, { system: false });
  expect(r.problems).toEqual([]);
  const prefs = loadPreferences(workspace(repo).prefs);
  if (!prefs.ok) throw new Error(prefs.errors.join("\n"));
  expect(prefs.prefs.student).toBe(true);
  // Each place once, in the order given.
  expect(prefs.prefs.locations.allowed).toEqual(["Dammam", "Eastern Province", "Riyadh"]);
  // Every stored place passes through storedPlace, so a spelling is changed in one place.
  expect(storedPlace("  Dammam ")).toBe("Dammam");
  const spaced = await apply(repo, { places: ["  Jeddah ", "Jeddah"] }, { system: false });
  expect(spaced.problems).toEqual([]);
  const after = loadPreferences(workspace(repo).prefs);
  expect(after.ok && after.prefs.locations.allowed).toEqual(["Jeddah"]);
  // A place typed in another spelling or in Arabic is stored by the name the app knows it by; one it does not know stays as typed.
  expect(["al khubar", "الخبر", "Khobar"].map(storedPlace)).toEqual(["Al Khobar", "Al Khobar", "Al Khobar"]);
  expect(storedPlace(" Eastern Region ")).toBe("Eastern Province");
  expect(storedPlace(" Olaya Street ")).toBe("Olaya Street");
  const spelled = await apply(repo, { places: ["Khubar", "الخبر", "Eastern Region", "Dammam"] }, { system: false });
  expect(spelled.problems).toEqual([]);
  const stored = loadPreferences(workspace(repo).prefs);
  expect(stored.ok && stored.prefs.locations.allowed).toEqual(["Al Khobar", "Eastern Province", "Dammam"]);
  // The order the user gave ranks the Inbox, and a region covers its cities: the region's rank is the cities' rank too.
  expect(placeRank({ location: "Dammam, Saudi Arabia", places: [] }, ["Riyadh", "Eastern Province"])).toBe(1);
  expect(placeRank({ location: "Dammam, Saudi Arabia", places: [] }, ["Dammam", "Eastern Province"])).toBe(0);
  expect(placeRank({ location: "Jeddah", places: [] }, ["Riyadh", "Eastern Province"])).toBe(2);
  expect(parseAnswers({ student: "yes" }).ok).toBe(false);
  expect(parseAnswers({ cvLocation: "" }).ok).toBe(false);
  expect(parseAnswers({ careerGoals: ["a", "b", "c", "d"] }).ok).toBe(false);
  expect(parseAnswers({ cvLocation: null, careerGoals: [] }).ok).toBe(true);
});

const FACTS_PATHS = [
  "CLAUDE.md", ".claude/skills/job-application-assistant/01-candidate-profile.md", ".claude/skills/job-application-assistant/04-job-evaluation.md",
  ".claude/skills/job-application-assistant/05-cv-templates.md", ".claude/skills/job-application-assistant/06-cover-letter-templates.md", "cv/main_example.tex",
];

// A scratch repo whose overlay files are the repo's real templates (the others one-line stand-ins), committed.
function templateRepo(): void {
  git("init", "-q");
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "t");
  const real = join(import.meta.dir, "..", "..");
  const overlay = JSON.parse(readFileSync(join(import.meta.dir, "..", "scripts", "profile_overlay.json"), "utf8")) as { paths: string[] };
  for (const path of overlay.paths) {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), FACTS_PATHS.includes(path) ? readFileSync(join(real, path), "utf8") : "[YOUR_NAME]\n");
  }
  git("add", ".");
  git("commit", "-qm", "template");
}

const LAYLA = {
  name: "Layla Al Example", email: "layla@example.com", phone: "+966 50 000 0000", linkedin: null, github: null, headline: null,
  status: "New graduate", constraints: null, cvLanguage: "English", workAuthorization: "Saudi Arabia: citizen, no sponsorship needed",
  languages: [{ language: "Arabic", level: "Native" }],
  education: [{ degree: "BSc in Computer Science", years: "2021-2026", institution: "Example University" }],
  experience: [{ title: "Data Intern", company: "Example Co", start: "Jun 2025", end: "Aug 2025", bullets: ["Built weekly sales dashboards in Power BI"] }],
  skills: { primary: ["SQL", "Python"], tools: ["Git"] },
  sections: { Certifications: [], Publications: [], Awards: [] },
  skipped: ["behavioral"],
};
const CV_TEXT = "Layla Al Example. BSc in Computer Science, Example University, 2021 to 2026. Data Intern at Example Co, June to August 2025. Built weekly sales dashboards in Power BI. Skills: SQL, Git. Arabic native.";

test("facts fill the private profile files without a draft, the tracked templates stay, and a skipped section is left out", async () => {
  templateRepo();
  mkdirSync(join(repo, "profile", "drafts"), { recursive: true });
  writeFileSync(join(repo, "profile", "drafts", "cv-text.txt"), CV_TEXT);
  const answers: Answers = { profile: { facts: LAYLA, sources: ["profile/drafts/cv-text.txt"] }, cvLocation: "Riyadh, Saudi Arabia", careerGoals: ["Grow into analytics engineering"] };
  const r = await apply(repo, answers, { system: false });
  expect(r.problems).toEqual([]);
  const text = (path: string) => readFileSync(join(repo, "profile", path), "utf8").replace(/\r\n/g, "\n");
  expect(text("CLAUDE.md")).toContain("# Job Application Assistant for Layla Al Example");
  expect(text("CLAUDE.md")).toContain("- **Location:** Riyadh, Saudi Arabia");
  expect(text("CLAUDE.md")).not.toContain("<!--");
  expect(text("CLAUDE.md")).not.toContain("### Behavioral Profile");
  expect(text("cv/main_example.tex")).toContain("layla@example.com");
  // The citizen has no permit limits: the placeholder is not left for every run to report.
  expect(text(".claude/skills/job-application-assistant/04-job-evaluation.md")).toContain("- **Permit limits:** none");
  expect(r.done.join("\n")).not.toContain("[YOUR_PERMIT_TIMING_LIMITS]");
  expect(readFileSync(join(repo, "CLAUDE.md"), "utf8")).toContain("[YOUR_NAME]");
  // A file with no fact to fill gets no private copy.
  expect(existsSync(join(repo, "profile", ".claude/skills/job-application-assistant/03-writing-style.md"))).toBe(false);
  expect(r.done.some((l) => l.startsWith("Wrote your private profile files under profile/: CLAUDE.md"))).toBe(true);

  const again = await apply(repo, answers, { system: false });
  expect(again.problems).toEqual([]);
  expect(again.done.some((l) => l.startsWith("Wrote your private profile files"))).toBe(false);
}, 30000);

test("a name or number the CV text does not say is listed, and a word the user confirmed is not", async () => {
  templateRepo();
  mkdirSync(join(repo, "profile", "drafts"), { recursive: true });
  // The CV text says SQL and Git but not Python.
  writeFileSync(join(repo, "profile", "drafts", "cv-text.txt"), CV_TEXT);
  const flagged = await apply(repo, { profile: { facts: LAYLA, sources: ["profile/drafts/cv-text.txt"] } }, { system: false });
  const lines = flagged.done.filter((l) => l.startsWith("  CLAUDE.md line"));
  expect(lines.some((l) => l.includes("Python"))).toBe(true);
  expect(flagged.done.some((l) => l.startsWith("Not found in your CV text"))).toBe(true);
  // The templates' own advice and labels are not claims: only what the facts wrote is listed.
  expect(flagged.done.filter((l) => l.startsWith("  ") && !l.startsWith("  and ")).every((l) => l.startsWith("  CLAUDE.md line") || l.startsWith("  .claude/skills/job-application-assistant/01-candidate-profile.md line") || l.startsWith("  .claude/skills/job-application-assistant/04-job-evaluation.md line"))).toBe(true);
  expect(flagged.done.join("\n")).not.toMatch(/05-cv-templates\.md line|: (Write|Focus|When|Thesis|Topics) in/);

  const confirmed = await apply(repo, { profile: { facts: { ...LAYLA, confirmed: ["Python"] }, sources: ["profile/drafts/cv-text.txt"] } }, { system: false });
  expect(confirmed.done.filter((l) => l.includes("Python"))).toEqual([]);

  const none = await apply(repo, { profile: { facts: LAYLA } }, { system: false });
  expect(none.done.some((l) => l.startsWith("No source text was listed"))).toBe(true);
  const missing = await apply(repo, { profile: { facts: LAYLA, sources: ["profile/drafts/nope.txt"] } }, { system: false });
  expect(missing.problems.some((p) => p.includes("profile/drafts/nope.txt is missing"))).toBe(true);
}, 30000);

test("the facts' problems are named by field and never print the user's details", () => {
  const bad = parseAnswers({ profile: { facts: { email: 5, name: "Layla Secret" } } });
  expect(bad).toEqual({ ok: false, errors: ["profile: facts.email must be text or null to leave it out"] });
  expect(JSON.stringify(bad)).not.toContain("Secret");
  expect(parseAnswers({ profile: { facts: { education: [{ degree: "x" }] } } }).ok).toBe(false);
  expect(parseAnswers({ profile: { facts: LAYLA, files: {}, sources: ["a.txt"] } }).ok).toBe(true);
});

test("code in the shipped CV templates is not reported as a placeholder left unfilled", () => {
  const repoRoot = join(import.meta.dir, "..", "..");
  const cv = placeholdersIn(readFileSync(join(repoRoot, "cv", "main_example.tex"), "utf8"));
  const templates = placeholdersIn(readFileSync(join(repoRoot, ".claude", "skills", "job-application-assistant", "05-cv-templates.md"), "utf8"));
  for (const found of [cv, templates]) {
    expect(found).not.toContain("[T1]");
    expect(found).not.toContain("[MPM]");
  }
  expect(templates).toContain("[YOUR_EMAIL]");
  expect(placeholdersIn("\\name{[FIRST_NAME]}{[LAST_NAME]} lives in [YOUR_CITY], see `[PLACEHOLDER]`")).toEqual(["[FIRST_NAME]", "[LAST_NAME]", "[YOUR_CITY]"]);
});
