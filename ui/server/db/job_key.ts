// Port of make_key in tools/job_key.py, so jobs.id here and the keys in
// upstream's seen_jobs.json agree. test/job_key.test.ts checks it against the
// Python original; change both together.
import { createHash } from "node:crypto";

const COMPANY_MAX = 40;
const TITLE_MAX = 60;
const HASH_LEN = 6;

const LATIN_FOLD: Record<string, string> = {
  "ø": "o", "Ø": "O",
  "æ": "ae", "Æ": "AE",
  "œ": "oe", "Œ": "OE",
  "ß": "ss", "ẞ": "SS",
  "þ": "th", "Þ": "TH",
  "ð": "d", "Ð": "D",
  "đ": "d", "Đ": "D",
  "ł": "l", "Ł": "L",
  "ı": "i",
  "ħ": "h", "Ħ": "H",
  "ĸ": "k",
  "ŋ": "ng", "Ŋ": "NG",
  "ŧ": "t", "Ŧ": "T",
};
const FOLDABLE = new RegExp(`[${Object.keys(LATIN_FOLD).join("")}]`, "gu");
// Python's re `\d` matches any Unicode decimal digit, Arabic-Indic included.
const JOB_ID = /(\p{Nd}{6,})/u;

const sha = (text: string) => createHash("sha1").update(text, "utf8").digest("hex").slice(0, HASH_LEN);

// Python's str.casefold. Upper-then-lower gives the full folds that matter
// for names ("ß" -> "ss", final sigma, ligatures).
const casefold = (text: string) => text.toUpperCase().toLowerCase();

export function slugify(text: string): string {
  if (!text) return "";
  const folded = text.normalize("NFKD").replace(FOLDABLE, (ch) => LATIN_FOLD[ch]!);
  const ascii = folded.replace(/[^\x00-\x7f]/g, "").replace(/\+/g, "plus").replace(/#/g, "sharp");
  return ascii.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
}

// True when the ASCII fold dropped a non-Latin letter. Python asks whether the
// letter's Unicode name starts with "LATIN"; the Latin script property is the
// same set for every letter that survives NFKD as non-ASCII.
function lostLetters(text: string): boolean {
  return /(?=\p{L})[^\x00-\x7f\p{Script=Latin}]/u.test(text.normalize("NFKD"));
}

function cap(slug: string, limit: number): string {
  if (slug.length <= limit) return slug;
  return `${slug.slice(0, limit).replace(/-+$/, "")}-${sha(slug)}`;
}

export function makeKey(company: string | null, title: string, url = ""): string {
  let companySlug = cap(slugify(company ?? ""), COMPANY_MAX);
  if (!companySlug || lostLetters(company ?? "")) {
    const name = casefold((company ?? "").trim()).normalize("NFC");
    if (!name) companySlug = "unknown-company";
    else companySlug = companySlug ? `${companySlug}-${sha(name)}` : `company-${sha(name)}`;
  }
  let titleSlug = cap(slugify(title), TITLE_MAX);
  if (!titleSlug || lostLetters(title)) {
    const fragment = titleSlug;
    const match = JOB_ID.exec(url);
    if (match) {
      titleSlug = fragment ? `${fragment}-${match[1]}` : match[1]!;
    } else {
      const basis = slugify((title || url || "").normalize("NFKD"));
      const digest = sha(url ? url : title);
      titleSlug = fragment ? `${fragment}-${digest}` : basis || `untitled-${digest}`;
    }
  }
  return `${companySlug}_${titleSlug}`;
}
