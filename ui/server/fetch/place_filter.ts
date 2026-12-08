// A careers site's own place filter. A long list read whole is read in part (list.ts MAX_PAGES) and most of what it
// reads is elsewhere; asked for the person's places, the same site lists only theirs. The filter is found in the list
// page itself, never guessed from the site's name:
//   1. a GET form with a place field: a select whose option names a place, or a text box;
//   2. filter values the page lists under a place field ("field":"country" ... "Germany"), on a page whose own state
//      holds a "filter" object: ?filter[<field>][0]=<value>;
//   3. a place key in the page's own query state ("locationName":""): ?<key>=<value>.
// An address is kept only on evidence that it filters: the list it gives says it holds fewer jobs than the whole list
// and more than none, and its first job and its last name one of the places on their own pages.
import { claimedTotal } from "./list.ts";
import type { ListRead } from "./list.ts";
import type { PageRead } from "./read.ts";

const PLACE_KEY = /^(?:locations?|location_?name|country|countries|city|cities|state|province|region|place|where|loc)$/i;
const fold = (s: string) => s.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const attr = (tag: string, name: string) => new RegExp(`\\b${name}\\s*=\\s*["']([^"']*)["']`, "i").exec(tag)?.[1];
const placeKey = (name: string | undefined): name is string => !!name && PLACE_KEY.test(name.replace(/\W/g, ""));

// Addresses of the list filtered to one place, broadest place first. `terms` as text.ts placeTerms gives them: the
// person's places in every spelling, the country last. A free-text field takes any text, so it says nothing of the place:
// it gets the broadest place only. `place` is the place each address asks for, as the person's places spell it.
export type PlaceAddress = { url: string; place: string };
export function placeFilters(html: string, pageUrl: string, terms: readonly string[]): PlaceAddress[] {
  if (terms.length === 0) return [];
  const order = [...terms].reverse();
  const found: { rank: number; url: string }[] = [];
  const add = (href: string, key: string, value: string, rank: number) => {
    try {
      const u = new URL(href.replace(/&amp;/g, "&"), pageUrl);
      if (u.host !== new URL(pageUrl).host) return;
      u.hash = "";
      u.searchParams.set(key, value);
      found.push({ rank, url: u.href });
    } catch {
      // Not an address.
    }
  };
  for (const [, form, body] of html.matchAll(/<form\b([^>]*)>([\s\S]*?)<\/form>/gi)) {
    if (/\bmethod\s*=\s*["']?post/i.test(form!)) continue;
    const action = attr(form!, "action") ?? pageUrl;
    for (const [, select, options] of body!.matchAll(/<select\b([^>]*)>([\s\S]*?)<\/select>/gi)) {
      const name = attr(select!, "name");
      if (!placeKey(name)) continue;
      for (const [, option, text] of options!.matchAll(/<option\b([^>]*)>([^<]*)/gi)) {
        const rank = order.findIndex((t) => fold(t) === fold(text!));
        if (rank >= 0) add(action, name, attr(option!, "value") ?? text!.trim(), rank);
      }
    }
    for (const [input] of body!.matchAll(/<input\b[^>]*>/gi)) {
      const name = attr(input, "name");
      if (placeKey(name) && /^(?:text|search)$/i.test(attr(input, "type") ?? "text")) add(action, name, order[0]!, 0);
    }
  }
  if (/"params"\s*:\s*\{\s*"filter"\s*:\s*\{/.test(html)) {
    const fields = [...html.matchAll(/"field"\s*:\s*"([A-Za-z_]+)"/g)];
    fields.forEach((m, i) => {
      if (!PLACE_KEY.test(m[1]!)) return;
      const values = html.slice(m.index!, fields[i + 1]?.index ?? m.index! + 50_000);
      order.forEach((t, rank) => {
        if (new RegExp(`"${escape(t)}"`, "i").test(values)) add(pageUrl, `filter[${m[1]}][0]`, t, rank);
      });
    });
  }
  for (const [, state] of html.matchAll(/"params"\s*:\s*\{([^{}]*)\}/g)) {
    for (const [, key] of state!.matchAll(/"([A-Za-z_]+)"\s*:\s*""/g)) if (placeKey(key)) add(pageUrl, key, order[0]!, 0);
  }
  found.sort((a, b) => a.rank - b.rank);
  return [...new Map(found.map((f) => [f.url, { url: f.url, place: order[f.rank]! }])).values()];
}

// Whether a place a job's page states names one of the places, as a whole word or phrase.
export function namesPlace(text: string, terms: readonly string[]): boolean {
  const padded = ` ${fold(text)} `;
  return terms.some((t) => fold(t) !== "" && padded.includes(` ${fold(t)} `));
}

export type PlaceFilterIo = {
  // The list page as it is, read once.
  page(url: string): Promise<PageRead>;
  // A filtered list read whole, its next pages keeping the filter.
  list(url: string): Promise<ListRead>;
  // The place a job's own page states, or null.
  place(url: string): Promise<string | null>;
};

// The most addresses tried, each costing its list and up to two job pages.
export const PLACE_FILTER_TRIES = 3;

// The list's own filter for the places, with the filtered list it read; null when the page offers none that holds.
export async function findPlaceFilter(listUrl: string, terms: readonly string[], io: PlaceFilterIo): Promise<(PlaceAddress & { list: ListRead }) | null> {
  if (terms.length === 0) return null;
  const first = await io.page(listUrl);
  if (first.outcome.kind !== "ok") return null;
  const whole = claimedTotal(first.outcome.html);
  if (whole === null) return null;
  for (const { url, place: asked } of placeFilters(first.outcome.html, first.outcome.finalUrl, terms).slice(0, PLACE_FILTER_TRIES)) {
    const list = await io.list(url);
    const claimed = list.how.claimed ?? null;
    if (list.outcome.kind !== "ok" || claimed === null || claimed <= 0 || claimed >= whole || list.anchors.length === 0) continue;
    const samples = [...new Set([list.anchors[0]!.url, list.anchors.at(-1)!.url])];
    let holds = true;
    for (const sample of samples) {
      const place = await io.place(sample);
      if (!place || !namesPlace(place, terms)) {
        holds = false;
        break;
      }
    }
    if (holds) return { url, place: asked, list };
  }
  return null;
}
