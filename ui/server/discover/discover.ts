// Careers discovery: from a company's home or careers page, follow the links a
// person would ("Careers", "Search jobs", "وظائف") until a page holds a job list
// or a link lands on an ATS with a reader. No AI. Breadth-first, best links
// first, within a small depth and page budget, on the company's own site and
// known ATS hosts only. robots.txt gates the browser rungs, and a captcha ends
// the search with the page handed back to the user.
import { emptyStatement, jobLinks, visibleText } from "../fetch/detect.ts";
import { allowedDespiteRobots, attempt, checkRobots, robotsOnce, RUNG_ORDER, unconfirmedError, USER_AGENT, type Outcome, type RobotsOverride, type Rung, type Runner } from "../fetch/ladder.ts";
import { aggregatorOf } from "./aggregators.ts";
import { searchWeb } from "./careers_web.ts";
import { countReader, isAtsHost, isVendorMarketing, listPage, matchPage, matchUrl, nameFromLink, refreshReaders, statedWebsite, type Method, type ReaderCount, type SourceMethod } from "./ats.ts";
import { boardVerdict, longerSite, nameVerdict, pageNames, relatedSite, sawLine, type NameVerdict } from "./name.ts";
import { BLOCK_ERROR, CERT_ERROR, needsVisibleError, NO_LIST_ERROR, WRONG_SITE_ERROR } from "./failure.ts";
import { countryOf, EDITION, forCountry, type Country } from "./country.ts";
import { findDoors, isInterest, programOfLink, talentPosting, type FindDoors, type FoundDoors, type Door, type Program, type SeenPage, type Undecided } from "./doors.ts";
import { LinkedInLinks } from "./linkedin_page.ts";
import { postingPage, underPosting, withoutApply } from "./posting.ts";
import { offTopic, safeDecode } from "./url.ts";

// One page or link discovery looked at. `matched`: a link recognised as an ATS
// without being opened. `jobLinks` counts links to single postings on the page.
// `names`: what the page, or the board a reader reads, calls itself. For a
// company known only by name, a site found for it that may belong to another
// company is `name_unsure` and one that does not is `name_unlike`, with `names`
// holding what it saw.
export type TrailStep = {
  url: string;
  depth: number;
  // `aggregator`: a job aggregator's page for this company (`url` is its host). It is never a careers page, only a sign
  // that the company hires.
  result: Outcome["kind"] | "matched" | "search" | "name_unsure" | "name_unlike" | "aggregator";
  rung?: Rung;
  jobLinks?: number;
  note?: string;
  names?: string[];
  // The page lists no jobs and says so: the careers list, empty right now. The line it said is in `note`.
  empty?: true;
  // The page is one job's posting (posting.ts): never a list or a door, only a way on to the careers page.
  posting?: true;
  // The page is news, press, investor relations or a notice about fake job offers (url.ts): the same, only a way on.
  offTopic?: true;
};

// `captcha`: the address of a page of this company that asked for a person to pass a check, when that is why no job
// list was found. It is not "no careers page": the page exists, and a person can open it and pass the check. Discovery
// never passes one itself.
// `site`: the company website the ATS board states (Fathom's Ashby board says fathomhealth.com), shown next to the link so
// a person can tell whose board it is.
// `needsVisible`: the same for a page that checks for a real browser in the background. It passes in a window the person
// can see and asks them to do nothing, so it is not a captcha and its page is read again as it is, not found again.
//
// `doors`: every way in the careers site showed (doors.ts): its job lists, and the forms and mailboxes where a person
// registers interest by hand. A site with no list and an interest door is a register-interest company, not an unfound one.
// `undecided`: the addresses and links the door rules leave open, which become doors only by the AI's verdict (judge.ts).
//
// `robots`: what the robots.txt of the job list's site says of it, when it is not a yes. `disallowed`: it asks apps to
// stay out, so the app opens the page in a browser only with "Pages closed to apps" on. `unconfirmed`: it could not be
// loaded, so the app does not open the page in a browser this time and asks again at the next look.
//
// `linkedin`: the company's LinkedIn page (https://www.linkedin.com/company/<slug>), when the pages read link to it.
// With `method: none` it says the company's site links to LinkedIn and to no job list of its own: the company posts on
// LinkedIn alone (Sirar by stc, center3), and it can be followed there.
export type Discovery = {
  method: Method; trail: TrailStep[]; captcha?: string; needsVisible?: string; site?: string; doors?: Door[]; undecided?: Undecided[]; linkedin?: string;
  robots?: "disallowed" | "unconfirmed";
};

// A discovery that found no main list but a door: a list behind an internship door, or a form or a mailbox.
export const viaDoors = (d: Pick<Discovery, "method" | "doors">): boolean => d.method.kind === "none" && !!d.doors?.some((x) => x.how === "list" || isInterest(x));

// A discovery that found no job list at all, only a form or a mailbox to register interest.
export const interestOnly = (d: Pick<Discovery, "method" | "doors">): boolean => viaDoors(d) && !d.doors!.some((x) => x.how === "list");

// The page to follow such a company at: where the search began, else the first way in it found.
export const interestPage = (d: Pick<Discovery, "trail" | "doors">): string | null =>
  d.trail.find((s) => s.result === "ok" && s.depth === 0 && !s.posting && !s.offTopic)?.url ?? d.doors?.find((x) => isInterest(x) && /^https?:/.test(x.url))?.url ?? null;

// A discovery read back from the database has no `captcha`, but its trail still holds the page: the first one met, since
// the search goes on past a captcha and keeps it only when no list turns up.
export function captchaOf(d: Pick<Discovery, "method" | "trail" | "captcha">): string | null {
  return d.captcha ?? (d.method.kind === "none" ? (d.trail.find((s) => s.result === "captcha")?.url ?? null) : null);
}

export function needsVisibleOf(d: Pick<Discovery, "method" | "trail" | "needsVisible">): string | null {
  const last = d.trail.at(-1);
  return d.needsVisible ?? (d.method.kind === "none" && last?.result === "needs_visible" ? last.url : null);
}

// What a site found by name called itself, when discovery was not sure it is the company's: the doubt then leads the
// trail. A later step of that kind is a result discovery passed over.
export function nameDoubt(trail: readonly TrailStep[]): string[] | null {
  return trail[0]?.result === "name_unsure" ? (trail[0].names ?? []) : null;
}

// A link the person gave was one job's posting.
export const fromPosting = (d: Pick<Discovery, "trail">): boolean => d.trail.some((s) => s.depth === 0 && s.posting);

// `site`: the company's website as a bare host ("lendo.sa"), when it is known. It is tried before a web search, and
// judged by the name like any result.
export type DiscoverStart = { url: string } | { name: string; site?: string };

export type DiscoverOptions = {
  runner: Runner;
  maxRung: "plain" | "headless" | "visible";
  // The first rung to try. A person who has passed a captcha in the visible window has its cookies only in that
  // window's profile, so the retry starts there instead of at a plain fetch that meets the captcha again.
  minRung?: Rung;
  profileDir?: string;
  sessionPrefix?: string;
  // The person's allowance to read despite robots.txt (the Settings switch, or this company's), for the browser rungs.
  robotsOverride?: RobotsOverride;
  maxDepth?: number;
  maxPages?: number;
  // Seeds for a company known only by name: result URLs for a query, best first.
  search?: (query: string) => Promise<string[]>;
  // How many postings a reader lists; a reader that lists none is kept only
  // when no job list turns up.
  count?: (method: Extract<SourceMethod, { kind: "reader" }>) => Promise<ReaderCount>;
  // A kind of programme the person said no to: its door is noted, and never opened.
  skip?: (program: Program) => boolean;
  // The person's country (country.ts), the edition's when not given: its regional pages come first, and a mailbox for
  // another country is not offered. Every place a person picks is in it, so the places add nothing an address shows.
  country?: string;
};

export const MAX_DEPTH = 3;
export const MAX_PAGES = 8;
const MAX_SEEDS = 3;

// Link wording a person follows to reach the jobs, strongest first. Scored on
// the link's text and on its URL path.
const TERMS: readonly [RegExp, number][] = [
  [/search jobs|job search|find (?:a )?jobs?|(?:view|see|browse) (?:all )?(?:jobs|job listings?|openings|opportunities|vacancies|positions)|open (?:positions|roles)|current (?:openings|opportunities|vacancies)|all jobs|job openings|البحث عن وظ|الوظائف المتاحة|الوظائف الشاغرة|الفرص الوظيفية|ابحث عن وظيفة/i, 4],
  [/\bjobs?\b|vacanc|openings?\b|opportunit|\bapply\b|positions|وظائف|وظيفة|التوظيف|قدم الآن|قدم الان|تقدم/i, 2],
  [/career|join us|join our team|work with us|انضم|المهن|الوظائف/i, 1],
];
const PATH_TERMS = /search|jobs?\b|vacanc|opening|opportunit|career|apply|recruit/i;
const LIST_URL = /search|jobs|vacanc|opening|opportunit|results/i;
const SKIP = /^(?:mailto|tel|javascript):|\.(?:pdf|jpe?g|png|gif|svg|webp|mp4|zip|docx?)(?:[?#]|$)/i;
const ATS_BONUS = 5;

// A regional site of the company ("acme.com/mea/...", "acme.com/en-me/...?country=SA") is the company's own. Of
// several, the one that covers the person's country is the one to follow (country.ts forCountry).
const REGION_BONUS = 2;
const countryIn = (opts: Pick<DiscoverOptions, "country">): Country | null => (opts.country ? countryOf(opts.country) : EDITION);
// A link to an internship, graduate or Tamheer programme (doors.ts) is followed after the general links: the
// programme's own list is a door, and the main list is the one to find.
const PROGRAMME_SCORE = 1;
const programmeLink = (text: string, url: URL) => {
  const p = programOfLink(text, url);
  return p !== null && p !== "jobs";
};

export type Candidate = { url: string; score: number };

// The company's site: the host without its first label when that leaves a
// registrable name (careers.saudia.com -> saudia.com, stcbank.com.sa stays).
export function siteOf(host: string): string {
  const labels = host.toLowerCase().replace(/^www\./, "").split(".");
  const secondLevel = labels.length >= 3 && labels.at(-1)!.length === 2 && /^(?:com|net|org|gov|edu|co|ac|med|sch)$/.test(labels.at(-2)!);
  return labels.slice(secondLevel ? -3 : -2).join(".");
}

function absolute(href: string, base: string): URL | null {
  if (SKIP.test(href)) return null;
  try {
    const u = new URL(href.replace(/&amp;/g, "&"), base);
    u.hash = "";
    return u.protocol === "http:" || u.protocol === "https:" ? u : null;
  } catch {
    return null;
  }
}

// Arabic vowel marks and tatweel: «قدّم الآن» and «قدم الآن» are one phrase.
const ARABIC_MARKS = /[ً-ٰٟـ]/g;

// A sign-in or sign-up page of an ATS is the way in to the job list, not the list.
const ACCOUNT_PAGE = /login_ns=register|\b(?:log-?in|sign-?in|register|sign-?up|create-?account)\b/i;
const accountPage = (url: string) => ACCOUNT_PAGE.test(safeDecode(new URL(url).pathname + new URL(url).search));

function score(text: string, url: URL): number {
  const byText = TERMS.find(([re]) => re.test(text.replace(ARABIC_MARKS, "")))?.[1] ?? 0;
  const byPath = PATH_TERMS.test(safeDecode(url.pathname + url.search)) ? 1 : 0;
  return byText + byPath + (isAtsHost(url.hostname) ? ATS_BONUS : 0);
}

const attr = (tag: string, name: string) => new RegExp(`\\b${name}\\s*=\\s*["']([^"']*)["']`, "i").exec(tag)?.[1];

// Links, buttons that carry a URL, and GET search forms that look like a way to
// the jobs, best first. Links off the company's sites and known ATS hosts drop out, and so do news and fraud notices.
export function candidates(html: string, pageUrl: string, sites: ReadonlySet<string>, country: Country | null = EDITION): Candidate[] {
  const best = new Map<string, number>();
  const add = (href: string | undefined, text: string) => {
    const u = href ? absolute(href, pageUrl) : null;
    if (!u || !(sites.has(siteOf(u.hostname)) || isAtsHost(u.hostname)) || isVendorMarketing(u.href) || offTopic(u)) return;
    const s = score(text, u);
    const ranked = s > 0 && programmeLink(text, u) ? Math.min(s, PROGRAMME_SCORE) : s;
    const total = ranked > 0 ? ranked + (country && forCountry(u, country) ? REGION_BONUS : 0) : 0;
    if (total > 0 && total > (best.get(u.href) ?? 0)) best.set(u.href, total);
  };
  for (const [, tag, inner] of html.matchAll(/<(a\b[^>]*)>([\s\S]*?)<\/a\s*>/gi)) {
    add(attr(tag!, "href"), `${visibleText(inner!)} ${attr(tag!, "aria-label") ?? ""} ${attr(tag!, "title") ?? ""}`);
  }
  for (const [, tag, inner] of html.matchAll(/<(button\b[^>]*)>([\s\S]*?)<\/button\s*>/gi)) {
    const href = attr(tag!, "data-href") ?? attr(tag!, "data-url") ?? /location(?:\.href)?\s*=\s*['"]([^'"]+)['"]/.exec(tag!)?.[1];
    add(href, `${visibleText(inner!)} ${attr(tag!, "aria-label") ?? ""}`);
  }
  for (const [, tag] of html.matchAll(/<(form\b[^>]*)>/gi)) {
    if ((attr(tag!, "method") ?? "get").toLowerCase() === "get") add(attr(tag!, "action"), "search jobs");
  }
  // An app often keeps its Apply link in a script's JSON until it hydrates
  // (roshn.sa's button is href="#" in the served page), so a board URL that a
  // reader detects counts anywhere in the source. Other ATS URLs there are
  // usually sign-in or asset links (career-sa20.hr.cloud.sap on SuccessFactors sites).
  for (const [raw] of html.matchAll(/https?:(?:\\?\/){2}(?:[^\s"'<>\\]|\\\/)+/g)) {
    const url = raw.replace(/\\\//g, "/");
    if (matchUrl(url)?.kind === "reader") add(url, "");
  }
  // On a tie the company's own site comes before a vendor's host.
  const own = (url: string) => Number(sites.has(siteOf(new URL(url).hostname)));
  return [...best].map(([url, s]) => ({ url, score: s })).sort((a, b) => b.score - a.score || own(b.url) - own(a.url));
}

type Ok = Extract<Outcome, { kind: "ok" }>;

// Climbs the ladder like `climb`, under this run's session names. A page that
// loads but offers nothing to follow may be an app shell whose links render
// only in a browser, so it climbs on, and is kept if no rung does better.
async function render(url: string, opts: DiscoverOptions, worthFollowing: (page: Ok) => boolean): Promise<Outcome> {
  const ctx = {
    runner: opts.runner,
    profileDir: opts.profileDir,
    sessionPrefix: opts.sessionPrefix,
    robots: robotsOnce(url, opts.runner),
    robotsOverride: opts.robotsOverride,
  };
  let best: Outcome | undefined;
  // A page the person allowed reading despite its robots.txt starts at the hidden browser.
  const min = opts.minRung ?? "plain";
  const from = min === "plain" && (await allowedDespiteRobots(url, ctx)) ? "headless" : min;
  for (const rung of RUNG_ORDER.slice(RUNG_ORDER.indexOf(from), RUNG_ORDER.indexOf(opts.maxRung) + 1)) {
    const out = await attempt(rung, url, ctx);
    if (out.kind === "ok" && worthFollowing(out)) return out;
    if (best?.kind !== "ok") best = out;
    if (out.kind === "captcha" || out.kind === "robots_disallowed" || out.kind === "robots_unconfirmed") break;
  }
  return best!;
}

type Queued = { url: string; depth: number; score: number };

// A page as discovery tells pages apart: its address without the query fields a web framework writes its session state
// into, named with a leading underscore (Oracle ADF's `_adf.ctrl-state` and `_afrLoop`, E-Business Suite's `_ti`), or a
// session id. Such a page links to itself at a new address on every visit.
function pageKey(url: string): string {
  if (!URL.canParse(url)) return url;
  const u = new URL(url);
  for (const key of [...u.searchParams.keys()]) if (key.startsWith("_") || /^jsessionid$/i.test(key)) u.searchParams.delete(key);
  u.pathname = u.pathname.replace(/;jsessionid=[^/]*$/i, "");
  return u.href;
}

// An address that names careers or jobs, in its path or at the start of its host (careers.acme.sa, jobs.acme.com).
const careersLike = (url: string): boolean => {
  const u = new URL(url);
  return PATH_TERMS.test(safeDecode(u.pathname)) || /^(?:careers?|jobs?|talent|recruit\w*)\./i.test(u.hostname.replace(/^www\./, ""));
};

export async function discover(start: DiscoverStart, opts: DiscoverOptions): Promise<Discovery> {
  await refreshReaders();
  if ("url" in start) return withRobots(await crawl(start.url, opts), opts);
  const trail: TrailStep[] = [];
  // Each result is followed on its own, and the site it leads to is checked against the name: the first that carries
  // the name wins, else the first that may, else none, with what each one called itself. A site that ends at a captcha
  // is checked the same way: only a captcha on a page of this company is this company's.
  let unsure: { d: Discovery; step: TrailStep } | undefined;
  // The LinkedIn page of a site that has no job list, when it carries the name: the company links to LinkedIn only.
  let linkedinOnly: string | undefined;
  for await (const seed of seedsFor(start, opts, trail)) {
    // One result that breaks the search (an address no step can read) is noted, and the next result is tried.
    let d: Discovery;
    try {
      d = await crawl(seed, opts, start.name);
    } catch (e) {
      trail.push({ url: seed, depth: 0, result: "error", note: e instanceof Error ? e.message : String(e) });
      continue;
    }
    const found = d.method.kind !== "none" ? d.method.url : (d.captcha ?? d.needsVisible ?? (viaDoors(d) ? interestPage(d) : null));
    if (!found) {
      trail.push(...d.trail);
      linkedinOnly ??= d.linkedin;
      continue;
    }
    const { verdict, seen } = judge(start.name, seed, found, d.method, d.trail);
    if (verdict === "yes") return withRobots(await withSite({ ...d, trail: [...trail, ...d.trail] }, opts.runner), opts);
    // Another company's captcha is not this company's blocked page: the step that met it is kept as a name mismatch.
    const mine = verdict === "unsure" ? d.trail : d.trail.filter((s) => s.result !== "captcha" && s.result !== "needs_visible");
    trail.push(...mine);
    const step: TrailStep = {
      url: found, depth: 0, result: verdict === "unsure" ? "name_unsure" : "name_unlike", names: sawLine(seen),
      ...((d.captcha || d.needsVisible) && verdict !== "unsure" ? { note: d.captcha ? "behind a captcha" : "needs a window you can see" } : {}),
    };
    trail.push(step);
    if (verdict === "unsure") unsure ??= { d, step };
  }
  // The doubt leads the trail, so whoever keeps it can tell the find was not sure.
  if (!unsure) return { method: { kind: "none" }, trail, ...(linkedinOnly && { linkedin: linkedinOnly }) };
  return withRobots(await withSite({ ...unsure.d, trail: [unsure.step, ...trail.filter((s) => s !== unsure!.step)] }, opts.runner), opts);
}

// A job list read as a page is opened in a browser only where its robots.txt allows it, so the answer says when it does
// not, the person's allowance to read despite it aside (ladder.ts checkRobots, the check every browser rung makes). A list
// discovery read is settled: a plain read is not gated, and a browser read passed the check. One it only recognised by
// its address (an ATS with no reader) is asked. A reader's board is read through its vendor's API, which the reader keeps to.
async function withRobots(d: Discovery, opts: DiscoverOptions): Promise<Discovery> {
  if (d.method.kind !== "list") return d;
  const url = d.method.url;
  if (d.trail.some((s) => s.result === "ok" && (s.url === url || s.note?.split("; ")[0] === `landed on ${url}`))) return d;
  const verdict = await checkRobots(url, opts.runner);
  const robots = { robots: () => Promise.resolve(verdict), robotsOverride: opts.robotsOverride };
  if (verdict.kind === "disallowed" && !(await allowedDespiteRobots(url, robots))) return { ...d, robots: "disallowed" };
  return verdict.kind === "unconfirmed" ? { ...d, robots: "unconfirmed" } : d;
}

// The pages to look for a company's careers from: its own website when it is known, then the web search's results, which
// are searched for only when the website did not settle it. The search's steps join the trail when it runs.
async function* seedsFor(start: { name: string; site?: string }, opts: DiscoverOptions, trail: TrailStep[]): AsyncGenerator<string> {
  if (start.site) yield `https://${start.site}/`;
  const query = `${start.name} careers`;
  const search = opts.search ?? ((q) => webSearch(q, opts.runner));
  // A result that is no web address, or a news page or a fraud notice (url.ts), is no place to start.
  const usable = (urls: string[]) => urls.filter((u) => URL.canParse(u) && /^https?:$/.test(new URL(u).protocol) && !offTopic(u));
  let results = usable(await search(query));
  // The plain name finds the company's own site when "careers" brings up only job boards and aggregators.
  if (!results.some((u) => !aggregatorOf(u) && !isAtsHost(new URL(u).hostname))) results = [...new Set([...results, ...usable(await search(start.name))])];
  results = results.filter((u) => !isVendorMarketing(u) && (!start.site || siteOf(hostOf(u)) !== siteOf(start.site)));
  const seeds = ownSiteFirst(start.name, results.filter((u) => !aggregatorOf(u)), countryIn(opts)).slice(0, MAX_SEEDS);
  trail.push({ url: query, depth: 0, result: "search", note: seeds.length ? `${seeds.length} results` : "no results; give the careers URL" });
  // An aggregator is never a careers page. A page of it that is about this company only shows the company hires.
  for (const host of new Set(results.flatMap((u) => (aggregatorOf(u) && relatedSite(start.name, safeDecode(new URL(u).pathname)) ? [aggregatorOf(u)!] : [])))) {
    trail.push({ url: host, depth: 0, result: "aggregator", note: `jobs seen on ${host}` });
  }
  yield* seeds;
}

const hostOf = (url: string) => new URL(url).hostname.replace(/^www\./, "");
const siteName = (host: string) => siteOf(host).split(".")[0]!;

// The company's own site first: a result whose address is the name, then the job boards (the ATS a company may use), then
// any other site. The company's own careers link, and one more hop from it, are tried before a board is guessed. Of one
// kind, a programme's page (early careers, graduates, internships) comes after the others, and a page for the person's
// country before them.
export function ownSiteFirst(name: string, urls: readonly string[], country: Country | null = EDITION): string[] {
  const rank = (u: string) => (isAtsHost(new URL(u).hostname) ? 1 : relatedSite(name, siteName(hostOf(u))) ? 0 : 2);
  const programme = (u: string) => Number(programmeLink("", new URL(u)));
  const regional = (u: string) => Number(!!country && forCountry(new URL(u), country));
  return urls.map((u, i) => ({ u, i }))
    .sort((a, b) => rank(a.u) - rank(b.u) || programme(a.u) - programme(b.u) || regional(b.u) - regional(a.u) || a.i - b.i)
    .map((x) => x.u);
}

// What a site found from `seed` says it is: the names its pages and board gave, and the names its addresses carry.
function seenOn(seed: string, found: string, method: Method, trail: readonly TrailStep[]) {
  const hosts = [...new Set([seed, found].map(hostOf))];
  const labels = [nameFromLink(seed, { kind: "none" }), nameFromLink(found, method)];
  return { names: [...new Set(trail.flatMap((s) => s.names ?? []))], labels, hosts };
}

// Whether what a search led to is the company's. Two sites are refused whatever their pages are titled: one whose own
// name is the company's name and one more word (barqsystems.com for Barq), and an ATS board named for another company
// (the "tamara" board for Thmanyah, "MSquared" for iot squared) unless the company's own site links to it. A board is
// judged on its own pages, not on the page of the site that led to it.
function judge(name: string, seed: string, found: string, method: Method, trail: readonly TrailStep[]): { verdict: NameVerdict; seen: ReturnType<typeof seenOn> } {
  const seen = seenOn(seed, found, method, trail);
  const [seedHost, foundHost] = [hostOf(seed), hostOf(found)];
  if ([seedHost, foundHost].some((h) => !isAtsHost(h) && longerSite(name, siteName(h)))) return { verdict: "no", seen };
  if (!isAtsHost(foundHost)) return { verdict: nameVerdict(name, seen), seen };
  const ownSeed = !isAtsHost(seedHost) && nameVerdict(name, { names: [], labels: [nameFromLink(seed, { kind: "none" })] }) === "yes";
  if (ownSeed) return { verdict: nameVerdict(name, seen), seen };
  const slug = nameFromLink(found, method);
  const board = {
    names: [...new Set(trail.filter((s) => hostOf(s.url) === foundHost || siteOf(hostOf(s.url)) === siteOf(foundHost)).flatMap((s) => s.names ?? []))],
    labels: [slug], hosts: [foundHost],
  };
  // The organisation the board names counts first; then its slug; then its pages.
  const bySlug = nameVerdict(name, { names: board.names, labels: [] }) === "yes" ? "yes" : slug.includes(".") ? null : boardVerdict(name, slug);
  return { verdict: bySlug === "no" || bySlug === "yes" ? bySlug : nameVerdict(name, board), seen: board };
}

// A board that states the company's website says so next to the link, so a person can tell whose board it is.
async function withSite(d: Discovery, runner: Runner): Promise<Discovery> {
  // Workday portals are rendered by script, so the page itself states no website: no request is spent on it.
  if (d.method.kind !== "reader" || d.method.vendor === "workday" || !isAtsHost(new URL(d.method.url).hostname)) return d;
  const url = d.method.url;
  try {
    if ((await checkRobots(url, runner)).kind !== "allowed") return d;
    const site = statedWebsite((await runner.http(url, { headers: { "User-Agent": USER_AGENT, Accept: "text/html" }, timeoutMs: 15_000 })).html);
    return site ? { ...d, site } : d;
  } catch {
    return d;
  }
}

// Follows the links a person would from one page, noting the company's LinkedIn page on the way. `name` is the company's,
// for a search by name: a LinkedIn page that does not carry it is not noted.
async function crawl(seed: string, opts: DiscoverOptions, name?: string): Promise<Discovery> {
  const onLinkedIn = new LinkedInLinks();
  const d = await crawlDoors(seed, opts, onLinkedIn);
  const linkedin = onLinkedIn.best(name);
  return linkedin ? { ...d, linkedin } : d;
}

// The doors the pages the search read show, with the door links on the company's own sites and known job systems opened
// through `open`.
export function siteDoors(pages: readonly SeenPage[], method: Method, open: FindDoors["open"], skip?: (program: Program) => boolean, country: Country | null = EDITION): Promise<FoundDoors> {
  const sites = new Set(pages.map((p) => siteOf(new URL(p.finalUrl).hostname)));
  return findDoors({ pages, method, skip, open, country, allowed: (u) => sites.has(siteOf(u.hostname)) || isAtsHost(u.hostname) });
}

// The search for a job list, then the doors the pages it read show (doors.ts): a list found nowhere else may be behind
// an internship door, and a site with no list at all may only take a profile.
async function crawlDoors(seed: string, opts: DiscoverOptions, onLinkedIn: LinkedInLinks): Promise<Discovery> {
  const pages: SeenPage[] = [];
  const found = await crawlJobs(seed, opts, pages, onLinkedIn);
  if (pages.length === 0) return found;
  const { doors, undecided } = await siteDoors(pages, found.method, async (url) => {
    const out = await render(url, opts, () => true);
    // A door that opens on one job's posting is no door, unless the posting is the job system's talent community.
    return out.kind === "ok" && (!postingPage(out.html, out.finalUrl || url) || talentPosting(new URL(url))) ? { finalUrl: out.finalUrl || url, html: out.html } : null;
  }, opts.skip, countryIn(opts));
  // A list behind a door of the company's jobs stands in for the main list when the search found none.
  const list = found.method.kind === "none" ? doors.find((d) => d.how === "list" && d.program === "jobs") : undefined;
  const method: Method = list ? (matchUrl(list.url) ?? { kind: "list", url: list.url, vendor: null }) : found.method;
  return { ...found, method, doors, ...(undecided.length && { undecided }) };
}

// Follows the links a person would from one page until a job list or a reader turns up.
async function crawlJobs(seed: string, opts: DiscoverOptions, seenPages: SeenPage[], onLinkedIn: LinkedInLinks): Promise<Discovery> {
  const maxDepth = opts.maxDepth ?? MAX_DEPTH;
  const maxPages = opts.maxPages ?? MAX_PAGES;
  const count = opts.count ?? countReader;
  const country = countryIn(opts);
  const trail: TrailStep[] = [];
  const seeds = [seed];
  const sites = new Set(seeds.flatMap((s) => (URL.canParse(s) ? [siteOf(new URL(s).hostname)] : [])));

  // Pages by pageKey: a page that draws its session state into every link is one page however it is linked.
  const seen = new Set<string>();
  const queue: Queued[] = [];
  const enqueue = (q: Queued) => {
    if (seen.has(pageKey(q.url))) return;
    seen.add(pageKey(q.url));
    queue.push(q);
    queue.sort((a, b) => a.depth - b.depth || b.score - a.score);
  };

  // An empty reader is held back: the board may be empty today, or the reader
  // may not read this site's layout, in which case a job list wins. Its own
  // list page goes to the front of the next level.
  let emptyReader: SourceMethod | undefined;
  const settle = async (method: SourceMethod, step: TrailStep): Promise<boolean> => {
    if (method.kind === "list") return !accountPage(method.url);
    const n = await count(method);
    step.note = [step.note, n.kind === "ok" ? `${method.vendor} reader lists ${n.count}` : `${method.vendor} reader: ${n.message}`]
      .filter(Boolean).join("; ");
    if (n.kind === "ok" && n.company) step.names = [...(step.names ?? []), n.company];
    if (n.kind === "ok" && n.count > 0) return true;
    emptyReader ??= method;
    const page = listPage(method);
    if (page) enqueue({ url: page, depth: step.depth + 1, score: Number.MAX_SAFE_INTEGER });
    return false;
  };

  for (const url of seeds) {
    const m = matchUrl(url);
    if (m) {
      const step: TrailStep = { url, depth: 0, result: "matched", note: m.vendor ?? undefined };
      trail.push(step);
      if (await settle(m, step)) return { method: m, trail };
    }
    enqueue({ url, depth: 0, score: 0 });
  }

  // A captcha is noted and the search goes on: it may stand on a page off the way to the list (a form to report a fake
  // job offer). It is the answer only when no list turns up.
  let captcha: string | undefined;
  let pages = 0;
  while (queue.length && pages < maxPages) {
    const { url, depth } = queue.shift()!;
    pages++;
    // A page whose URL promises a list but shows no postings may fill them in
    // with JavaScript, so it climbs on too.
    // A page that says it lists no jobs is an answer as it is, and is not opened again in a browser.
    const out = await render(url, opts, (p) =>
      jobLinks(p.html, p.finalUrl).size > 0 || emptyStatement(p.html, p.rung !== "plain") !== null
      || (!LIST_URL.test(new URL(p.finalUrl).pathname) && candidates(p.html, p.finalUrl, sites, country).length > 0));
    if (out.kind !== "ok") {
      trail.push({ url, depth, result: out.kind, ...("rung" in out ? { rung: out.rung } : {}), note: note(out) });
      if (out.kind === "captcha") captcha ??= out.url;
      if (out.kind === "needs_visible") return { method: { kind: "none" }, trail, needsVisible: out.url };
      continue;
    }
    const finalUrl = out.finalUrl || url;
    seen.add(pageKey(finalUrl));
    if (depth === 0) sites.add(siteOf(new URL(finalUrl).hostname));
    const links = jobLinks(out.html, finalUrl).size;
    const names = pageNames(out.html);
    const step: TrailStep = {
      url, depth, result: "ok", rung: out.rung, jobLinks: links,
      ...(finalUrl !== url ? { note: `landed on ${finalUrl}` } : {}), ...(names.length ? { names } : {}),
    };
    trail.push(step);
    onLinkedIn.add(out.html);
    // One job's posting is no list and no door: only its links on to the careers page are followed. A posting on a job
    // board with a reader is that board's, which is the company's list. A news page or a fraud notice is only a way on,
    // whatever it holds.
    const posting = postingPage(out.html, finalUrl);
    const aside = !posting && offTopic(finalUrl);
    if (posting) step.posting = true;
    else if (aside) step.offTopic = true;
    else seenPages.push({ finalUrl, html: out.html });

    const here = aside ? null : (matchUrl(finalUrl) ?? matchPage(out.html, finalUrl));
    if (here && (!posting || here.kind === "reader") && !(emptyReader && sameMethod(here, emptyReader)) && (await settle(here, step))) return { method: here, trail };
    // One posting link makes a list only on a page whose URL says it is one:
    // elsewhere a lone match is usually an Apply button or a language switch.
    if (!posting && !aside && links >= (LIST_URL.test(new URL(finalUrl).pathname) ? 1 : 2)) {
      // A company page that lists its jobs as links to one ATS board is read through that board's reader, which knows
      // each job's title and place apart; the page's link text runs them together.
      const board = boardOfLinks(jobLinks(out.html, finalUrl));
      if (board && !(emptyReader && sameMethod(board, emptyReader))) {
        const boardStep: TrailStep = { url: board.url, depth: depth + 1, result: "matched", note: board.vendor };
        trail.push(boardStep);
        if (await settle(board, boardStep)) return { method: board, trail };
      }
      return { method: { kind: "list", url: finalUrl, vendor: here?.kind === "list" ? here.vendor : null }, trail };
    }
    // A page with no job on it that says it has none is the careers list, empty right now: it is kept as the list, so
    // every look reads this one page (and finds the jobs when they come) instead of crawling the site again. The home
    // page of a company says it only by chance, so there it counts only when the address or the host is a careers one.
    const said = links === 0 && !here && !posting && !aside ? emptyStatement(out.html, out.rung !== "plain") : null;
    if (said && (depth > 0 || careersLike(finalUrl) || candidates(out.html, finalUrl, sites, country).length === 0)) {
      step.empty = true;
      step.note = [step.note, `the page says: ${said}`].filter(Boolean).join("; ");
      return { method: { kind: "list", url: finalUrl, vendor: null }, trail };
    }
    if (depth >= maxDepth) continue;

    const next = posting
      ? candidates(withoutApply(out.html), finalUrl, sites, country).filter((c) => !underPosting(c.url, finalUrl))
      : candidates(out.html, finalUrl, sites, country);
    // A link to an ATS ends the search: a reader first, then one without; of each, the best link first, so a programme's
    // board comes after the main one.
    const matched = next.flatMap((c) => (seen.has(pageKey(c.url)) ? [] : [{ c, m: matchUrl(c.url) }]))
      .filter((x): x is { c: Candidate; m: SourceMethod } => x.m !== null)
      .sort((a, b) => Number(b.m.kind === "reader") - Number(a.m.kind === "reader") || b.c.score - a.c.score);
    for (const { c, m } of matched) {
      seen.add(pageKey(c.url));
      if (emptyReader && sameMethod(m, emptyReader)) continue;
      const linkStep: TrailStep = { url: c.url, depth: depth + 1, result: "matched", note: m.vendor ?? undefined };
      trail.push(linkStep);
      if (await settle(m, linkStep)) return { method: m, trail };
      // A sign-up page of the company's ATS is opened: its "View all jobs" button is the next hop.
      if (m.kind === "list") {
        seen.delete(pageKey(c.url));
        enqueue({ url: c.url, depth: depth + 1, score: Number.MAX_SAFE_INTEGER });
      }
    }
    for (const c of next) enqueue({ url: c.url, depth: depth + 1, score: c.score });
  }
  if (!emptyReader && captcha) return { method: { kind: "none" }, trail, captcha };
  return { method: emptyReader ?? { kind: "none" }, trail };
}

type ReaderMethod = Extract<SourceMethod, { kind: "reader" }>;

// The ATS board most of a page's job links go to, when a reader reads it, at the board's own address (the shortest
// part of a posting's URL that still names the board): "jobs.ashbyhq.com/LeanTech/8fbf…" is the board
// "jobs.ashbyhq.com/LeanTech". Null when the links go to the company's own site or to several boards.
export function boardOfLinks(links: Iterable<string>): ReaderMethod | null {
  const all = [...links];
  const boards = new Map<string, { method: ReaderMethod; n: number }>();
  for (const link of all) {
    const m = matchUrl(link);
    if (m?.kind !== "reader") continue;
    const key = `${m.vendor}:${m.board.toLowerCase()}`;
    const seen = boards.get(key);
    if (seen) seen.n++;
    else boards.set(key, { method: m, n: 1 });
  }
  const best = [...boards.values()].sort((a, b) => b.n - a.n)[0];
  if (!best || best.n * 2 <= all.length) return null;
  const u = new URL(best.method.url);
  const parts = u.pathname.split("/").filter(Boolean);
  for (let i = 1; i <= parts.length; i++) {
    const url = `${u.origin}/${parts.slice(0, i).join("/")}`;
    const m = matchUrl(url);
    if (m?.kind === "reader" && sameMethod(m, best.method)) return { ...m, url };
  }
  return best.method;
}

function note(out: Exclude<Outcome, { kind: "ok" }>): string {
  switch (out.kind) {
    case "captcha":
      return `${BLOCK_ERROR.captcha}${out.url}; open it and solve it yourself`;
    case "needs_visible":
      return needsVisibleError(out.url);
    case "robots_disallowed":
      return out.reason;
    case "robots_unconfirmed":
      return unconfirmedError(out.reason);
    case "blocked":
      return out.status ? `${out.reason} ${out.status}` : out.reason;
    case "error":
      return out.message;
  }
}

export function sameMethod(a: Method, b: Method): boolean {
  if (a.kind === "reader" && b.kind === "reader") return a.vendor === b.vendor && a.board.toLowerCase() === b.board.toLowerCase();
  if (a.kind === "list" && b.kind === "list") return a.url === b.url;
  return a.kind === b.kind;
}

// The next step for a company discovery could not place.
export function nextStep(company: string, d: Discovery): string {
  const captcha = captchaOf(d);
  if (captcha) return `${BLOCK_ERROR.captcha}${captcha}; open it and solve it yourself`;
  const visible = needsVisibleOf(d);
  if (visible) return needsVisibleError(visible);
  // An aggregator that lists the company's jobs shows it hires, though its page is no careers page.
  const aggregators = [...new Set(d.trail.filter((s) => s.result === "aggregator").map((s) => s.url))];
  const seen = aggregators.length ? `; jobs seen on ${aggregators.join(", ")}` : "";
  const unlike = d.trail.filter((s) => s.result === "name_unlike");
  if (unlike.length) {
    const sites = unlike.map((s) => `${new URL(s.url).hostname} (it calls itself ${(s.names ?? []).join(", ")})`).join("; ");
    return `${WRONG_SITE_ERROR}${company} found: the search led to ${sites}, which does not look like ${company}${seen}; give the careers link if you have it`;
  }
  const tried = d.trail.filter((s) => s.result !== "search" && s.result !== "aggregator").length;
  const only = d.linkedin ? `; its site links only to LinkedIn (${d.linkedin}), so it can be followed there` : "";
  // A page whose site's certificate is not valid was not read: a person's browser warns about it too.
  const cert = d.trail.find((s) => s.result === "error" && s.note?.startsWith(CERT_ERROR));
  const unsafe = cert ? `; ${new URL(cert.url).hostname} has a security certificate that is not valid, so its pages were not read` : "";
  return `${NO_LIST_ERROR}${company} after ${tried} page${tried === 1 ? "" : "s"}${seen}${only}${unsafe}; run /add-ats for ${company}`;
}

// The web search's result addresses, paced and parsed as the careers finder's (careers_web.ts). A refusal gives none.
export async function webSearch(query: string, runner: Runner): Promise<string[]> {
  const found = await searchWeb(query, runner);
  return found.kind === "results" ? found.urls.map((u) => u.url) : [];
}
