// Page judgements shared by every ladder rung. Pure: HTML in, verdict out.

export type Page = { status: number | null; finalUrl: string; html: string };

export type BlockReason = "status" | "waf" | "thin";

export type Verdict =
  | { kind: "ok" }
  | { kind: "captcha" }
  // A check the page runs in the background, which a real browser passes with nothing for a person to do.
  | { kind: "needs_visible" }
  | { kind: "blocked"; reason: BlockReason; status?: number }
  | { kind: "error"; message: string };

export const BLOCK_STATUSES: ReadonlySet<number> = new Set([401, 403, 429, 503]);

// Below this many characters of visible text a page holds no listing: an empty
// SPA shell, a bare WAF reply or an interstitial.
export const MIN_TEXT = 200;

const WAF_PAGES: readonly RegExp[] = [
  /Access Denied[\s\S]{0,600}Reference\s*#/i, // Akamai
  /Request unsuccessful\. Incapsula incident ID/i, // Imperva
  /The requested URL was rejected\. Please consult with your administrator/i, // F5 ASM
  /Sorry, you have been blocked/i, // Cloudflare 1020
  /<title>\s*Attention Required! \| Cloudflare\s*<\/title>/i,
  /Request blocked\.[\s\S]{0,400}cloudfront/i, // AWS WAF on CloudFront
  /Web Page Blocked!?/i, // FortiWeb / FortiGuard
];

// A widget or page that asks a person to act: press and hold, a checkbox, an image grid. Cloudflare's challenge-platform
// script alone is not here: it rides along on ordinary Cloudflare pages.
const INTERACTIVE_PAGES: readonly RegExp[] = [
  /\bpx-captcha\b/, // PerimeterX "press and hold"
  /captcha-delivery\.com/, // DataDome
];

// A check the site runs while the page loads. A real browser passes it by itself, and a request that is not one is
// turned away, so the page reads as blocked in the background and loads at once in a window a person can see. The app
// never solves a check, and this kind has nothing to solve.
const BACKGROUND_PAGES: readonly RegExp[] = [
  /cf_chl_opt/, // Cloudflare's managed and non-interactive challenge page
  /<title>\s*Just a moment\.\.\.\s*<\/title>/i,
];
const BACKGROUND_TEXT = /checking (?:your browser|if the site connection is secure)|verifying you are human/i;
// Asks the person: "Verify you are human" with a box to tick.
const HUMAN_CHECK_TEXT = /verify (?:that )?you are (?:a )?human/i;
// Whole class tokens only: invisible reCAPTCHA adds a hidden `g-recaptcha-response` textarea.
const WIDGET_CLASS = /<[a-z]+\b[^>]*\bclass=["'](?:[^"']*\s)?(?:g-recaptcha|h-captcha|cf-turnstile)(?=[\s"'])[^>]*>/gi;
// A Turnstile widget that shows nothing until Cloudflare decides a person has to act.
const QUIET_TURNSTILE = /\bcf-turnstile\b[^>]*\bdata-(?:size=["']invisible["']|appearance=["'](?:interaction-only|execute)["'])/i;
const IFRAME_SRC = /<iframe\b[^>]*\bsrc=["']([^"']+)["']/gi;
const SCRIPT_SRC = /<script\b[^>]*\bsrc=["']([^"']*(?:recaptcha|hcaptcha|turnstile)[^"']*)["']/i;
// Turnstile loaded for the page's own code to start: nothing shows until that code asks for it.
const EXPLICIT_TURNSTILE = /turnstile[^"']*[?&]render=explicit/i;

export function visibleText(html: string): string {
  return html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|noscript|template|svg)\b[\s\S]*?<\/\1\s*>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;|&#160;/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

// An invisible reCAPTCHA v3 / hCaptcha badge sits on many normal pages and
// asks nothing of the user, so it does not count.
function visibleChallengeFrame(src: string): boolean {
  if (/recaptcha\/(?:api2|enterprise)\/anchor/.test(src)) return !/size=invisible/.test(src);
  if (/hcaptcha\.com/.test(src)) return /frame=checkbox/.test(src);
  return /challenges\.cloudflare\.com/.test(src);
}

// A page with this much text of its own is a page, not a gate: a job page that holds the whole posting also carries a
// reCAPTCHA widget for its hidden sign-in or apply form (careers.alrajhibank.com.sa does), and asks nothing of a reader.
// A gate holds a line or two. Only the widgets are judged by this: a challenge script or a "verify you are human" line
// is a gate whatever else the page says.
const GATE_TEXT = 1500;

// `background`: the page runs a check by itself. `interactive`: the page asks a person to act, which only a person
// does. Null when the page runs no check.
export type Challenge = "background" | "interactive";

export function challengeOf(html: string): Challenge | null {
  if (INTERACTIVE_PAGES.some((re) => re.test(html))) return "interactive";
  const text = visibleText(html);
  if (BACKGROUND_PAGES.some((re) => re.test(html)) || BACKGROUND_TEXT.test(text)) return "background";
  if (HUMAN_CHECK_TEXT.test(text)) return "interactive";
  if (text.length < GATE_TEXT) {
    for (const [tag] of html.matchAll(WIDGET_CLASS)) {
      if (QUIET_TURNSTILE.test(tag)) return "background";
      if (!/data-size=["']invisible["']/i.test(tag)) return "interactive";
    }
    for (const [, src] of html.matchAll(IFRAME_SRC)) {
      if (src && visibleChallengeFrame(src)) return "interactive";
    }
  }
  // A captcha script on a page with nothing else on it is the challenge itself, unless it is Turnstile in explicit
  // mode: the page's code starts that when it needs it, so on an app shell it asks nothing yet.
  const script = SCRIPT_SRC.exec(html)?.[1];
  if (!script || text.length >= MIN_TEXT) return null;
  return EXPLICIT_TURNSTILE.test(script) ? "background" : "interactive";
}

export const hasCaptcha = (html: string): boolean => challengeOf(html) !== null;

export function isWafPage(html: string): boolean {
  return WAF_PAGES.some((re) => re.test(html));
}

// A check first: Cloudflare and DataDome serve their challenges with a 403.
export function judgePage(page: Page): Verdict {
  const challenge = challengeOf(page.html);
  if (challenge === "interactive") return { kind: "captcha" };
  if (challenge === "background") return { kind: "needs_visible" };
  if (page.status !== null && BLOCK_STATUSES.has(page.status)) return { kind: "blocked", reason: "status", status: page.status };
  if (page.status !== null && (page.status < 200 || page.status > 299)) return { kind: "error", message: `HTTP ${page.status}` };
  if (isWafPage(page.html)) return { kind: "blocked", reason: "waf" };
  if (visibleText(page.html).length < MIN_TEXT) return { kind: "blocked", reason: "thin" };
  return { kind: "ok" };
}

const JOB_WORD = /job|vacanc|position|requisition|opening|posting|career/i;
const JOB_ID = /\d{3,}|[0-9a-f]{8}-[0-9a-f]{4}/i;
const JOBS_HOST = /^(?:jobs?|careers?)\./i;
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

// A link to a single posting: the URL names a job and carries an id. Listing
// pages, filters and "why work here" pages have the word but no id, so they drop out.
// A jobs host may keep the word out of the path (jobs.ashbyhq.com/<company>/<uuid>,
// jobs.lever.co/<company>/<uuid>): there the host names the job and the path carries a full id.
export function jobUrl(href: string, baseUrl: string): string | null {
  let u: URL;
  try {
    u = new URL(href.replace(/&amp;/g, "&"), baseUrl);
  } catch {
    return null;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  const tail = u.pathname + u.search;
  const named = JOB_WORD.test(tail) ? JOB_ID.test(tail) : JOBS_HOST.test(u.hostname) && UUID.test(u.pathname);
  return named ? u.origin + tail : null;
}

export const isJobUrl = (url: string): boolean => jobUrl(url, url) !== null;

export function jobLinks(html: string, baseUrl: string): Set<string> {
  const seen = new Set<string>();
  for (const [, href] of html.matchAll(/<a\b[^>]*\bhref=["']([^"'#][^"']*)["']/gi)) {
    const url = jobUrl(href!, baseUrl);
    if (url) seen.add(url);
  }
  return seen;
}

// A careers page that says, in a line of its own, that it has no jobs ("Sorry, no posted jobs yet", "لا توجد وظائف
// حاليا"). It is a list that is empty right now, not a page with no list. The words are the ones seen on careers pages in
// English and Arabic; a line must be short, so a sentence in a long paragraph ("we have no vacancies in Dubai, but...")
// does not count, and the caller only asks of a page with no job links on it.
const THING = String.raw`(?:jobs?|positions?|vacanc(?:y|ies)|openings?|roles?|opportunit(?:y|ies)|postings?)`;
const EMPTY_STATEMENTS: readonly RegExp[] = [
  new RegExp(String.raw`\bno\s+(?:posted|open|current|available|active|advertised|published|matching)\s+${THING}\b`, "i"),
  new RegExp(String.raw`\bno\s+${THING}\s+(?:are\s+|is\s+)?(?:posted|available|open|listed|found|currently|at the moment|right now|yet)\b`, "i"),
  /\bno\s+vacanc(?:y|ies)\b/i,
  new RegExp(String.raw`\b(?:there\s+are|we\s+have|we\s+currently\s+have|currently)\s+no\s+(?:open\s+)?${THING}\b`, "i"),
  new RegExp(String.raw`\bwe\s+(?:do\s+not|don['’]t)\s+have\s+any\s+(?:open\s+)?${THING}\b`, "i"),
  /لا\s+(?:توجد|يوجد|تتوفر|يتوفر)\s+(?:حال[يى]ً?ا\s+|حاليًا\s+)?(?:أي\s+|اي\s+)?(?:وظائف|وظيفة|شواغر|فرص)/,
];
const MAX_EMPTY_LINE = 160;
const LINE_BREAKS = /<\/?(?:p|div|li|ul|ol|tr|td|th|table|section|article|header|footer|main|aside|h[1-6]|dt|dd|dl|br|form|label|button)\b[^>]*>/gi;

// The line of the page that says it lists no jobs, or null when no line does.
export function emptyStatement(html: string): string | null {
  const lines = html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|noscript|template|svg)\b[\s\S]*?<\/\1\s*>/gi, " ")
    .replace(LINE_BREAKS, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;|&#160;/gi, " ")
    .split("\n")
    .map((l) => l.replace(/\s+/g, " ").trim());
  return lines.find((l) => l.length > 0 && l.length <= MAX_EMPTY_LINE && EMPTY_STATEMENTS.some((re) => re.test(l))) ?? null;
}

export type JobAnchor = { url: string; title: string };

// The postings a rendered job list links to, titled by each link's visible
// text. A URL keeps its first non-empty title; a posting with none is dropped.
export function jobAnchors(html: string, baseUrl: string): JobAnchor[] {
  const found = new Map<string, string>();
  for (const [, href, inner] of html.matchAll(/<a\b[^>]*\bhref=["']([^"'#][^"']*)["'][^>]*>([\s\S]*?)<\/a\s*>/gi)) {
    const url = jobUrl(href!, baseUrl);
    if (url && !found.get(url)) found.set(url, visibleText(inner!));
  }
  return [...found].filter(([, title]) => title).map(([url, title]) => ({ url, title }));
}
