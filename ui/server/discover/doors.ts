// Doors of a careers site. A careers page can show several: the jobs, an internship door, a graduate programme door, a
// "future opportunities" door. Discovery records each one it finds. A door is a list of jobs (read like the main list),
// a form or a mailbox where a person registers interest (a task for the person, done once by hand), or a door the person
// said no to (noted, never opened). No AI: the words are the ones seen on careers pages in English and Arabic.
import { emptyStatement, jobLinks, visibleText } from "../fetch/detect.ts";
import { programOf } from "../relevance.ts";
import { normalize } from "../text.ts";
import { matchPage, matchUrl, type Method } from "./ats.ts";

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

// Wording of a page that invites a person to leave a profile for later (English; Arabic is normalized, text.ts).
const CUE = new RegExp(
  [
    String.raw`regist(?:er|ration) (?:your |an? )?interest`, String.raw`express (?:your )?interest`, String.raw`future (?:opportunit|role|opening|vacanc|position)`,
    String.raw`talent (?:network|community|pool)`, String.raw`join our talent`, String.raw`(?:submit|send|share|upload|drop) (?:us )?(?:your |a )?(?:cv|resume|profile|application)`,
    String.raw`no (?:suitable )?(?:opening|vacanc|role|position)s? (?:that|which|matching)`,
    "سجل اهتمامك", "الفرص المستقبليه", "مجتمع المواهب", "ارسل سيرتك", "قدم سيرتك", "ارفع سيرتك", "شارك سيرتك", "اترك سيرتك",
  ].join("|"),
);
const cued = (text: string): boolean => CUE.test(normalize(text));

const FILE_INPUT = /<input\b[^>]*\btype\s*=\s*["']?file\b/i;
const CV_FIELD = /<(?:input|textarea|select)\b[^>]*\b(?:name|id|placeholder|aria-label)\s*=\s*["'][^"']*(?:cv|resume|curriculum|cover.?letter|السيرة)[^"']*["']/i;
const NEWSLETTER = /subscribe|newsletter|اشترك|النشره البريديه/i;
const SEARCH_FORM = /role\s*=\s*["']search["']|<input\b[^>]*\btype\s*=\s*["']search["']|\bname\s*=\s*["'](?:q|query|keyword|keywords|search)["']/i;
const CAREERS_BOX = /^(?:careers?|jobs?|job|recruit(?:ment|ing|er)?s?|hr|hiring|talent|apply|employment|vacancies|cvs?|resumes?|joinus|people|work|توظيف|وظائف)$/i;

// A form where a person leaves a profile: it takes a CV file, or asks for one by name, or sits on a page that invites a
// profile for later and is not a search box or a newsletter sign-up. A footer's forms are never one.
function formOn(html: string): boolean {
  const body = html.replace(/<footer\b[\s\S]*?<\/footer\s*>/gi, " ");
  const invited = cued(visibleText(body));
  for (const [, tag, inner] of body.matchAll(/<(form\b[^>]*)>([\s\S]*?)<\/form\s*>/gi)) {
    const form = `<${tag}>${inner}`;
    if (SEARCH_FORM.test(form) || (/\bmethod\s*=\s*["']get["']/i.test(tag!) && !FILE_INPUT.test(form))) continue;
    if (FILE_INPUT.test(form) || CV_FIELD.test(form)) return true;
    if (invited && !NEWSLETTER.test(tag!) && !NEWSLETTER.test(visibleText(form)) && /<input\b[^>]*\btype\s*=\s*["']?(?:email|text|tel)\b/i.test(form)) return true;
  }
  return false;
}

// A Cloudflare-protected address, written in the page as hex.
function unprotected(hex: string): string {
  const key = parseInt(hex.slice(0, 2), 16);
  let out = "";
  for (let i = 2; i + 1 < hex.length; i += 2) out += String.fromCharCode(parseInt(hex.slice(i, i + 2), 16) ^ key);
  return out;
}

// The first careers mailbox on a page: `careers@`, `jobs@`, `recruitment@`, written as a link or as text.
function mailboxOn(html: string): string | null {
  const found: string[] = [];
  for (const [, to] of html.matchAll(/\bhref\s*=\s*["']mailto:([^"'?]+)/gi)) found.push(decodeURIComponent(to!.replace(/&amp;/g, "&")));
  for (const [, hex] of html.matchAll(/\bdata-cfemail\s*=\s*["']([0-9a-f]+)["']/gi)) found.push(unprotected(hex!));
  for (const m of visibleText(html).matchAll(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g)) found.push(m[0]);
  return found.map((a) => a.trim().toLowerCase()).find((a) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(a) && CAREERS_BOX.test(a.split("@")[0]!.replace(/[._-]+/g, ""))) ?? null;
}

const titleOf = (html: string): string =>
  visibleText(/<title[^>]*>([\s\S]*?)<\/title\s*>/i.exec(html)?.[1] ?? "").slice(0, 80);

// The way to register interest on a page, or null when it has none. A form wins over a mailbox. The address of a form is
// the page that holds it.
export function interestOf(html: string, pageUrl: string): { how: "form" | "mailbox"; url: string; label: string } | null {
  if (formOn(html)) return { how: "form", url: pageUrl, label: titleOf(html) || new URL(pageUrl).hostname };
  const box = mailboxOn(html);
  return box ? { how: "mailbox", url: `mailto:${box}`, label: box } : null;
}

// ---- A link to a door ----

const MAX_LABEL = 80;
const DOOR_TERMS: readonly [Program, RegExp][] = [
  ["tamheer", /tamheer|تمهير/],
  ["internship", /\binterns?\b|\binternships?\b|\bco-?op\b|summer (?:training|program)|التدريب التعاوني|تدريب تعاوني|تدريب صيفي|التدريب الصيفي|برنامج التدريب/],
  ["graduate", /\bgraduates?\b|early careers?|\btrainees?\b|الخريجين|حديثي التخرج|برنامج تطوير/],
  ["jobs", CUE],
];

// The kind of door a link's words or address name, or null for an ordinary link.
export function programOfLink(text: string, url: URL): Program | null {
  const words = normalize(`${text} ${decodeURIComponent(url.pathname)}`.replace(/[-_/]+/g, " "));
  return DOOR_TERMS.find(([, re]) => re.test(words))?.[0] ?? null;
}

// Links of a page that look like a door, on the company's own site or a known job system's.
export function doorLinks(html: string, pageUrl: string, allowed: (u: URL) => boolean): { url: string; program: Program; label: string }[] {
  const out = new Map<string, { url: string; program: Program; label: string }>();
  for (const [, tag, inner] of html.matchAll(/<(a\b[^>]*)>([\s\S]*?)<\/a\s*>/gi)) {
    const href = /\bhref\s*=\s*["']([^"']*)["']/i.exec(tag!)?.[1];
    if (!href || /^(?:#|mailto:|tel:|javascript:)/i.test(href)) continue;
    const label = visibleText(inner!);
    if (!label || label.length > MAX_LABEL) continue;
    let u: URL;
    try {
      u = new URL(href.replace(/&amp;/g, "&"), pageUrl);
    } catch {
      continue;
    }
    u.hash = "";
    if (!/^https?:$/.test(u.protocol) || !allowed(u) || /\.(?:pdf|jpe?g|png|gif|svg|webp|zip|docx?)$/i.test(u.pathname)) continue;
    const program = programOfLink(label, u);
    if (program && !out.has(u.href) && u.href !== new URL(pageUrl).href) out.set(u.href, { url: u.href, program, label });
  }
  return [...out.values()];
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
};

const DOOR_BUDGET = 4;

// The doors on the pages the search read, and on the pages their links lead to. The main list is a door; so is every
// register-interest form or mailbox on a page read; each link that names a kind of door is opened (up to the budget)
// and is a list, a form or a mailbox, or no door.
export async function findDoors({ pages, method, allowed, open, skip, budget = DOOR_BUDGET }: FindDoors): Promise<Door[]> {
  const doors = new Map<string, Door>();
  const add = (d: Door) => {
    const key = `${d.url}|${d.how === "list" ? "list" : "task"}`;
    if (!doors.has(key)) doors.set(key, d);
  };
  const read = new Set(pages.map((p) => p.finalUrl));
  if (method.kind !== "none") add({ program: "jobs", how: "list", url: method.url, label: titleOf(pages.find((p) => p.finalUrl === method.url)?.html ?? "") || new URL(method.url).hostname });
  for (const page of pages) {
    const found = interestOf(page.html, page.finalUrl);
    if (found) add({ program: "jobs", how: found.how, url: found.url, label: found.label });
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
    if (isListPage(page.html, url)) add({ program: link.program, how: "list", url, label: link.label });
    else {
      const found = interestOf(page.html, url);
      if (found) add({ program: link.program, how: found.how, url: found.url, label: link.label });
    }
  }
  return [...doors.values()];
}

// ---- Jobs from a door ----

const ARABIC = /[؀-ۿ]/;
const MARKS: Record<Exclude<Program, "jobs">, { en: string; ar: string }> = {
  internship: { en: "Internship", ar: "تدريب" },
  graduate: { en: "Graduate Program", ar: "برنامج الخريجين" },
  tamheer: { en: "Tamheer", ar: "تمهير" },
};

// A job read from an internship, graduate or Tamheer door, titled so the app knows what it is: the Programs filter and the
// person's yes or no for that kind of programme read the title. A title that already says it is left as it is.
export function programTitle(title: string, program: Program): string {
  if (program === "jobs") return title;
  const kind = programOf(title)?.kind;
  if (program === "graduate" && kind) return title;
  if (program === "tamheer" && kind === "tamheer") return title;
  if (program === "internship" && (kind || /\binterns?(?:hip)?s?\b|\bco-?op\b|تدريب|متدرب/i.test(title))) return title;
  const mark = MARKS[program];
  return `${title} (${ARABIC.test(title) ? mark.ar : mark.en})`;
}
