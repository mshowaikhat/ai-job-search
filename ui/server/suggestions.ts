// The last "suggest companies" search, kept in profile/suggestions.json so a reload or a restart of the app still
// shows what it found: the search takes about two minutes, too long to run again for a second look.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { CITIES, SECTORS } from "./companies.ts";
import type { Suggestion } from "./suggest.ts";

export type CompanySuggestion = Omit<Suggestion, "evidence">;
// What a search found, best first, and when it finished.
export type SuggestionsFound = { foundAt: string; suggestions: CompanySuggestion[] };

const isDate = (v: unknown): v is string => typeof v === "string" && Number.isFinite(Date.parse(v));
const isCount = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0;

// One stored suggestion, or null when it is not one: the file may be from an older version or edited by hand.
function parseSuggestion(v: unknown): CompanySuggestion | null {
  if (typeof v !== "object" || v === null) return null;
  const { name, careersUrl, open, matches, checkedAt, sector, city } = v as Record<string, unknown>;
  if (typeof name !== "string" || !name.trim() || !(careersUrl === null || typeof careersUrl === "string")) return null;
  if (!isCount(open) || !isCount(matches) || !isDate(checkedAt)) return null;
  return {
    name,
    careersUrl,
    open,
    matches,
    checkedAt,
    ...((SECTORS as readonly unknown[]).includes(sector) && { sector: sector as CompanySuggestion["sector"] }),
    ...((CITIES as readonly unknown[]).includes(city) && { city: city as CompanySuggestion["city"] }),
  };
}

// The stored search, or null when there is none or the file cannot be read as one: the page then offers to search.
export function loadSuggestions(path: string): SuggestionsFound | null {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf8").replace(/^﻿/, ""));
  } catch {
    return null;
  }
  if (typeof raw !== "object" || raw === null) return null;
  const { foundAt, suggestions } = raw as Record<string, unknown>;
  if (!isDate(foundAt) || !Array.isArray(suggestions)) return null;
  return { foundAt, suggestions: suggestions.map(parseSuggestion).filter((s) => s !== null) };
}

export function saveSuggestions(path: string, found: SuggestionsFound): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(found, null, 2) + "\n");
  renameSync(tmp, path);
}
