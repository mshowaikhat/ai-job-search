// Text matching shared by the filters and dedup, for Arabic and English alike.
import { localDay } from "./choices.ts";
import { CITIES, REGIONS, SHOWN_ONLY, type PlaceEntry } from "./place_names.ts";

// Harakat, Quranic marks, superscript alef and tatweel: spelling variants, not letters.
const ARABIC_MARKS = /[ؐ-ًؚ-ٰٟۖ-ۭـ]/g;

export function normalize(text: string): string {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replace(ARABIC_MARKS, "")
    .replace(/[أإآٱ]/g, "ا")
    .replace(/ى/g, "ي")
    .replace(/ة/g, "ه");
}

// Words, with the Arabic article dropped so "المدير" and "مدير" are one token.
export function tokens(text: string): string[] {
  return normalize(text)
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
    .map((t) => t.replace(/^و?ال(?=\p{L}{2})/u, ""));
}

// A company or place name reduced to its words, so "Saudi Awwal Bank" and
// "saudi-awwal bank" are one name and "الشركة" matches "شركة".
export const nameKey = (text: string): string => tokens(text).join(" ");

// True when `phrase`'s tokens appear in `text`'s tokens, in order and adjacent.
// Whole words only: "intern" does not match "Internal Auditor".
export function containsPhrase(text: string, phrase: string): boolean {
  const hay = tokens(text);
  const needle = tokens(phrase);
  if (needle.length === 0) return false;
  for (let i = 0; i + needle.length <= hay.length; i++) {
    if (needle.every((t, j) => hay[i + j] === t)) return true;
  }
  return false;
}

// A leave-out word in a title: `containsPhrase`, and for a short word of two or three Latin letters ("AI", "ML") its
// dotted and spaced spellings too, which `tokens` reads as separate letters: "Backend Developer (A.I.)", "A I Engineer".
export function containsTerm(text: string, term: string): boolean {
  if (containsPhrase(text, term)) return true;
  const letters = nameKey(term);
  if (!/^[a-z]{2,3}$/.test(letters)) return false;
  const hay = tokens(text);
  return hay.some((_, i) => [...letters].every((l, j) => hay[i + j] === l));
}

// Words with a link among them ("insurance companies https://example.com/members"): the companies on that page that
// fit the words. A link alone is a careers page, so it is null, as is text with no link.
export function pageIn(text: string): { words: string; url: string } | null {
  const parts = text.trim().split(/\s+/);
  const at = parts.findIndex((p) => /^https?:\/\/\S+\.\S+/i.test(p) && URL.canParse(p));
  if (at < 0) return null;
  const words = parts.filter((_, i) => i !== at).join(" ").trim();
  return words ? { words, url: parts[at]! } : null;
}

// Mostly Arabic letters, so "محلل بيانات SQL" counts as Arabic.
export function isArabic(text: string): boolean {
  const letters = text.match(/\p{L}/gu)?.length ?? 0;
  const arabic = text.match(/(?=\p{L})\p{Script=Arabic}/gu)?.length ?? 0;
  return arabic * 2 > letters;
}

// Every way a known Saudi place is written: the name setup stores, its Arabic name, and the other spellings
// (place_names.ts).
const spellings = ({ name, ar, also }: PlaceEntry): readonly string[] => [name, ar, ...also];

// A place name's words -> its Arabic name, built once from the tables. A leading "Al" is optional ("Al Khobar", "Al-Jubail").
let arabicNames: Map<string, string> | null = null;
const placeKey = (text: string) => nameKey(text).replace(/^al /, "");

// The Arabic name of a known Saudi or Gulf city, region or country, when `text` is that place and nothing more; null
// for anything else ("Olaya Street", "Berlin", "Riyadh Office").
export function arabicPlace(text: string): string | null {
  arabicNames ??= new Map([
    ...[...Object.values(CITIES), ...Object.values(REGIONS)].flatMap((p) => spellings(p).map((n) => [placeKey(n), p.ar] as const)),
    ...SHOWN_ONLY.flatMap(({ names, ar }) => [...names, ar].map((n) => [placeKey(n), ar] as const)),
  ]);
  return arabicNames.get(placeKey(text)) ?? null;
}

// The name setup stores for a Saudi city or region the text is, in either language and any common spelling ("الخبر",
// "Khobar" and "Al Khubar" are "Al Khobar"; "Eastern Region" and "المنطقة الشرقية" are "Eastern Province"); null for
// any other text. A text that is both a city and a region reads as the city.
let canonicalNames: Map<string, string> | null = null;
export function canonicalPlace(text: string): string | null {
  canonicalNames ??= new Map(
    [...Object.values(CITIES), ...Object.values(REGIONS)].flatMap((p) => spellings(p).map((n) => [placeKey(n), p.name] as const)).reverse(),
  );
  return canonicalNames.get(placeKey(text)) ?? null;
}

// The names a job board may give the user's places, for a board that can be asked for them (ats-search --place): each
// allowed place in every spelling the app knows for it, a region with its cities in theirs, a place the app does not
// know as the user wrote it, and the country the user lives in, which also names its "<country> - Remote" jobs. Empty
// when the user allows every place: then no board is asked for one.
export function placeTerms(allowed: readonly string[], country: string): string[] {
  if (allowed.length === 0) return [];
  const known = <E extends PlaceEntry>(want: string, entries: Record<string, E>) => Object.values(entries).find((p) => spellings(p).some((n) => placeKey(n) === placeKey(want)));
  const terms = allowed.flatMap((want) => {
    const region = known(want, REGIONS);
    if (region) return [...spellings(region), ...region.cities.flatMap((c) => spellings(CITIES[c]!))];
    const city = known(want, CITIES);
    return city ? spellings(city) : [want];
  });
  return [...new Set([...terms, country])];
}

// The places a user can choose, as setup stores them: each region, then the cities in it. A city stands for itself
// only; a region stands for every city in it.
export const SAUDI_PLACES: readonly { region: string; cities: readonly string[] }[] = Object.values(REGIONS).map((r) => ({
  region: r.name,
  cities: r.cities.map((c) => CITIES[c]!.name),
}));

const REMOTE = ["remote", "work from home", "عن بعد", "من المنزل"];

// What a place text names depends on the text alone, and the same texts come back all the time (every job in one
// city, the same allowed places for every job judged), so the answers are kept. Judging 300 jobs against 15 allowed
// places read each text 9,000 times and took a third of a second; kept, it takes a few milliseconds.
const named = new Map<string, ReadonlySet<string>>();
const NAMED_MAX = 5000;

// Where a name's words lie in a text's words, as [start, end) pairs.
function spansOf(hay: readonly string[], name: string): [number, number][] {
  const needle = tokens(name);
  const out: [number, number][] = [];
  for (let i = 0; needle.length > 0 && i + needle.length <= hay.length; i++) {
    if (needle.every((t, j) => hay[i + j] === t)) out.push([i, i + needle.length]);
  }
  return out;
}

// The cities, regions and "remote" a text names: city keys as in CITIES, region keys as in REGIONS. A region's own name
// is not also its city: "Makkah Region" names the region, not the city Makkah, so a user who chose Jeddah still sees it
// as a posting that names only the region.
export function places(text: string): ReadonlySet<string> {
  const kept = named.get(text);
  if (kept) return kept;
  const found = new Set<string>();
  const hay = tokens(text);
  const inRegion: [number, number][] = [];
  for (const [region, entry] of Object.entries(REGIONS)) {
    const spans = spellings(entry).flatMap((name) => spansOf(hay, name));
    if (spans.length) found.add(region);
    inRegion.push(...spans);
  }
  for (const [city, entry] of Object.entries(CITIES)) {
    const spans = spellings(entry).flatMap((name) => spansOf(hay, name));
    if (spans.some(([a, b]) => !inRegion.some(([ra, rb]) => ra <= a && b <= rb))) found.add(city);
  }
  if (REMOTE.some((name) => containsPhrase(text, name))) found.add("remote");
  if (named.size >= NAMED_MAX) named.clear();
  named.set(text, found);
  return found;
}

// How a city key from `places` is written for a person: "ras_tanura" as "Ras Tanura". Null for a region or "remote".
export function cityLabel(place: string): string | null {
  return CITIES[place]?.name ?? null;
}

const isRegion = (place: string) => place in REGIONS;
const isCity = (place: string) => place in CITIES;

// The cities a place stands for: a city itself, every city of a region.
const citiesOf = (place: string): readonly string[] => (isCity(place) ? [place] : (REGIONS[place]?.cities ?? []));

// A posting is remote when its source says so, or when its location text does
// (for sources without the flag).
export function isRemote(job: { location: string | null; remote?: boolean | null }): boolean {
  return job.remote === true || (!!job.location && places(job.location).has("remote"));
}

// The country itself, for a posting that names no city ("Saudi Arabia", "KSA").
// Not in CITIES: two postings would then read as one place for sharing a country.
const SAUDI_ARABIA = ["saudi", "ksa", "السعودية", "saudi arabia", "kingdom of saudi arabia"];
// A job system's two-letter country code as the last part of a place ("Jubail Plant, sa"). Only the last part: in
// "Adelaide, SA, AU" the SA is South Australia, as the ats-search readers read it.
const SAUDI_CODE = /(?:^|[,،])\s*sa\s*$/i;
const namesCountry = (text: string) => SAUDI_ARABIA.some((name) => containsPhrase(text, name)) || SAUDI_CODE.test(text);

// The countries, by every name the runtime knows for them in English and Arabic and the short names postings write,
// each with its English name.
const NOT_COUNTRIES = new Set(["EU", "EZ", "UN", "QO", "XA", "XB", "ZZ"]);
const fold = (text: string) => text.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/&/g, " and ").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
let countries: { names: Map<string, string>; codes: Set<string> } | null = null;
function countryTable() {
  if (!countries) {
    const names = new Map<string, string>();
    const codes = new Set<string>();
    const english = new Intl.DisplayNames(["en"], { type: "region" });
    const arabic = new Intl.DisplayNames(["ar"], { type: "region" });
    const letters = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
    for (const code of [...letters].flatMap((a) => [...letters].map((b) => a + b))) {
      const name = english.of(code);
      if (NOT_COUNTRIES.has(code) || !name || name === code) continue;
      codes.add(code);
      for (const other of [name, arabic.of(code)]) if (other) names.set(fold(other), name);
    }
    for (const [short, code] of [["usa", "US"], ["uk", "GB"], ["uae", "AE"], ["ksa", "SA"], ["turkey", "TR"], ["czech republic", "CZ"]] as const) {
      names.set(short, english.of(code)!);
    }
    countries = { names, codes };
  }
  return countries;
}
// The English name of the country a short text is, and nothing more; null for anything else.
export const countryName = (text: string): string | null => countryTable().names.get(fold(text)) ?? null;

// A job system's two-letter country code as the last part of a place ("Adelaide, SA, AU"), as SAUDI_CODE reads Saudi's,
// or as the first part of its site code ("US-TX-HOUSTON-4101 OATES RD"). Saudi's own site codes ("SA-RUH-01") do not
// say where in the country the job is, so they are left to the rest of the text.
const LAST_CODE = /[,،]\s*([a-z]{2})\s*$/i;
const SITE_CODE = /^([A-Z]{2})-[A-Z]/;

// Whether a place text names a place at all: a city or region of this module, a country by name or by a job system's
// code, or a Gulf place abroad the app knows (SHOWN_ONLY). A site's own name for a place ("KAFD", "Head Office",
// "SA-RUH-01") names none: nobody can tell from it whether the job is in the user's places.
export function namesPlace(text: string): boolean {
  if ([...places(text)].some((p) => p !== "remote") || namesCountry(text)) return true;
  if (SHOWN_ONLY.some(({ names, ar }) => [...names, ar].some((n) => containsPhrase(text, n)))) return true;
  const code = (LAST_CODE.exec(text)?.[1] ?? SITE_CODE.exec(text.trim())?.[1])?.toUpperCase();
  if (code && code !== "SA" && countryTable().codes.has(code)) return true;
  return text.split(/[,،;|/\xb7\u2022()]|\s[-–—]\s/).some((part) => {
    const words = part.trim().split(/\s+/);
    return words.some((_, from) => countryName(words.slice(from).join(" ")) !== null);
  });
}

// Whether a place text says where the job is. No text does not, and neither does a count of places ("2 Locations",
// "Multiple locations"), which a board writes for a job open in several: nobody can tell from it where they are.
const PLACE_COUNT = /^(?:\d+|multiple|several|various|many)\s+(?:locations?|places|sites|offices)$|^(?:مواقع متعددة|عدة مواقع)$/i;
export const statesPlace = (text: string | null | undefined): text is string => !!text?.trim() && !PLACE_COUNT.test(text.trim());

// Every city and region in this module is Saudi.
export function inSaudiArabia(text: string): boolean {
  return namesCountry(text) || [...places(text)].some((p) => p !== "remote");
}

// A place text that lists several places writes them "Riyadh, Saudi Arabia; Dubai, United Arab Emirates", as the
// ats-search readers do. The places of a text, in its order; the text itself when it lists one.
export const placesIn = (text: string): string[] => {
  const each = text.split(/\s*[;؛]\s*/).map((p) => p.trim()).filter(Boolean);
  return each.length ? each : [text];
};

// One text for the places the given texts name, each said once: a place named again, or a wider one around a place
// already named, adds nothing, and a text that states no place, or names none the app can read, adds nothing beside
// one that does. Null when none states a place.
export function joinPlaces(texts: readonly (string | null | undefined)[]): string | null {
  const stated = texts.flatMap((t) => (t ? placesIn(t) : [])).filter(statesPlace);
  const named = stated.filter((t) => namesPlace(t) || isRemote({ location: t }));
  const out: string[] = [];
  for (const one of named.length ? named : stated) {
    if (out.some((o) => samePlaceName(o, one) || saysLess(one, o))) continue;
    out.splice(0, out.length, ...out.filter((o) => !saysLess(o, one)), one);
  }
  return out.join("; ") || null;
}

// A text that lists several places with the ones the user allows first, so the place shown first is one of theirs.
export function wantedFirst(location: string, allowed: readonly string[]): string {
  const each = placesIn(location);
  if (each.length < 2 || allowed.length === 0) return location;
  const rank = new Map(each.map((p) => [p, FITS.indexOf(placeFit(p, allowed))]));
  return each.toSorted((a, b) => rank.get(a)! - rank.get(b)!).join("; ");
}

// Whether two texts list the same places, in any order.
export const samePlaces = (a: string, b: string): boolean => placesIn(a).sort().join("; ") === placesIn(b).sort().join("; ");

// How a posting's place meets the places a user allows.
//   yes:   it names an allowed city, or an allowed region or a city in one.
//   broad: it names only a region or only the country, and the user allows a place inside it. It cannot be judged
//          closer, so it passes with a label rather than being hidden.
//   no:    it names a place (namesPlace) and none of the above.
//   unknown: it names no place the app can read ("KAFD", "Head Office"), so where the job is is not known from it.
// A country in the allowed list ("Saudi Arabia") stands for the whole country only when the list names no city or
// region; beside cities it only lets the country-only postings through, as `broad`. So "Riyadh, Saudi Arabia" never
// makes Jeddah pass.
// A text that lists several places ("Dubai; Riyadh") meets them as well as its best one does: a job open in a place the
// user allows is in it, whatever other places it is also open in.
export type PlaceFit = "yes" | "broad" | "unknown" | "no";
const FITS: readonly PlaceFit[] = ["yes", "broad", "unknown", "no"];
export function placeFit(location: string, allowed: readonly string[]): PlaceFit {
  return placesIn(location).map((one) => onePlaceFit(one, allowed)).reduce((a, b) => (FITS.indexOf(b) < FITS.indexOf(a) ? b : a), "no");
}

function onePlaceFit(location: string, allowed: readonly string[]): PlaceFit {
  const here = places(location);
  const wanted = allowed.flatMap((want) => [...places(want)].filter((p) => p !== "remote"));
  const countryOnly = allowed.filter((want) => namesCountry(want) && ![...places(want)].some((p) => p !== "remote"));
  const narrow = wanted.length > 0;
  if (!narrow && countryOnly.length && inSaudiArabia(location)) return "yes";
  const wantedCities = new Set(wanted.flatMap(citiesOf));
  const hereCities = [...here].filter(isCity);
  if (hereCities.some((c) => wantedCities.has(c))) return "yes";
  if (allowed.some((want) => !namesCountry(want) && containsPhrase(location, want))) return "yes";
  if (hereCities.length) return "no";
  const hereRegions = [...here].filter(isRegion);
  if (hereRegions.length) {
    if (hereRegions.some((r) => wanted.includes(r))) return "yes";
    return hereRegions.some((r) => citiesOf(r).some((c) => wantedCities.has(c))) ? "broad" : "no";
  }
  if (namesCountry(location) && (narrow || countryOnly.length)) return "broad";
  return namesPlace(location) ? "no" : "unknown";
}

// True when every place `inner` names lies in a region `outer` names, so a search of `outer` already covers `inner`
// ("Dammam, Saudi Arabia" inside "Eastern Province, Saudi Arabia").
export function coveredBy(inner: string, outer: string): boolean {
  const cities = [...places(inner)].filter((p) => p !== "remote").flatMap(citiesOf);
  const around = new Set([...places(outer)].filter(isRegion).flatMap(citiesOf));
  return cities.length > 0 && around.size > 0 && cities.every((c) => around.has(c)) && ![...places(inner)].some(isRegion);
}

// True when `next` says less of where a job is than `old`: it names no city, and only the region or the country around
// the place `old` names ("Saudi Arabia" after "Riyadh, Saudi Arabia"). A list that gives a job only the place its filter
// asked for does not undo the city its own page gave.
export function saysLess(next: string, old: string): boolean {
  const said = [...places(next)].filter((p) => p !== "remote");
  const had = [...places(old)].filter((p) => p !== "remote").flatMap(citiesOf);
  if (said.some(isCity) || had.length === 0) return false;
  return said.length === 0 ? namesCountry(next) : said.every((r) => citiesOf(r).some((c) => had.includes(c)));
}

// Two place texts that can be one posting's place: the same city, one side naming only a region that holds the
// other's city or only the country, or both naming none.
export function samePlace(a: string | null, b: string | null): boolean {
  const known = (t: string | null) => (t ? [...places(t)].filter((p) => p !== "remote") : []);
  const [pa, pb] = [known(a), known(b)];
  const [ca, cb] = [pa.filter(isCity), pb.filter(isCity)];
  if (ca.length && cb.length) return ca.some((c) => cb.includes(c));
  if (ca.length || cb.length) {
    const [cities, other] = ca.length ? [ca, pb] : [cb, pa];
    if (other.length === 0) return true;
    return other.some((r) => citiesOf(r).some((c) => cities.includes(c)));
  }
  if (pa.length && pb.length) return pa.some((r) => pb.includes(r));
  return true;
}

export type WorkModeText = "onsite" | "hybrid" | "remote";

const HYBRID = ["hybrid", "هجين"];
const ONSITE = ["on site", "onsite", "in office", "حضوري"];

// A line of a posting that names its mode outright ("Work mode: Hybrid", "Workplace type: On-site"), which is how the
// facts the app puts above a LinkedIn posting read, and how some postings head their text.
const MODE_LINE = /^[ \t]*work(?:place)?[ \t]+(?:mode|type|arrangement|model)[ \t]*[:\-–][ \t]*(.+)$/gim;
// Phrases that say the mode of this one job. A bare "hybrid" or "remote" is not here: "hybrid infrastructure" and "remote
// teams" are about the work, not the place.
const MODE_PHRASES: readonly [WorkModeText, RegExp][] = [
  ["hybrid", /\bhybrid[ \t]+(?:work|working|model|role|position|schedule|arrangement|setup|set-up|mode)\b/gi],
  ["remote", /\b(?:fully[ \t]+remote|100%[ \t]+remote|remote[ \t-]first|work(?:ing)?[ \t]+(?:fully[ \t]+)?remotely|remote[ \t]+(?:role|position|job|opportunity))\b/gi],
  ["onsite", /\b(?:fully[ \t]+on[ \t-]?site|on[ \t-]?site[ \t]+(?:role|position|job)|work[ \t]+from[ \t]+(?:the[ \t]+)?office)\b/gi],
];
const NEGATED = /\b(?:not|no|non|never|without|isn't|aren't)\b[\s-]*(?:\w+[\s-]+)?$/i;

function modeNamed(value: string): WorkModeText | null {
  const v = value.toLowerCase();
  if (/\bhybrid\b/.test(v)) return "hybrid";
  if (/\bremote\b/.test(v)) return "remote";
  if (/\bon[\s-]?site\b/.test(v)) return "onsite";
  return null;
}

// The mode a posting's text states: a line that names it, else one phrase that says it of this job, unless the text
// says two. Null when it says none, or when the phrase is denied ("not a remote role").
export function statedWorkMode(description: string | null | undefined): WorkModeText | null {
  if (!description) return null;
  const lines = [...description.matchAll(MODE_LINE)].map((m) => modeNamed(m[1]!)).filter((m): m is WorkModeText => m !== null);
  if (lines.length) return lines[0]!;
  const found = new Set<WorkModeText>();
  for (const [mode, re] of MODE_PHRASES) {
    for (const m of description.matchAll(re)) {
      if (!NEGATED.test(description.slice(Math.max(0, m.index! - 24), m.index!))) found.add(mode);
    }
  }
  return found.size === 1 ? [...found][0]! : null;
}

// The work mode a posting states: its source's remote flag, else the words in its location or title
// ("Junior Vue.js Developer – Remote", "Riyadh (Hybrid)"), else its text when that says so outright. Null when it
// states none. A source's `false` is not read as on-site: the boards flatten "hybrid" and "not said" into it.
export function workModeOf(job: { remote?: boolean | null; location: string | null; title: string; description?: string | null }): WorkModeText | null {
  const text = `${job.title} ${job.location ?? ""}`;
  if (HYBRID.some((w) => containsPhrase(text, w))) return "hybrid";
  if (job.remote === true || REMOTE.some((w) => containsPhrase(text, w))) return "remote";
  if (ONSITE.some((w) => containsPhrase(text, w))) return "onsite";
  return statedWorkMode(job.description);
}

// The day a posting's own "3 weeks ago" names, as YYYY-MM-DD in `now`'s local days; null when the words give no
// count of days or longer. A page says "about": a month is a calendar month back and a year a calendar year, kept
// inside the month it lands in ("1 month ago" on 31 March is 28 February, not 3 March). Read as a page writes it:
// "3 years ago", "a year ago", "1 yr ago", "3mo ago", "last month", "over 2 years ago", "Reposted 2 weeks ago", and the
// Arabic "قبل 3 سنوات", "منذ شهر". Hours and minutes are today.
const AGO_UNITS: [RegExp, "hour" | "day" | "week" | "month" | "year"][] = [
  [/^(?:minutes?|mins?|hours?|hrs?|h)$/, "hour"],
  [/^(?:days?|d)$/, "day"],
  [/^(?:weeks?|wks?|w)$/, "week"],
  [/^(?:months?|mos?)$/, "month"],
  [/^(?:years?|yrs?|y)$/, "year"],
];
const unitOf = (word: string) => AGO_UNITS.find(([re]) => re.test(word.toLowerCase()))?.[1] ?? null;

// Arabic: a count word or digits, then a unit (normalised: ة as ه, hamza dropped). The singular and the dual say their own count.
const AR_UNITS: Record<string, [number, "hour" | "day" | "week" | "month" | "year"]> = {
  دقيقه: [1, "hour"], دقيقتين: [1, "hour"], دقائق: [1, "hour"], ساعه: [1, "hour"], ساعتين: [1, "hour"], ساعات: [1, "hour"],
  يوم: [1, "day"], يومين: [2, "day"], ايام: [1, "day"],
  اسبوع: [1, "week"], اسبوعين: [2, "week"], اسابيع: [1, "week"],
  شهر: [1, "month"], شهرين: [2, "month"], اشهر: [1, "month"], شهور: [1, "month"],
  سنه: [1, "year"], سنتين: [2, "year"], سنوات: [1, "year"], عام: [1, "year"], عامين: [2, "year"], اعوام: [1, "year"],
};

function agoCount(text: string): { n: number; unit: "hour" | "day" | "week" | "month" | "year" } | null {
  const english = /\b(?:(\d{1,3})\s*|(an?|one)\s+)(minutes?|mins?|hours?|hrs?|h|days?|d|weeks?|wks?|w|months?|mos?|years?|yrs?|y)\b\.?\s+ago\b/i.exec(text);
  if (english) {
    const unit = unitOf(english[3]!);
    if (unit) return { n: english[1] ? Number(english[1]) : 1, unit };
  }
  const last = /\blast\s+(week|month|year)\b/i.exec(text);
  if (last) return { n: 1, unit: unitOf(last[1]!)! };
  const arabic = /(?:قبل|منذ)\s+(?:(\d{1,3})\s*)?(\p{Script=Arabic}+)/u.exec(normalize(text).replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x660)));
  const unit = arabic && AR_UNITS[arabic[2]!];
  return unit ? { n: arabic[1] ? Number(arabic[1]) : unit[0], unit: unit[1] } : null;
}

// The date `months` calendar months before `from`: the same day of the month, or the last day of a shorter one.
function monthsBack(from: Date, months: number): Date {
  const first = new Date(from.getFullYear(), from.getMonth() - months, 1);
  const last = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
  return new Date(first.getFullYear(), first.getMonth(), Math.min(from.getDate(), last));
}

export function agoDay(words: string | null | undefined, now: Date): string | null {
  const ago = agoCount(words ?? "");
  if (!ago) return /\b(?:just now|today)\b/i.test(words ?? "") ? localDay(now) : null;
  switch (ago.unit) {
    case "hour":
      return localDay(now);
    case "day":
    case "week":
      return localDay(new Date(now.getFullYear(), now.getMonth(), now.getDate() - ago.n * (ago.unit === "week" ? 7 : 1)));
    case "month":
      return localDay(monthsBack(now, ago.n));
    case "year":
      return localDay(monthsBack(now, ago.n * 12));
  }
}

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const monthOf = (word: string): number | null => {
  const w = word.toLowerCase().replace(/\.$/, "");
  const at = MONTHS.findIndex((m) => m === w || m.slice(0, 3) === w || (w === "sept" && m === "september"));
  return at < 0 ? null : at;
};
const pad = (n: number) => String(n).padStart(2, "0");
const validDay = (y: number, m: number, d: number) => {
  const date = new Date(y, m, d);
  return date.getFullYear() === y && date.getMonth() === m && date.getDate() === d ? `${y}-${pad(m + 1)}-${pad(d)}` : null;
};

// The day a posting's own date words name: "2026-11-20", "20 Nov 2026", "November 20, 2026", "3 weeks ago", "3 years
// ago", and "Nov 2026" with no day, which is the first of that month. Null when the words name no day. A date after
// `now` is not a posting date.
export function postedDay(words: string | null | undefined, now: Date): string | null {
  const text = (words ?? "").trim();
  const iso = /\b(\d{4})-(\d{2})-(\d{2})\b/.exec(text);
  const dmy = /\b(\d{1,2})(?:st|nd|rd|th)?\s+(?:of\s+)?([A-Za-z]{3,9})\.?,?\s+(\d{4})\b/.exec(text);
  const mdy = /\b([A-Za-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})\b/.exec(text);
  const my = /\b([A-Za-z]{3,9})\.?,?\s+(\d{4})\b/.exec(text);
  // The first form the words are written in; a day that form names but the calendar does not have (31 Feb) is no day,
  // and is not read again as the month alone.
  const dayMonth = dmy && monthOf(dmy[2]!) !== null ? validDay(Number(dmy[3]), monthOf(dmy[2]!)!, Number(dmy[1])) : undefined;
  const monthDay = mdy && monthOf(mdy[1]!) !== null ? validDay(Number(mdy[3]), monthOf(mdy[1]!)!, Number(mdy[2])) : undefined;
  const found =
    iso ? validDay(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3])) :
    dayMonth !== undefined ? dayMonth :
    monthDay !== undefined ? monthDay :
    my && monthOf(my[1]!) !== null ? validDay(Number(my[2]), monthOf(my[1]!)!, 1) :
    agoDay(text, now);
  return found && found <= localDay(now) ? found : null;
}

// Countries a place text ends with when a reader left out the comma ("Riyadh Saudi Arabia", "Dubai United Arab Emirates").
// The Saudi names, the Gulf countries and a few that postings name beside them.
const COUNTRY_NAMES = [
  "saudi arabia", "kingdom of saudi arabia", "ksa", "السعودية", "المملكة العربية السعودية", "united arab emirates", "uae", "الإمارات", "qatar", "قطر",
  "kuwait", "الكويت", "bahrain", "البحرين", "oman", "عمان", "egypt", "مصر", "jordan", "الأردن", "lebanon", "iraq", "turkey", "india", "pakistan",
  "germany", "france", "united kingdom", "united states", "uk", "usa",
].map(nameKey);

// "Riyadh Saudi Arabia" as "Riyadh" and "Saudi Arabia", and "Riyadh Riyadh Saudi Arabia" as one "Riyadh": a part that
// is a place followed by its country, with no comma between. A part of the country alone, or with no country, is as it was.
function splitCountry(part: string): string[] {
  const words = part.split(/\s+/);
  for (let from = 1; from < words.length; from++) {
    if (!COUNTRY_NAMES.includes(nameKey(words.slice(from).join(" ")))) continue;
    const before = words.slice(0, from);
    const half = before.length / 2;
    const repeats = Number.isInteger(half) && nameKey(before.slice(0, half).join(" ")) === nameKey(before.slice(half).join(" "));
    const place = (repeats ? before.slice(0, half) : before).join(" ");
    return [...splitRegion(place), words.slice(from).join(" ")];
  }
  return [part];
}

// "Dammam Eastern Province" as "Dammam" and "Eastern Province": a known city, then a known region, with no comma.
function splitRegion(place: string): string[] {
  const words = place.split(/\s+/);
  for (let from = 1; from < words.length; from++) {
    const [head, tail] = [words.slice(0, from).join(" "), words.slice(from).join(" ")];
    const regions = [...places(tail)].filter(isRegion);
    if (regions.length > 0 && nameKey(tail) !== "" && [...places(head)].some(isCity) && ![...places(head)].some(isRegion)) return [head, tail];
  }
  return [place];
}

// A place text with its repeats taken out, so one place reads one way: "Riyadh, Riyadh, Saudi Arabia" and "Riyadh,
// Riyadh Region, Saudi Arabia" both read "Riyadh, Saudi Arabia". A part that repeats the one before it, or names the
// region of a city already named ("Dammam, Eastern Province"), says nothing more. Each place of a text that lists several
// is read on its own.
export function normalizeLocation(text: string | null | undefined): string | null {
  return [...new Set(placesIn(text ?? "").map(normalizePlace).filter((p) => p !== null))].join("; ") || null;
}

function normalizePlace(text: string): string | null {
  const parts = text.split(/\s*[,،]\s*/).map((p) => p.trim()).filter(Boolean).flatMap(splitCountry);
  if (parts.length === 0) return null;
  const out: string[] = [];
  for (const part of parts) {
    const regions = [...places(part)].filter(isRegion);
    // LinkedIn writes the Eastern Province as "Eastern" after a city.
    const holdsCity = (cities: readonly string[]) => out.some((o) => [...places(o)].some((p) => isCity(p) && cities.includes(p)));
    const says = out.some((o) => samePlaceName(o, part)) || (regions.length > 0 && holdsCity(regions.flatMap(citiesOf))) || (nameKey(part) === "eastern" && holdsCity(citiesOf("eastern_province")));
    if (!says) out.push(part);
  }
  return out.join(", ");
}

// The place a location text starts with ("Riyadh" of "Riyadh, Saudi Arabia"). Null when that is the country alone or
// "Remote": neither is a place to leave out.
export function placeOf(location: string | null): string | null {
  const first = location?.split(/[,،;؛(]/)[0]?.trim();
  if (!first) return null;
  const named = places(first);
  return named.has("remote") || (named.size === 0 && inSaudiArabia(first)) ? null : first;
}

// Whether two place texts name the same place: the same known city or region in either script, or the same words.
export function samePlaceName(a: string, b: string): boolean {
  const named = places(b);
  return nameKey(a) === nameKey(b) || [...places(a)].some((p) => p !== "remote" && named.has(p));
}
