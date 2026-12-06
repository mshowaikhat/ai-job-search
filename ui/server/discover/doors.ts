// Doors of a careers site. A careers page can show several: the jobs, an internship door, a graduate programme door, a
// "future opportunities" door. Discovery records each one it finds. A door is a list of jobs (read like the main list),
// a form or a mailbox where a person registers interest (a task for the person, done once by hand), or a door the person
// said no to (noted, never opened). No AI: the words are the ones seen on careers pages in English and Arabic.
import { emptyStatement, jobLinks, jobUrl, visibleText } from "../fetch/detect.ts";
import type { DoorKind } from "../relevance.ts";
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
    String.raw`talent (?:network|community|pool)`, String.raw`join our (?:talent|network)`, String.raw`general application`, String.raw`(?:submit|send|share|upload|drop) (?:us )?(?:your |a )?(?:cv|resume|profile|application)`,
    String.raw`no (?:suitable )?(?:opening|vacanc|role|position)s? (?:that|which|matching)`,
    "سجل اهتمامك", "الفرص المستقبليه", "مجتمع المواهب", "شبكه المواهب", "قاعده المواهب", "طلب توظيف عام", "ارسل سيرتك", "قدم سيرتك", "ارفع سيرتك", "شارك سيرتك", "اترك سيرتك",
  ].join("|"),
);
const cued = (text: string): boolean => CUE.test(normalize(text));

const FILE_INPUT = /<input\b[^>]*\btype\s*=\s*["']?file\b/i;
const CV_FIELD = /<(?:input|textarea|select)\b[^>]*\b(?:name|id|placeholder|aria-label)\s*=\s*["'][^"']*(?:cv|resume|curriculum|cover.?letter|السيرة)[^"']*["']/i;
const NEWSLETTER = /subscribe|newsletter|اشترك|النشره البريديه/i;
const SEARCH_FORM = /role\s*=\s*["']search["']|<input\b[^>]*\btype\s*=\s*["']search["']|\bname\s*=\s*["'](?:q|query|keyword|keywords|search)["']/i;
// An address is a way to send a CV only when the words around it say so: its sentence asks for a CV, or it names jobs and
// is not about unsubscribing, privacy, fraud or an accommodation. Its name alone never counts: Ericsson's postings end with
// hr.direct.americas@ for disability accommodations. Among the addresses that count, one whose local part names careers
// comes first. The local part is split on dots, dashes, underscores, plus signs and digits; a token that is a careers
// word (or holds a long one, so "talentacquisition" and "careersksa" count) is the signal.
const CAREERS_TOKENS = new Set(["job", "jobs", "cv", "cvs", "hr", "ta", "people", "work", "apply", "join", "توظيف", "وظائف", "وظيفه", "الموارد", "البشريه"]);
const CAREERS_STEMS = ["career", "recruit", "hiring", "talent", "vacanc", "resume", "employment", "application", "humanresources", "joinus"];
export function careersWord(local: string): boolean {
  const tokens = normalize(local).split(/[._+\-\d\s]+/).filter(Boolean);
  return tokens.some((t) => CAREERS_TOKENS.has(t) || t.startsWith("jobs") || t.endsWith("jobs") || CAREERS_STEMS.some((stem) => t.includes(stem)));
}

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

// Words that tie an address to jobs, and the topics that untie it, in normalized text (text.ts).
const ABOUT_JOBS = /\bcareers?\b|\bjobs?\b|vacanc|recruit|hiring|\bcvs?\b|\bresumes?\b|\bappl(?:y|ication)|talent (?:network|community|pool)|وظائف|وظيفه|توظيف|السيره الذاتيه|التقديم/;
const NOT_JOBS = /unsubscri|opt.?out|privacy|personal data|data protection|accommodation|disabilit|accessib|fraud|scam|phishing|الغاء الاشتراك|الخصوصيه|البيانات الشخصيه|احتيال|الاعاقه/;
const aboutJobs = (text: string): boolean => {
  const t = normalize(text);
  return ABOUT_JOBS.test(t) && !NOT_JOBS.test(t);
};

const EMAIL = /[\w.+؀-ۿ-]+@[\w-]+(?:\.[\w-]+)+/g;
const BLOCK = /<\/(?:p|div|li|ul|ol|h[1-6]|tr|td|th|section|article|header|footer|address|blockquote|table|dd|dt)\s*>|<br\s*\/?>|<(?:p|div|li|h[1-6]|tr|section|article)\b[^>]*>/gi;
const SENTENCE = /(?<=[.!?؟])\s+(?=\S)/;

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

// The mailbox to send a CV to, or null: an address in the same sentence or block as a request for a CV ("send your CV
// to ..."), else one in a sentence about jobs. One with the request comes first, and at each step one whose name says
// careers. A link's address, with its label and subject, is read as if it were written in the text around it.
function mailboxOn(html: string): string | null {
  const text = html
    .replace(/<(a|span)\b[^>]*\bdata-cfemail\s*=\s*["']([0-9a-f]+)["'][^>]*>[\s\S]*?<\/\1\s*>/gi, (_, __, hex: string) => ` ${unprotected(hex)} `)
    .replace(/<a\b[^>]*\bhref\s*=\s*["']mailto:([^"'?]+)\??([^"']*)["'][^>]*>([\s\S]*?)<\/a\s*>/gi, (_, to: string, query: string, label: string) => {
      let address = to.replace(/&amp;/g, "&");
      try {
        address = decodeURIComponent(address);
      } catch {}
      const subject = new URLSearchParams(query.replace(/&amp;/g, "&")).get("subject") ?? "";
      return ` ${visibleText(label)} ${subject} ${address} `;
    });
  const found = new Map<string, number>();
  let carried = false;
  for (const chunk of text.split(BLOCK)) {
    const flat = visibleText(chunk);
    for (const sentence of flat ? flat.split(SENTENCE) : []) {
      const tie = asksCv(sentence) || carried ? 2 : aboutJobs(sentence.replace(EMAIL, " ")) ? 1 : 0;
      if (!tie) {
        carried = false;
        continue;
      }
      for (const [address] of sentence.matchAll(EMAIL)) {
        const a = address.toLowerCase();
        if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(a)) continue;
        const rank = tie * 2 + (careersWord(a.split("@")[0]!) ? 1 : 0);
        if (rank > (found.get(a) ?? 0)) found.set(a, rank);
      }
      // "Send your CV to:" in one block, the address in the next.
      carried = asksCv(sentence) && /[:：]\s*$/.test(sentence);
    }
  }
  let best: [string, number] | null = null;
  for (const entry of found) if (!best || entry[1] > best[1]) best = entry;
  return best ? best[0] : null;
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
// single posting is never one, whatever its title says ("AI Lead Engineer | Early Career Program").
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
    if (!/^https?:$/.test(u.protocol) || !allowed(u) || /\.(?:pdf|jpe?g|png|gif|svg|webp|zip|docx?)$/i.test(u.pathname) || jobUrl(u.href, pageUrl)) continue;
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
// and is a list, a form or a mailbox, or no door. A link whose own words invite a profile ("Join Talent Network") is a
// form at its page even when that page shows none: a job system draws its form by script (Ericsson's Eightfold site).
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
      const found = interestOf(page.html, url) ?? (cued(link.label) ? { how: "form" as const, url } : null);
      if (found) add({ program: link.program, how: found.how, url: found.url, label: link.label });
    }
  }
  return [...doors.values()];
}

// ---- Jobs from a door ----

// A job read from an internship, graduate or Tamheer door carries that door as data (the job's `door`), never as words
// added to its title: the title stays as the company wrote it, so the same job read from LinkedIn still matches it.
// A door for the company's own jobs sets nothing.
export const doorOf = (program: Program): DoorKind | null => (program === "jobs" ? null : program);
