// Which ATS a URL or a rendered page belongs to. Readers come from the
// ats-search portal CLI, loaded at runtime so its looser tsconfig stays its own,
// and typed here by the little this module uses.
import { join } from "node:path";

// How refresh reads one followed company. `reader`: an ats-search reader and its
// board, with a careers URL that the CLI's own detection maps to them. `list`:
// a page of job links read through the ladder; `vendor` names an ATS that has no
// reader. `none`: discovery found nothing, so the company needs attention.
export type SourceMethod =
  | { kind: "reader"; vendor: string; board: string; url: string }
  | { kind: "list"; url: string; vendor: string | null };

export type Method = SourceMethod | { kind: "none" };

type Reader = { vendor: string; list(board: string): Promise<unknown[] | null> };
type Detect = (url: string) => { reader: Reader; board: string } | null;

const READERS = join(import.meta.dir, "..", "..", "..", ".agents", "skills", "ats-search", "cli", "src", "readers", "index.ts");
const mod: unknown = await import(READERS);
if (typeof (mod as { detect?: unknown }).detect !== "function") throw new Error(`${READERS} exports no detect()`);
const detectReader = (mod as { detect: Detect }).detect;

// ATS hosts with no reader yet. A link here is the company's job list, read
// through the ladder until /add-ats writes a reader for it.
// `boardParts`: how many parts of the path name the company's list; anything after them is one posting.
const NO_READER: readonly { vendor: string; host: RegExp; boardParts?: number }[] = [
  { vendor: "brassring", host: /(?:^|\.)brassring\.com$/ },
  // SuccessFactors' own hosts; robots.txt disallows them, so the reader skips them.
  { vendor: "successfactors", host: /^career[\w-]*\.(?:successfactors\.(?:com|eu)|sapsf\.(?:com|eu|cn)|hr\.cloud\.sap)$/ },
  { vendor: "workday", host: /\.myworkdayjobs\.com$/ },
  { vendor: "taleo", host: /\.taleo\.net$/ },
  { vendor: "eightfold", host: /\.eightfold\.ai$/ },
  { vendor: "talentera", host: /(?:^|\.)talentera\.com$/ },
  { vendor: "lever", host: /^jobs\.lever\.co$/, boardParts: 1 },
  { vendor: "ashby", host: /^jobs\.ashbyhq\.com$/, boardParts: 1 },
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
];

export const isAtsHost = (host: string): boolean => ATS_HOSTS.some((re) => re.test(host.toLowerCase()));

function parse(url: string): URL | null {
  try {
    return new URL(url);
  } catch {
    return null;
  }
}

export function matchUrl(url: string): SourceMethod | null {
  const found = detectReader(url);
  if (found) return { kind: "reader", vendor: found.reader.vendor, board: found.board, url };
  // A bare ATS host is its sign-in or landing page, never a company's list.
  const u = parse(url);
  if (!u || (u.pathname === "/" && !u.search)) return null;
  const ats = NO_READER.find((n) => n.host.test(u.hostname.toLowerCase()));
  if (!ats) return null;
  // A link to one posting (a search result often is one) stands for the company's whole list.
  const list = ats.boardParts ? `${u.origin}/${u.pathname.split("/").filter(Boolean).slice(0, ats.boardParts).join("/")}` : url;
  return { kind: "list", url: list, vendor: ats.vendor };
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

// A SuccessFactors career site names its tenant in every page's `j2w.init`
// settings, though its URLs carry none. The reader takes it as `?company=`.
export function matchPage(html: string, pageUrl: string): SourceMethod | null {
  const company = /["']ssoCompanyId["']\s*:\s*["']([A-Za-z0-9_-]+)["']/.exec(html)?.[1];
  const page = parse(pageUrl);
  if (!company || !page) return null;
  const url = `${page.origin}/?company=${company}`;
  const found = detectReader(url);
  return found ? { kind: "reader", vendor: found.reader.vendor, board: found.board, url } : null;
}

// The page where a person sees the board's jobs, for a reader that lists none:
// a SuccessFactors search page may fill its rows in with JavaScript or use a
// layout the reader does not parse.
export function listPage(method: Extract<SourceMethod, { kind: "reader" }>): string | null {
  return method.vendor === "successfactors" ? `${new URL(method.url).origin}/search/?q=&locationsearch=` : null;
}

// How many postings the reader lists on the board, or the error it met.
export type ReaderCount = { kind: "ok"; count: number } | { kind: "error"; message: string };

export async function countReader(method: Extract<SourceMethod, { kind: "reader" }>): Promise<ReaderCount> {
  const found = detectReader(method.url);
  if (!found) return { kind: "error", message: `no reader detects ${method.url}` };
  try {
    const postings = await found.reader.list(found.board);
    return postings === null ? { kind: "error", message: "board not found" } : { kind: "ok", count: postings.length };
  } catch (e) {
    return { kind: "error", message: e instanceof Error ? e.message : String(e) };
  }
}
