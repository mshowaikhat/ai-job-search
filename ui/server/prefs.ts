// The user's hard filters, refresh schedule, browser and scoring choices, read from profile/preferences.json.
// There is no nationality field and there never will be: unknown fields are rejected.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { RUNTIMES, type Runtime, type ScoringChoice } from "./scoring/runtimes.ts";
import {
  BROWSER_WINDOWS, chosenPerCheck, CADENCES, EMPLOYMENT_TYPES, EXPERIENCE_LEVELS, isDay, localDay, MAX_YEARS, pausedOn, WORK_MODES, type BrowserWindow, type Cadence, type YearsChoice,
  type EmploymentType, type ExperienceLevel, type WorkMode,
} from "./choices.ts";
export {
  BROWSER_WINDOWS, CADENCES, EMPLOYMENT_TYPES, EXPERIENCE_LEVELS, isDay, localDay, MAX_YEARS, pausedOn, WORK_MODES, type BrowserWindow, type Cadence,
  type EmploymentType, type ExperienceLevel, type WorkMode,
};
export const PERIODS = ["month", "year"] as const;
export type Period = (typeof PERIODS)[number];

export interface Salary {
  amount: number;
  currency: string;
  period: Period;
}

export interface LinkedInSettings {
  // Off until the user opts in: LinkedIn's terms and robots.txt disallow the /jobs-guest/ pages the portal reads.
  enabled: boolean;
  // Also search LinkedIn for each followed company. Read only while `enabled`.
  followedCompanies: boolean;
  // LinkedIn place strings. Each of the user's roles is searched in each; with no roles, each place's newest postings.
  locations: string[];
}

export interface TelegramSettings {
  // Public channel usernames (the part after t.me/) whose posts are read for jobs. Empty: Telegram is not read.
  channels: string[];
}

// A Telegram channel username: 5 to 32 letters, digits and underscores, starting with a letter.
export const TELEGRAM_CHANNEL = /^[A-Za-z][A-Za-z0-9_]{4,31}$/;

// How often a scheduled refresh runs. "weekdays" is the Saudi working week,
// Sunday to Thursday; "weekly" runs on Thursday and its notification is a
// digest of the week. The schedule exists only once the user installs it
// (`bun run schedule install`); these settings say what it does. The cadences are in choices.ts.

// A 24-hour local time, "HH:MM".
export type TimeOfDay = string & { readonly __brand: "TimeOfDay" };

export interface Schedule {
  cadence: Cadence;
  time: TimeOfDay;
  // False is "silent": runs raise no notification. The UI badge still counts new jobs.
  notify: boolean;
  // A local day, "YYYY-MM-DD": scheduled checks stop until that day and run again from it. Absent when not paused.
  // A check the user starts runs whatever this says.
  pausedUntil?: string;
  // Whether the scheduled task should exist: true installs it, false removes it. Absent in a file written before the
  // app could install it, where whatever Task Scheduler has stands.
  enabled?: boolean;
}

// isDay, localDay and pausedOn live in choices.ts, which the page can import.


// How far the blocked-page ladder may climb when a careers page blocks the
// plain fetch: a browser in the background, or also a window the user can see
// on its own dedicated profile (BROWSER_WINDOWS, in choices.ts). The plain fetch always comes first.

export interface BrowserSettings {
  maxRung: BrowserWindow;
  // The user set up the optional browse extension for AI chats. Nothing reads
  // it to fetch; it records the choice so Settings can show it.
  browseExtension: boolean;
  // Off until the user turns it on in Settings: read a company's pages even where its robots.txt asks tools to stay
  // out. The reading then starts at the hidden browser, and a captcha is still never passed (fetch/ladder.ts).
  readDespiteRobots: boolean;
}

export interface Preferences {
  // Set only when the user told /setup they are new to tools like this. It changes
  // how the AI talks to them (.claude/rules/beginner-users.md), never the app's screens.
  beginner?: true;
  salaryMin?: Salary;
  // The roles the user looks for, in English and Arabic ("Cloud Engineer", "مهندس سحابة"). The one list every source
  // searches and the title gate tiers against. An older file's linkedin.keywords is read as this list.
  roles: string[];
  // The career stages the user looks for. Empty allows every stage.
  experience: ExperienceLevel[];
  // Each kind of programme (relevance.ts PROGRAM_KINDS): a company's graduate programme, and HRDF's Tamheer. True keeps
  // that kind and adds it to the searches, false sets it aside. Absent until the user answers, when it meets the same
  // rules as every title.
  graduatePrograms?: boolean;
  tamheer?: boolean;
  // Whether the user is still a student, from /setup's "Are you still a student?". True means internships, co-op and
  // Tamheer that ask for a current student are open to them; false means they are not. Absent until the user answers.
  student?: boolean;
  // An empty `allowed` list allows every place. Places apply to on-site and hybrid jobs; a remote job ignores them.
  // The list is in order of preference, first choice first: the Inbox puts a job in an earlier place above one in a
  // later place when both fit equally well (inboxOrder).
  locations: { allowed: string[] };
  // Empty allows every mode. An older file's locations.remote reads as all three (true) or on-site and hybrid (false).
  workModes: WorkMode[];
  // Empty allows every type.
  employmentTypes: EmploymentType[];
  // The most years of work experience a posting may ask for: a scored posting the AI read as asking for more is set
  // aside. One that does not say is kept. "none" is no limit; absent follows the levels (choices.ts yearsLimit), which
  // only hold the score down.
  maxYearsAsked?: YearsChoice;
  excludeTitleTerms: string[];
  linkedin: LinkedInSettings;
  telegram: TelegramSettings;
  schedule: Schedule;
  browser: BrowserSettings;
  // Null until the user chooses an AI for scoring; until then nothing is scored.
  scoring: ScoringChoice | null;
}

export type ParsedPreferences = { ok: true; prefs: Preferences } | { ok: false; errors: string[] };

export const PREFERENCES_PATH = join(import.meta.dir, "..", "..", "profile", "preferences.json");

const defaults = (): Preferences => ({
  roles: [],
  experience: [],
  locations: { allowed: [] },
  workModes: [],
  employmentTypes: [],
  excludeTitleTerms: [],
  linkedin: {
    enabled: false,
    followedCompanies: true,
    locations: ["Riyadh, Saudi Arabia", "Jeddah, Saudi Arabia", "Dammam, Saudi Arabia"],
  },
  telegram: { channels: [] },
  schedule: { cadence: "weekdays", time: "18:00" as TimeOfDay, notify: true },
  browser: { maxRung: "headless", browseExtension: false, readDespiteRobots: false },
  scoring: null,
});

type Obj = Record<string, unknown>;
const isObject = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);

function rejectUnknown(obj: Obj, known: readonly string[], at: string, errors: string[]): void {
  for (const key of Object.keys(obj)) {
    if (!known.includes(key)) errors.push(`${at}${key} is not a preference (allowed: ${known.join(", ")})`);
  }
}

function strings(v: unknown, at: string, errors: string[]): string[] {
  if (!Array.isArray(v)) {
    errors.push(`${at} must be a list of strings`);
    return [];
  }
  const out: string[] = [];
  v.forEach((item, i) => {
    if (typeof item === "string" && item.trim()) out.push(item.trim());
    else errors.push(`${at}[${i}] must be a non-empty string`);
  });
  return out;
}

function salary(v: unknown, errors: string[]): Salary | undefined {
  if (!isObject(v)) {
    errors.push("salaryMin must be an object with amount, currency and period");
    return undefined;
  }
  rejectUnknown(v, ["amount", "currency", "period"], "salaryMin.", errors);
  const before = errors.length;
  const { amount, currency, period } = v;
  if (typeof amount !== "number" || !Number.isFinite(amount) || amount <= 0) {
    errors.push(`salaryMin.amount must be a positive number, got ${JSON.stringify(amount)}`);
  }
  if (typeof currency !== "string" || !/^[a-z]{3}$/i.test(currency)) {
    errors.push(`salaryMin.currency must be a three-letter ISO code such as SAR, got ${JSON.stringify(currency)}`);
  }
  if (!PERIODS.includes(period as Period)) {
    errors.push(`salaryMin.period must be "month" or "year", got ${JSON.stringify(period)}`);
  }
  if (errors.length > before) return undefined;
  return { amount: amount as number, currency: (currency as string).toUpperCase(), period: period as Period };
}

export const isYears = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= MAX_YEARS;

export function parsePreferences(raw: unknown): ParsedPreferences {
  if (!isObject(raw)) return { ok: false, errors: ["preferences must be a JSON object"] };
  const errors: string[] = [];
  const prefs = defaults();
  rejectUnknown(
    raw,
    [
      "beginner", "salaryMin", "roles", "experience", "graduatePrograms", "tamheer", "student", "locations", "workModes", "employmentTypes", "maxYearsAsked", "excludeTitleTerms",
      "linkedin", "telegram", "schedule", "browser", "scoring",
    ],
    "",
    errors,
  );

  if (raw.beginner !== undefined) {
    if (raw.beginner === true) prefs.beginner = true;
    else errors.push(`beginner must be true or left out, got ${JSON.stringify(raw.beginner)}`);
  }
  if (raw.salaryMin != null) {
    const min = salary(raw.salaryMin, errors);
    if (min) prefs.salaryMin = min;
  }
  if (raw.maxYearsAsked != null) {
    if (isYears(raw.maxYearsAsked) || raw.maxYearsAsked === "none") prefs.maxYearsAsked = raw.maxYearsAsked;
    else errors.push(`maxYearsAsked must be a whole number of years from 0 to ${MAX_YEARS}, or "none", got ${JSON.stringify(raw.maxYearsAsked)}`);
  }
  if (raw.locations !== undefined) {
    const loc = raw.locations;
    if (!isObject(loc)) errors.push("locations must be an object with allowed");
    else {
      rejectUnknown(loc, ["allowed", "remote"], "locations.", errors);
      if (loc.allowed !== undefined) prefs.locations.allowed = strings(loc.allowed, "locations.allowed", errors);
      // The older switch, still read: workModes wins when the file has both.
      if (loc.remote !== undefined) {
        if (typeof loc.remote === "boolean") prefs.workModes = loc.remote ? [...WORK_MODES] : ["onsite", "hybrid"];
        else errors.push(`locations.remote must be true or false, got ${JSON.stringify(loc.remote)}`);
      }
    }
  }
  if (raw.workModes !== undefined) prefs.workModes = choices(raw.workModes, "workModes", WORK_MODES, errors);
  if (raw.employmentTypes !== undefined) prefs.employmentTypes = choices(raw.employmentTypes, "employmentTypes", EMPLOYMENT_TYPES, errors);
  if (raw.experience !== undefined) prefs.experience = choices(raw.experience, "experience", EXPERIENCE_LEVELS, errors);
  if (raw.roles !== undefined) prefs.roles = unique(strings(raw.roles, "roles", errors));
  for (const key of ["graduatePrograms", "tamheer", "student"] as const) {
    if (raw[key] === undefined) continue;
    if (typeof raw[key] === "boolean") prefs[key] = raw[key];
    else errors.push(`${key} must be true or false, got ${JSON.stringify(raw[key])}`);
  }
  if (raw.excludeTitleTerms !== undefined) {
    prefs.excludeTitleTerms = strings(raw.excludeTitleTerms, "excludeTitleTerms", errors);
  }
  if (raw.linkedin !== undefined) {
    const keywords = linkedin(raw.linkedin, prefs.linkedin, errors);
    if (raw.roles === undefined) prefs.roles = unique(keywords);
  }
  if (raw.telegram !== undefined) telegram(raw.telegram, prefs.telegram, errors);
  if (raw.schedule !== undefined) schedule(raw.schedule, prefs.schedule, errors);
  if (raw.browser !== undefined) browser(raw.browser, prefs.browser, errors);
  if (raw.scoring != null) prefs.scoring = scoringChoice(raw.scoring, "scoring.", errors);
  return errors.length ? { ok: false, errors } : { ok: true, prefs };
}

// A list drawn from `allowed`, each value once.
function choices<T extends string>(v: unknown, at: string, allowed: readonly T[], errors: string[]): T[] {
  const out: T[] = [];
  for (const item of strings(v, at, errors)) {
    if (!allowed.includes(item as T)) errors.push(`${at} has "${item}"; use ${allowed.join(", ")}`);
    else if (!out.includes(item as T)) out.push(item as T);
  }
  return out;
}

const unique = (list: string[]): string[] => [...new Set(list)];

// Returns the older linkedin.keywords, which stand in for `roles` in a file written before roles existed.
function linkedin(v: unknown, into: LinkedInSettings, errors: string[]): string[] {
  if (!isObject(v)) {
    errors.push("linkedin must be an object with enabled, followedCompanies, keywords and locations");
    return [];
  }
  rejectUnknown(v, ["enabled", "followedCompanies", "keywords", "locations"], "linkedin.", errors);
  for (const key of ["enabled", "followedCompanies"] as const) {
    if (v[key] === undefined) continue;
    if (typeof v[key] === "boolean") into[key] = v[key];
    else errors.push(`linkedin.${key} must be true or false, got ${JSON.stringify(v[key])}`);
  }
  if (v.locations !== undefined) {
    const locations = strings(v.locations, "linkedin.locations", errors);
    if (Array.isArray(v.locations) && v.locations.length === 0) errors.push("linkedin.locations must name at least one place");
    else into.locations = locations;
  }
  return v.keywords === undefined ? [] : strings(v.keywords, "linkedin.keywords", errors);
}

function telegram(v: unknown, into: TelegramSettings, errors: string[]): void {
  if (!isObject(v)) {
    errors.push("telegram must be an object with channels");
    return;
  }
  rejectUnknown(v, ["channels"], "telegram.", errors);
  if (v.channels === undefined) return;
  const channels = strings(v.channels, "telegram.channels", errors).map((c) => c.replace(/^@/, ""));
  const bad = channels.filter((c) => !TELEGRAM_CHANNEL.test(c));
  if (bad.length) errors.push(`telegram.channels must be channel usernames (the part after t.me/), got ${bad.map((c) => JSON.stringify(c)).join(", ")}`);
  // Usernames are not case sensitive: the first spelling of each is kept.
  else into.channels = channels.filter((c, i) => channels.findIndex((d) => d.toLowerCase() === c.toLowerCase()) === i);
}

function schedule(v: unknown, into: Schedule, errors: string[]): void {
  if (!isObject(v)) {
    errors.push("schedule must be an object with cadence, time and notify");
    return;
  }
  rejectUnknown(v, ["cadence", "time", "notify", "pausedUntil", "enabled"], "schedule.", errors);
  if (v.enabled !== undefined) {
    if (typeof v.enabled === "boolean") into.enabled = v.enabled;
    else errors.push(`schedule.enabled must be true or false, got ${JSON.stringify(v.enabled)}`);
  }
  if (v.pausedUntil !== undefined) {
    if (isDay(v.pausedUntil)) into.pausedUntil = v.pausedUntil;
    else errors.push(`schedule.pausedUntil must be a day such as "2026-12-24", got ${JSON.stringify(v.pausedUntil)}`);
  }
  if (v.cadence !== undefined) {
    if (CADENCES.includes(v.cadence as Cadence)) into.cadence = v.cadence as Cadence;
    else errors.push(`schedule.cadence must be one of ${CADENCES.join(", ")}, got ${JSON.stringify(v.cadence)}`);
  }
  if (v.time !== undefined) {
    if (typeof v.time === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(v.time)) into.time = v.time as TimeOfDay;
    else errors.push(`schedule.time must be a 24-hour time such as "18:00", got ${JSON.stringify(v.time)}`);
  }
  if (v.notify !== undefined) {
    if (typeof v.notify === "boolean") into.notify = v.notify;
    else errors.push(`schedule.notify must be true or false, got ${JSON.stringify(v.notify)}`);
  }
}

function browser(v: unknown, into: BrowserSettings, errors: string[]): void {
  if (!isObject(v)) {
    errors.push("browser must be an object with maxRung, browseExtension and readDespiteRobots");
    return;
  }
  rejectUnknown(v, ["maxRung", "browseExtension", "readDespiteRobots"], "browser.", errors);
  if (v.maxRung !== undefined) {
    if (BROWSER_WINDOWS.includes(v.maxRung as BrowserWindow)) into.maxRung = v.maxRung as BrowserWindow;
    else errors.push(`browser.maxRung must be "headless" or "visible", got ${JSON.stringify(v.maxRung)}`);
  }
  for (const key of ["browseExtension", "readDespiteRobots"] as const) {
    if (v[key] === undefined) continue;
    if (typeof v[key] === "boolean") into[key] = v[key];
    else errors.push(`browser.${key} must be true or false, got ${JSON.stringify(v[key])}`);
  }
}

// A scoring choice from preferences.json (at "scoring.") or from the score
// scripts' flags (at "--"). Runtime and model are required; effort may be null.
export function scoringChoice(v: unknown, at: string, errors: string[]): ScoringChoice | null {
  if (!isObject(v)) {
    errors.push("scoring must be an object with runtime, model and effort");
    return null;
  }
  rejectUnknown(v, ["runtime", "model", "effort", "auto", "perCheck", "perCheckSet"], at, errors);
  const before = errors.length;
  const { runtime, model, effort = null, auto, perCheck, perCheckSet } = v;
  if (!RUNTIMES.includes(runtime as Runtime)) errors.push(`${at}runtime must be ${RUNTIMES.join(" or ")}, got ${JSON.stringify(runtime)}`);
  if (typeof model !== "string" || !model.trim()) errors.push(`${at}model must be a model name, got ${JSON.stringify(model)}`);
  if (effort !== null && (typeof effort !== "string" || !effort.trim())) {
    errors.push(`${at}effort must be an effort level such as "high", or null, got ${JSON.stringify(effort)}`);
  }
  if (auto !== undefined && typeof auto !== "boolean") errors.push(`${at}auto must be true or false, got ${JSON.stringify(auto)}`);
  if (perCheckSet !== undefined && typeof perCheckSet !== "boolean") errors.push(`${at}perCheckSet must be true or false, got ${JSON.stringify(perCheckSet)}`);
  if (perCheck !== undefined && perCheck !== null && !(Number.isInteger(perCheck) && (perCheck as number) > 0)) {
    errors.push(`${at}perCheck must be a whole number of jobs above 0, got ${JSON.stringify(perCheck)}`);
  }
  if (errors.length > before) return null;
  const most = perCheck === null ? null : chosenPerCheck(perCheck as number | undefined, perCheckSet as boolean | undefined);
  return {
    runtime: runtime as Runtime, model: (model as string).trim(), effort: effort === null ? null : (effort as string).trim(),
    ...(auto !== undefined && { auto: auto as boolean }), ...(most !== undefined && { perCheck: most }), ...(perCheckSet !== undefined && { perCheckSet: perCheckSet as boolean }),
  };
}

// A missing file means no filtering.
export function loadPreferences(path = PREFERENCES_PATH): ParsedPreferences {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return { ok: true, prefs: defaults() };
    return { ok: false, errors: [`cannot read ${path}: ${(err as Error).message}`] };
  }
  let raw: unknown;
  try {
    // Windows editors often save JSON with a byte-order mark.
    raw = JSON.parse(text.replace(/^﻿/, ""));
  } catch (err) {
    return { ok: false, errors: [`${path} is not valid JSON: ${(err as Error).message}`] };
  }
  return parsePreferences(raw);
}
