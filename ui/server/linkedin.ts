// LinkedIn as a job source, through community-portals' linkedin-search CLI.
// Opt-in only (preferences.linkedin.enabled): LinkedIn's terms and robots.txt
// disallow the /jobs-guest/ pages the CLI reads.
//
// The CLI reads one page of 10 cards per call. Each of the user's roles is searched in each place. Every followed
// company is read beside its careers page (source_choice.ts). When its LinkedIn page is stored (`linkedin_url`), it is
// searched by the page's own LinkedIn id (f_C), which returns that company's jobs alone: once for the country, page by
// page, and the place rule every source's jobs meet (filters.ts) sets aside the ones outside the user's places. The id is
// read from the page once (the CLI's `company`) and kept (db linkedin_company_ids). Measured 2026-12-08 on five followed
// companies over 14 days, the search by id found every job the searches by name did, in 1 to 5 requests where those took
// 12. A company with no page, or whose page gave no id, is searched by name in the user's places, keeping the cards that
// are its: when its page is stored, the cards whose own company link is that page, so "Barq" is not mixed with "Barq
// Systems"; else the cards that name it. When those cards all link one page, that page is stored for the next check.
//
// Every request waits its turn in one queue for the whole computer (`linkedinQueue`): one at a time, leaving 2 s apart,
// whatever it is for. The CLI retries a 429 or a 5xx on its own, up to six times, waiting 0.5 s and doubling up to 8 s; a
// measured probe saw every 429 cleared that way within three retries. Every refused try is counted, the ones a retry
// cleared included (`linkedinQueue`). A search whose retries are used up fails and the check goes on to the next; only
// FAILED_IN_A_ROW failed searches in a row stop LinkedIn for the rest of the check (`Streak`). A page that never reached
// LinkedIn (a network or name-lookup error) is asked again in its turn, and a search that fails that way is not counted
// toward the stop (isNetworkError).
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
import {
  countLinkedIn, endLinkedInTurn, linkedinCompanyId, linkedinTurn, setLinkedInCompanyId, takeLinkedInTurn, type JobInput, type LinkedInKind, type Store,
} from "./db/index.ts";
import { companyMatcher, linkedinCompanySlug, linkedinPage, type Company } from "./companies.ts";
import type { LinkedInSettings } from "./prefs.ts";
import type { Source, SourceResult, Window } from "./refresh.ts";
import { linkedinNotSentError } from "./discover/failure.ts";
import { kept, type Relevance } from "./relevance.ts";
import { runCli, runSearch, type Sent } from "./sources.ts";
import { coveredBy, inSaudiArabia } from "./text.ts";

export const LINKEDIN = "linkedin-search";
export const PAGE_SIZE = 10;
export const MAX_PAGES = 10;
const FOLLOWED_LOCATION = "Saudi Arabia";
// The time between the moments two LinkedIn requests leave the computer (owner, 2026-12-08).
export const GAP_MS = 2_000;
// How many searches in a row may fail, their retries used up, before LinkedIn is not asked again in that check.
export const FAILED_IN_A_ROW = 3;

// What a LinkedIn request is for, as counted (db linkedin_requests): a role search page, a followed company's search
// page, a posting's text, a page of the suggestions run. `what` names it in the log.
export type Request = { kind: LinkedInKind; what: string };
// Sends one LinkedIn request in its turn and says whether LinkedIn turned it away after its CLI's retries. `send` calls
// `sent` with the moment each try left the computer, when its CLI says (PRINT_SENT).
export type Pace = <T>(request: Request, send: (sent: Sent) => Promise<T>, refused: (answer: T) => boolean) => Promise<T>;

// How LinkedIn says no through the CLI once its retries are used up: a 429 or a 999, a 403, or a sign-in page.
const REFUSAL = /\b(429|403|999)\b|too many requests|forbidden|authwall|\bsign[ -]?in\b/i;
export const isRefusal = (message: string): boolean => REFUSAL.test(message);
// A retry after LinkedIn's server failed (a 5xx) says nothing of whether LinkedIn turned the app away.
const serverError = (status: number | null): boolean => status !== null && status >= 500 && status <= 599;
// A request that never reached LinkedIn: the computer's network or its name lookup failed (a home connection that drops
// for a moment). It says nothing of LinkedIn, so the page is asked again, up to NETWORK_TRIES in all, and a search that
// still fails this way does not count toward the stop (Streak).
const NETWORK = /\b(ENOTFOUND|EAI_AGAIN|ECONNRESET|ECONNREFUSED|ECONNABORTED|ETIMEDOUT|ENETUNREACH|EHOSTUNREACH|ENETDOWN)\b|getaddrinfo|socket hang up|fetch failed|unable to connect/i;
export const isNetworkError = (message: string): boolean => NETWORK.test(message);
export const NETWORK_TRIES = 3;
// Tells the CLI to print the moment it sends each try, and what the try before a retry answered (sources.ts sentTries).
export const PRINT_SENT = "--print-sent";

// A request still marked as under way this long after its turn died with its process, having left by then at the latest:
// the app stops a CLI after 120 s (sources.ts DEFAULT_TIMEOUT_S), its retries and their waits included.
const SENDING_MS = 120_000;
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
// starts once the one before it anywhere has ended, and once the gap has passed since that one left the
// computer (db linkedin_queue); a process that finds another took the turn first waits for the next. The gap counts from
// when a request left, not from its turn: the CLI is a process to start, which takes longer some times than others, so
// two turns 2 s apart can send two requests under 2 s apart. A request leaves when its CLI last says (PRINT_SENT), else by
// its end. Each turn is counted and written to the log. Each try the CLI says it sent after the first is a retry, which it
// makes only after a 429, a 999 or a 5xx, and says which: it is counted as sent, and as refused after a 429 or a 999 (or
// when the CLI does not say), or apart as LinkedIn's server failing after a 5xx. A request still refused after its
// retries is counted as refused too.
// `gap`, `clock` and `sleep` are injected for tests.
export function linkedinQueue(
  store: Store,
  { gap = GAP_MS, clock = Date.now, sleep = (ms) => Bun.sleep(ms), log = (line) => console.log(line) }: {
    gap?: number; clock?: () => number; sleep?: (ms: number) => Promise<void>; log?: (line: string) => void;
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
      if (takeLinkedInTurn(store, at, gap, last?.lastStart ?? null)) return at;
    }
  };
  return async (request, send, refused) => {
    let at = 0;
    // What the try before each retry answered (sources.ts Sent).
    const retried: (number | null)[] = [];
    const turn = (turns.get(key) ?? Promise.resolve()).then(async () => {
      at = await claim();
      countLinkedIn(store, dayOf(at), request.kind, "sent");
      log(`${new Date(at).toISOString()} linkedin: ${request.kind} ${request.what}`);
      let left: number | null = null;
      try {
        let first = true;
        return await send((t, after) => {
          left = t;
          if (!first) retried.push(after);
          first = false;
        });
      } finally {
        // The request left after its turn and by its end at the latest, whatever its CLI says.
        const end = clock();
        endLinkedInTurn(store, at, Math.min(Math.max(left ?? end, at), end));
      }
    });
    turns.set(key, turn.catch(() => {}));
    const answer = await turn;
    const serverFailed = retried.filter(serverError).length;
    countLinkedIn(store, dayOf(at), request.kind, "sent", retried.length);
    countLinkedIn(store, dayOf(at), request.kind, "refused", retried.length - serverFailed + (refused(answer) ? 1 : 0));
    countLinkedIn(store, dayOf(at), request.kind, "server_failed", serverFailed);
    return answer;
  };
}

// One search the CLI runs: keywords in a place. `company` is set for a followed company's search: by `companyId`, its
// LinkedIn id, when that is known, and every card is the company's; else by its name, and its cards are kept only when
// they match it.
export interface LinkedInSearch {
  location: string;
  keywords: string | null;
  company: Company | null;
  companyId?: string;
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

// The places a search by company id is sent in: Saudi Arabia for the user's places in it, or when they named none, and
// any other place as it is.
const idPlaces = (locations: readonly string[]): string[] =>
  locations.length ? [...new Set(locations.map((place) => (inSaudiArabia(place) ? FOLLOWED_LOCATION : place)))] : [FOLLOWED_LOCATION];

// One company by its LinkedIn id (`id`) for the country, or by name in each of the user's places, or in Saudi Arabia when
// the user named none.
export function companySearches(settings: LinkedInSettings, company: Company, id: string | null = null): LinkedInSearch[] {
  if (id) return idPlaces(settings.locations).map((location) => ({ location, keywords: null, company, companyId: id }));
  return followedPlaces(settings.locations).map((location) => ({ location, keywords: company.name, company }));
}

// What a search is remembered by (db linkedin_searches): its kind, keywords (a company's id, for a search by id) and
// place, in lower case with the spaces evened out, so a role saved again with other spacing or case is the same search
// and a new role is a new one, and a company's search by id and by name each keep their own time.
export function searchKey({ location, keywords, company, companyId }: LinkedInSearch): string {
  const norm = (text: string | null) => (text ?? "").normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
  if (companyId) return ["company-id", companyId, norm(location)].join("|");
  return [company ? "company" : "role", norm(keywords), norm(location)].join("|");
}

// How far back a search asks LinkedIn to look: `days`, or `hours` for a search that knows when it last ran.
export type Age = { days: number } | { hours: number };
const ageArgs = (age: Age): string[] => ("hours" in age ? ["--jobage-minutes", String(age.hours * 60)] : ["--jobage", String(age.days)]);
// Each search's own age when the window knows each search's (refresh.ts Window), else the window's days.
const ageOf = (window: Window, search: LinkedInSearch): Age => (window.hours ? { hours: window.hours(searchKey(search)) } : { days: window.days });

function label({ location, keywords, company, companyId }: LinkedInSearch): string {
  if (companyId) return `${company?.name ?? "a company"} by its LinkedIn id in ${location}`;
  return keywords ? `"${keywords}" in ${location}` : location;
}

// A card's company becomes the followed company's own name when it is one of them, so its postings group with that
// company's board. A card is a followed company's by its own company link when that company's LinkedIn page is stored
// (the same page, whatever the card calls the company), else by name through the alias list: whole names only.
// A company's search drops every card for another company; a search by its id returns no other company's. Cards the
// title gate sets aside are kept: they are stored and shown as set aside, with the reason.
export function keepMatching(postings: readonly JobInput[], search: LinkedInSearch, followed: readonly Company[]): JobInput[] {
  const { company: mine, companyId } = search;
  if (mine && companyId) return postings.map(({ companyUrl: _page, ...p }) => ({ ...p, company: mine.name }));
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
  // For a company's search by name: the page slug each card that names it links, null for a card with no link.
  namedPages: (string | null)[];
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
  streak?: Streak;
  // What the check's cards say of followed companies' LinkedIn pages (PageEvidence); shared across its searches.
  pages?: PageEvidence;
};

// What a check's LinkedIn cards say of each followed company's own page, by the company's name: the page each card under
// its name links (null for a card with no link), from searches by name or by role; and how many cards a search by its
// stored page's id found name it. A stored page that is another company's (a parent's) is replaced from it
// (betterLinkedInPage).
export type PageEvidence = Map<string, { named: (string | null)[]; byId: number }>;

function noteCards(pages: PageEvidence, postings: readonly JobInput[], search: LinkedInSearch, followed: readonly Company[]): void {
  const whose = companyMatcher(search.companyId && search.company ? [search.company] : followed);
  for (const p of postings) {
    const c = whose(p.company);
    if (!c) continue;
    const e = pages.get(c.name) ?? { named: [], byId: 0 };
    pages.set(c.name, e);
    if (search.companyId) e.byId++;
    else e.named.push(p.companyUrl ? linkedinCompanySlug(p.companyUrl) : null);
  }
}

// The page to store instead of a followed company's LinkedIn page: every card under its name in the check links one
// other page, two cards at least, and no card its stored page's id search found names it. Null otherwise: a page right
// for the company finds cards that name it, and one check's cards that split between pages say nothing.
export function betterLinkedInPage(company: Company, pages: PageEvidence): string | null {
  const stored = company.linkedinUrl ? linkedinCompanySlug(company.linkedinUrl) : null;
  const e = pages.get(company.name);
  if (!stored || !e || e.byId > 0 || e.named.length < 2) return null;
  const [only, ...rest] = new Set(e.named);
  return only && rest.length === 0 && only !== stored ? linkedinPage(only) : null;
}

// How many of a check's LinkedIn searches in a row have failed, in the order they ended: shared by all of them, role and
// company searches alike (run.ts refreshSources). A search that ends without an error sets it back to 0.
export type Streak = { failed: number };
const STOPPED = linkedinNotSentError(FAILED_IN_A_ROW);

// Runs one search page by page. A failed page, its CLI's retries used up, ends the search and keeps what the earlier
// pages found. Once FAILED_IN_A_ROW searches in a row have failed, a search is not sent and says why.
export async function runLinkedInSearch(
  cli: string, root: string, timeoutS: number, age: Age, search: LinkedInSearch, followed: readonly Company[],
  { firstPage = 1, maxPages = MAX_PAGES, seen = new Set(), gate, pace, streak = { failed: 0 }, pages }: SearchOptions = {},
): Promise<SearchCount> {
  const count: SearchCount = { search, pages: 0, fetched: 0, kept: [], keptPerPage: [], namedPages: [], error: null };
  if (streak.failed >= FAILED_IN_A_ROW) return { ...count, error: STOPPED };
  const by = search.companyId ? ["--company-id", search.companyId] : search.keywords ? ["-q", search.keywords] : [];
  const args = ["-l", search.location, ...by, ...ageArgs(age), PRINT_SENT];
  const kind = search.company ? "company" : "role";
  const names = search.company && !search.companyId ? companyMatcher([search.company]) : null;
  for (let page = firstPage; page < firstPage + maxPages; page++) {
    const request = (sent: Sent) => runSearch(LINKEDIN, cli, [...args, "--page", String(page)], root, timeoutS, sent);
    const ask = () => (pace ? pace({ kind, what: `${label(search)}, page ${page}` }, request, (r) => r.kind === "error" && isRefusal(r.message)) : request(() => {}));
    let result = await ask();
    for (let tries = 1; tries < NETWORK_TRIES && result.kind === "error" && isNetworkError(result.message); tries++) result = await ask();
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
    if (names) for (const p of result.postings) if (names(p.company)) count.namedPages.push(p.companyUrl ? linkedinCompanySlug(p.companyUrl) : null);
    if (pages) noteCards(pages, result.postings, search, followed);
    if (result.postings.length < PAGE_SIZE) break;
    // The company's own cards come first in LinkedIn's results (measured, see
    // above), so a page without one ends a search by its name.
    if (names && keep.length === 0) break;
    // A page of cards this check already read, or of cards the gate sets aside, ends the search: the pages after it
    // repeat the overlap or drift further from the role.
    if (fresh.length === 0) break;
    if (!search.company && gate && !fresh.some((p) => kept(gate(p.title)))) break;
  }
  if (count.error === null) streak.failed = 0;
  else if (!isNetworkError(count.error)) streak.failed++;
  return count;
}

// `followed` names every followed company, so a card of one takes its name. `streak` is the check's (Streak); left out,
// the source's run keeps its own.
export type LinkedInPlan = {
  settings: LinkedInSettings;
  roles: readonly string[];
  followed: readonly Company[];
  gate?: Gate;
  pace?: Pace;
  streak?: Streak;
  // The searches this check does not send (run.ts ranSince).
  leaveOut?: LeaveOut;
  pages?: PageEvidence;
};

// Whether a check leaves a search out.
export type LeaveOut = (search: LinkedInSearch) => boolean;

// One source for every search, run one after another to keep the volume low.
// It errors only when every search failed; a failed search is a warning.
export function linkedinSource(cli: string, root: string, timeoutS: number, { settings, roles, followed, gate, pace, streak, leaveOut, pages }: LinkedInPlan): Source {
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
      const inARow = streak ?? { failed: 0 };
      let failed = 0;
      for (const search of searches) {
        const count = await runLinkedInSearch(cli, root, timeoutS, ageOf(window, search), search, followed, { seen, gate, pace, streak: inARow, pages });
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

// A page with no id is read again after this long; a read that failed, on the next check.
const NO_ID_AGAIN_MS = 7 * 86_400_000;

// What reading a company page's id gave: the id, or none, with why when the read failed.
type IdRead = { id: string; error: null } | { id: null; error: string | null };

function idAnswer(run: { ok: true; stdout: string } | { ok: false; message: string }): IdRead {
  if (!run.ok) return { id: null, error: run.message };
  try {
    const answer = JSON.parse(run.stdout) as { id?: unknown; signin?: unknown };
    if (typeof answer.id === "string" && /^\d+$/.test(answer.id)) return { id: answer.id, error: null };
    if (answer.signin === true) return { id: null, error: "answered with a sign-in page, not the company's" };
    if (answer.id === null) return { id: null, error: null };
  } catch {}
  return { id: null, error: `printed no id: ${run.stdout.slice(0, 200)}` };
}

// The LinkedIn id a company with its page stored is searched by: kept from an earlier read of the page, else read now,
// in the queue like every LinkedIn request, and kept, found or not. A page with no id is read again after
// NO_ID_AGAIN_MS, a read that failed on the next check. `note` says why a company with a page is searched by name. Once
// the check's LinkedIn is stopped (Streak), the page is not read; a read that fails does not add to the count.
async function companyIdFor(
  cli: string, root: string, timeoutS: number, store: Store, company: Company, pace: Pace | undefined, streak: Streak,
): Promise<{ id: string | null; note: string | null }> {
  const slug = company.linkedinUrl ? linkedinCompanySlug(company.linkedinUrl) : null;
  if (!slug) return { id: null, note: null };
  const page = linkedinPage(slug);
  const last = linkedinCompanyId(store, slug);
  if (last?.id) return { id: last.id, note: null };
  if (last && last.error === null && Date.now() < Date.parse(last.lookedAt) + NO_ID_AGAIN_MS) {
    return { id: null, note: `no LinkedIn id on ${page} when it was read on ${last.lookedAt.slice(0, 10)}, so it is searched by name` };
  }
  if (streak.failed >= FAILED_IN_A_ROW) return { id: null, note: null };
  const send = (sent: Sent) => runCli(cli, ["company", page, PRINT_SENT], root, timeoutS, sent).then(idAnswer);
  const refused = (r: IdRead) => r.error !== null && isRefusal(r.error);
  const read = await (pace ? pace({ kind: "company", what: `${company.name}'s LinkedIn id` }, send, refused) : send(() => {}));
  setLinkedInCompanyId(store, slug, read);
  if (read.id) return { id: read.id, note: null };
  return { id: null, note: read.error ? `LinkedIn id of ${page} not read (${read.error}), so it is searched by name` : `no LinkedIn id on ${page}, so it is searched by name` };
}

// One followed company's jobs on LinkedIn: read beside its careers page on every check, or alone when it has none. By
// its LinkedIn id when its page is stored and gives one, else by name in the user's places (companyIdFor). Every card for
// the company is returned, whatever its title or place; the title gate and the place rule set aside what they do not
// keep. It errors only when every search failed. `pace` spaces its requests from the check's others, and `streak`
// counts its failed searches with theirs. A company with no page stored whose cards, by name, all link one page hears
// it through `learnPage`.
export async function readCompanyOnLinkedIn(
  cli: string, root: string, timeoutS: number,
  { settings, company, followed, store, pace, streak = { failed: 0 }, leaveOut, learnPage, evidence }: {
    settings: LinkedInSettings; company: Company; followed: readonly Company[]; store: Store; pace?: Pace; streak?: Streak; leaveOut?: LeaveOut;
    learnPage?: (url: string) => void; evidence?: PageEvidence;
  },
  window: Window,
): Promise<SourceResult> {
  const postings: JobInput[] = [];
  const warnings: string[] = [];
  const searched: string[] = [];
  const seen = new Set<string>();
  const pages = new Set<string | null>();
  const { id, note } = await companyIdFor(cli, root, timeoutS, store, company, pace, streak);
  if (note) warnings.push(note);
  const searches = companySearches(settings, company, id).filter((s) => !leaveOut?.(s));
  let failed = 0;
  for (const search of searches) {
    const count = await runLinkedInSearch(cli, root, timeoutS, ageOf(window, search), search, followed, { seen, pace, streak, pages: evidence });
    // Places that overlap return the same card: a posting is kept once.
    for (const p of count.kept) if (!postings.some((q) => q.url === p.url)) postings.push(p);
    for (const slug of count.namedPages) pages.add(slug);
    if (count.error === null) {
      searched.push(searchKey(search));
      continue;
    }
    warnings.push(`${label(search)}: ${count.error}`);
    if (count.pages === 0) failed++;
  }
  const [only] = pages;
  if (!company.linkedinUrl && pages.size === 1 && only) learnPage?.(linkedinPage(only));
  if (searches.length > 0 && failed === searches.length) return { kind: "error", message: warnings[note ? 1 : 0]! };
  return { kind: "ok", postings, warnings, searched };
}
