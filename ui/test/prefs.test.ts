import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadPreferences, parsePreferences, type BrowserSettings, type Schedule } from "../server/prefs.ts";

const LINKEDIN_OFF = {
  enabled: false,
  followedCompanies: true,
  locations: ["Riyadh, Saudi Arabia", "Jeddah, Saudi Arabia", "Dammam, Saudi Arabia"],
};
const NO_SCORING_CHOICE = null;

const SCHEDULE_DEFAULT = { cadence: "weekdays", time: "18:00", notify: true } as Schedule;
const BROWSER_DEFAULT: BrowserSettings = { maxRung: "headless", browseExtension: false, readDespiteRobots: false };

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
      roles: [],
      experience: [],
      locations: { allowed: ["Riyadh", "Eastern Province"] },
      // The file's older `remote: false` reads as on-site and hybrid.
      workModes: ["onsite", "hybrid"],
      employmentTypes: ["full_time", "contract"],
      excludeTitleTerms: ["Intern", "متدرب", "Sales Executive"],
      linkedin: LINKEDIN_OFF,
      telegram: { channels: [] },
      schedule: SCHEDULE_DEFAULT,
      browser: BROWSER_DEFAULT,
      scoring: NO_SCORING_CHOICE,
    },
  });
});

test("a missing file gives the defaults, which filter nothing", () => {
  expect(loadPreferences(join(FIXTURES, "absent.json"))).toEqual({
    ok: true,
    prefs: {
      roles: [], experience: [], locations: { allowed: [] }, workModes: [], employmentTypes: [], excludeTitleTerms: [], linkedin: LINKEDIN_OFF, telegram: { channels: [] },
      schedule: SCHEDULE_DEFAULT, browser: BROWSER_DEFAULT, scoring: NO_SCORING_CHOICE,
    },
  });
});

test("roles, career stages, work modes and the new job types parse; an older file's keywords and remote switch migrate", () => {
  expect(parsePreferences({
    roles: ["Cloud Engineer", "مهندس سحابة", "Cloud Engineer"], experience: ["intern", "entry"], workModes: ["onsite", "hybrid"],
    employmentTypes: ["full_time", "internship", "coop"],
  })).toMatchObject({
    ok: true,
    prefs: { roles: ["Cloud Engineer", "مهندس سحابة"], experience: ["intern", "entry"], workModes: ["onsite", "hybrid"], employmentTypes: ["full_time", "internship", "coop"] },
  });
  // Written before roles and workModes: LinkedIn's keywords are the roles, and remote true is every mode.
  expect(parsePreferences({ linkedin: { keywords: ["Data Analyst"] }, locations: { allowed: ["Riyadh"], remote: true } }))
    .toMatchObject({ ok: true, prefs: { roles: ["Data Analyst"], workModes: ["onsite", "hybrid", "remote"], locations: { allowed: ["Riyadh"] } } });
  // A file with both keeps its roles and workModes.
  expect(parsePreferences({ roles: ["SRE"], linkedin: { keywords: ["Data Analyst"] }, locations: { remote: false }, workModes: ["remote"] }))
    .toMatchObject({ ok: true, prefs: { roles: ["SRE"], workModes: ["remote"] } });
  expect(parsePreferences({ experience: ["guru"], workModes: ["moon"] })).toEqual({
    ok: false,
    errors: ['workModes has "moon"; use onsite, hybrid, remote', 'experience has "guru"; use intern, entry, mid, senior'],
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
    "employmentTypes has \"gig\"",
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
    .toMatchObject({ ok: true, prefs: { roles: ["data analyst"], linkedin: { enabled: true, followedCompanies: false, locations: ["Khobar, Saudi Arabia"] } } });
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

test("the schedule defaults to weekdays at 18:00 with notifications, and takes the other cadences and silent", () => {
  expect(parsePreferences({ schedule: {} })).toMatchObject({ ok: true, prefs: { schedule: SCHEDULE_DEFAULT } });
  expect(parsePreferences({ schedule: { cadence: "weekly", time: "07:30", notify: false } }))
    .toMatchObject({ ok: true, prefs: { schedule: { cadence: "weekly", time: "07:30", notify: false } } });
  for (const cadence of ["daily", "every_3_days"]) {
    expect(parsePreferences({ schedule: { cadence } })).toMatchObject({ ok: true, prefs: { schedule: { cadence } } });
  }
});

test("bad schedule settings are errors", () => {
  expect(parsePreferences({ schedule: "18:00" })).toEqual({ ok: false, errors: ["schedule must be an object with cadence, time and notify"] });
  expect(parsePreferences({ schedule: { cadence: "hourly", time: "6pm", notify: "yes", day: "sun" } })).toEqual({
    ok: false,
    errors: [
      "schedule.day is not a preference (allowed: cadence, time, notify, pausedUntil, enabled)",
      'schedule.cadence must be one of weekdays, daily, every_3_days, weekly, got "hourly"',
      'schedule.time must be a 24-hour time such as "18:00", got "6pm"',
      'schedule.notify must be true or false, got "yes"',
    ],
  });
  expect(parsePreferences({ schedule: { time: "24:00" } })).toMatchObject({ ok: false });
});

test("beginner is left out unless setup saved true, and takes no other value", () => {
  const unset = parsePreferences({});
  expect(unset.ok && "beginner" in unset.prefs).toBe(false);
  expect(parsePreferences({ beginner: true })).toMatchObject({ ok: true, prefs: { beginner: true } });
  expect(parsePreferences({ beginner: false })).toEqual({ ok: false, errors: ["beginner must be true or left out, got false"] });
  expect(parsePreferences({ beginner: "yes" })).toEqual({ ok: false, errors: ['beginner must be true or left out, got "yes"'] });
  expect(parsePreferences({ beginner: null })).toEqual({ ok: false, errors: ["beginner must be true or left out, got null"] });
});

test("the browser stays in the background and the browse extension is off until the user says otherwise", () => {
  expect(parsePreferences({ browser: {} })).toMatchObject({ ok: true, prefs: { browser: BROWSER_DEFAULT } });
  expect(parsePreferences({ browser: { maxRung: "visible", browseExtension: true } }))
    .toMatchObject({ ok: true, prefs: { browser: { maxRung: "visible", browseExtension: true } } });
});

test("bad browser settings are errors", () => {
  expect(parsePreferences({ browser: "visible" })).toEqual({ ok: false, errors: ["browser must be an object with maxRung, browseExtension and readDespiteRobots"] });
  expect(parsePreferences({ browser: { maxRung: "plain", browseExtension: "on", profile: "C:/p" } })).toEqual({
    ok: false,
    errors: [
      "browser.profile is not a preference (allowed: maxRung, browseExtension, readDespiteRobots)",
      'browser.maxRung must be "headless" or "visible", got "plain"',
      'browser.browseExtension must be true or false, got "on"',
    ],
  });
});

test("the AI for scoring is the user's choice of runtime, model and effort, and checked", () => {
  expect(parsePreferences({ scoring: { runtime: "claude", model: " sonnet ", effort: "high" } })).toMatchObject({
    ok: true, prefs: { scoring: { runtime: "claude", model: "sonnet", effort: "high" } },
  });
  expect(parsePreferences({ scoring: { runtime: "opencode", model: "openrouter/some-model:free" } })).toMatchObject({
    ok: true, prefs: { scoring: { runtime: "opencode", model: "openrouter/some-model:free", effort: null } },
  });
  expect(parsePreferences({ scoring: null })).toMatchObject({ ok: true, prefs: { scoring: null } });
  expect(parsePreferences({ scoring: { runtime: "gpt", model: "", effort: 3, extra: 1 } })).toEqual({
    ok: false,
    errors: [
      "scoring.extra is not a preference (allowed: runtime, model, effort, auto, perCheck, perCheckSet)",
      'scoring.runtime must be claude or opencode, got "gpt"',
      'scoring.model must be a model name, got ""',
      'scoring.effort must be an effort level such as "high", or null, got 3',
    ],
  });
  expect(parsePreferences({ scoring: { runtime: "claude" } })).toEqual({
    ok: false, errors: ["scoring.model must be a model name, got undefined"],
  });
  expect(parsePreferences({ scoring: "claude" })).toEqual({ ok: false, errors: ["scoring must be an object with runtime, model and effort"] });
});

test("student is a yes or no the user gave, absent until they answer, and the places keep their order", () => {
  const prefs = (raw: unknown) => (parsePreferences(raw) as { prefs: { student?: boolean; locations: { allowed: string[] } } }).prefs;
  expect(prefs({}).student).toBeUndefined();
  expect(prefs({ student: false }).student).toBe(false);
  expect(prefs({ student: true }).student).toBe(true);
  expect(parsePreferences({ student: "yes" })).toEqual({ ok: false, errors: ['student must be true or false, got "yes"'] });
  // The first place listed is the first choice: the parser keeps the order it was given.
  expect(prefs({ locations: { allowed: ["Eastern Province", "Riyadh"] } }).locations.allowed).toEqual(["Eastern Province", "Riyadh"]);
});
