// /setup is a markdown spec an agent follows. These checks hold it to the code
// it drives: every preference shape it shows parses the way the app reads it,
// and every script it runs exists.
import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parsePreferences } from "../server/prefs.ts";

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
  expect([...keys].sort()).toEqual(["linkedin", "schedule", "scoring"]);
});

test("every bun script setup runs exists", () => {
  const runs = [...SETUP.matchAll(/bun run ([\w:-]+)/g)].map((m) => m[1]!);
  expect(runs.length).toBeGreaterThan(0);
  for (const name of runs) expect(SCRIPTS).toContain(name);
  for (const [, file] of SETUP.matchAll(/bun (scripts\/[\w-]+\.ts)/g)) expect(existsSync(join(UI, file!))).toBe(true);
});
