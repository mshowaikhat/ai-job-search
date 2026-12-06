// LinkedIn as a job source, through community-portals' linkedin-search CLI.
// Opt-in only (preferences.linkedin.enabled): LinkedIn's terms and robots.txt
// disallow the /jobs-guest/ pages the CLI reads.
//
// The CLI reads one page of 10 cards per call and has no company filter. Each of the user's roles is searched in
// each place. Every followed company is searched by name beside its careers page (source_choice.ts), in the user's
// places, keeping the cards that are that company's: when its LinkedIn page is stored (`linkedin_url`), the cards whose
// own company link is that page, so "Barq" is not mixed with "Barq Systems"; else the cards that name it.
//
// Requests are spaced (`paced`): the CLI makes one request per call and backs off on 429, and the check runs its
// searches one after another, never two at once. A company's searches add up to a few dozen requests in a check, so
// each waits until PACE_MS have passed since the one before it, whichever company or role it is for.
//
// Measured 2026-11-30 over 30 days: each of Riyadh, Jeddah and Dammam still had cards on page 20, so a page cap, not
// LinkedIn, bounds a search. Measured on the first real check: 76% of the cards were ones the same check had already
// read, because overlapping places ("Dammam" inside "Eastern Province") return the same postings. So a place another
// place covers is not searched, and a search stops at the first page that brings no card new to the check, or, for a
// role search, no card the title gate keeps. MAX_PAGES only stops a search that keeps finding new relevant cards.
import type { JobInput } from "./db/index.ts";
import { companyMatcher, linkedinCompanySlug, type Company } from "./companies.ts";
import type { LinkedInSettings } from "./prefs.ts";
import type { Source, SourceResult } from "./refresh.ts";
import { kept, type Relevance } from "./relevance.ts";
import { runSearch } from "./sources.ts";
import { coveredBy } from "./text.ts";

export const LINKEDIN = "linkedin-search";
export const PAGE_SIZE = 10;
export const MAX_PAGES = 10;
const FOLLOWED_LOCATION = "Saudi Arabia";
// The least time between two LinkedIn requests of one check.
export const PACE_MS = 2000;

// Runs one LinkedIn request once the one before it has ended and `gap` ms have passed since it started. One of these is
// made per check and shared by every LinkedIn search in it, so the spacing holds across companies, not only within one,
// and companies read side by side still send LinkedIn one request at a time.
export type Pace = <T>(request: () => Promise<T>) => Promise<T>;
export function paced(gap: number, clock: () => number = Date.now, sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms))): Pace {
  let last: number | null = null;
  let queue: Promise<unknown> = Promise.resolve();
  return (request) => {
    const turn = queue.then(async () => {
      if (last !== null) {
        const wait = last + gap - clock();
        if (wait > 0) await sleep(wait);
      }
      last = clock();
      return request();
    });
    queue = turn.catch(() => {});
    return turn;
  };
}

// One search the CLI runs: keywords in a place. `company` is set for a company's fallback search, whose cards are kept
// only when they match it.
export interface LinkedInSearch {
  location: string;
  keywords: string | null;
  company: Company | null;
}

export type Gate = (title: string) => Relevance;

// A link to one LinkedIn job's page, on any of its country hosts.
export function isLinkedInPosting(url: string): boolean {
  try {
    const u = new URL(url);
    return /(^|\.)linkedin\.com$/i.test(u.hostname) && /^\/jobs\/view\//.test(u.pathname);
  } catch {
    return false;
  }
}

// The places a followed company is read in on LinkedIn, whichever way it is read (its jobs list or a search by its
// name): the user's places, or Saudi Arabia when the user named none. One answer, so the careers-page read and the
// fallback for an empty page cannot disagree.
export function followedPlaces(locations: readonly string[]): string[] {
  return locations.length ? searchPlaces(locations) : [FOLLOWED_LOCATION];
}

// A company's LinkedIn jobs list as one list address per place. LinkedIn's "see all jobs" link for a company is
// worldwide ("<name>-jobs-worldwide?f_C=<company id>"); reading it lists the company's postings in every country. The
// same company in each of `places` (the user's LinkedIn places, else Saudi Arabia) is what the user follows. Null for an
// address that is not a company's LinkedIn jobs list.
export function linkedinCompanyLists(listUrl: string, places: readonly string[]): string[] | null {
  let url: URL;
  try {
    url = new URL(listUrl);
  } catch {
    return null;
  }
  const company = url.searchParams.get("f_C");
  if (!/(^|\.)linkedin\.com$/i.test(url.hostname) || !url.pathname.startsWith("/jobs/") || !company) return null;
  return followedPlaces(places).map((place) => {
    const list = new URL("https://www.linkedin.com/jobs/search/");
    list.searchParams.set("f_C", company);
    list.searchParams.set("location", place);
    return list.href;
  });
}

// The places worth searching: a place another listed place covers is left out.
export function searchPlaces(locations: readonly string[]): string[] {
  return locations.filter((place) => !locations.some((other) => other !== place && coveredBy(place, other)));
}

// Each role in each place.
export function linkedinSearches(settings: LinkedInSettings, roles: readonly string[]): LinkedInSearch[] {
  const keywords = roles.length ? roles : [null];
  return searchPlaces(settings.locations).flatMap((location) => keywords.map((k) => ({ location, keywords: k, company: null })));
}

// One company by name in each of the user's places, or in Saudi Arabia when the user named none.
export function companySearches(settings: LinkedInSettings, company: Company): LinkedInSearch[] {
  return followedPlaces(settings.locations).map((location) => ({ location, keywords: company.name, company }));
}

function label({ location, keywords }: LinkedInSearch): string {
  return keywords ? `"${keywords}" in ${location}` : location;
}

// A card's company becomes the followed company's own name when it is one of them, so its postings group with that
// company's board. A card is a followed company's by its own company link when that company's LinkedIn page is stored
// (the same page, whatever the card calls the company), else by name through the alias list: whole names only.
// A company's search drops every card for another company. Cards the title gate sets aside are kept: they are stored
// and shown as set aside, with the reason.
export function keepMatching(postings: readonly JobInput[], search: LinkedInSearch, followed: readonly Company[]): JobInput[] {
  const byName = companyMatcher(followed);
  const bySlug = new Map(followed.flatMap((c) => (c.linkedinUrl ? [[linkedinCompanySlug(c.linkedinUrl)!, c] as const] : [])));
  const out: JobInput[] = [];
  for (const { companyUrl, ...p } of postings) {
    const slug = companyUrl ? linkedinCompanySlug(companyUrl) : null;
    // A card with a company link other than the stored page is another company's, whatever its name says.
    const company = slug && bySlug.has(slug) ? bySlug.get(slug) : slug && search.company?.linkedinUrl ? undefined : byName(p.company);
    if (search.company && company !== search.company) continue;
    out.push(company ? { ...p, company: company.name } : p);
  }
  return out;
}

export interface SearchCount {
  search: LinkedInSearch;
  pages: number;
  // Cards the CLI returned, before the company filter.
  fetched: number;
  kept: JobInput[];
  keptPerPage: number[];
  error: string | null;
}

export type SearchOptions = {
  firstPage?: number;
  maxPages?: number;
  // Runs each request; one per check (`paced`).
  pace?: Pace;
  // The cards the check has read so far, by link; shared across its searches.
  seen?: Set<string>;
  gate?: Gate;
};

// Runs one search page by page. A failed page ends the search and keeps what
// the earlier pages found.
export async function runLinkedInSearch(
  cli: string, root: string, timeoutS: number, days: number, search: LinkedInSearch, followed: readonly Company[],
  { firstPage = 1, maxPages = MAX_PAGES, seen = new Set(), gate, pace }: SearchOptions = {},
): Promise<SearchCount> {
  const count: SearchCount = { search, pages: 0, fetched: 0, kept: [], keptPerPage: [], error: null };
  const args = ["-l", search.location, ...(search.keywords ? ["-q", search.keywords] : []), "--jobage", String(days)];
  for (let page = firstPage; page < firstPage + maxPages; page++) {
    const request = () => runSearch(LINKEDIN, cli, [...args, "--page", String(page)], root, timeoutS);
    const result = await (pace ? pace(request) : request());
    if (result.kind === "error") {
      count.error = result.message;
      break;
    }
    count.pages++;
    count.fetched += result.postings.length;
    const fresh = result.postings.filter((p) => !seen.has(p.url));
    for (const p of result.postings) seen.add(p.url);
    const keep = keepMatching(result.postings, search, followed);
    count.kept.push(...keep);
    count.keptPerPage.push(keep.length);
    if (result.postings.length < PAGE_SIZE) break;
    // The company's own cards come first in LinkedIn's results (measured, see
    // above), so a page without one ends a followed-company search.
    if (search.company && keep.length === 0) break;
    // A page of cards this check already read, or of cards the gate sets aside, ends the search: the pages after it
    // repeat the overlap or drift further from the role.
    if (fresh.length === 0) break;
    if (!search.company && gate && !fresh.some((p) => kept(gate(p.title)))) break;
  }
  return count;
}

// `followed` names every followed company, so a card of one takes its name.
export type LinkedInPlan = {
  settings: LinkedInSettings;
  roles: readonly string[];
  followed: readonly Company[];
  gate?: Gate;
  pace?: Pace;
};

// One source for every search, run one after another to keep the volume low.
// It errors only when every search failed; a failed search is a warning.
export function linkedinSource(cli: string, root: string, timeoutS: number, { settings, roles, followed, gate, pace }: LinkedInPlan): Source {
  const searches = linkedinSearches(settings, roles);
  return {
    name: LINKEDIN,
    searches: searches.length,
    async run({ days }, onSearch = () => {}) {
      const postings: JobInput[] = [];
      const warnings: string[] = [];
      const seen = new Set<string>();
      let failed = 0;
      for (const search of searches) {
        const count = await runLinkedInSearch(cli, root, timeoutS, days, search, followed, { seen, gate, pace });
        onSearch();
        postings.push(...count.kept);
        if (count.error === null) continue;
        warnings.push(`${label(search)}: ${count.error}`);
        if (count.pages === 0) failed++;
      }
      if (searches.length > 0 && failed === searches.length) return { kind: "error", message: warnings[0]! };
      return { kind: "ok", postings, warnings };
    },
  };
}

// One followed company's jobs on LinkedIn, in the user's places: read beside its careers page on every check, or alone
// when it has none. Every card for the company is returned, whatever its title; the title gate sets aside what it does
// not keep. It errors only when every search failed. `pace` spaces its requests from the check's others.
export async function readCompanyOnLinkedIn(
  cli: string, root: string, timeoutS: number, { settings, company, followed, pace }: { settings: LinkedInSettings; company: Company; followed: readonly Company[]; pace?: Pace }, { days }: { days: number },
): Promise<SourceResult> {
  const postings: JobInput[] = [];
  const warnings: string[] = [];
  const seen = new Set<string>();
  const searches = companySearches(settings, company);
  let failed = 0;
  for (const search of searches) {
    const count = await runLinkedInSearch(cli, root, timeoutS, days, search, followed, { seen, pace });
    // Places that overlap return the same card: a posting is kept once.
    for (const p of count.kept) if (!postings.some((q) => q.url === p.url)) postings.push(p);
    if (count.error === null) continue;
    warnings.push(`${label(search)}: ${count.error}`);
    if (count.pages === 0) failed++;
  }
  if (failed === searches.length) return { kind: "error", message: warnings[0]! };
  return { kind: "ok", postings, warnings };
}
