// Companies to suggest following. A company qualifies with at least one open
// posting from the last 60 days in Saudi Arabia, or remote when the user allows
// remote. Suggestions are ranked by how many of those postings match a target role.
//
// A title matches a role when it holds the role's whole phrase, so "Senior Data
// Analyst" matches "data analyst" and "Data Engineer" does not. Token overlap
// would also count "Account Manager" for "product manager".
import { companyMatcher, type City, type Company, type Sector } from "./companies.ts";
import { containsPhrase, inSaudiArabia, isRemote, nameKey } from "./text.ts";

export interface Posting {
  title: string;
  location: string | null;
  remote: boolean | null;
  postedAt: string | null;
  firstSeen: string;
}

// A posting a source saw for a company that may have no known board: a
// LinkedIn Saudi result, or a job already in the jobs DB.
export interface SeenPosting extends Posting {
  // The posting's certain key, so one posting seen twice counts once.
  key: string;
  company: string;
  seenAt: string;
}

// careersUrl is the company's ATS board, or null when none is known.
export interface Candidate {
  name: string;
  aliases: string[];
  careersUrl: string | null;
  postings: Posting[];
  checkedAt: string;
}

export interface Suggestion {
  name: string;
  careersUrl: string | null;
  // What the company does and where, when the seed says so; absent when unsure.
  sector?: Sector;
  city?: City;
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

export const MAX_AGE_DAYS = 60;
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

// LinkedIn's stand-in for a hidden employer ("Confidential", "Confidential
// Government", "Confidentiel", and the misspelt "Confidental"): no company anyone could follow.
const HIDDEN_EMPLOYER = /^(confidential|confidental|confidentiel)\b/i;

// One candidate per company in `seen`, after aliases. A company in `known`
// takes its name and careers URL; any other keeps a null URL. A company whose
// board was read is left out: its board already lists every posting, and a
// LinkedIn copy of one would count twice.
export function seenCandidates(seen: readonly SeenPosting[], known: readonly Company[], read: readonly Candidate[]): Candidate[] {
  const match = companyMatcher(known);
  const boards = new Set(read.map((c) => c.name));
  const groups = new Map<string, Candidate & { keys: Set<string> }>();
  for (const { key, company: text, seenAt, ...posting } of seen) {
    const company = match(text);
    if ((company && boards.has(company.name)) || HIDDEN_EMPLOYER.test(text.trim())) continue;
    const name = company?.name ?? text;
    let group = groups.get(nameKey(name));
    if (!group) {
      group = { name, aliases: company?.aliases ?? [], careersUrl: company?.careersUrl ?? null, postings: [], checkedAt: seenAt, keys: new Set() };
      groups.set(nameKey(name), group);
    }
    if (seenAt > group.checkedAt) group.checkedAt = seenAt;
    if (group.keys.has(key)) continue;
    group.keys.add(key);
    group.postings.push(posting);
  }
  return [...groups.values()].map(({ keys, ...candidate }) => candidate);
}
