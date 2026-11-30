// Companies the user follows, or could follow: the followed_companies.json
// shape `[{ name, aliases?, careers_url }]` that ats-search also reads.
import { readFileSync } from "node:fs";
import { nameKey } from "./text.ts";

export interface Company {
  name: string;
  aliases: string[];
  careersUrl: string;
}

export type ParsedCompanies = { ok: true; companies: Company[] } | { ok: false; errors: string[] };

export function parseCompanies(raw: unknown, at: string): ParsedCompanies {
  if (!Array.isArray(raw)) return { ok: false, errors: [`${at} must be a list of companies`] };
  const errors: string[] = [];
  const companies: Company[] = [];
  raw.forEach((c, i) => {
    if (typeof c?.name !== "string" || !c.name.trim() || typeof c?.careers_url !== "string") {
      errors.push(`${at}[${i}] needs a name and a careers_url`);
      return;
    }
    const aliases = Array.isArray(c.aliases) ? c.aliases.filter((a: unknown): a is string => typeof a === "string" && !!a.trim()) : [];
    companies.push({ name: c.name.trim(), aliases, careersUrl: c.careers_url });
  });
  return errors.length ? { ok: false, errors } : { ok: true, companies };
}

// A missing file follows no company.
export function loadCompanies(path: string): ParsedCompanies {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return { ok: true, companies: [] };
    return { ok: false, errors: [`cannot read ${path}: ${(err as Error).message}`] };
  }
  try {
    // Windows editors often save JSON with a byte-order mark.
    return parseCompanies(JSON.parse(text.replace(/^﻿/, "")), path);
  } catch (err) {
    return { ok: false, errors: [`${path} is not valid JSON: ${(err as Error).message}`] };
  }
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
