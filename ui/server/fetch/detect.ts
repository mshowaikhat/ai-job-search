// Page judgements shared by every ladder rung. Pure: HTML in, verdict out.
import { isAtsHost, matchUrl } from "../discover/ats.ts";
import { arabicPlace, canonicalPlace, countryName, joinPlaces } from "../text.ts";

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
// A job system's search that found nothing says so in a line of its own ("No Results Found", "لا توجد نتائج"). A plain
// page may hold that line before its script fills the list in, so it counts only on a page the browser rendered, and
// only as the whole line: a filter's search box says "No results found for ..." beside a full list.
const RENDERED_EMPTY: readonly RegExp[] = [
  /^(?:sorry,?\s*)?no\s+results\s+(?:were\s+)?found[.!]?$/i,
  /^(?:لا\s+توجد\s+نتائج|لم\s+يتم\s+العثور\s+على\s+(?:أي\s+)?نتائج)[.!]?$/,
];
const MAX_EMPTY_LINE = 160;
const LINE_BREAKS = /<\/?(?:p|div|li|ul|ol|tr|td|th|table|section|article|header|footer|main|aside|h[1-6]|dt|dd|dl|br|form|label|button)\b[^>]*>/gi;

// The line of the page that says it lists no jobs, or null when no line does. `rendered`: the page is the browser's.
export function emptyStatement(html: string, rendered = false): string | null {
  const lines = html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|noscript|template|svg)\b[\s\S]*?<\/\1\s*>/gi, " ")
    .replace(LINE_BREAKS, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;|&#160;/gi, " ")
    .split("\n")
    .map((l) => l.replace(/\s+/g, " ").trim());
  const says = rendered ? [...EMPTY_STATEMENTS, ...RENDERED_EMPTY] : EMPTY_STATEMENTS;
  return lines.find((l) => l.length > 0 && l.length <= MAX_EMPTY_LINE && says.some((re) => re.test(l))) ?? null;
}

// A row of a job list: the posting's address, its title, and the place the row states beside the title, when it states
// one.
export type JobAnchor = { url: string; title: string; place?: string };

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", "#39": "'", ndash: "–", mdash: "—" };
export const decodeHtml = (text: string) =>
  text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+\d*);/gi, (m, e: string) => {
    if (ENTITIES[e.toLowerCase()]) return ENTITIES[e.toLowerCase()]!;
    const code = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : e.startsWith("#") ? Number(e.slice(1)) : NaN;
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : m;
  });
// A job title as people read it: entities decoded until none is left, for a source that encoded its text twice
// ("R&amp;amp;D"). Every source's title passes here once, where it enters the app (jobAnchors, sources.ts toJob).
export function plainTitle(text: string): string {
  for (let next = decodeHtml(text); next !== text; next = decodeHtml(text)) text = next;
  return text;
}

// Words that are a whole link's text on careers pages and name no job: calls to action, the site's own navigation,
// sharing, signing in, a language, and the headings of a list's filters. Compared whole, in lower case with punctuation
// and arrows taken off, so a title that only holds one of them ("Search Engineer") is a title.
const NOT_TITLES = new Set([
  "apply", "apply now", "apply here", "apply online", "click here", "here", "more", "more info", "more details", "read more", "learn more",
  "see more", "see all", "show more", "load more", "view", "view job", "view jobs", "view details", "view more", "view all", "view all jobs",
  "see all jobs", "details", "job details", "see details", "search", "search jobs", "search all jobs", "job search", "find jobs", "find a job",
  "browse jobs", "all jobs", "jobs", "careers", "career", "open positions", "current openings", "vacancies", "my profile", "profile", "sign in",
  "log in", "login", "sign up", "register", "join our talent community", "join the talent community", "join talent community", "talent community",
  "join us", "share", "share this job", "email", "e-mail", "whatsapp", "facebook", "twitter", "x", "linkedin", "telegram", "print", "back",
  "next", "previous", "prev", "first", "last", "next page", "previous page", "home", "english", "arabic", "save", "save job", "refer a friend",
  "job alerts", "create job alert", "get job alerts", "contact us", "faq", "privacy policy", "cookies", "terms",
  "function", "location", "locations", "category", "categories", "department", "departments", "country", "city", "job family", "business unit",
  "team", "teams", "job type", "date posted", "sort by", "filter", "filters", "keyword", "keywords",
  "forgot your password", "forgot password", "reset password", "create an account", "create account", "create a profile",
  "قدم الآن", "تقدم الآن", "قدّم الآن", "تقدّم الآن", "التقديم", "قدم", "تقديم", "اضغط هنا", "انقر هنا", "المزيد", "اقرأ المزيد", "عرض المزيد",
  "عرض", "عرض التفاصيل", "التفاصيل", "جميع الوظائف", "كل الوظائف", "الوظائف", "ابحث عن وظيفة", "البحث عن وظائف", "بحث", "تسجيل الدخول",
  "الدخول", "ملفي", "حسابي", "التسجيل", "مشاركة", "شارك", "السابق", "التالي", "الرئيسية", "الصفحة الرئيسية", "العربية", "عربي", "الإنجليزية",
]);
const bare = (title: string) => title.toLowerCase().replace(/[\p{P}\p{S}]+/gu, " ").replace(/\s+/g, " ").trim();
// A list's own pages: the query keys a careers site pages by.
const PAGE_KEY = /page|offset|^start|^from$|^skip$|^p$|^pg$|^limit$|^size$|^rows$/i;
const IDS = /\d{3,}|[0-9a-f]{8}-[0-9a-f]{4}/gi;

// A link's words that ask the reader to act or point at more jobs, and name no one job: "Go to job", "Explore
// opportunities", "See all benefits", "Apply to opportunities in fixed networks".
const BUTTON = /^(?:go to|view|see|find|discover|explore|browse|learn|read|click|visit|meet|apply (?:now|here|online|today|to|for))\b|^(?:اذهب|انتقل|اكتشف|استكشف|تصفح|شاهد|اطلع|تعرف|اعرف)\s/i;
// A heading over jobs rather than one job: "OUR JOB OFFERS", "Engineering jobs", "Jobs in Riyadh", "الوظائف المتاحة".
const JOBS = String.raw`(?:jobs|job offers|job openings|vacancies|openings|opportunities|positions|careers|internships|roles)`;
const HEADING = new RegExp(
  String.raw`^(?:our|all|current|latest|open|new|available|featured|other|similar|more)\b.*\b${JOBS}$|^(?:\S+\s+){0,2}${JOBS}(?:\s+(?:in|at|for|with)\b.*)?$|^(?:وظائفنا|الوظائف\s+\S+|فرص\s+(?:العمل|وظيفية))$`,
  "i",
);
// A screen reader's note some lists add to each link's words.
const NEW_WINDOW = /\s*[(\[]?\s*opens? in (?:a )?new (?:window|tab)\s*[)\]]?\s*$/i;

// Parts of an address that are not a posting: signing in or making an account, and a site's articles.
const ACCOUNT = /^(?:log-?in|log-?on|sign-?in|sign-?up|register|registration|my-?profile|my-?account|forgot-?password)$/i;
const EDITORIAL = /^(?:blogs?|news|newsroom|articles?|stor(?:y|ies)|insights?|press|media|events?|podcasts?|webinars?|magazine)$/i;
// A list's own address: its last part names a list or a search, and nothing in it names one posting.
const LIST_PART = /(?:jobs|careers|vacancies|openings|positions|opportunities|search|results|listings?)$/i;
const POSTING_KEY = /^(?:id|jobid|job_id|jid|gh_jid|req|reqid|req_id|requisitionid|postingid|vacancyid|record|folderid|pid)$/i;
const ID_IN_PATH = /\d{3,}|[0-9a-f]{8}/i;
const parts = (u: URL) => u.pathname.split("/").filter(Boolean).map((p) => p.replace(/\.\w+$/, ""));

// The registrable name of a host without its suffix, near enough without a suffix list: careers.acme.com.sa, acme.jobs
// and jobs.acme.com are all "acme".
function siteName(host: string): string {
  const labels = host.toLowerCase().replace(/^www\./, "").split(".");
  const country = labels.length >= 3 && /^[a-z]{2}$/.test(labels.at(-1)!) && /^(?:com|co|net|org|gov|edu|ac|sch|med)$/.test(labels.at(-2)!);
  return labels.at(country ? -3 : -2) ?? host;
}
// Whether two hosts are one company's site: the same name, or one name that starts with the other (acme-jobs.com and
// careers.acme.com).
function sameSite(a: string, b: string): boolean {
  const [short, long] = [siteName(a), siteName(b)].sort((x, y) => x.length - y.length) as [string, string];
  return short === long || (short.length >= 4 && long.startsWith(short));
}

// Why a link on a job list at `listUrl` is not a posting, or null when nothing says so. The link's words name no job
// (a number, a call to action, navigation, a button, a heading, a filter's heading, a category with its count of jobs),
// or its address is not one posting's: another site that no job system's reader knows, a sign-in or an article, the
// list itself or another of its pages, a search or a filter of it, or a page whose only id is one the list's own
// address holds (a board named "Z360"). Whether its address has the list's postings' shape is judged with the others
// (jobAnchors).
export function notPosting({ url, title }: JobAnchor, listUrl: string): string | null {
  if (/^[\p{P}\p{S}\s]*[\d٠-٩]+[\p{P}\p{S}\s]*$/u.test(title)) return "a number";
  if (NOT_TITLES.has(bare(title))) return "a call to action or navigation";
  if (BUTTON.test(title)) return "a button";
  if (HEADING.test(title)) return "a heading";
  if (/\(\s*[\d٠-٩][\d٠-٩,]*\s*\)\s*$/.test(title)) return "a count of jobs";
  const [u, list] = [new URL(url), new URL(listUrl)];
  if (!sameSite(u.hostname, list.hostname) && !isAtsHost(u.hostname) && !matchUrl(url)) return "a link off the list's site";
  if (parts(u).some((p) => ACCOUNT.test(p))) return "a sign-in or account page";
  if (parts(u).some((p) => EDITORIAL.test(p)) || EDITORIAL.test(u.hostname.split(".")[0]!)) return "an article";
  if (u.host === list.host && u.pathname === list.pathname) {
    const keys = new Set([...u.searchParams.keys(), ...list.searchParams.keys()]);
    const changed = [...keys].filter((k) => u.searchParams.get(k) !== list.searchParams.get(k));
    if (changed.length > 0 && changed.every((k) => PAGE_KEY.test(k))) return "another page of the list";
  }
  const last = parts(u).at(-1);
  if (last && LIST_PART.test(last) && !ID_IN_PATH.test(u.pathname) && ![...u.searchParams.keys()].some((k) => POSTING_KEY.test(k))) return "a search or filter of a list";
  const own = (list.host + list.pathname).toLowerCase();
  const ids = (u.pathname + u.search).match(IDS) ?? [];
  if (ids.length > 0 && ids.every((id) => own.includes(id.toLowerCase()))) return "an id from the list's own address";
  return null;
}

// The shape of a posting's address, which the postings of one list share and its category, filter and navigation links
// do not: the host, then each part of the path as an id (`#`), a part that names jobs as written ("job", "JobDetail"),
// or any other words (`w`: a title, a place, a locale), then the query's keys bar tracking and language ones.
const ID_PART = /^[a-z]{0,4}[-_]?(?:\d{3,}|[0-9a-f]{8,}|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})(?:[-_](?:[a-z]{2}(?:[-_][a-z]{2})?|\d{1,3}))?$/i;
const JOBS_PART = /^(?:[a-z]+[-_]?)?(?:jobs?|careers?|vacanc(?:y|ies)|positions?|openings?|postings?|requisitions?|opportunit(?:y|ies))(?:[-_]?[a-z]+)?$/i;
const QUIET_KEY = /^(?:utm_\w+|source|src|ref|from|locale|lang|language|gclid|fbclid|mc_\w+)$/i;
function shapeOf(url: string): string {
  const u = new URL(url);
  const path = parts(u).map((p) => (ID_PART.test(p) ? "#" : JOBS_PART.test(p) ? p.toLowerCase() : "w"));
  const keys = [...new Set(u.searchParams.keys())].filter((k) => !QUIET_KEY.test(k)).sort();
  return `${u.hostname.replace(/^www\./, "")}/${path.join("/")}?${keys.join("&")}`;
}

// Words that name a role, in the languages careers pages are seen in, and endings that make one ("-ist", "-ian",
// "-eer", "-tor"; not "-ment", which names a department). A title of three words or more is taken for a role: a
// category or a department is a word or two ("Water", "Operations", "Information Technology").
const ROLES = new Set([
  "engineer", "manager", "analyst", "officer", "lead", "leader", "head", "chief", "director", "consultant", "advisor", "adviser",
  "coordinator", "assistant", "associate", "executive", "representative", "administrator", "supervisor", "developer", "designer",
  "architect", "scientist", "researcher", "intern", "internship", "trainee", "apprentice", "apprenticeship", "accountant", "auditor",
  "controller", "welder", "mechanic", "driver", "chef", "cook", "nurse", "physician", "doctor", "therapist", "teacher", "lecturer",
  "professor", "tutor", "clerk", "agent", "partner", "owner", "planner", "buyer", "merchandiser", "promoter", "inspector", "surveyor",
  "foreman", "fitter", "machinist", "programmer", "tester", "writer", "editor", "copywriter", "translator", "interpreter", "recruiter",
  "counsel", "lawyer", "attorney", "paralegal", "secretary", "receptionist", "guard", "steward", "attendant", "pilot", "captain",
  "worker", "helper", "handler", "picker", "packer", "colleague", "staff", "expert", "strategist", "artist", "producer", "coach",
  "trainer", "instructor", "fellow", "student", "volunteer", "president", "vp", "ceo", "cfo", "cto", "coo", "cio", "ciso", "operator",
  "labourer", "laborer", "plumber", "carpenter", "painter", "cleaner", "porter", "waiter", "waitress", "barista", "bartender", "host",
  "server", "cashier", "teller", "banker", "broker", "dealer", "trader", "underwriter", "actuary", "economist", "scheduler",
  "dispatcher", "estimator", "superintendent", "ambassador", "balancer", "specialist", "technician",
  "مهندس", "مهندسة", "مدير", "مديرة", "أخصائي", "اخصائي", "أخصائية", "اخصائية", "محاسب", "محاسبة", "فني", "فنية", "مشرف", "مشرفة", "محلل",
  "محللة", "مستشار", "مستشارة", "منسق", "منسقة", "مساعد", "مساعدة", "رئيس", "رئيسة", "مطور", "مطورة", "مصمم", "مصممة", "ممثل", "ممثلة",
  "موظف", "موظفة", "متدرب", "متدربة", "باحث", "باحثة", "سائق", "طبيب", "طبيبة", "ممرض", "ممرضة", "صيدلي", "صيدلانية", "كاتب", "مسؤول",
  "مسئول", "مسؤولة", "قائد", "خبير", "خبيرة", "مراجع", "مدقق", "أمين", "امين", "مندوب", "مندوبة", "بائع", "كاشير", "استشاري", "استشارية",
  "تنفيذي", "متخصص", "متخصصة", "معلم", "معلمة", "محامي", "مترجم", "مبرمج", "وكيل", "نائب", "عامل", "حارس",
]);
const ROLE_ENDING = /(?:ist|ian|eer|ant|eur|euse|tor|dor|ero|era|ista|ier|ière)$/;
const NOT_ROLES = new Set(["career", "sector", "plant"]);
function namesRole(title: string): boolean {
  const words = title.split(/\s+/).filter((w) => /\p{L}/u.test(w));
  if (words.length >= 3 || /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]{3}/u.test(title)) return true;
  return words.some((w) => {
    const word = w.toLowerCase().replace(/[^\p{L}]+/gu, "").replace(/^ال/, "");
    return ROLES.has(word) || (ROLE_ENDING.test(word) && !NOT_ROLES.has(word));
  });
}

// The name of the place a short text is, and nothing more: a country (its English name), a Saudi or Gulf city or region
// the app knows, or remote work. Null for anything else: "Saudi National" and "Houston Office" are no place.
export function placeName(text: string): string | null {
  const trimmed = text.trim();
  if (/^(?:remote|عن بعد)$/i.test(trimmed)) return "Remote";
  return countryName(trimmed) ?? canonicalPlace(trimmed) ?? (arabicPlace(trimmed) ? trimmed : null);
}

// The place a list row states beside its title ("Riyadh, Saudi Arabia", then a middle dot and "Full-time"; "Location: Dubai, UAE"): the
// first of the row's texts with a comma-separated part that is a place, as the row writes it. Null when none has one,
// so a row that names only a city the app does not know stays without a place.
function rowPlace(texts: readonly string[]): string | null {
  for (const text of texts) {
    for (const piece of text.replace(/^(?:job )?locations?\s*[:：]\s*/i, "").split(/\s[-–—]\s|[\xb7\u2022|]/)) {
      const named = piece.split(/\s*[,،]\s*/).map((p) => p.trim()).filter(Boolean);
      if (piece.length <= 80 && named.some((p) => placeName(p) !== null)) return named.join(", ");
    }
  }
  return null;
}

// A badge a list puts beside a posting's title to say it is no longer open. Compared whole, as NOT_TITLES are, so a
// title or a closing date that holds one of the words is no badge.
const CLOSED_BADGES = new Set([
  "position filled", "filled", "closed", "expired", "job closed", "position closed", "vacancy closed", "no longer available",
  "no longer accepting applications", "مغلقة", "مغلق", "منتهية", "تم شغل الوظيفة", "انتهى التقديم",
]);
// What follows a link up to the next link or the end of its list item, and no further than this.
const AFTER_LINK = 300;
const ITEM_END = /<a\b|<\/?(?:li|tr|article)\b/i;
const textsOf = (html: string) => html.split(/<[^>]*>/).map((c) => decodeHtml(c).replace(/\s+/g, " ").trim()).filter(Boolean);

// The texts right after a link, in the same list item.
function beside(html: string, from: number): string[] {
  const rest = html.slice(from, from + AFTER_LINK);
  const end = rest.search(ITEM_END);
  return textsOf(end < 0 ? rest : rest.slice(0, end));
}

type Row = JobAnchor & { closed: boolean };

// The postings a rendered job list links to, titled by each link's visible text, with the place its row states. A URL
// keeps its first non-empty title; a posting with none is dropped, and so is a link that is not a posting (notPosting)
// and one the list marks as closed beside its title. A posting also has to look like the list's others: the links are
// grouped by the shape of their address, and two or more that share a shape go when fewer than half their titles name
// a role, so a list's categories and departments go even when their addresses carry ids. One such link alone is left
// to its own page (fill.ts): an internship list may name its one posting by its field. When the list has a shape that
// three postings or more share, a link alone in a shape of its own goes too.
export function jobAnchors(html: string, baseUrl: string): JobAnchor[] {
  const rows = new Map<string, Row>();
  for (const m of html.matchAll(/<a\b[^>]*\bhref=["']([^"'#][^"']*)["'][^>]*>([\s\S]*?)<\/a\s*>/gi)) {
    const url = jobUrl(m[1]!, baseUrl);
    if (!url) continue;
    const row = rows.get(url) ?? { url, title: "", closed: false };
    const after = beside(html, m.index + m[0].length);
    const title = plainTitle(visibleText(m[2]!)).replace(NEW_WINDOW, "").trim();
    // The same title and address again is the same job in another place: a list may have one row for each.
    const again = row.title !== "" && title === row.title;
    if (!row.title) row.title = title;
    // The link's own texts after its first (a card that wraps the title and its details), then the ones after it.
    if (!row.place || again) row.place = joinPlaces([row.place, rowPlace([...textsOf(m[2]!).slice(1), ...after])]) ?? undefined;
    if (after.some((c) => CLOSED_BADGES.has(bare(c)))) row.closed = true;
    rows.set(url, row);
  }
  const kept = [...rows.values()].filter((r) => r.title && !r.closed && !notPosting(r, baseUrl));
  const shapes = Map.groupBy(kept, (r) => shapeOf(r.url));
  const labels = (group: readonly Row[]) => group.length >= 2 && group.filter((r) => namesRole(r.title)).length * 2 < group.length;
  const postings = [...shapes.values()].filter((group) => !labels(group));
  const shared = Math.max(0, ...postings.map((g) => g.length)) >= 3;
  const keep = new Set(postings.filter((g) => !shared || g.length > 1).flat());
  return kept.filter((r) => keep.has(r)).map(({ url, title, place }) => ({ url, title, ...(place && { place }) }));
}

// Words on a control that sends an application, in the languages careers pages are seen in.
export const APPLY = /\bapply\b|\bapplication\b|\bpostuler\b|\bbewerb|\bcandidat|\baplicar\b|\bsolicitar\b|قدم|تقدم|التقديم/i;
const FILTERS = /\bfilters?\b|تصفية/i;

// Whether a page offers a way to apply: a link or button whose words or attributes are an application (not a list's
// "Apply filters"), or a form that posts one.
export function applyPath(html: string): boolean {
  for (const [, , attrs, inner] of html.matchAll(/<(a|button)\b([^>]*)>([\s\S]*?)<\/\1\s*>/gi)) {
    const words = `${visibleText(inner!)} ${attrs}`;
    if (APPLY.test(words) && !FILTERS.test(words)) return true;
  }
  return /<(?:form|input)\b[^>]*\b(?:action|value)=["'][^"']*(?:apply|application|candidat)[^"']*["']/i.test(html);
}
