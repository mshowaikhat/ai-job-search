// The user's hard filters, read from profile/preferences.json. There is no
// nationality field and there never will be: unknown fields are rejected.
import { readFileSync } from "node:fs";
import { join } from "node:path";

export const EMPLOYMENT_TYPES = ["full_time", "part_time", "contract", "freelance"] as const;
export type EmploymentType = (typeof EMPLOYMENT_TYPES)[number];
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
  // Each keyword is searched in each location. With none, each location's newest postings are read.
  keywords: string[];
  // LinkedIn place strings.
  locations: string[];
}

export const DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const;
export type Day = (typeof DAYS)[number];

// When refresh runs on its own, in local time. Off unless set: the user opts in.
export interface Schedule {
  days: Day[];
  // "HH:MM", 24-hour.
  at: string;
}

export interface Preferences {
  salaryMin?: Salary;
  // An empty `allowed` list allows every place; `remote` says whether remote jobs pass.
  locations: { allowed: string[]; remote: boolean };
  // Empty allows every type.
  employmentTypes: EmploymentType[];
  excludeTitleTerms: string[];
  linkedin: LinkedInSettings;
  schedule: Schedule | null;
}

export type ParsedPreferences = { ok: true; prefs: Preferences } | { ok: false; errors: string[] };

export const PREFERENCES_PATH = join(import.meta.dir, "..", "..", "profile", "preferences.json");

const defaults = (): Preferences => ({
  locations: { allowed: [], remote: true },
  employmentTypes: [],
  excludeTitleTerms: [],
  linkedin: {
    enabled: false,
    followedCompanies: true,
    keywords: [],
    locations: ["Riyadh, Saudi Arabia", "Jeddah, Saudi Arabia", "Dammam, Saudi Arabia"],
  },
  schedule: null,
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

export function parsePreferences(raw: unknown): ParsedPreferences {
  if (!isObject(raw)) return { ok: false, errors: ["preferences must be a JSON object"] };
  const errors: string[] = [];
  const prefs = defaults();
  rejectUnknown(raw, ["salaryMin", "locations", "employmentTypes", "excludeTitleTerms", "linkedin", "schedule"], "", errors);

  if (raw.salaryMin != null) {
    const min = salary(raw.salaryMin, errors);
    if (min) prefs.salaryMin = min;
  }
  if (raw.locations !== undefined) {
    const loc = raw.locations;
    if (!isObject(loc)) errors.push("locations must be an object with allowed and remote");
    else {
      rejectUnknown(loc, ["allowed", "remote"], "locations.", errors);
      if (loc.allowed !== undefined) prefs.locations.allowed = strings(loc.allowed, "locations.allowed", errors);
      if (loc.remote !== undefined) {
        if (typeof loc.remote === "boolean") prefs.locations.remote = loc.remote;
        else errors.push(`locations.remote must be true or false, got ${JSON.stringify(loc.remote)}`);
      }
    }
  }
  if (raw.employmentTypes !== undefined) {
    for (const type of strings(raw.employmentTypes, "employmentTypes", errors)) {
      if (EMPLOYMENT_TYPES.includes(type as EmploymentType)) prefs.employmentTypes.push(type as EmploymentType);
      else errors.push(`employmentTypes has "${type}"; use ${EMPLOYMENT_TYPES.join(", ")}`);
    }
  }
  if (raw.excludeTitleTerms !== undefined) {
    prefs.excludeTitleTerms = strings(raw.excludeTitleTerms, "excludeTitleTerms", errors);
  }
  if (raw.linkedin !== undefined) linkedin(raw.linkedin, prefs.linkedin, errors);
  if (raw.schedule != null) prefs.schedule = schedule(raw.schedule, errors);
  return errors.length ? { ok: false, errors } : { ok: true, prefs };
}

function linkedin(v: unknown, into: LinkedInSettings, errors: string[]): void {
  if (!isObject(v)) {
    errors.push("linkedin must be an object with enabled, followedCompanies, keywords and locations");
    return;
  }
  rejectUnknown(v, ["enabled", "followedCompanies", "keywords", "locations"], "linkedin.", errors);
  for (const key of ["enabled", "followedCompanies"] as const) {
    if (v[key] === undefined) continue;
    if (typeof v[key] === "boolean") into[key] = v[key];
    else errors.push(`linkedin.${key} must be true or false, got ${JSON.stringify(v[key])}`);
  }
  if (v.keywords !== undefined) into.keywords = strings(v.keywords, "linkedin.keywords", errors);
  if (v.locations !== undefined) {
    const locations = strings(v.locations, "linkedin.locations", errors);
    if (Array.isArray(v.locations) && v.locations.length === 0) errors.push("linkedin.locations must name at least one place");
    else into.locations = locations;
  }
}

function schedule(v: unknown, errors: string[]): Schedule | null {
  if (!isObject(v)) {
    errors.push(`schedule must be an object with days and at, such as {"days": ["sun", "mon"], "at": "18:00"}`);
    return null;
  }
  rejectUnknown(v, ["days", "at"], "schedule.", errors);
  const before = errors.length;
  const days = strings(v.days, "schedule.days", errors);
  const bad = days.filter((d) => !DAYS.includes(d as Day));
  if (bad.length) errors.push(`schedule.days has ${bad.map((d) => JSON.stringify(d)).join(", ")}; use ${DAYS.join(", ")}`);
  else if (Array.isArray(v.days) && days.length === 0) errors.push("schedule.days must name at least one day");
  if (typeof v.at !== "string" || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(v.at)) {
    errors.push(`schedule.at must be a 24-hour time such as "18:00", got ${JSON.stringify(v.at)}`);
  }
  return errors.length > before ? null : { days: DAYS.filter((d) => days.includes(d)), at: v.at as string };
}

// The next scheduled run after `now`, in the machine's local time.
export function nextRun(schedule: Schedule | null, now: Date): Date | null {
  if (!schedule) return null;
  const [hours, minutes] = schedule.at.split(":").map(Number) as [number, number];
  for (let ahead = 0; ahead <= 7; ahead++) {
    const at = new Date(now.getFullYear(), now.getMonth(), now.getDate() + ahead, hours, minutes);
    if (at > now && schedule.days.includes(DAYS[at.getDay()]!)) return at;
  }
  return null;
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
