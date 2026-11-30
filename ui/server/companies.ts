// Company lists: profile/followed_companies.json (the companies the user follows,
// the file ats-search also reads) and the suggestion seed, both
// `[{ name?, aliases?, careers_url, robots_override? }]`. A company with no name
// is named after its careers host, as ats-search does.
//
// robots_override is off unless present, and only a followed company may carry it:
// `{ "on_since": "<ISO date-time>", "also_covers"?: ["<URL prefix>", ...] }`.
// It lets the ladder's browser rungs open pages under careers_url (and any
// also_covers prefix) that the site's robots.txt disallows. Personal use only: the
// site's robots.txt asks automated tools not to read these pages, and by switching
// this on you take responsibility for reading them anyway.
import { readFileSync } from "node:fs";
import type { RobotsOverride } from "./fetch/ladder.ts";
import { nameKey } from "./text.ts";

export interface Company {
  name: string;
  aliases: string[];
  careersUrl: string;
  robotsOverride: RobotsOverride | null;
}

export type CompanyList = "followed" | "seed";
export type ParsedCompanies = { ok: true; companies: Company[] } | { ok: false; errors: string[] };

type Obj = Record<string, unknown>;
const isObject = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const httpUrl = (v: unknown): v is string => typeof v === "string" && URL.canParse(v) && /^https?:$/.test(new URL(v).protocol);

function robotsOverride(v: unknown, careersUrl: string, at: string, errors: string[]): RobotsOverride | null {
  if (v === undefined || v === null) return null;
  if (!isObject(v)) {
    errors.push(`${at} must be an object with on_since`);
    return null;
  }
  const before = errors.length;
  for (const key of Object.keys(v)) {
    if (key !== "on_since" && key !== "also_covers") errors.push(`${at}.${key} is not a setting (allowed: on_since, also_covers)`);
  }
  const { on_since: since, also_covers: also = [] } = v;
  if (typeof since !== "string" || !/^\d{4}-\d{2}-\d{2}/.test(since) || !Number.isFinite(Date.parse(since))) {
    errors.push(`${at}.on_since must be the date and time it was switched on, such as 2026-11-30T09:00:00Z, got ${JSON.stringify(since)}`);
  }
  if (!Array.isArray(also) || !also.every(httpUrl)) errors.push(`${at}.also_covers must be a list of http(s) URLs`);
  if (errors.length > before) return null;
  return { since: new Date(since as string).toISOString(), covers: [careersUrl, ...(also as string[])] };
}

// A seed company is not followed, so a robots_override on it is an error.
export function parseCompanies(raw: unknown, list: CompanyList): ParsedCompanies {
  if (!Array.isArray(raw)) return { ok: false, errors: ["must be a list of companies"] };
  const errors: string[] = [];
  const companies: Company[] = [];
  raw.forEach((c, i) => {
    const url = isObject(c) && typeof c.careers_url === "string" ? c.careers_url.trim() : undefined;
    if (!isObject(c) || !httpUrl(url)) {
      errors.push(`[${i}] needs an http(s) careers_url`);
      return;
    }
    if (c.name !== undefined && (typeof c.name !== "string" || !c.name.trim())) {
      errors.push(`[${i}] name must be a non-empty string when given`);
      return;
    }
    const name = typeof c.name === "string" ? c.name.trim() : new URL(url).hostname;
    if (list === "seed" && c.robots_override !== undefined) {
      errors.push(`[${i}] ${name}: robots_override is only for a company you follow`);
      return;
    }
    const aliases = Array.isArray(c.aliases) ? c.aliases.filter((a): a is string => typeof a === "string" && !!a.trim()) : [];
    const override = robotsOverride(c.robots_override, url, `[${i}] ${name}: robots_override`, errors);
    companies.push({ name, aliases, careersUrl: url, robotsOverride: override });
  });
  return errors.length ? { ok: false, errors } : { ok: true, companies };
}

// A missing follow list follows no company; a missing seed is an error.
export function loadCompanies(path: string, list: CompanyList): ParsedCompanies {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (err) {
    if (list === "followed" && (err as NodeJS.ErrnoException).code === "ENOENT") return { ok: true, companies: [] };
    return { ok: false, errors: [`cannot read ${path}: ${(err as Error).message}`] };
  }
  let raw: unknown;
  try {
    // Windows editors often save JSON with a byte-order mark.
    raw = JSON.parse(text.replace(/^﻿/, ""));
  } catch (err) {
    return { ok: false, errors: [`${path} is not valid JSON: ${(err as Error).message}`] };
  }
  const parsed = parseCompanies(raw, list);
  return parsed.ok ? parsed : { ok: false, errors: parsed.errors.map((e) => `${path}${e.startsWith("[") ? "" : " "}${e}`) };
}

// Finds the company a posting's company text names, through each company's
// name and aliases. Whole names only: "stc pay" is not "stc". LinkedIn often
// writes both names, "Tabby | تابي", so each side of a bar is tried too.
export function companyMatcher(companies: readonly Company[]): (text: string | null) => Company | undefined {
  const byName = new Map<string, Company>();
  for (const c of companies) {
    for (const n of [c.name, ...c.aliases]) if (!byName.has(nameKey(n))) byName.set(nameKey(n), c);
  }
  return (text) => {
    if (!text) return undefined;
    for (const part of [text, ...text.split("|")]) {
      const found = byName.get(nameKey(part));
      if (found) return found;
    }
    return undefined;
  };
}
