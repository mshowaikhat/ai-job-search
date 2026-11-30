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

export interface Preferences {
  salaryMin?: Salary;
  // An empty `allowed` list allows every place; `remote` says whether remote jobs pass.
  locations: { allowed: string[]; remote: boolean };
  // Empty allows every type.
  employmentTypes: EmploymentType[];
  excludeTitleTerms: string[];
}

export type ParsedPreferences = { ok: true; prefs: Preferences } | { ok: false; errors: string[] };

export const PREFERENCES_PATH = join(import.meta.dir, "..", "..", "profile", "preferences.json");

const defaults = (): Preferences => ({
  locations: { allowed: [], remote: true },
  employmentTypes: [],
  excludeTitleTerms: [],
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
  rejectUnknown(raw, ["salaryMin", "locations", "employmentTypes", "excludeTitleTerms"], "", errors);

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
  return errors.length ? { ok: false, errors } : { ok: true, prefs };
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
