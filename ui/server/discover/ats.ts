// Which ATS a URL or a rendered page belongs to. Readers come from the
// ats-search portal CLI, loaded at runtime so its looser tsconfig stays its own,
// and typed here by the little this module uses.
import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";

// How refresh reads one followed company. `reader`: an ats-search reader and its
// board, with a careers URL that the CLI's own detection maps to them. `list`:
// a page of job links read through the ladder; `vendor` names an ATS that has no
// reader. `none`: discovery found nothing, so the company needs attention.
export type SourceMethod =
  | { kind: "reader"; vendor: string; board: string; url: string }
  | { kind: "list"; url: string; vendor: string | null };

export type Method = SourceMethod | { kind: "none" };

type Reader = { vendor: string; list(board: string): Promise<{ company?: string | null }[] | null>; size?(board: string): Promise<number | null> };
type Detect = (url: string) => { reader: Reader; board: string } | null;

// The readers folder's detect(), loaded again when the folder changes: a reader /add-ats writes while the app runs is
// used from the next discovery on, with no restart. A changed index.ts is loaded anew, and with it any reader file it
// imports for the first time; a reader file already loaded keeps its first version until the app restarts.
export async function readersIn(dir: string) {
  const index = join(dir, "index.ts");
  const stamp = () => readdirSync(dir).map((f) => `${f}:${statSync(join(dir, f)).mtimeMs}`).sort().join("|");
  const load = async (version: string): Promise<Detect> => {
    const mod: unknown = await import(version ? `${index}?v=${encodeURIComponent(version)}` : index);
    if (typeof (mod as { detect?: unknown }).detect !== "function") throw new Error(`${index} exports no detect()`);
    return (mod as { detect: Detect }).detect;
  };
  let loaded = stamp();
  let detect = await load("");
  return {
    detect: (url: string) => detect(url),
    async refresh(): Promise<void> {
      const now = stamp();
      if (now === loaded) return;
      detect = await load(now);
      loaded = now;
    },
  };
}

const readers = await readersIn(join(import.meta.dir, "..", "..", "..", ".agents", "skills", "ats-search", "cli", "src", "readers"));
const detectReader: Detect = readers.detect;
export const refreshReaders = readers.refresh;

// ATS hosts with no reader yet. A link here is the company's job list, read
// through the ladder until /add-ats writes a reader for it.
const NO_READER: readonly { vendor: string; host: RegExp }[] = [
  { vendor: "brassring", host: /(?:^|\.)brassring\.com$/ },
  // SuccessFactors' own hosts; robots.txt disallows them, so the reader skips them.
  { vendor: "successfactors", host: /^career[\w-]*\.(?:successfactors\.(?:com|eu)|sapsf\.(?:com|eu|cn)|hr\.cloud\.sap)$/ },
  { vendor: "taleo", host: /\.taleo\.net$/ },
  { vendor: "eightfold", host: /\.eightfold\.ai$/ },
  { vendor: "talentera", host: /(?:^|\.)talentera\.com$/ },
  { vendor: "icims", host: /\.icims\.com$/ },
];

// Hosts discovery may follow off the company's own site: every ATS above plus
// those with readers, which may embed a board under a host detection rejects.
const ATS_HOSTS = [
  ...NO_READER.map((n) => n.host),
  /(?:^|\.)greenhouse\.io$/,
  /(?:^|\.)workable\.com$/,
  /(?:^|\.)smartrecruiters\.com$/,
  /(?:^|\.)pinpointhq\.com$/,
  /\.oraclecloud\.com$/,
  /(?:^|\.)lever\.co$/,
  /(?:^|\.)ashbyhq\.com$/,
  /(?:^|\.)breezy\.hr$/,
  /(?:^|\.)recruitee\.com$/,
  /(?:^|\.)teamtailor\.com$/,
  /(?:^|\.)rippling\.com$/,
  // Workday has a reader (ats-search): tenant hosts, and myworkdaysite.com, which hosts the portals of companies with no
  // tenant host of their own (wd3.myworkdaysite.com/recruiting/<company>/<site>).
  /\.myworkday(?:jobs|site)\.com$/,
];

export const isAtsHost = (host: string): boolean => ATS_HOSTS.some((re) => re.test(host.toLowerCase()));

function parse(url: string): URL | null {
  try {
    return new URL(url);
  } catch {
    return null;
  }
}

const TRACKING = /^(?:utm_\w+|ref|source|gclid|fbclid|mc_\w+)$/i;

// A recruiting vendor's own advertising, not a company's careers page: a "powered by" link a careers site carries
// (`utm_campaign=powered_by_talentera`), or the vendor's home page, however it is tagged. A company's board or tenant
// host (acme.talentera.com) is not.
export function isVendorMarketing(url: string): boolean {
  const u = parse(url);
  if (!u) return false;
  if ([...u.searchParams].some(([k, v]) => /^utm_campaign$/i.test(k) && /^powered[\s_-]*by/i.test(v))) return true;
  const host = u.hostname.toLowerCase().replace(/^www\./, "");
  const home = (u.pathname === "/" || u.pathname === "") && [...u.searchParams.keys()].every((k) => TRACKING.test(k));
  return home && isAtsHost(host) && host.split(".").length <= 2;
}

export function matchUrl(url: string): SourceMethod | null {
  if (isVendorMarketing(url)) return null;
  const found = detectReader(url);
  if (found) return { kind: "reader", vendor: found.reader.vendor, board: found.board, url };
  // A bare ATS host is its sign-in or landing page, never a company's list.
  const u = parse(url);
  if (!u || (u.pathname === "/" && !u.search)) return null;
  const ats = NO_READER.find((n) => n.host.test(u.hostname.toLowerCase()));
  return ats ? { kind: "list", url, vendor: ats.vendor } : null;
}

// Parts of a careers host that name no company.
const GENERIC = /^(?:www|careers?\d*|jobs?|job-boards|boards|apply|join|work|hire|recruit(?:ing|ment)?)$/i;
const SLUG = /^[a-z][a-z_-]*$/i;
const asWords = (slug: string) =>
  slug.replace(/([a-z])([A-Z])/g, "$1 $2").split(/[-_\s]+/).filter(Boolean).map((w) => w[0]!.toUpperCase() + w.slice(1)).join(" ");

// A name for a company the user gave only a careers link for, so its row never reads as a jobs site's host: the
// board's name where a reader knows it ("DeliveryHero" reads Delivery Hero), on another shared jobs site the
// company's part of the address, and on the company's own site that site's name ("careers.sample.sa" reads Sample).
// The host itself when none of those is a word.
export function nameFromLink(url: string, method: Method): string {
  const u = new URL(url), labels = u.hostname.split(".");
  if (method.kind === "reader" && SLUG.test(method.board)) return asWords(method.board);
  const own = isAtsHost(u.hostname)
    ? labels.length > 2 && !GENERIC.test(labels[0]!) ? labels[0]! : u.pathname.split("/").find(Boolean) ?? ""
    : labels.find((l) => !GENERIC.test(l)) ?? "";
  return SLUG.test(own) ? asWords(own) : u.hostname;
}

// The company website a board's page states for its company, as a host ("fathomhealth.com"): Ashby embeds it as
// `publicWebsite` in the page's data. Null when the page states none.
export function statedWebsite(html: string): string | null {
  const url = /publicWebsite\\?"\s*:\s*\\?"(https?:[^"\\]+)/.exec(html)?.[1];
  return url && URL.canParse(url) ? new URL(url).hostname.replace(/^www\./, "") : null;
}

// The site number an Oracle candidate experience page carries in its settings (`siteNumber=CX_1`), whatever name its
// address gives the site.
export const oracleSiteNumber = (html: string): string | null => /site_?number["']?\s*[:=]\s*["']?(CX_\d+)/i.exec(html)?.[1] ?? null;

// The company an Elevatus career portal names in its page data (`portalLayout.company_uuid.id`), on a page that loads
// Elevatus's files: its jobs are cards with buttons, no links, and its API answers only for that company.
const elevatusCompany = (html: string): string | null =>
  /\belevatus\.io\b/.test(html) && html.includes('"portalLayout"')
    ? (/"company_uuid"\s*:\s*\{\s*"id"\s*:\s*"([0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})"/i.exec(html)?.[1]?.toLowerCase() ?? null)
    : null;

// The board a page names in its own markup when its address does not. A SuccessFactors career site names its tenant in
// every page's `j2w.init` settings; the reader takes it as `?company=`. An Oracle site addressed by name
// (/sites/Acme/jobs) names its number; the reader takes the address with the number (/sites/CX_1/jobs). An Elevatus
// portal names its company id; the reader takes it as `?company_uuid=` on the portal's jobs page.
export function matchPage(html: string, pageUrl: string): SourceMethod | null {
  const page = parse(pageUrl);
  if (!page) return null;
  const company = /["']ssoCompanyId["']\s*:\s*["']([A-Za-z0-9_-]+)["']/.exec(html)?.[1];
  const site = oracleSiteNumber(html);
  const named = /^(\/hcmUI\/CandidateExperience\/[^/]+\/sites\/)[^/]+/;
  const elevatus = elevatusCompany(html);
  const url = company ? `${page.origin}/?company=${company}`
    : site && named.test(page.pathname) ? `${page.origin}${page.pathname.replace(named, `$1${site}`)}`
    : elevatus ? `${page.origin}/jobs?company_uuid=${elevatus}`
    : null;
  const found = url ? detectReader(url) : null;
  return found ? { kind: "reader", vendor: found.reader.vendor, board: found.board, url: url! } : null;
}

// The page where a person sees the board's jobs, for a reader that lists none:
// a SuccessFactors search page may fill its rows in with JavaScript or use a
// layout the reader does not parse.
export function listPage(method: Extract<SourceMethod, { kind: "reader" }>): string | null {
  return method.vendor === "successfactors" ? `${new URL(method.url).origin}/search/?q=&locationsearch=` : null;
}

// How many postings the reader lists on the board, and the company the board names where it names one, or the error
// it met.
export type ReaderCount = { kind: "ok"; count: number; company?: string | null } | { kind: "error"; message: string };

export async function countReader(method: Extract<SourceMethod, { kind: "reader" }>): Promise<ReaderCount> {
  const found = detectReader(method.url);
  if (!found) return { kind: "error", message: `no reader detects ${method.url}` };
  try {
    // A reader that filters its list (Workday keeps Saudi Arabia) states the board's own size: a board with jobs
    // elsewhere is a board with jobs.
    if (found.reader.size) {
      const size = await found.reader.size(found.board);
      return size === null ? { kind: "error", message: "board not found" } : { kind: "ok", count: size };
    }
    const postings = await found.reader.list(found.board);
    if (postings === null) return { kind: "error", message: "board not found" };
    return { kind: "ok", count: postings.length, company: postings.find((p) => p.company)?.company ?? null };
  } catch (e) {
    return { kind: "error", message: e instanceof Error ? e.message : String(e) };
  }
}
