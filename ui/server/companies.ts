// Company lists: profile/followed_companies.json (the companies the user follows,
// the file ats-search also reads) and the suggestion seed, both
// `[{ name?, aliases?, careers_url, robots_override? }]`. A company with no name
// is named after its careers host, as ats-search does. A followed company with no careers page at all is written
// `{ name, linkedin_only: true }` with no careers_url: it is read on LinkedIn and nowhere else. A seed company may also say
// its `sector` and `city`, only where they are certain. A sector is any lower-case word: setup lists the seed's companies
// by it, so a new one needs no code change. The Companies screen's suggestion card shows a sector it has words for
// (SECTORS) and a city from CITIES.
//
// Two optional LinkedIn fields. `linkedin_url` is the company's LinkedIn page (https://www.linkedin.com/company/<slug>),
// stored when it is known, by discovery or by a check whose cards under the company's name all link one page
// (fillLinkedInUrl), or replaced when a check shows the stored one is another company's (replaceLinkedInUrl, which keeps
// the pages it had in `linkedin_before`): LinkedIn is then searched by that page's own id (linkedin.ts), and a card of another company with
// the same name is not its job. `linkedin: false` on a followed company with a careers page is the person's choice not to read it
// on LinkedIn, even with LinkedIn on (source_choice.ts); absent, it is read there like every followed company.
//
// robots_override is off unless present, and only a followed company may carry it:
// `{ "on_since": "<ISO date-time>", "also_covers"?: ["<URL prefix>", ...] }`.
// It lets the ladder's browser rungs open pages under careers_url (and any
// also_covers prefix) that the site's robots.txt disallows. Personal use only: the
// site's robots.txt asks automated tools not to read these pages, and by switching
// this on you take responsibility for reading them anyway.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { RobotsOverride } from "./fetch/ladder.ts";
import { nameKey } from "./text.ts";

// The sectors the Companies screen has words for. The seed may name others (`sectorSlug`); the card shows none for them.
export const SECTORS = ["fintech", "banking", "telecom", "software", "ecommerce", "ai", "automotive", "food_delivery"] as const;
export const CITIES = ["riyadh", "jeddah", "dubai"] as const;
export type Sector = (typeof SECTORS)[number];
export type City = (typeof CITIES)[number];

export interface Company {
  name: string;
  aliases: string[];
  // Null for a company followed on LinkedIn alone: it has no careers page, so discovery never runs for it.
  careersUrl: string | null;
  robotsOverride: RobotsOverride | null;
  sector?: Sector;
  // The sector as the file names it, any lower-case word ("dtv", "environmental"). `sector` is set too when it is one of SECTORS.
  sectorSlug?: string;
  city?: City;
  // The company's LinkedIn page, as https://www.linkedin.com/company/<slug>, when it is known.
  linkedinUrl?: string;
  // True when the person turned off reading this company on LinkedIn (`linkedin: false` in the file).
  linkedinOff?: true;
}

// The slug of a LinkedIn company page address ("sirarbystc" for linkedin.com/company/sirarbystc/jobs/), lower case, or
// null for any other address. A country host (sa.linkedin.com) is a LinkedIn host too.
export function linkedinCompanySlug(url: string): string | null {
  if (!URL.canParse(url)) return null;
  const u = new URL(url);
  if (!/^https?:$/.test(u.protocol) || !/(^|\.)linkedin\.com$/i.test(u.hostname)) return null;
  const slug = /^\/company\/([^/?#]+)/i.exec(u.pathname)?.[1];
  if (!slug) return null;
  try {
    return decodeURIComponent(slug).toLowerCase();
  } catch {
    return null;
  }
}

export const linkedinPage = (slug: string): string => `https://www.linkedin.com/company/${encodeURIComponent(slug)}`;

const SLUG = /^[a-z][a-z0-9_]*$/;

const oneOf = <T extends string>(list: readonly T[], value: unknown): T | undefined =>
  typeof value === "string" && (list as readonly string[]).includes(value) ? (value as T) : undefined;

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

// A seed company is not followed, so a robots_override on it is an error, and so is linkedin_only.
export function parseCompanies(raw: unknown, list: CompanyList): ParsedCompanies {
  if (!Array.isArray(raw)) return { ok: false, errors: ["must be a list of companies"] };
  const errors: string[] = [];
  const companies: Company[] = [];
  raw.forEach((c, i) => {
    const url = isObject(c) && typeof c.careers_url === "string" ? c.careers_url.trim() : undefined;
    const linkedinOnly = isObject(c) && c.careers_url === undefined && c.linkedin_only === true;
    if (!isObject(c) || (!linkedinOnly && !httpUrl(url))) {
      errors.push(`[${i}] needs an http(s) careers_url`);
      return;
    }
    if (c.name !== undefined && (typeof c.name !== "string" || !c.name.trim())) {
      errors.push(`[${i}] name must be a non-empty string when given`);
      return;
    }
    if (c.linkedin_only !== undefined && (c.linkedin_only !== true || c.careers_url !== undefined)) {
      errors.push(`[${i}] linkedin_only is only for a company with no careers_url, and is true`);
      return;
    }
    if (linkedinOnly && (list === "seed" || typeof c.name !== "string")) {
      errors.push(`[${i}] ${list === "seed" ? "linkedin_only is only for a company you follow" : "a linkedin_only company needs a name"}`);
      return;
    }
    const name = typeof c.name === "string" ? c.name.trim() : new URL(url!).hostname;
    if (list === "seed" && c.robots_override !== undefined) {
      errors.push(`[${i}] ${name}: robots_override is only for a company you follow`);
      return;
    }
    if (linkedinOnly && c.robots_override !== undefined) {
      errors.push(`[${i}] ${name}: robots_override needs a careers_url`);
      return;
    }
    if (c.linkedin !== undefined && (typeof c.linkedin !== "boolean" || list === "seed")) {
      errors.push(`[${i}] ${name}: ${list === "seed" ? "linkedin is only for a company you follow" : "linkedin must be true or false"}`);
      return;
    }
    if (linkedinOnly && c.linkedin === false) {
      errors.push(`[${i}] ${name}: a company with no careers_url is read on LinkedIn only, so linkedin: false leaves nothing to read`);
      return;
    }
    const linkedinSlug = c.linkedin_url === undefined ? null : typeof c.linkedin_url === "string" ? linkedinCompanySlug(c.linkedin_url) : null;
    if (c.linkedin_url !== undefined && !linkedinSlug) {
      errors.push(`[${i}] ${name}: linkedin_url must be a LinkedIn company page such as https://www.linkedin.com/company/acme`);
      return;
    }
    const aliases = Array.isArray(c.aliases) ? c.aliases.filter((a): a is string => typeof a === "string" && !!a.trim()) : [];
    const override = linkedinOnly ? null : robotsOverride(c.robots_override, url!, `[${i}] ${name}: robots_override`, errors);
    const slug = typeof c.sector === "string" && SLUG.test(c.sector) ? c.sector : undefined;
    const sector = oneOf(SECTORS, slug);
    const city = oneOf(CITIES, c.city);
    if (c.sector !== undefined && !slug) errors.push(`[${i}] ${name}: sector must be one lower-case word such as banking or food_delivery`);
    if (c.city !== undefined && !city) errors.push(`[${i}] ${name}: city must be one of ${CITIES.join(", ")}`);
    companies.push({
      name, aliases, careersUrl: linkedinOnly ? null : url!, robotsOverride: override, ...(sector && { sector }), ...(slug && { sectorSlug: slug }), ...(city && { city }),
      ...(linkedinSlug && { linkedinUrl: linkedinPage(linkedinSlug) }), ...(c.linkedin === false && { linkedinOff: true as const }),
    });
  });
  return errors.length ? { ok: false, errors } : { ok: true, companies };
}

type Read = { ok: true; raw: unknown } | { ok: false; errors: string[] };

function readList(path: string, list: CompanyList): Read {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (err) {
    if (list === "followed" && (err as NodeJS.ErrnoException).code === "ENOENT") return { ok: true, raw: [] };
    return { ok: false, errors: [`cannot read ${path}: ${(err as Error).message}`] };
  }
  try {
    // Windows editors often save JSON with a byte-order mark.
    return { ok: true, raw: JSON.parse(text.replace(/^﻿/, "")) };
  } catch (err) {
    return { ok: false, errors: [`${path} is not valid JSON: ${(err as Error).message}`] };
  }
}

const located = (path: string, errors: string[]) => errors.map((e) => `${path}${e.startsWith("[") ? "" : " "}${e}`);

// A missing follow list follows no company; a missing seed is an error.
export function loadCompanies(path: string, list: CompanyList): ParsedCompanies {
  const read = readList(path, list);
  if (!read.ok) return read;
  const parsed = parseCompanies(read.raw, list);
  return parsed.ok ? parsed : { ok: false, errors: located(path, parsed.errors) };
}

export type Followed = { ok: true; company: Company; added: boolean } | { ok: false; errors: string[] };

const sameUrl = (a: string | null, b: string | null) => a !== null && b !== null && a.toLowerCase().replace(/\/+$/, "") === b.toLowerCase().replace(/\/+$/, "");

// One company is followed when its board URL or any of its names matches.
export function isFollowed(c: { name: string; aliases?: readonly string[]; careersUrl: string | null }, followed: readonly Pick<Company, "name" | "aliases" | "careersUrl">[]): boolean {
  const mine = [c.name, ...(c.aliases ?? [])].map(nameKey);
  return followed.some(
    (f) => sameUrl(f.careersUrl, c.careersUrl) || [f.name, ...f.aliases].some((n) => mine.includes(nameKey(n))),
  );
}

// Adds a company to the follow list, keeping every entry already there as it is
// written. A company already followed, by careers URL or by name, is returned
// unchanged. With no name, the company is named after its careers host. A company with
// no careers page (`careersUrl: null`) needs a name and is followed on LinkedIn alone.
// `linkedinUrl` is the company's LinkedIn page, when it is known.
export type FollowEntry = ({ name?: string; careersUrl: string } | { name: string; careersUrl: null }) & { linkedinUrl?: string };
export function followCompany(path: string, entry: FollowEntry): Followed {
  const read = readList(path, "followed");
  if (!read.ok) return read;
  const before = parseCompanies(read.raw, "followed");
  if (!before.ok) return { ok: false, errors: located(path, before.errors) };
  const name = entry.name?.trim();
  const known = before.companies.find(
    (c) => sameUrl(c.careersUrl, entry.careersUrl) || (name && [c.name, ...c.aliases].some((n) => nameKey(n) === nameKey(name))),
  );
  if (known) return { ok: true, company: known, added: false };
  const page = entry.linkedinUrl ? { linkedin_url: entry.linkedinUrl } : {};
  const written = entry.careersUrl === null ? { name, linkedin_only: true, ...page } : { ...(name ? { name } : {}), careers_url: entry.careersUrl, ...page };
  const raw = [...(read.raw as unknown[]), written];
  const after = parseCompanies(raw, "followed");
  if (!after.ok) return { ok: false, errors: located(path, after.errors) };
  writeList(path, raw);
  return { ok: true, company: after.companies.at(-1)!, added: true };
}

// `entry` is the company as it was written in the file before the change, and `at` its place in the list.
export type ListChange = { ok: true; company: Company; entry: Record<string, unknown>; at: number } | { ok: false; errors: string[] } | { ok: false; missing: true };

function writeList(path: string, raw: unknown[]): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(raw, null, 2) + "\n");
  renameSync(tmp, path);
}

// Rewrites the one entry named `name` (by its name as listed, so a nameless entry by its careers host), keeping every
// other entry as it is written. `change` returns the entry's new raw form, or null to drop it.
function rewriteEntry(path: string, name: string, change: (raw: Record<string, unknown>) => Record<string, unknown> | null): ListChange {
  const read = readList(path, "followed");
  if (!read.ok) return read;
  const before = parseCompanies(read.raw, "followed");
  if (!before.ok) return { ok: false, errors: located(path, before.errors) };
  const at = before.companies.findIndex((c) => c.name === name);
  if (at < 0) return { ok: false, missing: true };
  const raw = [...(read.raw as Record<string, unknown>[])];
  const next = change(raw[at]!);
  if (next) raw[at] = next;
  else raw.splice(at, 1);
  const after = parseCompanies(raw, "followed");
  if (!after.ok) return { ok: false, errors: located(path, after.errors) };
  writeList(path, raw);
  return { ok: true, company: before.companies[at]!, entry: (read.raw as Record<string, unknown>[])[at]!, at };
}

// Stops following a company. Returns the company as it was followed, with its entry for refollowCompany.
export function unfollowCompany(path: string, name: string): ListChange {
  return rewriteEntry(path, name, () => null);
}

// Puts back an entry unfollowCompany took out, where it was, with everything it carried (aliases, a robots override).
// A company followed again meanwhile, by careers link or by name, is returned as it is: twice gives the same list.
export function refollowCompany(path: string, entry: unknown, at: number): Followed {
  const one = parseCompanies([entry], "followed");
  if (!one.ok) return { ok: false, errors: one.errors };
  const read = readList(path, "followed");
  if (!read.ok) return read;
  const before = parseCompanies(read.raw, "followed");
  if (!before.ok) return { ok: false, errors: located(path, before.errors) };
  const company = one.companies[0]!;
  const known = before.companies.find((c) => isFollowed(company, [c]));
  if (known) return { ok: true, company: known, added: false };
  const raw = [...(read.raw as unknown[])];
  raw.splice(Math.min(Math.max(0, Math.trunc(at) || 0), raw.length), 0, entry);
  writeList(path, raw);
  return { ok: true, company, added: true };
}

// Points a followed company at a new careers link, keeping its name (a nameless entry keeps the name it was shown
// under, so it does not turn into another company) and everything else it carries. A company followed on LinkedIn
// alone gets its page this way: the link replaces `linkedin_only`, and the page is the first source from then on.
export function setCareersUrl(path: string, name: string, careersUrl: string): ListChange {
  const changed = rewriteEntry(path, name, ({ linkedin_only: _alone, ...raw }) => ({ ...raw, name, careers_url: careersUrl }));
  return changed.ok ? { ...changed, company: { ...changed.company, careersUrl } } : changed;
}

// Allows (or stops allowing) reading a followed company's pages despite its robots.txt: the entry gets, or loses, its
// robots_override. `also` are the URLs it covers besides its careers link (the careers site's own address, and the
// address a read was refused at). Allowing twice keeps the first date.
export function setRobotsAllowed(path: string, name: string, allow: false | { now: Date; also: readonly string[] }): ListChange {
  return rewriteEntry(path, name, (raw) => {
    const { robots_override: had, ...rest } = raw;
    if (!allow) return { ...rest, name: typeof raw.name === "string" ? raw.name : name };
    const since = isObject(had) && typeof had.on_since === "string" ? had.on_since : allow.now.toISOString();
    const covered = [...new Set(allow.also.filter((u) => httpUrl(u)))];
    return { ...raw, name: typeof raw.name === "string" ? raw.name : name, robots_override: { on_since: since, ...(covered.length ? { also_covers: covered } : {}) } };
  });
}

// Turns reading a followed company on LinkedIn off (`linkedin: false`) or back on (the key goes). It only means
// something for a company with a careers page: the caller refuses it for one followed on LinkedIn alone.
export function setLinkedIn(path: string, name: string, read: boolean): ListChange {
  return rewriteEntry(path, name, (raw) => {
    const { linkedin: _had, ...rest } = raw;
    return { ...rest, name: typeof raw.name === "string" ? raw.name : name, ...(read ? {} : { linkedin: false }) };
  });
}

// Reads a followed company on LinkedIn only from now on: its careers link goes, and with it the robots allowance and
// the LinkedIn opt-out that only mean something beside a careers page. Its name, aliases and LinkedIn page stay. A
// company already read on LinkedIn only is left as it is. The answer's `entry` and `at` put the company back as it was
// (refollowCompany), the careers link included.
export function setLinkedInOnly(path: string, name: string): ListChange {
  return rewriteEntry(path, name, (raw) => {
    if (raw.linkedin_only === true) return raw;
    const { careers_url: _url, robots_override: _robots, linkedin: _linkedin, ...rest } = raw;
    return { ...rest, name: typeof raw.name === "string" ? raw.name : name, linkedin_only: true };
  });
}

// Gives a followed company with no LinkedIn page the one a check found for it (linkedin.ts readCompanyOnLinkedIn). A page
// already stored stays: the file does not say whether the person typed it or discovery found it.
export function fillLinkedInUrl(path: string, name: string, url: string): ListChange {
  const slug = linkedinCompanySlug(url);
  return rewriteEntry(path, name, (raw) => (raw.linkedin_url !== undefined || !slug ? raw : { ...raw, linkedin_url: linkedinPage(slug) }));
}

// Replaces a followed company's stored LinkedIn page that a check's cards showed is another company's (run.ts
// learnLinkedInPages). The page it had is kept in the entry's `linkedin_before`, newest last, the way a renamed company
// keeps its old name: nothing the person or discovery stored is lost, and it can be put back by hand.
export function replaceLinkedInUrl(path: string, name: string, url: string): ListChange {
  const slug = linkedinCompanySlug(url);
  return rewriteEntry(path, name, (raw) => {
    if (!slug || typeof raw.linkedin_url !== "string" || linkedinCompanySlug(raw.linkedin_url) === slug) return raw;
    const before = Array.isArray(raw.linkedin_before) ? (raw.linkedin_before as unknown[]).filter((u) => typeof u === "string" && u !== raw.linkedin_url) : [];
    return { ...raw, name: typeof raw.name === "string" ? raw.name : name, linkedin_url: linkedinPage(slug), linkedin_before: [...before, raw.linkedin_url] };
  });
}

// Gives a followed company another name. The name it had stays as one it answers to, so a posting that still says it
// is known as this company's. A name another followed company answers to is refused as `taken`.
export function renameCompany(path: string, name: string, to: string): ListChange | { ok: false; taken: true } {
  const list = loadCompanies(path, "followed");
  const same = (a: string, b: string) => nameKey(a) === nameKey(b);
  if (list.ok && list.companies.some((c) => c.name !== name && [c.name, ...c.aliases].some((n) => same(n, to)))) return { ok: false, taken: true };
  const changed = rewriteEntry(path, name, (raw) => {
    const aliases = [...(Array.isArray(raw.aliases) ? (raw.aliases as unknown[]) : []), ...(typeof raw.name === "string" ? [raw.name] : [])];
    const kept = aliases.filter((a, i) => typeof a === "string" && !same(a, to) && aliases.findIndex((b) => typeof b === "string" && same(a, b)) === i);
    const { aliases: _old, ...rest } = raw;
    return { ...rest, name: to, ...(kept.length ? { aliases: kept } : {}) };
  });
  return changed.ok ? { ...changed, company: { ...changed.company, name: to } } : changed;
}

// Finds the company a posting's company text names, through each company's
// name and aliases. Whole names only: "stc pay" is not "stc". LinkedIn often
// writes both names, "Tabby | تابي", so each side of a bar is tried too.
export function companyMatcher<C extends Pick<Company, "name" | "aliases">>(companies: readonly C[]): (text: string | null) => C | undefined {
  const byName = new Map<string, C>();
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
