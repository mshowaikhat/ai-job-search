// The countries discovery tells apart, so it can prefer the pages for the person's country and pass over what is for
// another. `code`: the ISO code, as a country domain and in addresses (en-sa, country=SA). `regions`: the parts of an
// address that name a region covering it (/mea/, en-me). `words`: the words of a mailbox's local part that name it.
// `nationalisation`: the word for the country's hiring programme for its own nationals.
import { safeDecode } from "./url.ts";

export type Country = { name: string; code: string; regions: readonly string[]; words: readonly string[]; nationalisation: RegExp };

const GULF = ["me", "mea", "middle-east", "middleeast", "gcc"];

export const COUNTRIES: readonly Country[] = [
  { name: "Saudi Arabia", code: "sa", regions: [...GULF, "ksa", "saudi", "saudi-arabia"], words: ["saudi", "ksa", "riyadh", "jeddah", "dammam", "khobar"], nationalisation: /^saudi[sz]ation$|^nitaqat$/ },
  { name: "United Arab Emirates", code: "ae", regions: [...GULF, "uae"], words: ["uae", "emirates", "dubai", "abudhabi", "sharjah"], nationalisation: /^emirati[sz]ation$/ },
  { name: "Qatar", code: "qa", regions: [...GULF], words: ["qatar", "doha"], nationalisation: /^qatari[sz]ation$/ },
  { name: "Kuwait", code: "kw", regions: [...GULF], words: ["kuwait"], nationalisation: /^kuwaiti[sz]ation$/ },
  { name: "Bahrain", code: "bh", regions: [...GULF], words: ["bahrain", "manama"], nationalisation: /^bahraini[sz]ation$/ },
  { name: "Oman", code: "om", regions: [...GULF], words: ["oman", "muscat"], nationalisation: /^omani[sz]ation$/ },
  { name: "Egypt", code: "eg", regions: ["me", "mea", "middle-east"], words: ["egypt", "cairo"], nationalisation: /^$/ },
  { name: "Jordan", code: "jo", regions: ["me", "mea", "middle-east"], words: ["jordan", "amman"], nationalisation: /^$/ },
];

// The country the edition's users live in.
export const EDITION: Country = COUNTRIES[0]!;

export const countryOf = (name: string): Country | null => COUNTRIES.find((c) => c.name.toLowerCase() === name.trim().toLowerCase()) ?? null;

// Whether an address is for this country: a region or locale part of its path that covers it (/mea/, /en-me/, /sa/,
// /ar-sa/), or a query that asks for it (country=SA, location=Saudi Arabia). "/ar/" is a language, not a region, and
// "sa-es" (South America) is not "sa".
const COUNTRY_KEYS = /^(?:country|countrycode|country_code|location|locationsearch|loc)$/i;
export function forCountry(url: URL, country: Country): boolean {
  const part = (p: string) => {
    const lower = p.toLowerCase();
    const locale = /^[a-z]{2}-([a-z]{2,})$/.exec(lower)?.[1];
    return country.regions.includes(lower) || lower === country.code || (!!locale && (locale === country.code || country.regions.includes(locale)));
  };
  if (url.pathname.split("/").filter(Boolean).slice(0, 2).some(part)) return true;
  return [...url.searchParams].some(([k, v]) => COUNTRY_KEYS.test(k) && [country.code, country.name.toLowerCase()].includes(safeDecode(v).trim().toLowerCase()));
}

// Whether a mailbox is for another country than the person's: a word of its local part names one (uae.careers@,
// emiratization.cv@), or its domain is another country's. Its own country's programme is the person's.
export function otherCountryMailbox(address: string, words: readonly string[], country: Country): boolean {
  const domain = address.split("@")[1] ?? "";
  const tld = domain.split(".").at(-1)!.toLowerCase();
  return COUNTRIES.some((c) => c !== country && (tld === c.code || words.some((w) => c.words.includes(w) || c.code === w || c.nationalisation.test(w))));
}
