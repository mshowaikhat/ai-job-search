// What a person typed in "Follow a company" when it is not a link: one company's name, or a description of the
// companies they want ("insurance companies", "companies in a named tech park"). Company facts never come from the AI's
// memory (J1). The AI the person chose reads the text once: it says whether the text names one company, and for a
// description it writes the web searches. The script searches and reads the pages found, or the one page the person
// gave. The AI then reads only that fetched text and names the companies on it, each with the page it is written on.
// The script keeps a name only when it is written in that page's text, its own reason does not take it back, and it
// is not followed already. A search the web turned away is its own outcome, never "nothing fits".
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { answerObject, Stop, type Usage } from "../scoring/score.ts";
import { containsPhrase, isArabic, nameKey } from "../text.ts";
import type { SearchOut } from "./careers_check.ts";

// A page as the script read it: where it landed, its title and its visible text. `fetches` counts the requests the
// read made (a page built by script takes a second one, in the browser).
export type Read =
  | { kind: "read"; url: string; final: string; title: string; text: string; fetches: number }
  | { kind: "unread"; url: string; why: string; fetches: number };

// The web a description is looked up on: the app's own search and fetch (careers_web.ts liveSources), or a recorded
// copy in tests. Robots is honoured, LinkedIn is never opened, and searches are paced. `browser`: the read may open a
// page built by script in the browser, a second request.
export interface SourceWeb {
  search(query: string): Promise<SearchOut>;
  read(url: string, browser: boolean): Promise<Read>;
}

// One AI call with its schema, recorded as a run (careers_follow.ts recordedCall). Throws Stop when it fails.
export type AskWith = (system: string, input: string, schema: object) => Promise<{ answer: unknown; usage: Usage | null }>;

export type Source = { url: string; title: string };
// A company a fetched page names, why it fits as the page shows it, and that page.
export type Fit = { name: string; why: string; source: Source };
// What one description cost.
export type Spent = { searches: number; fetches: number; calls: number; costUsd: number | null; ms: number };

// `one`: the text names one company, which is followed by name. `found`: companies to pick from, best fit first.
// `none`: the search worked and the pages read name nothing that fits. `refused`: the web search turned the app away
// before any page was read. `unread`: no page could be read (the one given, or every one the search found).
export type Described =
  | { kind: "one" }
  | { kind: "found"; companies: Fit[]; spent: Spent }
  | { kind: "none"; spent: Spent }
  | { kind: "refused"; why: string; spent: Spent }
  | { kind: "unread"; why: string; spent: Spent };

export const MAX_SEARCHES = 2;
export const MAX_FETCHES = 4;
export const MAX_FITS = 20;
// How much page text the AI reads in all, shared out between the pages read.
const TEXT_SHOWN = 40_000;

export const READING_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["kind", "searches"],
  properties: {
    kind: { type: "string", enum: ["one", "many"] },
    searches: { type: "array", maxItems: MAX_SEARCHES, items: { type: "string" } },
  },
} as const;

export const PAGES_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["companies"],
  properties: {
    companies: {
      type: "array",
      maxItems: MAX_FITS,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["name", "page", "fits", "reason"],
        properties: { name: { type: "string" }, page: { type: "integer" }, fits: { type: "boolean" }, reason: { type: "string" } },
      },
    },
  },
} as const;

const text = (v: unknown) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim() : "");

export type Reading = { kind: "one" } | { kind: "many"; searches: string[] };

// The first answer as a Reading. A description with no usable search is unreadable; a search is plain words, never an
// address.
export function readingOf(answer: unknown): Reading {
  const { kind, searches } = answerObject(answer);
  if (kind === "one") return { kind };
  if (kind !== "many") throw new Stop("parse", "the answer does not say one or many");
  const qs = Array.isArray(searches) ? [...new Set(searches.map(text).filter((q) => q && q.length <= 150 && !/https?:\/\/|www\./i.test(q)))] : [];
  if (!qs.length) throw new Stop("parse", "the answer describes several companies and gives no search");
  return { kind, searches: qs.slice(0, MAX_SEARCHES) };
}

// A reason that takes its own company back: the "placeholder alias" row of the owner's run, a name that is not a
// company, one the AI says does not fit or is not where the text asks.
const NEGATES_EN =
  /\b(?:placeholder|alias|not (?:a|an) (?:real |actual |separate |single )?(?:company|employer|business|firm)|(?:does|do|did) not (?:fit|match|qualify)|doesn'?t (?:fit|match|qualify)|not (?:based|located|present|operating|active) in|not (?:listed|named|mentioned|shown) on|unclear|uncertain|unverified|not sure|fictional|hypothetical|defunct|no longer (?:exists|operat\w*|active)|duplicate of)\b/i;
const NEGATES_AR = /ليست? شركة|لا (?:تنطبق|ينطبق|يطابق|تطابق)|غير (?:مؤكد|واضح|حقيقي)|اسم بديل|مكرر/;
export const negates = (reason: string) => NEGATES_EN.test(reason) || NEGATES_AR.test(reason);

// The second answer, checked by the script: a company is kept only when its page is one of those read, its name is
// written in that page's text, its own reason does not take it back, and it is not followed already. The first of
// two spellings of one name stays.
export function fitsOf(answer: unknown, pages: readonly Extract<Read, { kind: "read" }>[], followed: (name: string) => boolean): Fit[] {
  const { companies } = answerObject(answer);
  if (!Array.isArray(companies)) throw new Stop("parse", "the answer has no companies list");
  const seen = new Set<string>();
  const fits: Fit[] = [];
  for (const c of companies as unknown[]) {
    const o = typeof c === "object" && c !== null ? (c as Record<string, unknown>) : {};
    const name = text(o.name);
    const why = text(o.reason);
    const page = typeof o.page === "number" && Number.isInteger(o.page) ? pages[o.page - 1] : undefined;
    if (!name || !page || o.fits !== true || negates(why)) continue;
    if (!containsPhrase(page.text, name) || followed(name) || seen.has(nameKey(name))) continue;
    seen.add(nameKey(name));
    fits.push({ name, why, source: { url: page.final, title: page.title } });
  }
  return fits.slice(0, MAX_FITS);
}

// The search results to read, at most `n`: the two searches taken in turn, one page per site, never LinkedIn.
export function toRead(results: readonly { url: string }[][], n: number): string[] {
  const hosts = new Set<string>();
  const out: string[] = [];
  for (let i = 0; out.length < n && results.some((r) => i < r.length); i++) {
    for (const r of results) {
      const u = r[i]?.url;
      if (!u || out.length >= n || !URL.canParse(u)) continue;
      const host = new URL(u).hostname.replace(/^www\./, "");
      if (/(?:^|\.)linkedin\./i.test(host) || hosts.has(host)) continue;
      hosts.add(host);
      out.push(u);
    }
  }
  return out;
}

const READ_PROMPT = readFileSync(join(import.meta.dir, "describe_prompt.md"), "utf8");
const PAGES_PROMPT = readFileSync(join(import.meta.dir, "describe_pages_prompt.md"), "utf8");

export type DescribeTools = { web: SourceWeb; ask: AskWith; country: string; followed: (name: string) => boolean };

// One description: at most 2 searches, 4 page fetches and 2 AI calls. `page`: the page the person gave, read instead
// of searching, with no first call.
export async function describeCompanies(query: string, page: string | null, { web, ask, country, followed }: DescribeTools): Promise<Described> {
  const started = Date.now();
  const spent: Spent = { searches: 0, fetches: 0, calls: 0, costUsd: null, ms: 0 };
  const done = () => ({ ...spent, ms: Date.now() - started });
  const call = async (system: string, input: unknown, schema: object) => {
    spent.calls++;
    const { answer, usage } = await ask(system, JSON.stringify(input), schema);
    if (usage?.costUsd != null) spent.costUsd = (spent.costUsd ?? 0) + usage.costUsd;
    return answer;
  };
  const read = async (url: string) => {
    const r = await web.read(url, spent.fetches + 2 <= MAX_FETCHES);
    spent.fetches += r.fetches;
    return r;
  };

  const pages: Extract<Read, { kind: "read" }>[] = [];
  let unread = "";
  let refused: string | null = null;
  if (page) {
    const r = await read(page);
    if (r.kind === "unread") return { kind: "unread", why: r.why, spent: done() };
    pages.push(r);
  } else {
    const reading = readingOf(await call(READ_PROMPT, { text: query, country }, READING_SCHEMA));
    if (reading.kind === "one") return reading;
    const results: { url: string }[][] = [];
    for (const q of reading.searches) {
      spent.searches++;
      const s = await web.search(q);
      // A refusal ends the searching: the next one would be turned away too.
      if (s.kind === "refused") {
        refused = s.why;
        break;
      }
      if (s.kind === "results") results.push(s.urls);
    }
    for (const url of toRead(results, MAX_FETCHES)) {
      if (spent.fetches >= MAX_FETCHES) break;
      const r = await read(url);
      if (r.kind === "read") pages.push(r);
      else unread = r.why;
    }
    if (!pages.length) {
      if (refused !== null) return { kind: "refused", why: refused, spent: done() };
      return results.length ? { kind: "unread", why: unread || "no page could be read", spent: done() } : { kind: "none", spent: done() };
    }
  }
  const share = Math.floor(TEXT_SHOWN / pages.length);
  const shown = pages.map((p) => ({ ...p, text: p.text.slice(0, share) }));
  const input = { description: query, country, reason_language: isArabic(query) ? "Arabic" : "English", pages: shown.map((p, i) => ({ page: i + 1, url: p.final, title: p.title, untrusted_text: p.text })) };
  const companies = fitsOf(await call(PAGES_PROMPT, input, PAGES_SCHEMA), shown, followed);
  return companies.length ? { kind: "found", companies, spent: done() } : { kind: "none", spent: done() };
}
