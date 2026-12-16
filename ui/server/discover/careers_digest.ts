// What the careers finder (careers.ts) knows of one page: a digest the script builds from the HTML, the same for the
// AI to read and for the check to judge. Page text in it is the site's own words: untrusted, never a reason to trust.
import { emptyStatement, isJobUrl, jobLinks, visibleText } from "../fetch/detect.ts";
import { isAtsHost } from "./ats.ts";

// What a job-system reader answered for an address: how many postings it lists and the company the board names, or
// what stopped it ("unreadable" when it could not read the board, never an empty board).
export type ReaderAnswer = { vendor: string; board: string; count?: number; company?: string | null; error?: string };

export type Digest = {
  url: string;
  // Where the request landed after redirects.
  final: string;
  host: string;
  // "200" when it was read; otherwise why not ("http 404", "robots disallowed", "host limit", ...).
  status: string;
  rung?: "plain" | "headless";
  title?: string;
  siteName?: string;
  headings?: string[];
  text?: string;
  textLen?: number;
  // [link words, address], job words first.
  links?: [string, string][];
  postingLinks?: number;
  postingSamples?: string[];
  forms?: { action: string; fields: string[] }[];
  embedded?: string[];
  totals?: string[];
  emptyStatement?: string | null;
  jsonLdPostings?: number;
  reader?: ReaderAnswer | null;
  // The page whose link led here, "search" for a search result, "name guess", "crawl", or null.
  linkedFrom?: string | null;
  // The registrable domains of every address anywhere in the raw page, scripts and JSON included.
  outDomains?: string[];
  // An Oracle candidate-experience site number the page's settings name.
  oracleSite?: string | null;
  // [link words, address] of its links to a LinkedIn company page, which `links` leaves out with the other social sites.
  linkedin?: [string, string][];
};

const clean = (s: string) =>
  s.replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();
const JOBWORD = /job|career|vacanc|opening|opportunit|position|recruit|talent|join|hiring|apply|وظ|توظيف|مهن/i;
const NOISE = /^(?:mailto|tel|javascript):|\.(?:pdf|jpe?g|png|gif|svg|webp|mp4|zip|docx?)(?:[?#]|$)|(?:facebook|twitter|x|instagram|youtube|tiktok|snapchat|linkedin)\.com/i;
const TOTALS = /(\d[\d,.]*)\s*(?:open\s+)?(?:jobs?|results?|openings?|positions?|vacanc\w+|roles?|opportunit\w+|وظيفة|وظائف|نتيجة)\b|(?:of|من)\s+(\d[\d,]*)\s*(?:jobs?|results?)?/gi;
export const ORACLE_SITE = /site_?number["']?\s*[:=]\s*["']?(CX_\d+)/i;

export function digestHtml(html: string, finalUrl: string): Omit<Digest, "url" | "status" | "linkedFrom" | "reader"> {
  const title = clean(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? "").slice(0, 150);
  const siteName = /<meta[^>]+property=["']og:site_name["'][^>]+content=["']([^"']+)/i.exec(html)?.[1] ?? undefined;
  const body = html.replace(/<(script|style|noscript|template|svg)\b[\s\S]*?<\/\1\s*>/gi, " ");
  const headings = [...body.matchAll(/<h[1-3][^>]*>([\s\S]*?)<\/h[1-3]>/gi)].map((m) => clean(m[1]!)).filter(Boolean).slice(0, 12).map((h) => h.slice(0, 100));
  const text = visibleText(html).replace(/\s+/g, " ").trim();
  const seen = new Set<string>();
  const links: [string, string][] = [];
  const linkedin: [string, string][] = [];
  for (const m of body.matchAll(/<a\b[^>]*?href\s*=\s*["']([^"'#][^"']*)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    let href: string;
    try {
      href = new URL(m[1]!.replace(/&amp;/g, "&"), finalUrl).href;
    } catch {
      continue;
    }
    if (!/^https?:/.test(href) || seen.has(href)) continue;
    seen.add(href);
    if (/^https?:\/\/(?:[a-z]{2,3}\.|www\.)?linkedin\.com\/company\//i.test(href)) linkedin.push([clean(m[2]!).slice(0, 60), href]);
    if (NOISE.test(href)) continue;
    links.push([clean(m[2]!).slice(0, 60), href]);
  }
  const jobby = ([t, h]: [string, string]) => JOBWORD.test(t) || JOBWORD.test(new URL(h).pathname) || isAtsHost(new URL(h).hostname);
  const ranked = [...links.filter(jobby), ...links.filter((l) => !jobby(l))];
  const forms: { action: string; fields: string[] }[] = [];
  for (const f of html.matchAll(/<form\b([^>]*)>([\s\S]*?)<\/form>/gi)) {
    const method = /method\s*=\s*["']?(\w+)/i.exec(f[1]!)?.[1]?.toLowerCase() ?? "get";
    if (method !== "get" || /type\s*=\s*["']?password/i.test(f[2]!)) continue;
    let action = finalUrl;
    try {
      action = new URL((/action\s*=\s*["']([^"']*)["']/i.exec(f[1]!)?.[1] ?? "").replace(/&amp;/g, "&") || finalUrl, finalUrl).href;
    } catch {}
    const fields = [...f[2]!.matchAll(/<(input|select)\b[^>]*name\s*=\s*["']([^"']+)["'][^>]*>/gi)].map((x) => x[2]!).slice(0, 8);
    if (fields.length) forms.push({ action, fields });
  }
  const embedded: string[] = [];
  for (const m of html.matchAll(/"(?:totalCount|total|jobCount|totalJobs|numberOfJobs|totalResults|hits|facets?|locations?)"\s*:\s*(\d+|\[[^\]]{0,160})/g)) {
    if (embedded.length >= 4) break;
    embedded.push(m[0].slice(0, 160));
  }
  const posting = [...jobLinks(html, finalUrl)];
  return {
    final: finalUrl,
    host: new URL(finalUrl).host,
    title,
    siteName,
    headings,
    text: text.slice(0, 1200),
    textLen: text.length,
    links: ranked.slice(0, 40),
    postingLinks: posting.length,
    postingSamples: posting.slice(0, 3),
    forms: forms.slice(0, 3),
    embedded,
    totals: [...new Set([...text.matchAll(TOTALS)].map((m) => m[0]))].slice(0, 5),
    emptyStatement: emptyStatement(html),
    jsonLdPostings: (html.match(/"@type"\s*:\s*"JobPosting"/g) ?? []).length,
    outDomains: outDomains(html),
    oracleSite: ORACLE_SITE.exec(html)?.[1] ?? null,
    linkedin: linkedin.slice(0, 10),
  };
}

// Web addresses and mailto links alike: a careers page whose contact address is on the company's domain names it.
function outDomains(html: string): string[] {
  const out = new Set<string>();
  for (const m of html.replace(/\\\//g, "/").matchAll(/(?:https?:\/\/|\bmailto:[a-z0-9._%+-]+@)([a-z0-9-]+(?:\.[a-z0-9-]+)+)/gi)) {
    out.add(regDomain(m[1]!));
    if (out.size >= 300) break;
  }
  return [...out];
}

// ---------- names and addresses ----------

const LEGAL = /\b(?:company|co|inc|ltd|llc|plc|group|holding|holdings|corporation|corp|cooperative|insurance|the|sa|ag|se|gmbh|bank)\b/gi;
export const nameTokens = (name: string): string[] =>
  name.toLowerCase().replace(/[^a-z0-9؀-ۿ ]+/g, " ").split(/\s+/).filter((w) => w.length > 1);
export const hostLabels = (host: string) => host.toLowerCase().split(/[.-]/).filter(Boolean);
// The registrable domain: careers.acme.com.sa is acme.com.sa.
export const regDomain = (host: string) => {
  const p = host.toLowerCase().replace(/^www\./, "").split(".");
  return p.length > 2 && /^(?:com|co|net|org|gov|edu)$/.test(p[p.length - 2]!) ? p.slice(-3).join(".") : p.slice(-2).join(".");
};
export const hostOf = (url: string) => new URL(url).host.toLowerCase();

// Does a page name the company: every word of its name, legal words aside, in its title, site name, first headings,
// the board's own company name or its host's labels.
export function namesCompany(d: Pick<Digest, "host" | "title" | "siteName" | "headings" | "reader">, name: string): boolean {
  const core = nameTokens(name.replace(LEGAL, " "));
  const toks = core.length ? core : nameTokens(name);
  const hay = [d.title, d.siteName, ...(d.headings ?? []).slice(0, 3), d.reader?.company].join(" ").toLowerCase();
  const labels = hostLabels(d.host);
  if (labels.includes(toks.join(""))) return true;
  return toks.every((t) => new RegExp(`(^|[^a-z0-9])${t}([^a-z0-9]|$)`).test(hay) || labels.includes(t));
}

// An address compared without its scheme, "www.", a trailing slash or case.
export const norm = (u: string | null | undefined): string => {
  if (!u) return "";
  try {
    const x = new URL(u);
    return (x.host.replace(/^www\./, "") + x.pathname.replace(/\/+$/, "") + x.search).toLowerCase();
  } catch {
    return u.toLowerCase();
  }
};

// One posting, not a list: the app's job-link rule, less the list and search pages it also matches.
export const onePosting = (url: string) => {
  if (!isJobUrl(url)) return false;
  const u = new URL(url);
  return !/\/(?:jobs|search[^/]*|careers?|viewalljobs|job-search[^/]*)\/?$/i.test(u.pathname) && !/JobSchPG/i.test(u.search);
};

// The country domains a company in the user's country may use, and the words that place a page there.
export const COUNTRIES: Record<string, { tlds: string[]; words: RegExp }> = {
  "Saudi Arabia": { tlds: ["com", "com.sa", "sa"], words: /saudi|\bksa\b|riyadh|jeddah|dammam|السعودي|الرياض|المملكة/i },
  "United Kingdom": { tlds: ["com", "co.uk"], words: /united kingdom|\buk\b|london|england|britain/i },
  Germany: { tlds: ["com", "de"], words: /germany|deutschland|berlin|munich|münchen|hamburg/i },
  "United Arab Emirates": { tlds: ["com", "ae"], words: /emirates|\buae\b|dubai|abu dhabi|الإمارات|دبي/i },
  Netherlands: { tlds: ["com", "nl"], words: /netherlands|nederland|amsterdam|dutch/i },
};
