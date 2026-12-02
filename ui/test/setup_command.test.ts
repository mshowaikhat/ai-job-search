// /setup is a markdown spec an agent follows, and setup_apply.ts writes what it collects. These checks hold the spec
// to the code: every preference the app reads has a setup question, every question has its heading, the example
// answers write preferences the app's parser accepts, and every script the spec runs exists.
import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parsePreferences, PREFERENCES_PATH } from "../server/prefs.ts";
import { MESSAGES } from "../src/messages/index.ts";
import { parseAnswers, preferencesFrom } from "../scripts/setup_apply.ts";
import { NOT_ASKED, QUESTIONS, QUESTION_IDS } from "../scripts/setup_questions.ts";

const UI = join(import.meta.dir, "..");
const SETUP = readFileSync(join(UI, "..", ".claude", "commands", "setup.md"), "utf8").replace(/\r\n/g, "\n");
const SCRIPTS = Object.keys((JSON.parse(readFileSync(join(UI, "package.json"), "utf8")) as { scripts: Record<string, string> }).scripts);

// The fields the app's parser reads, found by asking it: an unknown key in an object is rejected with the list of the
// keys that object allows, so each allowed key that is itself an object is probed the same way.
function parserFields(at: string[] = []): string[] {
  const probe = at.reduceRight<Record<string, unknown>>((inner, key) => ({ [key]: inner }), { zz_probe: 1 });
  const errors = (parsePreferences(probe) as { errors?: string[] }).errors ?? [];
  const prefix = at.length ? `${at.join(".")}.` : "";
  const line = errors.find((e) => e.startsWith(`${prefix}zz_probe is not a preference`));
  if (!line) return [at.join(".")];
  const keys = /\(allowed: ([^)]*)\)/.exec(line)![1]!.split(", ");
  return keys.flatMap((k) => parserFields([...at, k]));
}

test("the probe finds the parser's nested fields", () => {
  const fields = parserFields();
  for (const f of ["roles", "locations.allowed", "linkedin.enabled", "schedule.time", "scoring.model", "salaryMin.amount"]) expect(fields).toContain(f);
});

test("every preference the app reads has a setup question, or a reason setup never writes it", () => {
  const asked = new Set<string>(QUESTIONS.flatMap((q) => q.fields));
  const unasked = parserFields().filter((f) => !asked.has(f) && !(f in NOT_ASKED));
  expect(unasked).toEqual([]);
});

test("every field a question says it writes is one the parser reads", () => {
  const fields = new Set(parserFields());
  const unknown = QUESTIONS.flatMap((q) => q.fields).filter((f) => !fields.has(f));
  expect(unknown).toEqual([]);
});

test("setup.md has one numbered heading per question, in the registry's order", () => {
  const ids = [...SETUP.matchAll(/^### (\d+)\. [^\n]*\(`(\w+)`\)$/gm)].map((m) => [Number(m[1]), m[2]]);
  expect(ids).toEqual(QUESTION_IDS.map((id, i) => [i + 1, id]));
});

const answerBlocks = [...SETUP.matchAll(/```json answers\n([\s\S]*?)```/g)].map((m) => JSON.parse(m[1]!) as unknown);

test("the example answers answer every question and become preferences the app accepts", () => {
  expect(answerBlocks).toHaveLength(1);
  const parsed = parseAnswers(answerBlocks[0]);
  if (!parsed.ok) throw new Error(parsed.errors.join("\n"));
  expect(Object.keys(parsed.answers).sort()).toEqual([...QUESTION_IDS].sort());
  const prefs = preferencesFrom({}, parsed.answers);
  expect(prefs.errors).toEqual([]);
  expect(parsePreferences(prefs.raw)).toMatchObject({ ok: true, prefs: { roles: ["Data Analyst", "Business Intelligence Analyst", "محلل بيانات"], graduatePrograms: true } });
});

test("setup's level question is a yes or no, in English and in Arabic, and only yes saves beginner", () => {
  const start = SETUP.indexOf("### 2. Your level");
  const level = SETUP.slice(start, SETUP.indexOf("\n### ", start + 1));
  expect(level.match(/^> - /gm)).toHaveLength(4);
  expect(level).toContain("There's no right answer here.");
  const saved = [...level.matchAll(/"beginner": (\w+)/g)].map((m) => m[1]);
  expect(new Set(saved)).toEqual(new Set(["true"]));
});

test("the always-loaded beginner rule reads the key and file the app reads, and lives in one file both runtimes load", () => {
  const repo = join(UI, "..");
  const RULE = ".claude/rules/beginner-users.md";
  const rule = readFileSync(join(repo, RULE), "utf8");
  // Claude Code loads every .claude/rules/*.md; OpenCode loads only what opencode.json lists.
  const opencode = JSON.parse(readFileSync(join(repo, "opencode.json"), "utf8")) as { instructions: string[] };
  expect(opencode.instructions).toContain(RULE);
  // A second copy in a file either runtime also loads would drift from this one.
  for (const file of ["CLAUDE.md", "AGENTS.md"]) expect(readFileSync(join(repo, file), "utf8")).not.toContain('"beginner": true');
  expect(rule).toContain('`profile/preferences.json` has `"beginner": true`');
  expect(parsePreferences({ beginner: true })).toMatchObject({ ok: true, prefs: { beginner: true } });
  expect(PREFERENCES_PATH.replace(/\\/g, "/").endsWith("/profile/preferences.json")).toBe(true);
});

test("setup never tells the agent to write the app's files or a skill file by hand", () => {
  expect(SETUP).not.toMatch(/```json preferences/);
  expect(SETUP).not.toMatch(/sed -i|enabled: true/);
  expect(SETUP).toContain("never edit a tracked file");
});

test("every bun script setup runs exists", () => {
  const runs = [...SETUP.matchAll(/bun run ([\w:-]+)/g)].map((m) => m[1]!);
  expect(runs.length).toBeGreaterThan(0);
  for (const name of runs) expect(SCRIPTS).toContain(name);
  const files = [...SETUP.matchAll(/bun (scripts\/[\w-]+\.ts)/g)].map((m) => m[1]!);
  expect(files).toContain("scripts/setup_apply.ts");
  for (const file of files) expect(existsSync(join(UI, file))).toBe(true);
});

test("setup calls the app's screens and buttons what the app calls them", () => {
  const { en, ar } = MESSAGES;
  for (const key of ["nav.inbox", "nav.tracker", "nav.companies", "nav.preferences", "nav.settings", "find.action", "settings.update.action"] as const) {
    expect(SETUP).toContain(`**${en[key]}**`);
    expect(SETUP).toContain(ar[key]);
  }
  // Names the app had before, which a user would look for and not find.
  expect(SETUP).not.toMatch(/Check now|Update button/);
});

test("a chat after setup knows the app, how to open it and where the real profile is, in both runtimes", () => {
  const repo = join(UI, "..");
  const RULE = ".claude/rules/job-search-app.md";
  const rule = readFileSync(join(repo, RULE), "utf8");
  // Setup tells a user without a shortcut to ask the AI to open Job Search; this is what that later chat reads.
  const launcher = /-File (ui\/scripts\/[\w.]+)/.exec(rule)![1]!;
  expect(existsSync(join(repo, launcher))).toBe(true);
  expect(rule).toContain(MESSAGES.en["find.action"]);
  // An Arabic chat names the screens as the Arabic page does, not in English.
  for (const lang of ["en", "ar"] as const) {
    for (const key of ["nav.inbox", "nav.tracker", "nav.companies", "nav.preferences", "nav.settings", "find.action"] as const) expect(rule).toContain(MESSAGES[lang][key]);
  }
  const overlay = JSON.parse(readFileSync(join(UI, "scripts", "profile_overlay.json"), "utf8")) as { root: string };
  expect(rule).toContain(`${overlay.root}/CLAUDE.md`);
  const opencode = JSON.parse(readFileSync(join(repo, "opencode.json"), "utf8")) as { instructions: string[] };
  expect(opencode.instructions).toContain(RULE);
  expect(opencode.instructions).toContain(`${overlay.root}/CLAUDE.md`);
});
