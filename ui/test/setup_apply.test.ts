// setup_apply.ts against a scratch repo: what a user's answers leave on disk, and that running again changes nothing.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { loadCompanies } from "../server/companies.ts";
import { open } from "../server/db/index.ts";
import { followedViews } from "../server/health.ts";
import { loadPreferences } from "../server/prefs.ts";
import { readMarker, setupState } from "../server/setup_marker.ts";
import { workspace } from "../server/workspace.ts";
import { apply, parseAnswers, placeholdersIn, type Answers } from "../scripts/setup_apply.ts";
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
    scoring: { runtime: "claude", model: "sonnet", effort: "medium", auto: true, perCheck: 24 },
  });
  const companies = loadCompanies(ws.companies, "followed");
  expect(companies.ok && companies.companies.map((c) => c.name)).toEqual(["stc", "Tabby"]);
  expect(first.done).toContain("Not followed: Example Holding, because no careers page was found and you chose to skip it.");
  expect(first.done.some((l) => l.startsWith("Would install automatic checks, Sunday to Thursday at 18:00"))).toBe(true);
  expect(setupState(ws)).toBe("needed");

  const before = snapshot();
  const second = await apply(repo, persona(), { system: false });
  expect(second.problems).toEqual([]);
  expect(snapshot()).toEqual(before);
  expect(second.done).toContain("Already following: stc, Tabby.");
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

  // A clean finish removes the drafts; the same answers again find the profile written, not a draft missing.
  const all = { ...persona(), profile: { files: { "CLAUDE.md": "profile/drafts/CLAUDE.md" } } };
  const finished = await apply(repo, all, { system: false, finish: true });
  expect(finished.problems).toEqual([]);
  expect(existsSync(join(repo, "profile", "drafts"))).toBe(false);
  expect(readFileSync(join(repo, "profile", "CLAUDE.md"), "utf8")).toContain("Sara Example");
  const rerun = await apply(repo, all, { system: false, finish: true });
  expect(rerun.problems).toEqual([]);
  expect(rerun.done).toContain("Unchanged profile files: CLAUDE.md.");
}, 30000);

test("a setup that ends with problems keeps its drafts", async () => {
  mkdirSync(join(repo, "profile", "drafts"), { recursive: true });
  const r = await apply(repo, { ...persona(), profile: { files: { "nope.md": "profile/drafts/nope.md" } } }, { system: false, finish: true });
  expect(r.problems.length).toBeGreaterThan(0);
  expect(existsSync(join(repo, "profile", "drafts"))).toBe(true);
});

test("a careers page setup was not sure of is followed with that doubt, as the Companies screen shows its own", async () => {
  const url = "https://careers.acme-samples.com/jobs";
  const found = {
    method: { kind: "list", url, vendor: null },
    trail: [{ url, depth: 0, result: "name_unsure", names: ["Acme Samples"] }, { url: "https://www.example.com/search", depth: 0, result: "search" }],
  };
  const answers = { companies: { named: ["Acme Sample"], follow: [{ name: "Acme Sample", careersUrl: url, how: "found by searching, not sure", found }], notFollowed: [] } };
  const parsed = parseAnswers(answers);
  if (!parsed.ok) throw new Error(parsed.errors.join("\n"));
  const r = await apply(repo, parsed.answers, { system: false });
  expect(r.problems).toEqual([]);
  expect(r.done).toContain(`Not sure ${url} is Acme Sample's careers page: the Companies screen says so until it is checked there.`);
  const store = open(workspace(repo).db, repo);
  const views = followedViews(store, [{ name: "Acme Sample", aliases: [], careersUrl: url, robotsOverride: null }], { inbox: [], linkedinByName: false });
  store.db.close();
  expect(views[0]!.doubt).toEqual(["Acme Samples"]);
  expect(parseAnswers({ companies: { ...answers.companies, follow: [{ name: "Acme Sample", careersUrl: url, found: { method: "list" } }] } }).ok).toBe(false);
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
