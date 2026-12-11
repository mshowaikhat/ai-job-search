// Whether a page is one job's posting. A posting is never a careers page nor a door: its apply form takes a CV for that
// one job, not a profile for later, and following it would read one job forever. Discovery reads on from it to the
// company's careers page instead. No AI.
import { isJobUrl, jobLinks, visibleText } from "../fetch/detect.ts";
import { jobPostings } from "../fetch/posting_page.ts";
import { safeDecode } from "./url.ts";

// Headings a posting has and a careers page does not, in English and Arabic.
const SECTIONS = [
  /\b(?:key |main )?responsibilities\b|\bduties\b/i,
  /\brequirements\b|\bwhat we(?:'|’)re looking for\b|\bwho you are\b/i,
  /\bqualifications\b|\bskills (?:and|&) experience\b/i,
  /\bjob (?:description|summary|purpose)\b|\babout the (?:role|job|position)\b|\bwhat you(?:'|’)ll do\b/i,
  /المسؤوليات|المهام الوظيفية|مهام الوظيفة/,
  /المتطلبات|المؤهلات/,
  /الوصف الوظيفي|عن الوظيفة/,
];

// A path that names one job by its title under a careers folder: /sa/careers/junior-erp-sales-executive-saudi-arabia.
function titledPath(url: URL): boolean {
  const parts = url.pathname.split("/").filter(Boolean).map(safeDecode);
  const at = parts.findIndex((p) => /^(?:careers?|jobs?|vacanc(?:y|ies)|openings?|positions?|opportunities)$/i.test(p));
  const last = parts.at(-1);
  return at >= 0 && at < parts.length - 1 && !!last && last.split(/[-_]+/).filter((w) => /\p{L}/u.test(w)).length >= 3;
}

const APPLY = /\bapply\b|قدم|تقدم|التقديم/i;

// A posting's page without its ways to apply for that job (its Apply links and buttons, and its forms), so what is left
// to follow leads on to the careers page and not into that job's application.
export function withoutApply(html: string): string {
  return html
    .replace(/<form\b[\s\S]*?<\/form\s*>/gi, " ")
    .replace(/<(a|button)\b([^>]*)>([\s\S]*?)<\/\1\s*>/gi, (all, _tag: string, attrs: string, inner: string) => (APPLY.test(`${visibleText(inner)} ${attrs}`) ? " " : all));
}

// Whether `url` is the posting at `posting` or a page under it (its /apply step).
export function underPosting(url: string, posting: string): boolean {
  const [a, b] = [new URL(url), new URL(posting)];
  const path = (u: URL) => `${u.pathname.replace(/\/+$/, "")}/`;
  return a.origin === b.origin && path(a).startsWith(path(b));
}

// One posting: the page's own JobPosting data says so, or its address names one job and it reads like a posting. A page
// that links to two or more postings is a list, whatever else it says.
export function postingPage(html: string, url: string): boolean {
  if (jobLinks(html, url).size >= 2) return false;
  if (jobPostings(html).length === 1) return true;
  if (!isJobUrl(url) && !titledPath(new URL(url))) return false;
  const text = visibleText(html);
  return SECTIONS.filter((re) => re.test(text)).length >= 2;
}
