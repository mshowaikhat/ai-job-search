// A company's LinkedIn page, as its own site links to it. Discovery reads the pages of a careers search anyway, so it
// notes the LinkedIn company links on them: the page is stored with the company (`linkedin_url`), and a careers page
// that links only to LinkedIn is reported as that, not as "no careers page" (Sirar by stc, center3).
//
// A company followed before that has no page stored gets one the same way after a check (fillLinkedInPages): its careers
// page, then its site's home, are read for a LinkedIn page that carries its name.
import { fillLinkedInUrl, linkedinCompanySlug, linkedinPage, type Company } from "../companies.ts";
import { linkedinPageLook, setLinkedInPageLook, type PageLook, type Store } from "../db/index.ts";
import { nameKey } from "../text.ts";
import { isAtsHost } from "./ats.ts";
import type { Web } from "./careers_check.ts";

type Seen = { slug: string; jobs: boolean; n: number; order: number };

const letters = (text: string) => text.replace(/[^\p{L}\p{N}]/gu, "");

// Whether a LinkedIn page's slug carries the company's name, whole or as its first letters ("falconledger",
// "falcon-ledger-sa" and "falconl" for Falcon Ledger): a page whose slug does not is some other company's.
export function slugCarriesName(slug: string, name: string): boolean {
  const key = letters(nameKey(name));
  return letters(slug).includes(key) || (letters(slug).length >= 4 && key.startsWith(letters(slug)));
}

// The LinkedIn company links of the pages one crawl read.
export class LinkedInLinks {
  private readonly seen = new Map<string, Seen>();

  // Notes every link to a LinkedIn company page in `html`. A link to the page's jobs (linkedin.com/company/x/jobs/)
  // is the strongest sign that the company posts its jobs there.
  add(html: string): void {
    for (const [, href] of html.matchAll(/\bhref\s*=\s*["']([^"']+)["']/gi)) this.link(href!.replace(/&amp;/g, "&"));
  }

  // Notes one link, if it goes to a LinkedIn company page.
  link(url: string): void {
    const slug = linkedinCompanySlug(url);
    if (!slug) return;
    const jobs = /^\/company\/[^/?#]+\/jobs(?:\/|$)/i.test(new URL(url).pathname);
    const had = this.seen.get(slug);
    if (had) {
      had.n++;
      had.jobs ||= jobs;
    } else this.seen.set(slug, { slug, jobs, n: 1, order: this.seen.size });
  }

  // The company's own page among them: the one linked to its jobs, else the one linked most often, else the first.
  // For a company searched by name, a page whose slug does not carry the name is some other company's (a parent's or a
  // partner's logo in a footer) and is left out.
  best(name?: string): string | null {
    const mine = [...this.seen.values()].filter((s) => !name || slugCarriesName(s.slug, name));
    const [found] = mine.sort((a, b) => Number(b.jobs) - Number(a.jobs) || b.n - a.n || a.order - b.order);
    return found ? linkedinPage(found.slug) : null;
  }
}

// A followed company with no LinkedIn page stored is looked for one on its own site after a check, up to FILL_PER_CHECK
// companies a check, through the careers finder's web (careers_web.ts liveWeb: robots.txt first, one request at a time per
// host, 1.5 s apart). Its careers page is read, then its site's home unless that is a job system's. A page found that
// carries the company's name or an alias is stored (companies.ts fillLinkedInUrl, which never replaces a stored page).
// Each look is kept (db linkedin_page_looks), so a look that found nothing is not made at every check: it is made again
// when the careers link changes, or once RETRY_DAYS of its outcome have passed. Companies never looked at go first.
// Only a company LinkedIn reads: with a careers page, and not turned off for LinkedIn.
export const FILL_PER_CHECK = 5;
export const RETRY_DAYS: Record<PageLook["outcome"], number> = { found: 0, none: 30, unread: 7 };
const DAY_MS = 86_400_000;

export type Fill = { filled: { name: string; url: string }[]; looked: number; left: number; pages: number };

const isRead = (status: string) => /^[23]\d\d\b/.test(status);

export async function fillLinkedInPages(
  store: Store, path: string, followed: readonly Company[], web: Pick<Web, "page">, { limit = FILL_PER_CHECK, now = new Date(), go = () => true }: { limit?: number; now?: Date; go?: () => boolean } = {},
): Promise<Fill> {
  const due = followed.flatMap((c) => {
    if (c.careersUrl === null || c.linkedinUrl || c.linkedinOff) return [];
    const look = linkedinPageLook(store, c.name);
    if (look && look.url === c.careersUrl && now.getTime() - Date.parse(look.lookedAt) < RETRY_DAYS[look.outcome] * DAY_MS) return [];
    return [{ company: c as Company & { careersUrl: string }, at: look && look.url === c.careersUrl ? look.lookedAt : "" }];
  }).sort((a, b) => a.at.localeCompare(b.at));
  const fill: Fill = { filled: [], looked: 0, left: due.length, pages: 0 };
  for (const { company } of due.slice(0, limit)) {
    if (!go()) break;
    const links = new LinkedInLinks();
    const names = [company.name, ...company.aliases];
    const found = () => names.map((n) => links.best(n)).find((p) => p !== null) ?? null;
    const home = new URL("/", company.careersUrl).href;
    const urls = home === company.careersUrl || isAtsHost(new URL(home).hostname) ? [company.careersUrl] : [company.careersUrl, home];
    let anyRead = false;
    for (const url of urls) {
      if (found()) break;
      const page = await web.page(url, false).catch(() => null);
      if (!page || !isRead(page.status)) continue;
      anyRead = true;
      fill.pages++;
      for (const [, href] of page.linkedin ?? []) links.link(href);
    }
    const page = found();
    fill.looked++;
    fill.left--;
    setLinkedInPageLook(store, company.name, { url: company.careersUrl, outcome: page ? "found" : anyRead ? "none" : "unread" }, now.toISOString());
    if (!page) continue;
    const stored = fillLinkedInUrl(path, company.name, page);
    if (stored.ok && !stored.company.linkedinUrl) fill.filled.push({ name: company.name, url: page });
  }
  return fill;
}

export const describeFill = (f: Fill): string =>
  `${f.filled.length} filled (${f.filled.map((x) => `${x.name}: ${x.url}`).join(", ") || "none"}), ${f.looked} looked at, ${f.left} left, ${f.pages} pages read`;
