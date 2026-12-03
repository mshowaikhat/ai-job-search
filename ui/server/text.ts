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
const namesCountry = (text: string) => SAUDI_ARABIA.some((name) => containsPhrase(text, name));

// Every city and region in this module is Saudi.
export function inSaudiArabia(text: string): boolean {
  return namesCountry(text) || [...places(text)].some((p) => p !== "remote");
}

// How a posting's place meets the places a user allows.
//   yes:   it names an allowed city, or an allowed region or a city in one.
//   broad: it names only a region or only the country, and the user allows a place inside it. It cannot be judged
//          closer, so it passes with a label rather than being hidden.
//   no:    anything else.
// A country in the allowed list ("Saudi Arabia") stands for the whole country only when the list names no city or
// region; beside cities it only lets the country-only postings through, as `broad`. So "Riyadh, Saudi Arabia" never
// makes Jeddah pass.
export function placeFit(location: string, allowed: readonly string[]): "yes" | "broad" | "no" {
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
  return namesCountry(location) && (narrow || countryOnly.length) ? "broad" : "no";
}

// True when every place `inner` names lies in a region `outer` names, so a search of `outer` already covers `inner`
// ("Dammam, Saudi Arabia" inside "Eastern Province, Saudi Arabia").
export function coveredBy(inner: string, outer: string): boolean {
  const cities = [...places(inner)].filter((p) => p !== "remote").flatMap(citiesOf);
  const around = new Set([...places(outer)].filter(isRegion).flatMap(citiesOf));
  return cities.length > 0 && around.size > 0 && cities.every((c) => around.has(c)) && ![...places(inner)].some(isRegion);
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
// count of days or longer. A month is 30 days and a year 365: the page only says "about".
const UNIT_DAYS: Record<string, number> = { day: 1, week: 7, month: 30, year: 365 };
export function agoDay(words: string | null | undefined, now: Date): string | null {
  const m = /\b(\d{1,3})\s*(day|week|month|year)s?\s+ago\b/i.exec(words ?? "");
  if (!m) return /\b(?:\d+\s*(?:minute|hour)s?\s+ago|just now|today)\b/i.test(words ?? "") ? localDay(now) : null;
  const then = new Date(now.getFullYear(), now.getMonth(), now.getDate() - Number(m[1]) * UNIT_DAYS[m[2]!.toLowerCase()]!);
  return localDay(then);
}

// A place text with its repeats taken out, so one place reads one way: "Riyadh, Riyadh, Saudi Arabia" and "Riyadh,
// Riyadh Region, Saudi Arabia" both read "Riyadh, Saudi Arabia". A part that repeats the one before it, or names the
// region of a city already named ("Dammam, Eastern Province"), says nothing more.
export function normalizeLocation(text: string | null | undefined): string | null {
  const parts = (text ?? "").split(/\s*[,،]\s*/).map((p) => p.trim()).filter(Boolean);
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
  const first = location?.split(/[,،(]/)[0]?.trim();
  if (!first) return null;
  const named = places(first);
  return named.has("remote") || (named.size === 0 && inSaudiArabia(first)) ? null : first;
}

// Whether two place texts name the same place: the same known city or region in either script, or the same words.
export function samePlaceName(a: string, b: string): boolean {
  const named = places(b);
  return nameKey(a) === nameKey(b) || [...places(a)].some((p) => p !== "remote" && named.has(p));
}
