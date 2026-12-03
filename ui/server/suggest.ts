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

// What an employer's name says it is, as far as the name can tell:
// - placeholder: a stand-in for a hidden employer ("Confidential", "Stealth Startup", "شركة سرية"); no company anyone
//   could follow.
// - agency: a staffing or recruitment firm, by a phrase only such firms use or by a well-known firm's name. It posts
//   other companies' jobs, so following it follows no employer.
// - maybe_agency: a word such firms use that real employers use too ("talent", "التوظيف"); kept, but suggested last.
export type EmployerKind = "employer" | "placeholder" | "agency" | "maybe_agency";

// Patterns run on nameKey(name): lower case, Arabic letter forms folded (ة as ه), the article dropped, words joined
// by one space. `(^| )` and `( |$)` stand for word edges, which \b cannot mark in Arabic.
const w = (words: string) => new RegExp(`(^| )(${words})( |$)`, "u");
const PLACEHOLDER = [
  w("confidential|confidental|confidentail|confidencial|confidentiel|undisclosed|anonymous|unnamed"),
  w("stealth|steath|stelth|stealh"),
  w("سري|سريه|مجهول|مجهوله"),
  w("غير معلن|غير معلنه|غير مذكور|غير مذكوره"),
];
const AGENCY = [
  w("recruitment|recruiting|recruiters?|staffing|manpower|manpowergroup|headhunters?|headhunting|outstaffing"),
  w("executive search|employment agency|placement agency|hr solutions|hr services|hr consultancy|hr consulting|hr consultants"),
  w("human resources (solutions|services|consultancy|consulting|company|co)"),
  /(^| )human resources$/u,
  w("استقدام|للاستقدام|ايدي عامله|للتوظيف"),
  w("حلول موارد بشريه|خدمات موارد بشريه|للموارد بشريه"),
  // Well-known staffing and recruitment firms by name.
  w("hays|huxley|michael page|page group|robert walters|robert half|adecco|randstad|kelly services|cooper fitch|kershaw leonard|bac middle east|charterhouse|morgan mckinley|korn ferry|heidrick struggles|spencer stuart|egon zehnder|experis|gi group|muller s solutions|müller s solutions|mueller s solutions|teksystems|aerotek|computer futures"),
];
const MAYBE_AGENCY = [w("talent|talents|recruit|hr|human resources|outsourcing|workforce|careers"), w("توظيف|مواهب|موارد بشريه|قوي عامله")];

export function employerKind(name: string): EmployerKind {
  const key = nameKey(name);
  if (PLACEHOLDER.some((p) => p.test(key))) return "placeholder";
  if (AGENCY.some((p) => p.test(key))) return "agency";
  if (MAYBE_AGENCY.some((p) => p.test(key))) return "maybe_agency";
  return "employer";
}

// The suggestions worth showing, in order: no placeholder or agency, no company the person left out (one they
// unfollowed, or whose job they removed as "not this company"), and a doubtful agency after every employer.
export function worthSuggesting<S extends { name: string }>(suggestions: readonly S[], leftOut: readonly string[]): S[] {
  const out = new Set(leftOut.map(nameKey));
  const kept = suggestions.map((s) => ({ s, kind: employerKind(s.name) })).filter(({ s, kind }) => kind !== "placeholder" && kind !== "agency" && !out.has(nameKey(s.name)));
  return [...kept.filter((k) => k.kind === "employer"), ...kept.filter((k) => k.kind === "maybe_agency")].map((k) => k.s);
}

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
    if ((company && boards.has(company.name)) || employerKind(text) === "placeholder") continue;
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
