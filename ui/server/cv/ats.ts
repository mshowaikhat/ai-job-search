// The ATS check: how well a tailored CV's own text covers the job's key terms, and whether an applicant tracking
// system can read it. Pure: the page measures the drawn CV and hands over its text, bullets and length.
import { applyIncludes, BULLET_SECTIONS, value, type Cv, type Keyword, type Tailored } from "./model.ts";

export type CheckId = "contact" | "headings" | "layout" | "title" | "dateFormat" | "keywords" | "jobDates" | "symbols" | "bullets" | "length";
// `what` fills the sentence that says what to do about a check that did not pass.
export type Check = { id: CheckId; ok: boolean; what?: Record<string, string> };
export type CountedKeyword = Keyword & { count: number };
export type AtsReport = { score: number; keywords: CountedKeyword[]; checks: Check[] };

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const norm = (s: string) => s.toLowerCase().replace(/[‐-―]/g, "-").replace(/\s+/g, " ");

// How often a term stands on its own in the text: "Java" is not in "JavaScript", and "C" is not in "C++".
export function countTerm(text: string, term: string): number {
  const t = norm(term).trim();
  return t ? (norm(text).match(new RegExp(`(?<![\\p{L}\\p{N}+#])${escape(t)}(?![\\p{L}\\p{N}+#])`, "gu"))?.length ?? 0) : 0;
}

const MONTHS = "january february march april may june july august september october november december".split(" ");
function dateFormat(token: string): string {
  const t = token.trim().replace(/\.$/, "");
  if (/^\d{1,2}\/\d{4}$/.test(t)) return "MM/YYYY";
  if (/^\d{4}$/.test(t)) return "YYYY";
  const month = /^([a-z]+)\.? \d{4}$/i.exec(t)?.[1];
  // "May 2023" reads as either form, so it never makes a mix.
  if (month?.toLowerCase() === "may") return "May";
  if (month) return MONTHS.includes(month.toLowerCase()) ? "Month YYYY" : "Mon YYYY";
  return t;
}

// Each way a CV's dates are written, with the first date written that way.
export function dateFormats(dates: readonly string[]): string[] {
  const seen = new Map<string, string>();
  for (const part of dates.flatMap((d) => d.split(/\s*(?:[-‐-―]|\bto\b)\s*/i))) {
    const p = part.trim();
    if (p && !/^(?:present|current|now|today|ongoing)$/i.test(p) && !seen.has(dateFormat(p))) seen.set(dateFormat(p), p);
  }
  if (seen.size > 1 && (seen.has("Mon YYYY") || seen.has("Month YYYY"))) seen.delete("May");
  return [...seen.values()];
}

const MAX_BULLET = 230;
const STUFFED = 6;

export function atsReport({ cv, result, title, onePage, text, bullets, pages }: {
  cv: Cv; result: Tailored; title: string; onePage: boolean; text: string; bullets: readonly string[]; pages: number;
}): AtsReport {
  const seen = new Set<string>();
  const keywords = result.atsKeywords
    .filter(({ keyword }) => keyword.trim() && !seen.has(norm(keyword)) && seen.add(norm(keyword)))
    .map((k) => ({ ...k, count: countTerm(text, k.keyword) }));
  const found = keywords.filter((k) => k.count > 0);
  // A critical term should appear two to four times. A core skill recurs on its own, so only real stuffing is flagged.
  const once = found.filter((k) => k.importance === "critical" && k.count < 2);
  const stuffed = found.filter((k) => k.count > STUFFED);

  const shown = applyIncludes(cv, result);
  const entries = BULLET_SECTIONS.flatMap((key) => shown[key].map((x) => ({ key, e: cv[key].find((e) => e.id === x.id) }))).filter((x) => x.e !== undefined);
  const undated = entries.filter((x) => x.key === "experience" && !value(x.e!, "dates")).map((x) => value(x.e!, "title") || value(x.e!, "company"));
  const formats = dateFormats(entries.map((x) => value(x.e!, "dates")).filter(Boolean));
  const body = norm(text);
  // Most of the title's words are enough: "Senior Data Analyst" is met by "Data Analyst".
  const wanted = norm(title).match(/[\p{L}\p{N}+#]+/gu) ?? [];
  const titled = !wanted.length || wanted.filter((w) => countTerm(body, w)).length / wanted.length >= 0.5;
  const missing = (["name", "email", "phone"] as const).filter((k) => !cv.contact[k].trim());
  const symbols = bullets.filter((b) => /[\p{Extended_Pictographic}★☆✓✔✗►▪■●◆→]/u.test(b)).length;
  const long = bullets.filter((b) => b.length > MAX_BULLET).length;
  const limit = onePage ? 1 : 2;

  const checks: Check[] = [
    { id: "contact", ok: !missing.length, what: { missing: missing.join(",") } },
    { id: "headings", ok: true },
    { id: "layout", ok: true },
    { id: "title", ok: titled, what: { title } },
    { id: "dateFormat", ok: formats.length <= 1, what: { formats: formats.join(", ") } },
    { id: "keywords", ok: !once.length && !stuffed.length, what: { once: once.map((k) => k.keyword).join(", "), stuffed: stuffed.map((k) => k.keyword).join(", ") } },
    { id: "jobDates", ok: !undated.length, what: { jobs: undated.join(", ") } },
    { id: "symbols", ok: !symbols, what: { n: String(symbols) } },
    { id: "bullets", ok: !long, what: { n: String(long) } },
    { id: "length", ok: pages <= limit + 0.02, what: { pages: (Math.ceil(pages * 10) / 10).toFixed(1), limit: String(limit) } },
  ];
  const covered = keywords.length ? found.length / keywords.length : 1;
  const passed = checks.filter((c) => c.ok).length / checks.length;
  return { score: Math.round((covered * 0.65 + passed * 0.35) * 100), keywords, checks };
}
