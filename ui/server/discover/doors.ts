// Doors of a careers site. A careers page can show several: the jobs, an internship door, a graduate programme door, a
// "future opportunities" door. Discovery records each one it finds. A door is a list of jobs (read like the main list),
// a form or a mailbox where a person registers interest (a task for the person, done once by hand), or a door the person
// said no to (noted, never opened). No AI here: the words are the ones seen on careers pages in English and Arabic, and
// what they leave open is handed back as undecided (judge.ts asks the person's AI about those once, at follow time).
import { emptyStatement, isJobUrl, jobLinks, jobUrl, visibleText } from "../fetch/detect.ts";
import type { DoorKind } from "../relevance.ts";
import { normalize } from "../text.ts";
import { matchPage, matchUrl, type Method } from "./ats.ts";
import { EDITION, otherCountryMailbox, type Country } from "./country.ts";
import { postingPage, titledPath } from "./posting.ts";
import { safeDecode } from "./url.ts";

// What a door is for. `jobs` is the company's own jobs, or a general "future opportunities" door; the others are the
// kinds of entry programme a person answers yes or no to in setup.
export const PROGRAMS = ["jobs", "internship", "graduate", "tamheer"] as const;
export type Program = (typeof PROGRAMS)[number];

// `list`: a page of jobs. `form` and `mailbox`: register interest by hand (the form's page, or `mailto:<address>`).
// `skipped`: the person said no to this kind of programme, so the door was noted and not opened.
export const HOWS = ["list", "form", "mailbox", "skipped"] as const;
export type How = (typeof HOWS)[number];

export type Door = { program: Program; how: How; url: string; label: string };

export const isInterest = (d: Pick<Door, "how">): boolean => d.how === "form" || d.how === "mailbox";

// The kinds of programme the person said no to: false is a no, and not answering is not. An internship door is never
// skipped: a posting that asks for a current student is set aside by the student answer (relevance.ts studentGate).
export const skippedBy = (answers: { graduatePrograms?: boolean; tamheer?: boolean }) => (program: Program): boolean =>
  (program === "graduate" && answers.graduatePrograms === false) || (program === "tamheer" && answers.tamheer === false);

// ---- A page that is a form or a mailbox, not a list ----

// Wording that invites a person to leave a profile for later, in normalized text (text.ts). "Register your interest" alone
// says nothing about jobs (ROSHN's is for homes, NUPCO's for suppliers), so it counts only beside a word about jobs. Words
// that name another audience (suppliers, partners, customers) undo either.
const INVITE = new RegExp(
  [
    String.raw`future (?:opportunit|role|opening|vacanc|position)`, String.raw`talent ?(?:network|community|pool)`, String.raw`join our (?:talent|network)`,
    String.raw`general application`, String.raw`(?:employment|job|careers?) (?:application|form)`, String.raw`application form`,
    String.raw`(?:submit|send|share|upload|drop|post) (?:us )?(?:your |a )?(?:cv|resume|profile|application)`,
    String.raw`no (?:suitable )?(?:opening|vacanc|role|position)s? (?:that|which|matching)`,
    "الفرص المستقبليه", "مجتمع المواهب", "شبكه المواهب", "قاعده المواهب", "طلب (?:ال)?توظيف", "نموذج (?:ال)?(?:وظائف|توظيف|تقديم)", "ارسل سيرتك", "قدم سيرتك", "ارفع سيرتك", "شارك سيرتك", "اترك سيرتك",
  ].join("|"),
);
const INTEREST = /regist(?:er|ration) (?:your |an? )?interest|express (?:your )?interest|سجل اهتمامك/;
const JOB_WORDS = /career|\bjobs?\b|employ|vacanc|position|\bcvs?\b|resume|recruit|talent|intern|graduate|trainee|training|\bco-?op\b|وظائف|وظيف|توظيف|سيره|مواهب|تدريب|خريج|تمهير/;
const OTHER_AUDIENCE = /supplier|vendor|procure|partner|investor|tenant|customer|client|resident|homeowner|merchant|broker|مورد|شريك|شركاء|مستثمر|عميل|عملاء|تاجر|تجار|مستاجر/;
export function invites(text: string): boolean {
  const t = normalize(text);
  return (INVITE.test(t) || (INTEREST.test(t) && JOB_WORDS.test(t))) && !OTHER_AUDIENCE.test(t);
}

const FILE_INPUT = /<input\b[^>]*\btype\s*=\s*["']?file\b/i;
const CV_FIELD = /<(?:input|textarea|select)\b[^>]*\b(?:name|id|placeholder|aria-label)\s*=\s*["'][^"']*(?:cv|resume|curriculum|cover.?letter|السيرة)[^"']*["']/i;
const PASSWORD = /<input\b[^>]*\btype\s*=\s*["']?password\b/i;
const FILLABLE = /<input\b[^>]*\btype\s*=\s*["']?(?:email|text|tel)\b|<input\b(?![^>]*\btype\s*=)[^>]*>/i;
const NEWSLETTER = /subscribe|newsletter|اشترك|النشره البريديه/i;
const SEARCH_FORM = /role\s*=\s*["']search["']|<input\b[^>]*\btype\s*=\s*["']search["']|\bname\s*=\s*["'](?:q|query|keyword|keywords|search|s)["']/i;
// A form about something else: a sales enquiry asks for a company name, a supplier sign-up for a sector.
const FORM_OTHER = new RegExp(`${OTHER_AUDIENCE.source}|company name|inquir|enquir|استفسار|اسم الشركه`);

// A form where a person leaves a profile: `cv` when it takes a CV (a file, or a field named for one); `profile` when it asks
// for contact details beside words about jobs (its own text, or the line before it) and is about nothing else. A search
// box, a sign-in, a newsletter and a footer's forms are none.
type FormKind = "cv" | "profile";
function formOn(html: string): FormKind | null {
  const body = html.replace(/<footer\b[\s\S]*?<\/footer\s*>/gi, " ");
  let found: FormKind | null = null;
  for (const m of body.matchAll(/<(form\b[^>]*)>([\s\S]*?)<\/form\s*>/gi)) {
    const [, tag, inner] = m;
    const form = `<${tag}>${inner}`;
    if (SEARCH_FORM.test(form) || PASSWORD.test(form) || (/\bmethod\s*=\s*["']get["']/i.test(tag!) && !FILE_INPUT.test(form))) continue;
    if (FILE_INPUT.test(form) || CV_FIELD.test(form)) return "cv";
    const own = normalize(visibleText(form));
    const before = normalize(visibleText(body.slice(Math.max(0, m.index! - 2000), m.index!))).slice(-300);
    if (NEWSLETTER.test(tag!) || NEWSLETTER.test(own) || FORM_OTHER.test(own) || !FILLABLE.test(form)) continue;
    if (JOB_WORDS.test(own) || invites(before) || (JOB_WORDS.test(before) && INTEREST.test(`${before} ${own}`))) found = "profile";
  }
  return found;
}

// The words of a page's first form that is not a search box, for the AI to read beside a link it is asked about.
const formText = (html: string): string =>
  [...html.matchAll(/<form\b[^>]*>([\s\S]*?)<\/form\s*>/gi)].map(([f]) => f).filter((f) => !SEARCH_FORM.test(f)).map((f) => visibleText(f).slice(0, 200))[0] ?? "";

// ---- Addresses ----

// An address counts on its own words: a local part that names careers, talent, recruiting, CVs or jobs, in English or in
// Arabic or its Latin spelling ("tawzeef"), or a request for a CV in its sentence ("send your CV to ..."). A local part that
// only might mean jobs (hr, people, join) or a sentence that is merely about jobs leaves it open: the AI the person chose
// is asked once, at follow time (judge.ts). An address in a sentence about unsubscribing, privacy, fraud or an
// accommodation never counts (Ericsson's postings end with hr.direct.americas@ for disability accommodations), nor one in
// data the page carries as text (an Eightfold site prints its signed-in user, import@, in JSON), nor a placeholder's.
// One for another country or region than the person's is dropped by `counts` below (emiratization.cv@ for a person in
// Saudi Arabia).
const CAREERS_STEMS = ["career", "recruit", "talent", "hiring", "vacanc", "resume", "employment", "tawzeef", "tawzif", "tawdheef", "wazaef", "wazayef", "wadhaif", "wathaif", "توظيف", "وظائف", "وظيف"];
const CAREERS_TOKENS = new Set(["job", "jobs", "cv", "cvs"]);
const MAYBE_TOKENS = new Set(["hr", "hrd", "ta", "people", "work", "apply", "join", "joinus", "humanresources", "personnel", "الموارد", "البشريه"]);
const localTokens = (local: string) => normalize(local).split(/[._+\-\d\s]+/).filter(Boolean);
export function careersWord(local: string): boolean {
  return localTokens(local).some((t) => CAREERS_TOKENS.has(t) || t.startsWith("jobs") || t.endsWith("jobs") || CAREERS_STEMS.some((stem) => t.includes(stem)));
}
const maybeCareersWord = (local: string): boolean => localTokens(local).some((t) => MAYBE_TOKENS.has(t));

// Phrases that ask for a CV, in normalized text (text.ts).
const ASKS_CV = new RegExp(
  [
    String.raw`\b(?:send|email|e-?mail|mail|submit|share|forward|upload|drop)\s+(?:us\s+)?(?:your|an?|the)?\s*(?:updated\s+|latest\s+)?(?:cv|c\.v|resume|curriculum vitae|profile|application)`,
    String.raw`\bapply\s+(?:by|via|through|using)\s+e-?mail`,
    String.raw`\bto apply,?\s+(?:please\s+)?(?:e-?mail|send|write|contact)`,
    String.raw`\binterested\s+(?:candidates|applicants)\b[^.]{0,40}\b(?:send|e-?mail|forward)`,
    String.raw`\bapplications?\s+(?:can|may|should|must)\s+be\s+(?:sent|submitted|e-?mailed)`,
    String.raw`\bcvs?\s+(?:to|at)\b`,
    "ارسل(?:وا)? (?:لنا )?سيرت(?:ك|كم)",
    "ارسال (?:السيره|سيرت(?:ك|كم))",
    "للتقديم (?:على الوظيفه )?(?:يرجي )?(?:مراسلتنا|راسلنا|ارسال|ارسل|مراسله)",
    "للتقديم عبر البريد",
    "للتوظيف",
  ].join("|"),
);
const asksCv = (text: string): boolean => ASKS_CV.test(normalize(text));

// Words that tie a sentence to jobs, and the topics that rule an address out, in normalized text (text.ts).
const ABOUT_JOBS = /\bcareers?\b|\bjobs?\b|vacanc|recruit|hiring|\bcvs?\b|\bresumes?\b|\bappl(?:y|ication)|\bintern|training program|talent (?:network|community|pool)|وظائف|وظيفه|توظيف|السيره الذاتيه|التقديم|قدم|تدريب/;
const NOT_JOBS = /unsubscri|opt.?out|privacy|personal data|data protection|accommodation|disabilit|accessib|fraud|scam|phishing|الغاء الاشتراك|الخصوصيه|البيانات الشخصيه|احتيال|الاعاقه/;
// Text that is data, not prose: JSON, or markup written out as text.
const DATA = /&(?:lt|gt|quot|#34|#39);|"\s*:\s*["{[]|\\"/;
const PLACEHOLDER = /^(?:no-?reply|do-?not-?reply|test|user|username|name|yourname|email|example)$|@(?:test\d*|example|sample|domain|email|yourdomain|yourcompany)\./;

const EMAIL = /[\w.+؀-ۿ-]+@[\w-]+(?:\.[\w-]+)+/g;
const BLOCK = /<\/(?:p|div|li|ul|ol|h[1-6]|tr|td|th|section|article|header|footer|address|blockquote|table|dd|dt)\s*>|<br\s*\/?>|<(?:p|div|li|h[1-6]|tr|section|article)\b[^>]*>/gi;
const SENTENCE = /(?<=[.!?؟])\s+(?=\S)/;
const MAX_CONTEXT = 300;

// A Cloudflare-protected address, written in the page as hex.
function unprotected(hex: string): string {
  const key = parseInt(hex.slice(0, 2), 16);
  let out = "";
  for (let i = 2; i + 1 < hex.length; i += 2) out += String.fromCharCode(parseInt(hex.slice(i, i + 2), 16) ^ key);
  return out;
}

type Address = { address: string; sentence: string };

// The addresses of a page that count, and the ones its words leave open, each with its sentence. A link's address, with
// its label and subject, is read as if it were written in the text around it. "Send your CV to:" in one block carries to
// the address in the next.
function addressesOn(html: string): { yes: Address[]; open: Address[] } {
  const text = html
    .replace(/<(a|span)\b[^>]*\bdata-cfemail\s*=\s*["']([0-9a-f]+)["'][^>]*>[\s\S]*?<\/\1\s*>/gi, (_, __, hex: string) => ` ${unprotected(hex)} `)
    .replace(/<a\b[^>]*\bhref\s*=\s*["']mailto:([^"'?]+)\??([^"']*)["'][^>]*>([\s\S]*?)<\/a\s*>/gi, (_, to: string, query: string, label: string) => {
      const address = safeDecode(to.replace(/&amp;/g, "&"));
      const subject = new URLSearchParams(query.replace(/&amp;/g, "&")).get("subject") ?? "";
      return ` ${visibleText(label)} ${subject} ${address} `;
    });
  const yes = new Map<string, string>();
  const open = new Map<string, string>();
  let carried = false;
  for (const chunk of text.split(BLOCK)) {
    const flat = visibleText(chunk);
    for (const sentence of flat ? flat.split(SENTENCE) : []) {
      const asked = asksCv(sentence) || carried;
      carried = asksCv(sentence) && /[:：]\s*$/.test(sentence);
      const words = normalize(sentence.replace(EMAIL, " "));
      if (DATA.test(sentence) || NOT_JOBS.test(words)) continue;
      for (const [address] of sentence.matchAll(EMAIL)) {
        const a = address.toLowerCase().replace(/\.$/, "");
        const local = a.split("@")[0]!;
        if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(a) || PLACEHOLDER.test(local) || PLACEHOLDER.test(a)) continue;
        const context = sentence.slice(0, MAX_CONTEXT);
        if (asked || careersWord(local)) yes.set(a, yes.get(a) ?? context);
        else if (maybeCareersWord(local) || ABOUT_JOBS.test(words)) open.set(a, open.get(a) ?? context);
      }
    }
  }
  const list = (m: Map<string, string>) => [...m].map(([address, sentence]) => ({ address, sentence }));
  return { yes: list(yes), open: list(open).filter((x) => !yes.has(x.address)) };
}

const titleOf = (html: string): string =>
  visibleText(/<title[^>]*>([\s\S]*?)<\/title\s*>/i.exec(html)?.[1] ?? "").slice(0, 80);

export type Interest = { how: "form" | "mailbox"; url: string; label: string };
// A way in that the rules leave open: an address whose words only might mean jobs, or a page whose address but not its
// link's words invite a profile. `context` is what the AI is shown beside it: the address's sentence, or the link's words
// and the page's title. Never the whole page.
export type Undecided = Interest & { program: Program; context: string };

const mailbox = ({ address }: Address): Interest => ({ how: "mailbox", url: `mailto:${address}`, label: address });

// One form, however its address is written: the same page in another language (/en/, /ar-sa/, ?lang=ar), with or without
// its apply step (?apply=true), a tracking tag or a trailing slash. A mailbox is its address. Doors are kept and listed
// once per form, so a form a site links in three languages is one task.
const LOCALE_PART = /^(?:en|ar)(?:[-_][a-z]{2})?$/i;
const NOISE_QUERY = /^(?:lang|locale|language|lng|hl|apply|ref|source|src|utm_\w+)$/i;
export function formKey(url: string): string {
  if (/^mailto:/i.test(url)) return url.toLowerCase();
  if (!URL.canParse(url)) return url;
  const u = new URL(url);
  const path = u.pathname.split("/").filter((p) => p && !LOCALE_PART.test(p)).join("/");
  const query = [...u.searchParams].filter(([k]) => !NOISE_QUERY.test(k)).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${k}=${v}`).join("&");
  return `${u.hostname.replace(/^www\./, "").toLowerCase()}/${path.toLowerCase()}${query ? `?${query}` : ""}`;
}

// What a page the search read offers to register interest: a form that takes a CV, or a profile form on a page that is
// not a job list, and the mailboxes that count. A form on the host of the job list (`jobSite`) is part of the job site,
// which following the company already puts in front of the person: stc's and Unilever's careers homes carry a talent
// network sign-up. The address of a form is the page that holds it. One job's posting is no form: its apply form is for
// that job. A sign-in with no other form is none either ("Post your CV" leading to an account's login).
export function interestOn(html: string, pageUrl: string, jobSite: string | null = null, country: Country | null = EDITION): { doors: Interest[]; undecided: Undecided[] } {
  const posting = postingPage(html, pageUrl);
  const form = posting ? null : formOn(html);
  const apart = new URL(pageUrl).hostname !== jobSite;
  const list = isListPage(html, pageUrl);
  const { yes, open } = addressesOn(html);
  const doors = [...((form === "cv" || (form === "profile" && !list)) && apart ? [{ how: "form" as const, url: pageUrl, label: titleOf(html) || new URL(pageUrl).hostname }] : []), ...yes.map(mailbox)];
  const undecided: Undecided[] = open.map((a) => ({ ...mailbox(a), program: "jobs", context: a.sentence }));
  // A page whose title invites a profile and shows no form a reader can see: its form is drawn by script, or not at all.
  if (!form && apart && !list && !posting && !PASSWORD.test(html) && invites(titleOf(html))) undecided.push({ how: "form", url: pageUrl, label: titleOf(html), program: "jobs", context: titleOf(html) });
  const ok = (d: Interest) => counts(d, { country });
  return { doors: doors.filter(ok), undecided: undecided.filter(ok) };
}

// ---- A link to a door ----

const MAX_LABEL = 80;
const DOOR_TERMS: readonly [Program, RegExp | ((words: string) => boolean)][] = [
  ["tamheer", /tamheer|تمهير/],
  ["internship", /\binterns?\b|\binternships?\b|\bco-?op\b|\bcooperative (?:training|program|education)|summer (?:training|program)|التدريب التعاوني|تدريب تعاوني|تدريب صيفي|التدريب الصيفي|برنامج التدريب/],
  ["graduate", /\bgraduates?\b|early careers?|\btrainees?\b|الخريجين|حديثي التخرج|برنامج تطوير/],
  ["jobs", invites],
];

const linkWords = (text: string, url: URL) => normalize(`${text} ${safeDecode(url.pathname)}`.replace(/[-_/]+/g, " "));

// The address a job system gives every company's way to register interest, whatever the link to it says ("Sign Up",
// "Connect", "Create an account"): Workday's introduceYourself, Teamtailor's Connect, Pinpoint's register your interest,
// SuccessFactors' talent community sign-up and Eightfold's careers/join (both also on the company's own domain).
const JOIN_SHAPES: readonly [host: RegExp, path: RegExp][] = [
  [/\.myworkdayjobs\.com$/i, /\/introduceyourself\/?$/i],
  [/\.teamtailor\.com$/i, /^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?connect\/?$/i],
  [/\.pinpointhq\.com$/i, /\/register-your-interest(?:\/new)?\/?$/i],
  [/./, /^\/talentcommunity\/subscribe\/?$/i],
  [/./, /^\/careers\/join\/?$/i],
];
// A posting that is a job system's talent community, by its own address (/jobs/1234567-talent-community). An address
// that names an application ("/job-application/?jb_id=1100092359") is one job's.
const TALENT_POSTING = /talent (?:network|community|pool)|(?:general|open|spontaneous) application|future opportunit/;
export const talentPosting = (url: URL): boolean => TALENT_POSTING.test(linkWords("", url));
export const joinShape = (url: URL): boolean => JOIN_SHAPES.some(([host, path]) => host.test(url.hostname) && path.test(url.pathname));

// The kind of door a link's words or address name, or null for an ordinary link.
export function programOfLink(text: string, url: URL): Program | null {
  const words = linkWords(text, url);
  return DOOR_TERMS.find(([, term]) => (typeof term === "function" ? term(words) : term.test(words)))?.[0] ?? (joinShape(url) ? "jobs" : null);
}

// The address and inner markup of each link, and of each button that carries an address (data-href, data-url, or an
// onclick that sets location).
function linksOf(html: string): [href: string | undefined, inner: string][] {
  const anchors = [...html.matchAll(/<(a\b[^>]*)>([\s\S]*?)<\/a\s*>/gi)].map(([, tag, inner]): [string | undefined, string] => [/\bhref\s*=\s*["']([^"']*)["']/i.exec(tag!)?.[1], inner!]);
  const buttons = [...html.matchAll(/<(button\b[^>]*)>([\s\S]*?)<\/button\s*>/gi)].map(([, tag, inner]): [string | undefined, string] => {
    const m = /\bdata-(?:href|url)\s*=\s*["']([^"']*)["']|location(?:\.href)?\s*=\s*['"]([^'"]+)['"]/i.exec(tag!);
    return [m?.[1] ?? m?.[2], inner!];
  });
  return [...anchors, ...buttons];
}

// Links and buttons of a page that look like a door, on the company's own site or a known job system's. A link to a
// single posting is never one, whatever its title says ("AI Lead Engineer | Early Career Program"), unless its own
// address invites a profile: a job system that has no other way lists its talent community as a posting
// (/jobs/1234567-talent-community).
export function doorLinks(html: string, pageUrl: string, allowed: (u: URL) => boolean): { url: string; program: Program; label: string }[] {
  const out = new Map<string, { url: string; program: Program; label: string }>();
  for (const [href, inner] of linksOf(html)) {
    if (!href || /^(?:#|mailto:|tel:|javascript:)/i.test(href)) continue;
    const label = visibleText(inner);
    if (!label || label.length > MAX_LABEL) continue;
    let u: URL;
    try {
      u = new URL(href.replace(/&amp;/g, "&"), pageUrl);
    } catch {
      continue;
    }
    u.hash = "";
    if (!/^https?:$/.test(u.protocol) || !allowed(u) || /\.(?:pdf|jpe?g|png|gif|svg|webp|zip|docx?)$/i.test(u.pathname) || (jobUrl(u.href, pageUrl) && !talentPosting(u))) continue;
    const program = programOfLink(label, u);
    if (program && !out.has(u.href) && u.href !== new URL(pageUrl).href) out.set(u.href, { url: u.href, program, label });
  }
  return [...out.values()];
}

// ---- What counts as a way to register interest ----

// One rule set for every form and mailbox, as discovery finds it and as the store gives it back: a row an older version
// stored is judged again by this one's rules. A mailbox for another country or region (uae.careers@,
// hr.direct.americas@) or one named for something other than jobs (accommodations@, privacy@) is none. A form at one
// job's posting (its address names the job and nothing in its words invites a profile) is none, and so is a form on a
// page named only for the company whose address says nothing about jobs (a home page's form). A sign-in page is none
// either: a job board's "Post Your CV" opens a candidate login, and a person with an account there finds it (the owner
// decided this on 2026-12-08); the task would open a form that is not there.
const OTHER_REGIONS = new Set(["americas", "america", "usa", "canada", "latam", "europe", "eu", "uk", "apac", "asia", "india", "australia", "anz"]);
const NOT_JOBS_BOX = new Set(["accommodation", "accommodations", "accessibility", "disability", "privacy", "dataprotection", "dpo", "unsubscribe", "fraud"]);
const SIGN_IN = /^(?:log-?in|sign-?in)$/i;
const bare = (s: string) => normalize(s).replace(/[^\p{L}\p{N}]+/gu, " ").trim();
export type Judging = { country?: Country | null; company?: string };
export function counts(d: Pick<Door, "how" | "url" | "label">, { country = EDITION, company }: Judging = {}): boolean {
  if (d.how === "mailbox") {
    const address = d.url.replace(/^mailto:/i, "").toLowerCase();
    const words = localTokens(address.split("@")[0]!);
    return !words.some((w) => OTHER_REGIONS.has(w) || NOT_JOBS_BOX.has(w)) && !(country && otherCountryMailbox(address, words, country));
  }
  if (d.how !== "form" || !URL.canParse(d.url)) return true;
  const u = new URL(d.url);
  const path = linkWords("", u);
  if (u.pathname.split("/").some((p) => SIGN_IN.test(p))) return false;
  if ((isJobUrl(u.href) || titledPath(u)) && !invites(linkWords(d.label, u))) return false;
  return !(company && bare(d.label) === bare(company) && !JOB_WORDS.test(path));
}

// ---- Finding them ----

const LIST_PATH = /search|jobs|vacanc|opening|opportunit|results/i;

// Whether a page is a list of jobs (or the board of a job system, or says its list is empty right now).
export function isListPage(html: string, url: string): boolean {
  const links = jobLinks(html, url).size;
  return links >= (LIST_PATH.test(new URL(url).pathname) ? 1 : 2) || matchUrl(url) !== null || matchPage(html, url) !== null || emptyStatement(html) !== null;
}

export type SeenPage = { finalUrl: string; html: string };
export type Opened = { finalUrl: string; html: string } | null;
export type FindDoors = {
  pages: readonly SeenPage[];
  // What the main search found: its list is the first door.
  method: Method;
  allowed: (u: URL) => boolean;
  open: (url: string) => Promise<Opened>;
  // True for a kind of programme the person said no to: that door is noted and not opened.
  skip?: (program: Program) => boolean;
  // How many door pages are opened on top of the ones the search already read.
  budget?: number;
  // The person's country: a mailbox for another is not offered. The edition's when not given.
  country?: Country | null;
};

const DOOR_BUDGET = 4;

export type FoundDoors = { doors: Door[]; undecided: Undecided[] };

// The doors on the pages the search read, and on the pages their links lead to. The main list is a door; so is every
// register-interest form or mailbox on a page read; each link that names a kind of door is opened (up to the budget)
// and is a list, a form or a mailbox, or no door. A form on a page a link opened is a door when the link's words or address
// invite a profile, or when it takes a CV off the job site: Unilever's "Early Careers" page carries the job site's
// talent-network sign-up, and the door that link names is the early-careers jobs. A link whose own words invite a profile ("Join Talent Network") is a form at
// its page even when that page shows none: a job system draws its form by script (Ericsson's Eightfold site). When only
// its address invites one (PepsiCo's "Join Today" to /join/talentcommunity/form), it is left open.
export async function findDoors({ pages, method, allowed, open, skip, budget = DOOR_BUDGET, country = EDITION }: FindDoors): Promise<FoundDoors> {
  const doors = new Map<string, Door>();
  const undecided = new Map<string, Undecided>();
  const add = (d: Door) => {
    if (isInterest(d) && !counts(d, { country })) return;
    const key = `${formKey(d.url)}|${d.how === "list" ? "list" : "task"}`;
    if (!doors.has(key)) doors.set(key, d);
  };
  const leave = (u: Undecided) => {
    if (!counts(u, { country })) return;
    if (!undecided.has(formKey(u.url))) undecided.set(formKey(u.url), u);
  };
  const read = new Set(pages.map((p) => p.finalUrl));
  const jobSite = method.kind === "none" ? null : new URL(method.url).hostname;
  if (method.kind !== "none") add({ program: "jobs", how: "list", url: method.url, label: titleOf(pages.find((p) => p.finalUrl === method.url)?.html ?? "") || new URL(method.url).hostname });
  for (const page of pages) {
    const found = interestOn(page.html, page.finalUrl, jobSite, country);
    for (const d of found.doors) add({ program: "jobs", ...d });
    found.undecided.forEach(leave);
  }
  const links = pages.flatMap((p) => doorLinks(p.html, p.finalUrl, allowed)).filter((l, i, all) => all.findIndex((x) => x.url === l.url) === i && !read.has(l.url));
  let opened = 0;
  for (const link of links) {
    if (skip?.(link.program)) {
      add({ program: link.program, how: "skipped", url: link.url, label: link.label });
      continue;
    }
    if (opened >= budget) break;
    opened++;
    const page = await open(link.url).catch(() => null);
    if (!page) continue;
    const url = page.finalUrl || link.url;
    const linkInvites = invites(link.label) || invites(linkWords("", new URL(link.url))) || joinShape(new URL(link.url));
    // A link that invites a profile leads to a sign-up, whatever job links the page's frame carries.
    if (!linkInvites && isListPage(page.html, url)) {
      add({ program: link.program, how: "list", url, label: link.label });
      continue;
    }
    // One job's posting behind a link that invites a profile is no door: its apply form is for that job. A posting whose
    // own address invites one is the job system's talent community.
    if (postingPage(page.html, url) && !talentPosting(new URL(link.url))) continue;
    const form = formOn(page.html);
    const { yes, open: maybe } = addressesOn(page.html);
    if ((form === "cv" && (linkInvites || new URL(url).hostname !== jobSite)) || (form === "profile" && linkInvites)) add({ program: link.program, how: "form", url, label: link.label });
    for (const a of yes) add({ program: link.program, ...mailbox(a), label: link.label });
    for (const a of maybe) leave({ ...mailbox(a), program: link.program, context: a.sentence });
    const counted = [...doors.values()].some((d) => d.url === url && d.how === "form");
    // A profile form behind a link that names a programme but does not invite one ("Explore training opportunities" to a
    // co-op application): the rules cannot tell an application from an enquiry there. Off the job site, it is left open.
    if (form && !counted && new URL(url).hostname !== jobSite) {
      leave({ how: "form", url, label: link.label, program: link.program, context: `${link.label} | ${new URL(link.url).pathname} | ${titleOf(page.html)} | ${formText(page.html)}` });
    }
    // A sign-in with no form to leave a profile in is an account's login, whatever the link said ("Post your CV"). At a
    // job system's own address for it, a password field is the sign-up that makes the profile (SuccessFactors' talent
    // community asks for one).
    const shaped = joinShape(new URL(link.url));
    if (form || yes.length || (PASSWORD.test(page.html) && !shaped)) continue;
    if (invites(link.label) || shaped) add({ program: link.program, how: "form", url, label: link.label });
    else if (linkInvites) leave({ how: "form", url, label: link.label, program: link.program, context: `${link.label} | ${new URL(link.url).pathname} | ${titleOf(page.html)}` });
  }
  const found = [...doors.values()];
  return { doors: found, undecided: [...undecided.values()].filter((u) => !found.some((d) => formKey(d.url) === formKey(u.url))) };
}

// ---- Jobs from a door ----

// A job read from an internship, graduate or Tamheer door carries that door as data (the job's `door`), never as words
// added to its title: the title stays as the company wrote it, so the same job read from LinkedIn still matches it.
// A door for the company's own jobs sets nothing.
export const doorOf = (program: Program): DoorKind | null => (program === "jobs" ? null : program);
