// Companies to suggest following. A company qualifies with at least one open
// posting from the last 60 days in Saudi Arabia, or remote when the user allows
// remote. Suggestions are ranked by how many of those postings match a target role.
//
// A title matches a role when it holds the role's whole phrase, so "Senior Data
// Analyst" matches "data analyst" and "Data Engineer" does not. Token overlap
// would also count "Account Manager" for "product manager".
import { containsPhrase, inSaudiArabia, isRemote } from "./text.ts";

export interface Posting {
  title: string;
  location: string | null;
  remote: boolean | null;
  postedAt: string | null;
  firstSeen: string;
}

export interface Candidate {
  name: string;
  aliases: string[];
  careersUrl: string;
  postings: Posting[];
  checkedAt: string;
}

export interface Suggestion {
  name: string;
  careersUrl: string;
  open: number;
  matches: number;
  checkedAt: string;
  evidence: string;
}

export interface SuggestOptions {
  targetRoles: string[];
  remoteAllowed: boolean;
  now: Date;
}

const MAX_AGE_DAYS = 60;
const DAY_MS = 86_400_000;

// Whole calendar days (UTC) from `at` to `now`. Only the date part of `at` is
// read, so "2026-11-30", an ISO time and SQLite's "2026-11-30 10:00:00" all work.
function daysOld(at: string, now: Date): number {
  const day = Date.parse(at.slice(0, 10));
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  return Math.round((today - day) / DAY_MS);
}

function eligible(p: Posting, { remoteAllowed, now }: SuggestOptions): boolean {
  if (!(daysOld(p.postedAt ?? p.firstSeen, now) <= MAX_AGE_DAYS)) return false;
  return (!!p.location && inSaudiArabia(p.location)) || (remoteAllowed && isRemote(p));
}

function evidence(s: Omit<Suggestion, "evidence">, now: Date): string {
  const age = daysOld(s.checkedAt, now);
  const checked = age <= 0 ? "today" : age === 1 ? "yesterday" : `${age} days ago`;
  return `${s.name}: ${s.open} open, ${s.matches} match, checked ${checked}`;
}

export function suggest(candidates: readonly Candidate[], options: SuggestOptions): Suggestion[] {
  const out: Suggestion[] = [];
  for (const c of candidates) {
    const open = c.postings.filter((p) => eligible(p, options));
    if (open.length === 0) continue;
    const matches = open.filter((p) => options.targetRoles.some((role) => containsPhrase(p.title, role))).length;
    const s = { name: c.name, careersUrl: c.careersUrl, open: open.length, matches, checkedAt: c.checkedAt };
    out.push({ ...s, evidence: evidence(s, options.now) });
  }
  return out.sort((a, b) => b.matches - a.matches || b.open - a.open || a.name.localeCompare(b.name));
}
