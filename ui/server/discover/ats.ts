// Which ATS a URL or a rendered page belongs to. Readers come from the
// ats-search portal CLI, loaded at runtime so its looser tsconfig stays its own;
// the shapes it hands back are checked here, at the boundary.
import { join } from "node:path";

// How refresh reads one followed company. `reader`: an ats-search reader and its
// board, with a careers URL that the CLI's own detection maps to them. `list`:
// a page of job links read through the ladder; `vendor` names an ATS that has no
// reader. `none`: discovery found nothing, so the company needs attention.
export type SourceMethod =
  | { kind: "reader"; vendor: string; board: string; url: string }
  | { kind: "list"; url: string; vendor: string | null };

export type Method = SourceMethod | { kind: "none" };

type ReaderPosting = { title: string; url: string; location: string | null; date: string | null };
type Reader = { vendor: string; list(board: string): Promise<ReaderPosting[] | null> };
type Detect = (url: string) => { reader: Reader; board: string } | null;

const READERS = join(import.meta.dir, "..", "..", "..", ".agents", "skills", "ats-search", "cli", "src", "readers", "index.ts");
const mod: unknown = await import(READERS);
if (typeof (mod as { detect?: unknown }).detect !== "function") throw new Error(`${READERS} exports no detect()`);
const detectReader = (mod as { detect: Detect }).detect;

// ATS hosts with no reader yet. A link here is the company's job list, read
// through the ladder until /add-ats writes a reader for it.
const NO_READER: readonly { vendor: string; host: RegExp }[] = [
  { vendor: "brassring", host: /(?:^|\.)brassring\.com$/ },
  // SuccessFactors' own hosts; robots.txt disallows them, so the reader skips them.
  { vendor: "successfactors", host: /^career[\w-]*\.(?:successfactors\.(?:com|eu)|sapsf\.(?:com|eu|cn)|hr\.cloud\.sap)$/ },
  { vendor: "workday", host: /\.myworkdayjobs\.com$/ },
  { vendor: "taleo", host: /\.taleo\.net$/ },
  { vendor: "eightfold", host: /\.eightfold\.ai$/ },
  { vendor: "talentera", host: /(?:^|\.)talentera\.com$/ },
  { vendor: "lever", host: /^jobs\.lever\.co$/ },
  { vendor: "ashby", host: /^jobs\.ashbyhq\.com$/ },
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
  return ats ? { kind: "list", url, vendor: ats.vendor } : null;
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
