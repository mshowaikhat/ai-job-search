// Text matching shared by the filters and dedup, for Arabic and English alike.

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

// Canonical place -> how postings write it. Lets "Riyadh" match "الرياض".
const PLACES: Record<string, readonly string[]> = {
  riyadh: ["riyadh", "الرياض"],
  jeddah: ["jeddah", "jiddah", "jedda", "جدة"],
  dammam: ["dammam", "الدمام"],
  khobar: ["khobar", "الخبر"],
  dhahran: ["dhahran", "الظهران"],
  makkah: ["makkah", "mecca", "مكة"],
  madinah: ["madinah", "medina", "المدينة المنورة"],
  neom: ["neom", "نيوم"],
  kaec: ["king abdullah economic city", "kaec", "مدينة الملك عبدالله الاقتصادية"],
  remote: ["remote", "work from home", "عن بعد", "من المنزل"],
};

export function places(text: string): Set<string> {
  const found = new Set<string>();
  for (const [place, names] of Object.entries(PLACES)) {
    if (names.some((name) => containsPhrase(text, name))) found.add(place);
  }
  return found;
}

// A posting is remote when its source says so, or when its location text does
// (for sources without the flag).
export function isRemote(job: { location: string | null; remote?: boolean | null }): boolean {
  return job.remote === true || (!!job.location && places(job.location).has("remote"));
}

// The country itself, for a posting that names no city ("Saudi Arabia", "KSA").
// Not in PLACES: two postings would then read as one place for sharing a country.
const SAUDI_ARABIA = ["saudi", "ksa", "السعودية"];

// Every place in PLACES but remote is a Saudi city.
export function inSaudiArabia(text: string): boolean {
  return SAUDI_ARABIA.some((name) => containsPhrase(text, name)) || [...places(text)].some((p) => p !== "remote");
}
