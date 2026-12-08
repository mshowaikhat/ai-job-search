// A careers site's own place filter, found in its list page and kept only on evidence that it filters, on a made-up
// site shaped like the one the owner follows: a long list that states its total, a filter state in the page, filter
// values under place fields, and a next-page link that drops the filter.
import { expect, test } from "bun:test";
import { readList, type ListRead } from "../server/fetch/list.ts";
import { findPlaceFilter, namesPlace, placeFilters, type PlaceFilterIo } from "../server/fetch/place_filter.ts";
import type { PageRead } from "../server/fetch/read.ts";
import { placeTerms } from "../server/text.ts";
import { fakeWeb, html, listRead } from "./fake_web.ts";

const SITE = "https://careers.northwind-energy.example";
const LIST = `${SITE}/jobs`;
const SAUDI = placeTerms(["Dammam", "Eastern Province", "Riyadh"], "Saudi Arabia");
const GERMAN = placeTerms(["Munich"], "Germany");
const at = (base: string, ...pairs: [string, string][]) => {
  const u = new URL(base);
  for (const [k, v] of pairs) u.searchParams.set(k, v);
  return u.href;
};

// The page's own state, as such a site embeds it: the active filter, the place fields' values and the query fields.
const STATE = `<script>window.__STATE__ = {"params":{"filter":{}},"facets":[
  {"field":"category","values":[{"value":"Engineering"}]},
  {"field":"city","values":[{"value":"Dammam","count":9},{"value":"Munich","count":4}]},
  {"field":"country","values":[{"value":"Saudi Arabia","count":12},{"value":"Germany","count":30}]}],
  "search":{"params":{"keyword":"","locationName":""}}};</script>`;
const jobs = (from: number, n: number, where: string) =>
  Array.from({ length: n }, (_, i) => `<article><a href="/jobs/engineer-${from + i}">Engineer ${from + i}</a><p>${where}</p></article>`).join("");
const WHOLE = html(`<h2>We found 400 jobs</h2>${STATE}${jobs(1, 10, "Houston")}`);

test("a Saudi profile: the country filter first, then the query field, then each city the page lists", () => {
  expect(placeFilters(WHOLE, LIST, SAUDI)).toEqual([
    { url: at(LIST, ["filter[country][0]", "Saudi Arabia"]), place: "Saudi Arabia" },
    { url: at(LIST, ["locationName", "Saudi Arabia"]), place: "Saudi Arabia" },
    { url: at(LIST, ["filter[city][0]", "Dammam"]), place: "Dammam" },
  ]);
});

test("a German profile: the same page asked for Germany and Munich", () => {
  expect(placeFilters(WHOLE, LIST, GERMAN)).toEqual([
    { url: at(LIST, ["filter[country][0]", "Germany"]), place: "Germany" },
    { url: at(LIST, ["locationName", "Germany"]), place: "Germany" },
    { url: at(LIST, ["filter[city][0]", "Munich"]), place: "Munich" },
  ]);
});

test("a GET form's place select gives its option's value; a POST form, another site's form and no places give nothing", () => {
  const form = (attrs: string) => html(`<form ${attrs}><select name="country"><option value="">Any</option><option value="SA">Saudi Arabia</option><option value="DE">Germany</option></select><input type="text" name="q"></form>`);
  expect(placeFilters(form(`action="/search"`), LIST, SAUDI)).toEqual([{ url: at(`${SITE}/search`, ["country", "SA"]), place: "Saudi Arabia" }]);
  expect(placeFilters(form(`action="/search"`), LIST, GERMAN)).toEqual([{ url: at(`${SITE}/search`, ["country", "DE"]), place: "Germany" }]);
  expect(placeFilters(form(`action="/search" method="post"`), LIST, SAUDI)).toEqual([]);
  expect(placeFilters(form(`action="https://ads.example/search"`), LIST, SAUDI)).toEqual([]);
  expect(placeFilters(WHOLE, LIST, [])).toEqual([]);
});

test("a place is named as a whole word: Dammam names Dammam, not a word that holds it", () => {
  expect(namesPlace("Dammam, Eastern Province, SA", SAUDI)).toBe(true);
  expect(namesPlace("Munich, Bavaria, DE", SAUDI)).toBe(false);
  expect(namesPlace("Munich, Bavaria, DE", GERMAN)).toBe(true);
});

// The filtered list: 12 jobs over two pages, its next link without the filter, which there lists other places.
const FILTERED = at(LIST, ["filter[country][0]", "Saudi Arabia"]);
const PAGE_2 = `${SITE}/jobs/page/2`;
const filteredSite = () =>
  fakeWeb({
    [FILTERED]: { plain: html(`<h2>We found 12 jobs</h2>${jobs(100, 10, "Dammam")}<a rel="next" href="/jobs/page/2">Next</a>`) },
    [at(PAGE_2, ["filter[country][0]", "Saudi Arabia"])]: { plain: html(`<h2>We found 12 jobs</h2>${jobs(110, 2, "Riyadh")}`) },
    [PAGE_2]: { plain: html(`<h2>We found 400 jobs</h2>${jobs(11, 10, "Houston")}`) },
  });

test("a filtered list's next pages keep the filter the site's own next link drops", async () => {
  const kept = await readList(FILTERED, { runner: filteredSite().runner, maxRung: "plain", keepQuery: true });
  expect(kept.anchors.map((a) => a.title)).toEqual(Array.from({ length: 12 }, (_, i) => `Engineer ${100 + i}`));
  expect(kept.how).toMatchObject({ claimed: 12, capped: null });
  // Read as any other list, its second page is the whole list's, and the filtered one is never read.
  const site = filteredSite();
  const lost = await readList(FILTERED, { runner: site.runner, maxRung: "plain" });
  expect(site.fetched).toEqual([FILTERED, PAGE_2]);
  expect(lost.anchors.some((a) => a.title === "Engineer 110")).toBe(false);
});

// What a site answers in findPlaceFilter: the list page, each candidate's list (a stated total and its job links), and
// the place each job's own page states.
function io(lists: Record<string, { claimed: number | null; places: string[] }>): PlaceFilterIo & { asked: string[] } {
  const asked: string[] = [];
  const places = new Map<string, string>();
  return {
    asked,
    page: async (url): Promise<PageRead> => {
      asked.push(url);
      return { outcome: { kind: "ok", html: WHOLE, finalUrl: url, rung: "plain" }, found: "plain", how: { start: "plain", remembered: false, steps: [] } } as PageRead;
    },
    list: async (url): Promise<ListRead> => {
      asked.push(url);
      const l = lists[url];
      if (!l) return listRead({ kind: "error", message: "not found" } as never);
      const body = l.places.map((p, i) => {
        places.set(`${url}#${i}`, p);
        return `<a href="/jobs/engineer-${i}">Engineer ${i}</a>`;
      });
      const read = listRead({ kind: "ok", html: html(body.join("")), finalUrl: url, rung: "plain" } as never);
      return { ...read, anchors: l.places.map((_, i) => ({ url: `${url}#${i}`, title: `Engineer ${i}` })), how: { ...read.how, claimed: l.claimed } };
    },
    place: async (url) => {
      asked.push(url);
      return places.get(url) ?? null;
    },
  };
}

test("a filter is kept when its list says it holds fewer jobs, more than none, and its first and last jobs are in the places", async () => {
  const site = io({ [FILTERED]: { claimed: 12, places: ["Dammam, Eastern Province, SA", "Houston, TX, US", "Riyadh, Riyadh Province, SA"] } });
  const found = await findPlaceFilter(LIST, SAUDI, site);
  expect(found).toMatchObject({ url: FILTERED, place: "Saudi Arabia" });
  expect(found?.list.anchors).toHaveLength(3);
  // The list page, the filtered list, its first job and its last: nothing more is read.
  expect(site.asked).toEqual([LIST, FILTERED, `${FILTERED}#0`, `${FILTERED}#2`]);
});

test("a filter the site ignores, one that lists none, or one whose last job is elsewhere is not kept", async () => {
  const query = at(LIST, ["locationName", "Saudi Arabia"]);
  const city = at(LIST, ["filter[city][0]", "Dammam"]);
  const site = io({
    [FILTERED]: { claimed: 400, places: ["Houston, TX, US"] },
    [query]: { claimed: 0, places: [] },
    [city]: { claimed: 9, places: ["Dammam, Eastern Province, SA", "Houston, TX, US"] },
  });
  expect(await findPlaceFilter(LIST, SAUDI, site)).toBeNull();
  expect(site.asked).toEqual([LIST, FILTERED, query, city, `${city}#0`, `${city}#1`]);
});

test("no places, or a list page that states no total, asks for no filter", async () => {
  const site = io({});
  expect(await findPlaceFilter(LIST, [], site)).toBeNull();
  expect(site.asked).toEqual([]);
  const silent = { ...site, page: async (url: string) => ({ ...(await site.page(url)), outcome: { kind: "ok", html: html(STATE), finalUrl: url, rung: "plain" } }) as PageRead };
  expect(await findPlaceFilter(LIST, SAUDI, silent)).toBeNull();
  expect(site.asked).toEqual([LIST]);
});
