// LinkedIn as a job source, through community-portals' linkedin-search CLI.
// Opt-in only (preferences.linkedin.enabled): LinkedIn's terms and robots.txt
// disallow the /jobs-guest/ pages the CLI reads.
//
// The CLI reads one page of 10 cards per call and has no company filter. Each of the user's roles is searched in
// each place. Every followed company is searched by name beside its careers page (source_choice.ts), in the user's
// places, keeping the cards that are that company's: when its LinkedIn page is stored (`linkedin_url`), the cards whose
// own company link is that page, so "Barq" is not mixed with "Barq Systems"; else the cards that name it.
//
// Every request waits its turn in one queue for the whole computer (`linkedinQueue`): one at a time, leaving 3 to 9 s
// apart, whatever it is for. The CLI makes one request per call and, run from here, never retries one LinkedIn refused: a
// refusal is counted and the search ends there.
//
// Each search looks back from its own last run (refresh.ts searchHours), so a role added after a check is searched over
// the first run's 14 days while the others look back a day past their last run. A search is marked as run only when it
// ended without an error and its jobs are stored (refresh.ts storeResult): a refused one keeps its older time.
//
// Measured 2026-11-30 over 30 days: each of Riyadh, Jeddah and Dammam still had cards on page 20, so a page cap, not
// LinkedIn, bounds a search. Measured on the first real check: 76% of the cards were ones the same check had already
// read, because overlapping places ("Dammam" inside "Eastern Province") return the same postings. So a place another
// place covers is not searched, and a search stops at the first page that brings no card new to the check, or, for a
// role search, no card the title gate keeps. MAX_PAGES only stops a search that keeps finding new relevant cards.
import { countLinkedIn, endLinkedInTurn, linkedinTurn, takeLinkedInTurn, type JobInput, type LinkedInKind, type Store } from "./db/index.ts";
import { companyMatcher, linkedinCompanySlug, type Company } from "./companies.ts";
import type { LinkedInSettings } from "./prefs.ts";
import type { Source, SourceResult, Window } from "./refresh.ts";
import { kept, type Relevance } from "./relevance.ts";
import { runSearch } from "./sources.ts";
import { coveredBy } from "./text.ts";

export const LINKEDIN = "linkedin-search";
export const PAGE_SIZE = 10;
export const MAX_PAGES = 10;
const FOLLOWED_LOCATION = "Saudi Arabia";
// The time between the moments two LinkedIn requests leave the computer: drawn anew each time, evenly between these, so
// the requests come neither fast nor at a fixed beat.
export const GAP_MS = { min: 3000, max: 9000 } as const;

// What a LinkedIn request is for, as counted (db linkedin_requests): a role search page, a followed company's search
// page, a posting's text, a page of the suggestions run. `what` names it in the log.
export type Request = { kind: LinkedInKind; what: string };
// Sends one LinkedIn request in its turn and says whether LinkedIn turned it away. `send` calls `sent` with the moment
// the request left the computer, when its CLI says (PRINT_SENT).
export type Pace = <T>(request: Request, send: (sent: (at: number) => void) => Promise<T>, refused: (answer: T) => boolean) => Promise<T>;

// How LinkedIn says no through the CLI, which no longer retries (`--no-retry`): a 429 or a 999, a 403, or a sign-in page.
const REFUSAL = /\b(429|403|999)\b|too many requests|forbidden|authwall|\bsign[ -]?in\b/i;
export const isRefusal = (message: string): boolean => REFUSAL.test(message);
export const NO_RETRY = "--no-retry";
// Tells the CLI to print the moment it sends its request (sources.ts sentAt).
export const PRINT_SENT = "--print-sent";

// A request still marked as under way this long after its turn died with its process, having left by then at the latest:
// the CLI gives up on a request after 15 s.
const SENDING_MS = 30_000;
// How often a process waiting on another's request under way looks again.
const POLL_MS = 100;

// Each queue's last turn in this process, by its file: a request starts only once the one before it has ended.
const turns = new Map<unknown, Promise<unknown>>();

// The local day a request started on, as counted.
const dayOf = (ms: number): string => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

// The one queue every LinkedIn request waits in: role and company searches, posting texts and the suggestions run, of
// every check, Look now and process that opens this store (the app and `bun run refresh` share its file). A request
// starts once the one before it anywhere has ended, and once the gap drawn for it has passed since that one left the
// computer (db linkedin_queue); a process that finds another took the turn first waits for the next. The gap counts from
// when a request left, not from its turn: the CLI is a process to start, which takes longer some times than others, so
// two turns 3 s apart can send two requests under 3 s apart. A request leaves when its CLI says (PRINT_SENT), else by its
// end. Each turn is counted and written to the log, and each refusal counted. `gap`, `random`, `clock` and `sleep` are
// injected for tests.
export function linkedinQueue(
  store: Store,
  { gap = GAP_MS, random = Math.random, clock = Date.now, sleep = (ms) => Bun.sleep(ms), log = (line) => console.log(line) }: {
    gap?: { min: number; max: number }; random?: () => number; clock?: () => number; sleep?: (ms: number) => Promise<void>; log?: (line: string) => void;
  } = {},
): Pace {
  const file = store.db.filename;
  const key = file && file !== ":memory:" ? file : store.db;
  const claim = async (): Promise<number> => {
    for (;;) {
      const last = linkedinTurn(store);
      if (last?.sending && clock() < last.lastStart + SENDING_MS) {
        await sleep(POLL_MS);
        continue;
      }
      const wait = last ? (last.sending ? last.lastStart + SENDING_MS : last.lastStart) + last.gapMs - clock() : 0;
      if (wait > 0) {
        await sleep(wait);
        continue;
      }
      const at = clock();
      if (takeLinkedInTurn(store, at, Math.round(gap.min + random() * (gap.max - gap.min)), last?.lastStart ?? null)) return at;
    }
  };
  return async (request, send, refused) => {
    let at = 0;
    const turn = (turns.get(key) ?? Promise.resolve()).then(async () => {
      at = await claim();
      countLinkedIn(store, dayOf(at), request.kind, "sent");
      log(`${new Date(at).toISOString()} linkedin: ${request.kind} ${request.what}`);
      let left: number | null = null;
      try {
        return await send((t) => void (left = t));
      } finally {
        // The request left after its turn and by its end at the latest, whatever its CLI says.
        const end = clock();
        endLinkedInTurn(store, at, Math.min(Math.max(left ?? end, at), end));
      }
    });
    turns.set(key, turn.catch(() => {}));
    const answer = await turn;
    if (refused(answer)) countLinkedIn(store, dayOf(at), request.kind, "refused");
    return answer;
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

// What a search is remembered by (db linkedin_searches): its kind, keywords and place, in lower case with the spaces
// evened out, so a role saved again with other spacing or case is the same search and a new role is a new one.
export function searchKey({ location, keywords, company }: LinkedInSearch): string {
  const norm = (text: string | null) => (text ?? "").normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
  return [company ? "company" : "role", norm(keywords), norm(location)].join("|");
}

// How far back a search asks LinkedIn to look: `days`, or `hours` for a search that knows when it last ran.
export type Age = { days: number } | { hours: number };
const ageArgs = (age: Age): string[] => ("hours" in age ? ["--jobage-minutes", String(age.hours * 60)] : ["--jobage", String(age.days)]);
// Each search's own age when the window knows each search's (refresh.ts Window), else the window's days.
const ageOf = (window: Window, search: LinkedInSearch): Age => (window.hours ? { hours: window.hours(searchKey(search)) } : { days: window.days });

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
  // Sends each request in its turn (`linkedinQueue`).
  pace?: Pace;
  // The cards the check has read so far, by link; shared across its searches.
  seen?: Set<string>;
  gate?: Gate;
};

// Runs one search page by page. A failed page ends the search and keeps what
// the earlier pages found.
export async function runLinkedInSearch(
  cli: string, root: string, timeoutS: number, age: Age, search: LinkedInSearch, followed: readonly Company[],
  { firstPage = 1, maxPages = MAX_PAGES, seen = new Set(), gate, pace }: SearchOptions = {},
): Promise<SearchCount> {
  const count: SearchCount = { search, pages: 0, fetched: 0, kept: [], keptPerPage: [], error: null };
  const args = ["-l", search.location, ...(search.keywords ? ["-q", search.keywords] : []), ...ageArgs(age), NO_RETRY, PRINT_SENT];
  const kind = search.company ? "company" : "role";
  for (let page = firstPage; page < firstPage + maxPages; page++) {
    const request = (sent: (at: number) => void) => runSearch(LINKEDIN, cli, [...args, "--page", String(page)], root, timeoutS, sent);
    const result = await (pace ? pace({ kind, what: `${label(search)}, page ${page}` }, request, (r) => r.kind === "error" && isRefusal(r.message)) : request(() => {}));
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
  // The searches this check does not send (run.ts ranSince).
  leaveOut?: LeaveOut;
};

// Whether a check leaves a search out.
export type LeaveOut = (search: LinkedInSearch) => boolean;

// One source for every search, run one after another to keep the volume low.
// It errors only when every search failed; a failed search is a warning.
export function linkedinSource(cli: string, root: string, timeoutS: number, { settings, roles, followed, gate, pace, leaveOut }: LinkedInPlan): Source {
  const all = linkedinSearches(settings, roles);
  const searches = leaveOut ? all.filter((s) => !leaveOut(s)) : all;
  return {
    name: LINKEDIN,
    searches: searches.length,
    ...(searches.length < all.length && { leftOut: all.length - searches.length }),
    async run(window, onSearch = () => {}) {
      const postings: JobInput[] = [];
      const warnings: string[] = [];
      const searched: string[] = [];
      const seen = new Set<string>();
      let failed = 0;
      for (const search of searches) {
        const count = await runLinkedInSearch(cli, root, timeoutS, ageOf(window, search), search, followed, { seen, gate, pace });
        onSearch();
        postings.push(...count.kept);
        if (count.error === null) {
          searched.push(searchKey(search));
          continue;
        }
        warnings.push(`${label(search)}: ${count.error}`);
        if (count.pages === 0) failed++;
      }
      if (searches.length > 0 && failed === searches.length) return { kind: "error", message: warnings[0]! };
      return { kind: "ok", postings, warnings, searched };
    },
  };
}

// One followed company's jobs on LinkedIn, in the user's places: read beside its careers page on every check, or alone
// when it has none. Every card for the company is returned, whatever its title; the title gate sets aside what it does
// not keep. It errors only when every search failed. `pace` spaces its requests from the check's others.
export async function readCompanyOnLinkedIn(
  cli: string, root: string, timeoutS: number,
  { settings, company, followed, pace, leaveOut }: { settings: LinkedInSettings; company: Company; followed: readonly Company[]; pace?: Pace; leaveOut?: LeaveOut },
  window: Window,
): Promise<SourceResult> {
  const postings: JobInput[] = [];
  const warnings: string[] = [];
  const searched: string[] = [];
  const seen = new Set<string>();
  const searches = companySearches(settings, company).filter((s) => !leaveOut?.(s));
  let failed = 0;
  for (const search of searches) {
    const count = await runLinkedInSearch(cli, root, timeoutS, ageOf(window, search), search, followed, { seen, pace });
    // Places that overlap return the same card: a posting is kept once.
    for (const p of count.kept) if (!postings.some((q) => q.url === p.url)) postings.push(p);
    if (count.error === null) {
      searched.push(searchKey(search));
      continue;
    }
    warnings.push(`${label(search)}: ${count.error}`);
    if (count.pages === 0) failed++;
  }
  if (searches.length > 0 && failed === searches.length) return { kind: "error", message: warnings[0]! };
  return { kind: "ok", postings, warnings, searched };
}
