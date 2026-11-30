// Company lists: profile/followed_companies.json (the companies the user follows)
// and the suggestion seed, both `[{ name, aliases?, careers_url, robots_override? }]`.
//
// robots_override is off unless present, and only a followed company may carry it:
// `{ "on_since": "<ISO date-time>", "also_covers"?: ["<URL prefix>", ...] }`.
// It lets the ladder's browser rungs open pages under careers_url (and any
// also_covers prefix) that the site's robots.txt disallows. Personal use only: the
// site's robots.txt asks automated tools not to read these pages, and by switching
// this on you take responsibility for reading them anyway.
import { readFileSync } from "node:fs";
import type { RobotsOverride } from "./fetch/ladder.ts";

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
    if (!isObject(c) || typeof c.name !== "string" || !httpUrl(c.careers_url)) {
      errors.push(`[${i}] needs a name and an http(s) careers_url`);
      return;
    }
    if (list === "seed" && c.robots_override !== undefined) {
      errors.push(`[${i}] ${c.name}: robots_override is only for a company you follow`);
      return;
    }
    const aliases = Array.isArray(c.aliases) ? c.aliases.filter((a): a is string => typeof a === "string") : [];
    const override = robotsOverride(c.robots_override, c.careers_url, `[${i}] ${c.name}: robots_override`, errors);
    companies.push({ name: c.name, aliases, careersUrl: c.careers_url, robotsOverride: override });
  });
  return errors.length ? { ok: false, errors } : { ok: true, companies };
}

export function loadCompanies(path: string, list: CompanyList): ParsedCompanies {
  let raw: unknown;
  try {
    // Windows editors often save JSON with a byte-order mark.
    raw = JSON.parse(readFileSync(path, "utf8").replace(/^﻿/, ""));
  } catch (err) {
    return { ok: false, errors: [`cannot read ${path}: ${(err as Error).message}`] };
  }
  const parsed = parseCompanies(raw, list);
  return parsed.ok ? parsed : { ok: false, errors: parsed.errors.map((e) => `${path}${e.startsWith("[") ? "" : " "}${e}`) };
}
