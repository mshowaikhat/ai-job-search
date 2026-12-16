// A company's LinkedIn page, as its own site links to it. Discovery reads the pages of a careers search anyway, so it
// notes the LinkedIn company links on them: the page is stored with the company (`linkedin_url`), and a careers page
// that links only to LinkedIn is reported as that, not as "no careers page" (Sirar by stc, center3).
import { linkedinCompanySlug, linkedinPage } from "../companies.ts";
import { nameKey } from "../text.ts";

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
    for (const [, href] of html.matchAll(/\bhref\s*=\s*["']([^"']+)["']/gi)) {
      const url = href!.replace(/&amp;/g, "&");
      const slug = linkedinCompanySlug(url);
      if (!slug) continue;
      const jobs = /^\/company\/[^/?#]+\/jobs(?:\/|$)/i.test(new URL(url).pathname);
      const had = this.seen.get(slug);
      if (had) {
        had.n++;
        had.jobs ||= jobs;
      } else this.seen.set(slug, { slug, jobs, n: 1, order: this.seen.size });
    }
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
