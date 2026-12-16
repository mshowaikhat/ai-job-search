// Reading a job list page by page. A careers page shows the first 10 or 20 jobs and leaves the rest behind a "next"
// link, a page number or a button; read once, it looks like a company with exactly 10 jobs. Here the list is followed:
// the page's own next links first, then the page number in the address when the page says it lists more than it showed.
// A page that adds no new job ends the climb, so a site that ignores the number costs one extra read.
import { emptyStatement, jobAnchors, jobLinks, visibleText, type JobAnchor } from "./detect.ts";
import { readPage, type PageRead, type ReadHow, type ReadOptions } from "./read.ts";
import type { Outcome, Rung } from "./ladder.ts";

// Pages read after the first, and the time they may take together. A list longer than this is read in part, and says so.
export const MAX_PAGES = 20;
export const PAGES_BUDGET_MS = 150_000;
// Page sizes careers sites round to: a list of exactly this many, with no stated total, may be a page and not the board.
const ROUND = new Set([10, 12, 15, 20, 25, 30, 50, 100]);

const ARABIC_DIGITS = /[٠-٩]/g;
const asciiDigits = (s: string) => s.replace(ARABIC_DIGITS, (d) => String(d.charCodeAt(0) - 0x0660));

const TOTALS: readonly RegExp[] = [
  /\b(?:we found|found|showing|displaying|total of)\s+(\d[\d,]*)\s+(?:jobs?|results?|vacanc\w+|positions?|openings?|opportunit\w+|roles?)/i,
  /\b(\d[\d,]*)\s+(?:jobs?|results?|vacancies|positions|openings|opportunities)\s+(?:found|available|match\w*)/i,
  /\b\d+\s*(?:-|–|to)\s*\d+\s+of\s+(\d[\d,]*)/i,
  /\bof\s+(\d[\d,]*)\s+(?:jobs?|results?|vacancies|positions|openings)/i,
  /تم العثور على\s*(\d[\d,]*)\s*وظيف/,
];

// How many jobs a page says its list holds, from its words ("We found 25 jobs", "1 - 10 of 42 results"); null when it
// states none.
export function claimedTotal(html: string): number | null {
  const text = asciiDigits(visibleText(html));
  for (const re of TOTALS) {
    const n = Number(re.exec(text)?.[1]?.replace(/,/g, ""));
    if (Number.isInteger(n) && n > 0 && n <= 20_000) return n;
  }
  return null;
}

const NEXT_WORDS = /^(?:next(?: page)?|more|older|التالي|التالية|›|»|>|→)$/i;
const attr = (tag: string, name: string) => new RegExp(`\\b${name}\\s*=\\s*["']([^"']*)["']`, "i").exec(tag)?.[1];
const PAGE_PARAMS = ["page", "pageno", "page_no", "pagenumber", "pg", "p"] as const;

function resolve(href: string | undefined, base: string): URL | null {
  if (!href || /^(?:#|javascript:|mailto:|tel:)/i.test(href)) return null;
  try {
    const u = new URL(href.replace(/&amp;/g, "&"), base);
    u.hash = "";
    return u.protocol === "http:" || u.protocol === "https:" ? u : null;
  } catch {
    return null;
  }
}

// The number of the page a URL asks for: the first of PAGE_PARAMS it carries, else 1.
function pageOf(url: URL): { param: string; n: number } | null {
  for (const key of PAGE_PARAMS) {
    const v = url.searchParams.get(key);
    if (v !== null && /^\d+$/.test(v)) return { param: key, n: Number(v) };
  }
  return null;
}

// Where the next page of a list may be, best first. `claimedMore`: the page says it lists more than it has shown,
// which is what allows a guessed address (the same URL with the next page number).
export function nextPages(html: string, pageUrl: string, claimedMore: boolean): string[] {
  const current = new URL(pageUrl);
  const here = pageOf(current)?.n ?? 1;
  const out: string[] = [];
  const add = (u: URL | null) => {
    if (!u || u.href === current.href || out.includes(u.href)) return;
    // Only the same site's own pages: a "next" off the company's site is an advert.
    if (u.hostname.replace(/^www\./, "") !== current.hostname.replace(/^www\./, "")) return;
    out.push(u.href);
  };
  // 1. The page says which is next.
  for (const [tag] of html.matchAll(/<(?:link|a)\b[^>]*\brel=["'][^"']*\bnext\b[^"']*["'][^>]*>/gi)) add(resolve(attr(tag, "href"), pageUrl));
  // 2. A link worded as the next page.
  for (const [, tag, inner] of html.matchAll(/<(a\b[^>]*)>([\s\S]*?)<\/a\s*>/gi)) {
    const words = `${visibleText(inner!)}`.trim();
    const label = attr(tag!, "aria-label") ?? attr(tag!, "title") ?? "";
    if (NEXT_WORDS.test(words) || /\bnext\b|التالي/i.test(label)) add(resolve(attr(tag!, "href"), pageUrl));
  }
  // 3. A numbered link to the page after this one, on this list.
  const numbered: { n: number; url: URL }[] = [];
  for (const [, href] of html.matchAll(/<a\b[^>]*\bhref=["']([^"'#][^"']*)["']/gi)) {
    const u = resolve(href, pageUrl);
    const p = u && pageOf(u);
    if (u && p && u.pathname === current.pathname && p.n > here) numbered.push({ n: p.n, url: u });
  }
  numbered.sort((a, b) => a.n - b.n);
  if (numbered[0]) add(numbered[0].url);
  // 4. A guess, only when the page itself says there is more: the same address one page on.
  if (claimedMore && out.length === 0) {
    const p = pageOf(current);
    const guess = new URL(current.href);
    guess.searchParams.set(p?.param ?? "page", String(here + 1));
    add(guess);
  }
  return out;
}

// The address whose page numbers a list page may be asked for. A careers site on Bayt's Talentera lists its jobs at
// /<lang>/job-search-results/, and its robots.txt disallows that address with any query, so the page numbers cannot be
// asked there. The same list, of every place, is at /<lang>/international/jobs/, which robots.txt allows and which
// takes ?page=N. Any other page's own address.
const TALENTERA_LIST = /^\/([a-z]{2})\/job-search-results\/$/;
export function pagedAddress(pageUrl: string, html: string): string {
  const u = new URL(pageUrl);
  const lang = TALENTERA_LIST.exec(u.pathname)?.[1];
  if (!lang || !/\.b8cdn\.com\/|a Product of Bayt\.com/i.test(html)) return pageUrl;
  return new URL(`/${lang}/international/jobs/${u.search}`, u).href;
}

export type ListRead = {
  outcome: Outcome;
  anchors: JobAnchor[];
  // The rung that held the first page's list; null when none did.
  found: Rung | null;
  how: ReadHow;
};

// A page is a complete answer when it lists jobs, or says it lists none: a plain page that states it is empty is not
// opened again in a browser on every look.
const hasJobs = (page: { html: string; finalUrl: string }) => jobLinks(page.html, page.finalUrl).size > 0;
const emptySaid = (page: { html: string; rung: Rung }) => emptyStatement(page.html, page.rung !== "plain") !== null;
const answers = (page: { html: string; finalUrl: string; rung: Rung }) => hasJobs(page) || emptySaid(page);

// `keepQuery`: the list's address carries a filter (place_filter.ts), and a site may link its next page without it, so
// each next page gets back the fields of the first page's query it lacks.
export type ListOptions = Omit<ReadOptions, "worth"> & { maxPages?: number; budgetMs?: number; now?: () => number; keepQuery?: boolean };

// The next page's address with the fields of `first`'s query it lacks.
function withQuery(next: string, first: string): string {
  const u = new URL(next);
  for (const [k, v] of new URL(first).searchParams) if (!u.searchParams.has(k)) u.searchParams.append(k, v);
  return u.href;
}

// Reads a job list: the first page through the ladder, then every next page at the rung that worked for the first.
export async function readList(url: string, opts: ListOptions): Promise<ListRead> {
  const { maxPages = MAX_PAGES, budgetMs = PAGES_BUDGET_MS, now = Date.now, keepQuery = false, ...read } = opts;
  const first = await readPage(url, { ...read, worth: answers });
  const how: ReadHow = { ...first.how, pages: 1, claimed: null, capped: null };
  if (first.outcome.kind !== "ok") return { outcome: first.outcome, anchors: [], found: first.found, how };

  const all = new Map<string, JobAnchor>();
  const take = (page: Extract<Outcome, { kind: "ok" }>): number => {
    let fresh = 0;
    for (const a of jobAnchors(page.html, page.finalUrl)) {
      if (all.has(a.url)) continue;
      all.set(a.url, a);
      fresh++;
    }
    return fresh;
  };
  take(first.outcome);
  // A page that lists no job and says so is an empty list, with nothing after it to read.
  if (all.size === 0 && emptySaid(first.outcome)) return { outcome: first.outcome, anchors: [], found: first.found, how: { ...how, empty: true } };
  how.claimed = claimedTotal(first.outcome.html);
  const started = now();
  const seenPages = new Set([first.outcome.finalUrl]);
  let page: Extract<Outcome, { kind: "ok" }> = first.outcome;
  // The rung that worked for the first page reads the others; a page that fails there ends the list, with what it has.
  const start = first.found ?? undefined;
  // A company's read in a check whose time is up keeps the pages it has (refresh.ts).
  const stopped = () => read.runner.read?.signal.aborted === true;
  while (how.pages! < maxPages && first.found) {
    if (how.claimed !== null && all.size >= how.claimed) break;
    if (now() - started > budgetMs || stopped()) break;
    const candidates = nextPages(page.html, pagedAddress(page.finalUrl, page.html), how.claimed !== null && all.size < how.claimed)
      .map((u) => (keepQuery ? withQuery(u, url) : u))
      .filter((u) => !seenPages.has(u));
    let advanced = false;
    for (const next of candidates) {
      seenPages.add(next);
      const read2: PageRead = await readPage(next, { ...read, start, worth: hasJobs });
      if (read2.outcome.kind !== "ok" || !read2.found) continue;
      if (take(read2.outcome) > 0) {
        page = read2.outcome;
        how.pages!++;
        advanced = true;
        break;
      }
    }
    if (!advanced) break;
  }
  // The list may be longer than what was read: the page says so, or the page budget or the read's time ran out while
  // more pages were left.
  const more = how.claimed !== null ? all.size < how.claimed : how.pages! >= maxPages || now() - started > budgetMs || stopped();
  if (more) how.capped = "partial";
  // A list of exactly a page's worth, with no way found to a second page and no stated total, may be one page of many.
  if (how.capped === null && how.pages === 1 && how.claimed === null && ROUND.has(all.size)) how.capped = "round";
  return { outcome: first.outcome, anchors: [...all.values()], found: first.found, how };
}
