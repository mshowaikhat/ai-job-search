// /setup is a markdown spec an agent follows. These checks hold it to the code
// it drives: every preference shape it shows parses the way the app reads it,
// every script it runs exists, and the rule that reads its beginner answer names
// the key the app reads and is loaded once by Claude Code and by OpenCode.
import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parsePreferences, PREFERENCES_PATH } from "../server/prefs.ts";

const UI = join(import.meta.dir, "..");
const SETUP = readFileSync(join(UI, "..", ".claude", "commands", "setup.md"), "utf8");
const SCRIPTS = Object.keys((JSON.parse(readFileSync(join(UI, "package.json"), "utf8")) as { scripts: Record<string, string> }).scripts);

const preferenceBlocks = [...SETUP.matchAll(/```json preferences\r?\n([\s\S]*?)```/g)].map((m) => JSON.parse(m[1]!) as Record<string, unknown>);

test("every preferences example in setup parses with the app's own parser", () => {
  expect(preferenceBlocks.length).toBeGreaterThan(0);
  for (const block of preferenceBlocks) expect(parsePreferences(block)).toMatchObject({ ok: true });
});

test("setup shows the shape of every preference its questions save", () => {
  const keys = new Set(preferenceBlocks.flatMap((b) => Object.keys(b)));
  expect([...keys].sort()).toEqual(["beginner", "browser", "linkedin", "schedule", "scoring"]);
});

// The text from a heading line to the next heading of the same depth.
function section(text: string, heading: string): string {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const start = lines.indexOf(heading);
  if (start < 0) throw new Error(`no "${heading}" heading`);
  const depth = heading.split(" ")[0]!;
  const end = lines.findIndex((line, i) => i > start && line.startsWith(`${depth} `));
  return lines.slice(start, end < 0 ? undefined : end).join("\n").trim();
}

test("setup's level question is a yes or no, in English and in Arabic, and only yes saves beginner", () => {
  const level = section(SETUP, "### Your level");
  expect(level.match(/^> - /gm)).toHaveLength(4);
  expect(level).toContain("There's no right answer here.");
  const saved = [...level.matchAll(/"beginner": (\w+)/g)].map((m) => m[1]);
  expect(saved.length).toBeGreaterThan(0);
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

test("each browser answer setup saves parses, and together they reach both values of each key", () => {
  const saves = [...SETUP.matchAll(/`("browser": \{[^`]*\})`/g)].map((m) => JSON.parse(`{${m[1]!}}`) as { browser: Record<string, unknown> });
  for (const save of saves) expect(parsePreferences(save)).toMatchObject({ ok: true });
  const values = (key: string) => new Set(saves.map((s) => s.browser[key]).filter((v) => v !== undefined));
  expect(values("maxRung")).toEqual(new Set(["headless", "visible"]));
  expect(values("browseExtension")).toEqual(new Set([false, true]));
});

test("every bun script setup runs exists", () => {
  const runs = [...SETUP.matchAll(/bun run ([\w:-]+)/g)].map((m) => m[1]!);
  expect(runs.length).toBeGreaterThan(0);
  for (const name of runs) expect(SCRIPTS).toContain(name);
  for (const [, file] of SETUP.matchAll(/bun (scripts\/[\w-]+\.ts)/g)) expect(existsSync(join(UI, file!))).toBe(true);
});
