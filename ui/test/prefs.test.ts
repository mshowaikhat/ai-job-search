import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadPreferences, parsePreferences } from "../server/prefs.ts";

const LINKEDIN_OFF = {
  enabled: false,
  followedCompanies: true,
  keywords: [],
  locations: ["Riyadh, Saudi Arabia", "Jeddah, Saudi Arabia", "Dammam, Saudi Arabia"],
};
const NO_SCORING_CHOICE = { runtime: null, model: null };

const FIXTURES = join(import.meta.dir, "fixtures", "preferences");
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function scratch(name: string, content: string): string {
  const dir = mkdtempSync(join(tmpdir(), "ksa-prefs-"));
  dirs.push(dir);
  writeFileSync(join(dir, name), content);
  return join(dir, name);
}

test("a valid file parses into typed preferences", () => {
  expect(loadPreferences(join(FIXTURES, "valid.json"))).toEqual({
    ok: true,
    prefs: {
      salaryMin: { amount: 180000, currency: "SAR", period: "year" },
      locations: { allowed: ["Riyadh", "Eastern Province"], remote: false },
      employmentTypes: ["full_time", "contract"],
      excludeTitleTerms: ["Intern", "متدرب", "Sales Executive"],
      linkedin: LINKEDIN_OFF,
      scoring: NO_SCORING_CHOICE,
    },
  });
});

test("a missing file gives the defaults, which filter nothing", () => {
  expect(loadPreferences(join(FIXTURES, "absent.json"))).toEqual({
    ok: true,
    prefs: { locations: { allowed: [], remote: true }, employmentTypes: [], excludeTitleTerms: [], linkedin: LINKEDIN_OFF, scoring: NO_SCORING_CHOICE },
  });
});

test("bad values give one readable error per problem, and never throw", () => {
  const result = loadPreferences(join(FIXTURES, "bad.json"));
  expect(result.ok).toBe(false);
  if (result.ok) return;
  const fields = [
    "nationality is not a preference",
    "salaryMin.amount must be a positive number",
    "salaryMin.currency must be a three-letter ISO code",
    "salaryMin.period must be \"month\" or \"year\"",
    "locations.allowed[1] must be a non-empty string",
    "locations.remote must be true or false",
    "employmentTypes has \"internship\"",
    "excludeTitleTerms must be a list of strings",
  ];
  for (const field of fields) expect(result.errors.some((e) => e.startsWith(field))).toBe(true);
  expect(result.errors).toHaveLength(fields.length);
});

test("input that is not an object is an error, not an exception", () => {
  for (const raw of [null, 42, "prefs", []]) expect(parsePreferences(raw)).toEqual({ ok: false, errors: ["preferences must be a JSON object"] });
});

test("broken JSON is reported with the path", () => {
  const path = scratch("preferences.json", '{ "excludeTitleTerms": [');
  const result = loadPreferences(path);
  expect(result.ok).toBe(false);
  if (!result.ok) expect(result.errors[0]).toStartWith(`${path} is not valid JSON`);
});

test("a byte-order mark from a Windows editor is accepted", () => {
  const path = scratch("preferences.json", '﻿{ "excludeTitleTerms": ["Intern"] }');
  expect(loadPreferences(path)).toMatchObject({ ok: true, prefs: { excludeTitleTerms: ["Intern"] } });
});

test("LinkedIn is off until opted in, and following companies there is on by default once it is", () => {
  expect(parsePreferences({ linkedin: { enabled: true } })).toMatchObject({
    ok: true,
    prefs: { linkedin: { ...LINKEDIN_OFF, enabled: true } },
  });
  expect(parsePreferences({ linkedin: { enabled: true, followedCompanies: false, keywords: ["data analyst"], locations: ["Khobar, Saudi Arabia"] } }))
    .toMatchObject({ ok: true, prefs: { linkedin: { enabled: true, followedCompanies: false, keywords: ["data analyst"], locations: ["Khobar, Saudi Arabia"] } } });
});

test("bad LinkedIn settings are errors", () => {
  expect(parsePreferences({ linkedin: true })).toEqual({ ok: false, errors: ["linkedin must be an object with enabled, followedCompanies, keywords and locations"] });
  const result = parsePreferences({ linkedin: { enabled: "yes", followedCompanies: 1, locations: [], pages: 9 } });
  expect(result).toEqual({
    ok: false,
    errors: [
      "linkedin.pages is not a preference (allowed: enabled, followedCompanies, keywords, locations)",
      'linkedin.enabled must be true or false, got "yes"',
      "linkedin.followedCompanies must be true or false, got 1",
      "linkedin.locations must name at least one place",
    ],
  });
});

test("the scoring runtime and model are chosen in preferences, and checked", () => {
  expect(parsePreferences({ scoring: { runtime: "opencode", model: "openrouter/some-model:free" } })).toMatchObject({
    ok: true,
    prefs: { scoring: { runtime: "opencode", model: "openrouter/some-model:free" } },
  });
  expect(parsePreferences({ scoring: { runtime: "gpt", model: "", extra: 1 } })).toEqual({
    ok: false,
    errors: [
      "scoring.extra is not a preference (allowed: runtime, model)",
      'scoring.runtime must be claude or opencode, got "gpt"',
      'scoring.model must be a model name, got ""',
    ],
  });
});
