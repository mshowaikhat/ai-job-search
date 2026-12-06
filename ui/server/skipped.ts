// What the person skipped on the Companies screen, kept in profile/skipped.json so that a new search for companies, a
// new discovery of a careers site or a restart of the app never brings it back:
// - suggested companies, each by its name and careers link: a later search that writes the name another way (case,
//   spacing, Arabic letter forms) or names the same careers link is the same company;
// - register-interest tasks (a form or a mailbox a followed company's site showed), each by its link.
// Taking a skip back removes it. Skipping twice keeps one entry.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { isFollowed } from "./companies.ts";
import { nameKey } from "./text.ts";

export type SkippedSuggestion = { name: string; careersUrl: string | null };
export type Skipped = { suggestions: SkippedSuggestion[]; interest: string[] };

const NONE: Skipped = { suggestions: [], interest: [] };

// The file as written, or nothing skipped when there is none or it cannot be read as one: a lost skip shows a row again,
// which the person can skip again.
export function loadSkipped(path: string): Skipped {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, ""));
  } catch {
    return NONE;
  }
  if (typeof raw !== "object" || raw === null) return NONE;
  const { suggestions, interest } = raw as Record<string, unknown>;
  return {
    suggestions: (Array.isArray(suggestions) ? suggestions : []).flatMap((s: unknown) => {
      const { name, careersUrl } = (typeof s === "object" && s !== null ? s : {}) as Record<string, unknown>;
      return typeof name === "string" && name.trim() && (careersUrl === null || typeof careersUrl === "string") ? [{ name, careersUrl }] : [];
    }),
    interest: (Array.isArray(interest) ? interest : []).filter((u: unknown): u is string => typeof u === "string" && !!u),
  };
}

function save(path: string, skipped: Skipped): Skipped {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(skipped, null, 2) + "\n");
  renameSync(tmp, path);
  return skipped;
}

// Whether a suggested company is one the person skipped, by its name or its careers link.
export function isSkipped(s: { name: string; careersUrl: string | null }, skipped: Skipped): boolean {
  return isFollowed(s, skipped.suggestions.map((x) => ({ ...x, aliases: [] })));
}

// Skips a suggested company, or takes the skip back (by name, as the skipped list shows it).
export function skipSuggestion(path: string, s: SkippedSuggestion, skip: boolean): Skipped {
  const now = loadSkipped(path);
  const others = now.suggestions.filter((x) => nameKey(x.name) !== nameKey(s.name));
  return save(path, { ...now, suggestions: skip ? [...others, s] : others });
}

// Skips a register-interest task, by its link, or takes the skip back.
export function skipInterest(path: string, url: string, skip: boolean): Skipped {
  const now = loadSkipped(path);
  const others = now.interest.filter((u) => u !== url);
  return save(path, { ...now, interest: skip ? [...others, url] : others });
}
