// LinkedIn as a job source, through community-portals' linkedin-search CLI.
// Opt-in only (preferences.linkedin.enabled): LinkedIn's terms and robots.txt
// disallow the /jobs-guest/ pages the CLI reads.
//
// The CLI reads one page of 10 cards per call and has no company filter. So a
// search pages until a short page or MAX_PAGES, and a followed company is
// searched by name in Saudi Arabia, keeping only the cards whose company
// matches it through its aliases.
//
// Measured 2026-11-30 over 30 days: each of Riyadh, Jeddah and Dammam still had
// cards on page 20, so MAX_PAGES, not LinkedIn, bounds a city search. Ending a
// followed-company search at its first page with no match cut 40% of those
// requests and lost 2% of the matching cards.
import type { JobInput } from "./db/index.ts";
import { companyMatcher, type Company } from "./companies.ts";
import type { LinkedInSettings } from "./prefs.ts";
import type { Source } from "./refresh.ts";
import { runSearch } from "./sources.ts";

export const LINKEDIN = "linkedin-search";
export const PAGE_SIZE = 10;
export const MAX_PAGES = 5;
const FOLLOWED_LOCATION = "Saudi Arabia";

// One search the CLI runs: keywords in a place. `company` is set for a
// followed-company search, whose cards are kept only when they match it.
export interface LinkedInSearch {
  location: string;
  keywords: string | null;
  company: Company | null;
}

export function linkedinSearches(settings: LinkedInSettings, followed: readonly Company[]): LinkedInSearch[] {
  const keywords = settings.keywords.length ? settings.keywords : [null];
  const places = settings.locations.flatMap((location) => keywords.map((k) => ({ location, keywords: k, company: null })));
  const companies = settings.followedCompanies
    ? followed.map((c) => ({ location: FOLLOWED_LOCATION, keywords: c.name, company: c }))
    : [];
  return [...places, ...companies];
}

function label({ location, keywords }: LinkedInSearch): string {
  return keywords ? `"${keywords}" in ${location}` : location;
}

// A card's company becomes the followed company's own name when it matches one
// through the alias list, so its postings group with that company's board.
// A followed-company search drops every card for another company.
export function keepMatching(postings: readonly JobInput[], search: LinkedInSearch, followed: readonly Company[]): JobInput[] {
  const match = companyMatcher(followed);
  const out: JobInput[] = [];
  for (const p of postings) {
    const company = match(p.company);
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

// Runs one search page by page. A failed page ends the search and keeps what
// the earlier pages found.
export async function runLinkedInSearch(
  cli: string, root: string, timeoutS: number, days: number, search: LinkedInSearch, followed: readonly Company[],
  { firstPage = 1, maxPages = MAX_PAGES } = {},
): Promise<SearchCount> {
  const count: SearchCount = { search, pages: 0, fetched: 0, kept: [], keptPerPage: [], error: null };
  const args = ["-l", search.location, ...(search.keywords ? ["-q", search.keywords] : []), "--jobage", String(days)];
  for (let page = firstPage; page < firstPage + maxPages; page++) {
    const result = await runSearch(LINKEDIN, cli, [...args, "--page", String(page)], root, timeoutS);
    if (result.kind === "error") {
      count.error = result.message;
      break;
    }
    count.pages++;
    count.fetched += result.postings.length;
    const kept = keepMatching(result.postings, search, followed);
    count.kept.push(...kept);
    count.keptPerPage.push(kept.length);
    if (result.postings.length < PAGE_SIZE) break;
    // The company's own cards come first in LinkedIn's results (measured, see
    // above), so a page without one ends a followed-company search.
    if (search.company && kept.length === 0) break;
  }
  return count;
}

// One source for every search, run one after another to keep the volume low.
// It errors only when every search failed; a failed search is a warning.
export function linkedinSource(
  cli: string, root: string, timeoutS: number, settings: LinkedInSettings, followed: readonly Company[],
): Source {
  return {
    name: LINKEDIN,
    async run({ days }) {
      const searches = linkedinSearches(settings, followed);
      const postings: JobInput[] = [];
      const warnings: string[] = [];
      let failed = 0;
      for (const search of searches) {
        const count = await runLinkedInSearch(cli, root, timeoutS, days, search, followed);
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
