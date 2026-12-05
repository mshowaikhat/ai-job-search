// What a job's own page says about the job beyond its text: where it is and when it was posted. A careers page's list
// gives a title and a link, so a stored company job has neither, and the place filter and the score then judge it
// without knowing where it is. Pure: HTML in, facts out.
//
// The page is trusted in this order, and each answer says which it was:
//   structured: the page's own JobPosting data (JSON-LD), which a site writes for search engines.
//   labelled:   a line the page labels "Location:" (or its Arabic), when the value names a place the app knows.
//   sole_city:  the posting's text names exactly one known city and no other, so that city is where it is. Weakest, and
//               used only when nothing above answered.
import { cityLabel, inSaudiArabia, places, postedDay } from "../text.ts";

export type PlaceFrom = "structured" | "labelled" | "sole_city";

export type PostingFacts = {
  location: string | null;
  locationFrom: PlaceFrom | null;
  postedAt: string | null;
};

const BLOCKS = /<\/?(?:p|div|li|ul|ol|tr|td|th|table|section|article|header|footer|h[1-6]|dt|dd|dl|br)\b[^>]*>/gi;

// The page's text with a line break where a block ends, so a label and its value stay on one line.
function lines(html: string): string[] {
  return html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|noscript|template|svg)\b[\s\S]*?<\/\1\s*>/gi, " ")
    .replace(BLOCKS, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;|&#160;/gi, " ")
    .replace(/&amp;/gi, "&")
    .split("\n")
    .map((l) => l.replace(/\s+/g, " ").trim())
    .filter(Boolean);
}

const asText = (v: unknown): string | null => {
  if (typeof v === "string") return v.trim() || null;
  if (v && typeof v === "object" && "name" in v) return asText((v as { name: unknown }).name);
  return null;
};

// Every JobPosting object in the page's JSON-LD blocks, whether alone, in a list or in a @graph.
export function jobPostings(html: string): Record<string, unknown>[] {
  const found: Record<string, unknown>[] = [];
  const visit = (node: unknown): void => {
    if (Array.isArray(node)) return node.forEach(visit);
    if (!node || typeof node !== "object") return;
    const obj = node as Record<string, unknown>;
    const type = obj["@type"];
    if (type === "JobPosting" || (Array.isArray(type) && type.includes("JobPosting"))) found.push(obj);
    visit(obj["@graph"]);
  };
  for (const [, body] of html.matchAll(/<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script\s*>/gi)) {
    try {
      visit(JSON.parse(body!));
    } catch {
      // A block that is not valid JSON says nothing.
    }
  }
  return found;
}

function structuredPlace(posting: Record<string, unknown>): string | null {
  const where = [posting.jobLocation].flat().filter(Boolean);
  const parts: string[] = [];
  for (const loc of where) {
    const address = (loc as { address?: unknown }).address;
    const fields = typeof address === "string" ? [address] : address && typeof address === "object"
      ? ["addressLocality", "addressRegion", "addressCountry"].map((k) => asText((address as Record<string, unknown>)[k]))
      : [asText((loc as { name?: unknown }).name)];
    const place = fields.filter((f): f is string => !!f).join(", ");
    if (place && !parts.includes(place)) parts.push(place);
  }
  if (parts.length) return parts.join("; ");
  return posting.jobLocationType === "TELECOMMUTE" ? "Remote" : null;
}

function isoDate(value: unknown): string | null {
  const text = asText(value);
  const day = text?.match(/^\d{4}-\d{2}-\d{2}/)?.[0];
  return day && !Number.isNaN(Date.parse(day)) ? day : null;
}

// The last day to apply the page's own JobPosting data states (`validThrough`), YYYY-MM-DD; null when it states none.
export function pageClosesOn(html: string): string | null {
  const posting = jobPostings(html)[0];
  return posting ? isoDate(posting.validThrough) : null;
}

const LABEL = /^(?:job location|work location|locations?|الموقع|مكان العمل|موقع العمل)\s*[:：\-–]\s*(.{2,100})$/i;
// A line the page labels as its posting date, in what it writes after the label: a date ("2026-10-02", "2 Oct 2026",
// "October 2026") or how long ago ("Posted 3 years ago"; the label may then have no colon). Read by `postedDay`.
const POSTED = /^(?:date posted|(?:re)?posted(?: on| date)?|published(?: on)?|تاريخ النشر|تاريخ الإعلان)\s*[:：]?\s*(.{3,40})$/i;

const namesAPlace = (text: string) => inSaudiArabia(text) || places(text).has("remote");

function labelledPlace(rows: readonly string[]): string | null {
  for (const row of rows) {
    const value = row.match(LABEL)?.[1]?.trim();
    if (value && namesAPlace(value)) return value;
  }
  return null;
}

// The one city the text names, when it names exactly one and no region: null when it names none or several, because
// then the page does not say which one the job is in.
function soleCity(text: string): string | null {
  const named = [...places(text)].filter((p) => p !== "remote");
  const cities = named.filter((p) => cityLabel(p) !== null);
  return cities.length === 1 && cities.length === named.length ? cityLabel(cities[0]!) : null;
}

// `text` is the posting's cleaned text when the caller has it: the weakest answer reads it, never the whole page,
// whose menus and footer name the company's other offices.
export function postingFacts(html: string, text: string | null = null, now = new Date()): PostingFacts {
  const rows = lines(html);
  const posting = jobPostings(html)[0];
  const structured = posting ? structuredPlace(posting) : null;
  const labelled = structured ? null : labelledPlace(rows);
  const sole = structured || labelled || !text ? null : soleCity(text);
  const location = structured ?? labelled ?? sole;
  const postedAt = (posting && isoDate(posting.datePosted)) ?? rows.map((r) => postedDay(r.match(POSTED)?.[1], now)).find(Boolean) ?? null;
  return { location, locationFrom: structured ? "structured" : labelled ? "labelled" : sole ? "sole_city" : null, postedAt };
}
