// Job aggregators: sites that list other companies' jobs. A job or a company profile on one is never the company's own
// careers page, so discovery never returns one as a careersUrl. It may say the company hires ("jobs seen on sabbar.com").
const HOSTS = [
  "sabbar.com", "careercorner.ai", "bayt.com", "indeed.com", "glassdoor.com", "naukrigulf.com", "levels.fyi", "wuzzuf.net",
  "gulftalent.com", "monstergulf.com", "tanqeeb.com",
];

// The aggregator a URL is on, or null. LinkedIn is one only for its job pages: a company page is its own thing.
export function aggregatorOf(url: string): string | null {
  if (!URL.canParse(url)) return null;
  const u = new URL(url);
  const host = u.hostname.toLowerCase().replace(/^www\./, "");
  if (/(?:^|\.)linkedin\.com$/.test(host)) return /^\/(?:jobs|comm\/jobs)(?:\/|$)/.test(u.pathname) ? "linkedin.com" : null;
  return HOSTS.find((h) => host === h || host.endsWith(`.${h}`)) ?? null;
}
