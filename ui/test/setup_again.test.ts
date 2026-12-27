// Running /setup again: what the person changed since the last run stays, unless this run's answers say otherwise.
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { loadCompanies, unfollowCompany } from "../server/companies.ts";
import { buildRubric } from "../server/scoring/rubric.ts";
import { markerPath, readMarker } from "../server/setup_marker.ts";
import { workspace } from "../server/workspace.ts";

// Each test starts the real setup program several times: seconds each, and more while other suites run beside it.
setDefaultTimeout(30_000);

const REAL = join(import.meta.dir, "..", "..");
const SETUP = readFileSync(join(REAL, ".claude", "commands", "setup.md"), "utf8").replace(/\r\n/g, "\n");
const EXAMPLE = JSON.parse(/```json answers\n([\s\S]*?)```/.exec(SETUP)![1]!) as Record<string, unknown>;
const PROFILE = ".claude/skills/job-application-assistant/01-candidate-profile.md";

type Json = Record<string, unknown>;
let repo: string;
const at = (...p: string[]) => join(repo, ...p);
const answersFile = () => at("profile", "setup-answers.json");
const readJson = (path: string) => JSON.parse(readFileSync(path, "utf8")) as Json;
const prefs = () => readJson(workspace(repo).prefs);
const savePrefs = (over: Json) => writeFileSync(workspace(repo).prefs, JSON.stringify({ ...prefs(), ...over }, null, 2) + "\n");
const profileText = () => readFileSync(at("profile", PROFILE), "utf8").replace(/\r\n/g, "\n");
const followed = () => {
  const list = loadCompanies(workspace(repo).companies, "followed");
  return list.ok ? list.companies.map((c) => c.name) : list.errors;
};
function give(answers: Json): void {
  mkdirSync(at("profile"), { recursive: true });
  writeFileSync(answersFile(), JSON.stringify(answers, null, 2));
}
// As the agent adds an answer: what the file holds, and the new one.
const add = (answers: Json) => give({ ...(existsSync(answersFile()) ? readJson(answersFile()) : {}), ...answers });
function run(...args: string[]) {
  const r = spawnSync(process.execPath, [join(import.meta.dir, "..", "scripts", "setup_apply.ts"), "--root", repo, "--no-system", ...args], { encoding: "utf8", windowsHide: true });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}

beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), "setup-again-"));
  const git = (...args: string[]) => spawnSync("git", args, { cwd: repo, windowsHide: true });
  git("init", "-q");
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "t");
  const overlay = readJson(join(import.meta.dir, "..", "scripts", "profile_overlay.json")) as unknown as { paths: string[] };
  for (const path of overlay.paths) {
    mkdirSync(dirname(at(path)), { recursive: true });
    writeFileSync(at(path), readFileSync(join(REAL, path), "utf8"));
  }
  git("add", ".");
  git("commit", "-qm", "template");
  mkdirSync(at("profile", "drafts"), { recursive: true });
  writeFileSync(at("profile", "drafts", "cv-text.txt"), "Layla Al Example");
  writeFileSync(at("profile", "drafts", "CLAUDE.md"), readFileSync(at("CLAUDE.md"), "utf8"));
  give(EXAMPLE);
  const done = run("--finish");
  expect(done.out).toContain("Setup is complete.");
  expect(done.code).toBe(0);
});
afterEach(() => rmSync(repo, { recursive: true, force: true }));

const CHANGED = {
  locations: { allowed: ["Riyadh", "Jeddah"] }, experience: ["mid"], roles: ["Data Engineer"], excludeTitleTerms: ["sales", "marketing", "intern"],
  salaryMin: { amount: 12000, currency: "SAR", period: "month" },
};
const AWARDS = "\n## Awards\n- Best Capstone (2026)\n";
const VOLUNTEERING = "\n## Volunteering\n- Taught Excel at a community center\n";

// What a person does in the app and through /apply after setup.
function changeEverything(): Json {
  const p = prefs();
  savePrefs({
    ...CHANGED, scoring: { ...(p.scoring as Json), model: "opus" }, linkedin: { ...(p.linkedin as Json), enabled: false }, schedule: { ...(p.schedule as Json), enabled: false },
  });
  expect(unfollowCompany(workspace(repo).companies, "Tabby").ok).toBe(true);
  writeFileSync(at("profile", PROFILE), profileText() + AWARDS + VOLUNTEERING);
  return prefs();
}

// The state an older version leaves: every answer still in the file, and a marker that does not say answers are taken out.
function asOlderVersion(): void {
  give(EXAMPLE);
  const { answersTaken: _, ...marker } = readJson(markerPath(workspace(repo)));
  writeFileSync(markerPath(workspace(repo)), JSON.stringify(marker, null, 2));
}

test("one section changes only what it asks about", () => {
  const mine = changeEverything();
  add({ browser: "visible" });
  const r = run("--section", "browser");
  expect(r.code).toBe(0);
  expect(prefs()).toEqual({ ...mine, browser: { ...(mine.browser as Json), maxRung: "visible" } });
  expect(followed()).toEqual(["stc", "Example Startup"]);
  expect(profileText()).toContain(AWARDS);
  expect(profileText()).toContain(VOLUNTEERING);
});

test("a full run starts from today's values: only what is answered now changes", () => {
  const mine = changeEverything();
  add({ places: ["Dammam"], profile: { facts: { ...(EXAMPLE.profile as { facts: Json }).facts } } });
  const r = run("--finish");
  expect(r.code).toBe(0);
  expect(prefs()).toEqual({ ...mine, locations: { allowed: ["Dammam"] } });
  expect(followed()).toEqual(["stc", "Example Startup"]);
  // The facts say this person has no awards, as they did the first time; the ones added since are real.
  expect(profileText()).toContain(AWARDS);
  expect(profileText()).toContain(VOLUNTEERING);
});

test("an answer given again wins, also when it is the same as the first time", () => {
  changeEverything();
  add({ places: EXAMPLE.places, companies: { named: ["Tabby"], follow: [{ name: "Tabby", careersUrl: "https://tabby.pinpointhq.com/" }], notFollowed: [] } });
  expect(run().code).toBe(0);
  expect(prefs().locations).toEqual({ allowed: EXAMPLE.places });
  expect(followed()).toEqual(["stc", "Example Startup", "Tabby"]);
});

test("the answers of an older version's setup are set aside once, and nothing changes", () => {
  const mine = changeEverything();
  asOlderVersion();
  add({ browser: "visible" });
  for (const args of [["--section", "browser"], []]) {
    asOlderVersion();
    const r = run(...args);
    expect(r.code).toBe(1);
    expect(r.out).toContain("Nothing was changed");
    expect(prefs()).toEqual(mine);
    expect(followed()).toEqual(["stc", "Example Startup"]);
  }
  expect(readJson(at("profile", "setup-answers.old.json")).places).toEqual(EXAMPLE.places);
  add({ browser: "visible" });
  expect(run("--section", "browser").code).toBe(0);
  expect(prefs()).toEqual({ ...mine, browser: { ...(mine.browser as Json), maxRung: "visible" } });
});

test("a section run needs that section's answer, and leaves the other answers in the file for later", () => {
  add({ places: ["Dammam"] });
  const missing = run("--section", "pay");
  expect(missing.code).toBe(1);
  expect(missing.out).toContain('no answer for "pay"');
  expect(run("--section", "nope").code).toBe(1);
  add({ pay: null });
  expect(run("--section", "pay").code).toBe(0);
  expect(prefs().salaryMin).toBeUndefined();
  expect(prefs().locations).toEqual({ allowed: EXAMPLE.places });
  expect(readJson(answersFile()).places).toEqual(["Dammam"]);
});

test("setup stopped half way keeps what changed since, and later answers still fill the profile", () => {
  rmSync(at("profile"), { recursive: true, force: true });
  give({ language: "en", places: ["Riyadh"], profile: { facts: { name: "Layla Al Example" } } });
  expect(run().code).toBe(0);
  savePrefs({ locations: { allowed: ["Jeddah"] } });
  add({ cvLocation: "Riyadh, Saudi Arabia" });
  expect(run().code).toBe(0);
  expect(prefs().locations).toEqual({ allowed: ["Jeddah"] });
  expect(profileText()).toContain("- **Name:** Layla Al Example");
  expect(profileText()).toContain("- **Location:** Riyadh, Saudi Arabia");
});

test("a company that could not be followed is tried again by the next run, and the others are not", () => {
  const p = prefs();
  savePrefs({ linkedin: { ...(p.linkedin as Json), enabled: false } });
  add({ companies: { named: ["Barq", "Acme"], follow: [{ name: "Barq", linkedinOnly: true }, { name: "Acme", careersUrl: "https://acme.example/careers" }], notFollowed: [] } });
  expect(run().code).toBe(1);
  expect(unfollowCompany(workspace(repo).companies, "Acme").ok).toBe(true);
  savePrefs({ linkedin: p.linkedin });
  expect(run().code).toBe(0);
  expect(followed()).toContain("Barq");
  expect(followed()).not.toContain("Acme");
});

test("a draft that leaves out a section the profile has is refused by name", () => {
  changeEverything();
  mkdirSync(at("profile", "drafts"), { recursive: true });
  writeFileSync(at("profile", "drafts", "01.md"), profileText().replace(VOLUNTEERING, ""));
  add({ profile: { files: { [PROFILE]: "profile/drafts/01.md" } } });
  const r = run("--section", "profile");
  expect(r.code).toBe(1);
  expect(r.out).toContain("Volunteering");
  expect(profileText()).toContain(VOLUNTEERING);
  writeFileSync(at("profile", "drafts", "01.md"), profileText().replace("Taught Excel", "Taught Power BI"));
  expect(run("--section", "profile").code).toBe(0);
  expect(profileText()).toContain("Taught Power BI");
});

test("scoring that waited for a sign-in does not replace the AI chosen in the app since", () => {
  const p = prefs();
  const path = markerPath(workspace(repo));
  writeFileSync(path, JSON.stringify({ ...readJson(path), pending: { scoring: { runtime: "claude", model: "haiku", effort: null } } }));
  add({ pay: null });
  expect(run().code).toBe(0);
  expect(prefs().scoring).toEqual(p.scoring);
  expect(readMarker(path)!.pending).toBeUndefined();
});

test("the scorer never reads a placeholder the person left unfilled, and reads everything they wrote", () => {
  writeFileSync(at("profile", PROFILE), profileText().replace("### Domain Expertise", "### Domain Expertise\n- Retail pricing [SAP], see [CV](cv.pdf)"));
  expect(readFileSync(at("profile", PROFILE), "utf8")).toContain("[DOMAIN_1]");
  const { text } = buildRubric(repo);
  expect(text.match(/\[[A-Z][A-Z0-9_]+[,\]].*/g)).toEqual(["[SAP], see [CV](cv.pdf)"]);
  for (const kept of ["Layla Al Example", "SQL", "Built weekly sales dashboards in Power BI", "| Arabic | Native |", "- Grow into analytics engineering", "### 2. Experience Match", "| 80-100 | Direct experience"]) expect(text).toContain(kept);
  for (const empty of ["**Strong:**", "**Weak match areas:**", "- **Security**"]) expect(text).not.toContain(empty);
});
