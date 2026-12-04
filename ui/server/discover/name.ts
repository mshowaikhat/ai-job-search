// Whether a careers site found by searching for a company's name belongs to that company. A web search for a name
// that matches nothing still returns pages, and one of them may hold a job list, so discovery compares the name with
// what the site says about itself: its address, its pages' titles and site names, and the organisation a job board
// names. No AI.
import { visibleText } from "../fetch/detect.ts";
import { normalize, tokens } from "../text.ts";

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", "#39": "'", ndash: "–", mdash: "—" };
const decodeHtml = (text: string) =>
  text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+\d*);/gi, (m, e: string) => {
    if (ENTITIES[e.toLowerCase()]) return ENTITIES[e.toLowerCase()]!;
    const code = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : e.startsWith("#") ? Number(e.slice(1)) : NaN;
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : m;
  });

// `yes`: the site carries the name. `unsure`: it carries part of it, a near spelling or its initials, or the name is
// in a script the site does not use. `no`: nothing of the name.
export type NameVerdict = "yes" | "unsure" | "no";

// Words that say what kind of company it is, not which one: a site that shares only these shares no name.
const GENERIC = new Set([
  "company", "co", "inc", "ltd", "limited", "llc", "plc", "corp", "corporation", "group", "holding", "holdings", "the", "and",
  "of", "for", "sa", "ksa", "saudi", "arabia", "arabian", "international", "global", "careers", "career", "jobs",
  "شركه", "مجموعه", "السعوديه", "سعوديه", "العربيه", "عربيه", "القابضه", "قابضه", "المحدوده", "محدوده",
]);

// Words that say what kind of company it is, as a share of its name, not which company.
const KIND = new Set([
  "bank", "banque", "national", "investment", "investments", "insurance", "telecom", "telecommunications", "finance", "financial", "capital",
  "fund", "industries", "industrial", "trading", "services", "technology", "technologies", "solutions", "energy", "electricity",
  "water", "airlines", "airways", "arab", "gulf", "middle", "east", "development", "commercial", "real", "estate",
  "بنك", "مصرف", "الوطني", "الاستثمار",
]);

// Words a careers site says whoever it is.
const NO_EVIDENCE = new Set([
  "portal", "opportunities", "opportunity", "vacancies", "vacancy", "apply", "hr", "recruitment", "employment", "job", "search", "results",
  "home", "welcome", "site", "page", "open", "roles", "positions", "work", "join", "us", "our", "team", "talent", "cx", "hcm", "ui", "en", "ar",
  "الوظائف", "وظائف", "التوظيف", "الفرص", "الوظيفيه",
]);

const compact = (text: string) => normalize(text).replace(/[^\p{L}\p{N}]/gu, "");
const hasLatin = (text: string) => /[a-z]/i.test(text);

// Who the page's footer says it is ("© 2026 solutions by stc"), for a site whose title never names the company.
function copyrightHolder(html: string): string | undefined {
  const line = /©\s*(?:\d{4}\s*(?:[-–]\s*\d{4}\s*)?)?([^.|©<]{2,60})/.exec(visibleText(html))?.[1];
  return line?.replace(/\s+(?:all rights|privacy|terms|cookie).*$/i, "").trim();
}

// The names a page gives itself: its title, its site name, the organisation its structured data names, and its
// copyright holder.
export function pageNames(html: string): string[] {
  const found = [
    /<title[^>]*>([\s\S]*?)<\/title\s*>/i.exec(html)?.[1],
    /<meta[^>]+property\s*=\s*["']og:site_name["'][^>]*content\s*=\s*["']([^"']+)["']/i.exec(html)?.[1],
    /<meta[^>]+content\s*=\s*["']([^"']+)["'][^>]*property\s*=\s*["']og:site_name["']/i.exec(html)?.[1],
    /<meta[^>]+name\s*=\s*["']application-name["'][^>]*content\s*=\s*["']([^"']+)["']/i.exec(html)?.[1],
    /"@type"\s*:\s*"Organization"[^{}]*?"name"\s*:\s*"([^"]{1,120})"/.exec(html)?.[1],
    /"name"\s*:\s*"([^"]{1,120})"[^{}]*?"@type"\s*:\s*"Organization"/.exec(html)?.[1],
    copyrightHolder(html),
  ];
  return unique(found.map((n) => (n ? decodeHtml(n).replace(/\s+/g, " ").trim().slice(0, 120) : "")));
}

const unique = (names: readonly string[]) => [...new Map(names.filter(Boolean).map((n) => [n.toLowerCase(), n])).values()];

// Edit distance, for a near spelling ("Acme Sample" and acmesamples.com).
function distance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next.push(Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1)));
    row = next;
  }
  return row[b.length]!;
}

// `names`: what the site's pages and board call themselves. `labels`: the names its addresses carry ("acmesample" of
// careers.acmesample.com, a board's slug).
export function nameVerdict(name: string, seen: { names: readonly string[]; labels: readonly string[] }): NameVerdict {
  const all = tokens(name);
  const key = all.filter((t) => !GENERIC.has(t));
  const words = key.length ? key : all;
  if (words.length === 0) return "unsure";
  const whole = compact(words.join(""));
  const texts = [...seen.names, ...seen.labels];
  const textTokens = new Set(texts.flatMap(tokens));
  const labels = seen.labels.map(compact).filter(Boolean);

  // The name's words in order in what a page calls itself, or the whole name as an address.
  // "solutions by stc" is "stc solutions": a name of several words may also be said the other way round with "by".
  const forms = [words, ...words.slice(1).map((_, k) => [...words.slice(k + 1), "by", ...words.slice(0, k + 1)])];
  const phrase = (text: string) => {
    const hay = tokens(text);
    return forms.some((f) => hay.some((_, i) => f.every((w, j) => hay[i + j] === w)));
  };
  if (seen.names.some(phrase)) return "yes";
  // An address is the name itself, or the name with a word that names no company ("acmesamplecareers").
  if (labels.some((l) => l.includes(whole) && (l === whole || GENERIC.has(l.replace(whole, ""))))) return "yes";

  // A site that shows nothing of whose it is (a shared vendor host such as an Oracle tenant, pages titled "Careers")
  // is neither the company's nor another's: it is doubted, the same for every company. A page that names another
  // company is a no, below.
  const evidence = [...seen.names, ...seen.labels.filter((l) => !l.includes("."))].flatMap(tokens).filter((t) => !GENERIC.has(t) && !NO_EVIDENCE.has(t));
  if (evidence.length === 0) return "unsure";
  // A name in Arabic script against a site that writes only Latin, or the other way round, cannot be compared.
  if (hasLatin(name) !== texts.some(hasLatin) && texts.length > 0) return "unsure";
  const initials = all.map((t) => t[0]).join("");
  // At least half the name's own words: "Sunrise Logistics" is near "Zarqa Sunrise Logistics", "Sunstar Logistics" is not.
  // Words that only say what kind of company it is ("bank", "national", "investment") are not the name's own: sharing
  // them makes Saudi National Bank no nearer to Saudi Awwal Bank, and a name made of them is near only by its initials
  // or its spelling.
  const own = words.filter((w) => !KIND.has(w));
  const shared = own.filter((w) => (w.length >= 3 && textTokens.has(w)) || (w.length >= 4 && labels.some((l) => l.includes(w)))).length;
  const near =
    (shared > 0 && shared * 2 >= own.length) ||
    labels.some((l) => initials.length >= 2 && l === initials) ||
    labels.some((l) => whole.length >= 5 && distance(l, whole) <= Math.max(1, Math.floor(whole.length / 6)));
  return near ? "unsure" : "no";
}

// What a person is told the site calls itself: its pages' names, then its address.
export function sawLine(seen: { names: readonly string[]; hosts: readonly string[] }): string[] {
  return unique([...seen.names, ...seen.hosts]).slice(0, 4);
}

const TAIL = new Set(
  [...GENERIC, ...KIND, "tech", "tec", "app", "apps", "online", "hq", "team", "talent", "hr", "recruit", "recruitment", "jobs", "career", "careers"].map(compact),
);

// Whether `rest` is only words that say what kind of company it is ("careers", "group", "sa"), not another name.
function onlyTail(rest: string): boolean {
  const ok = [true, ...Array<boolean>(rest.length).fill(false)];
  for (let end = 1; end <= rest.length; end++) ok[end] = [...TAIL].some((w) => rest.slice(0, end).endsWith(w) && ok[end - w.length]!);
  return ok[rest.length]!;
}

const keyWords = (name: string) => {
  const all = tokens(name);
  const key = all.filter((t) => !GENERIC.has(t));
  return key.length ? key : all;
};

// A site whose own name is the company's name and one more word (barqsystems.com for Barq, nesregistry.com for NESR) is
// that other company's site, whatever its pages are titled. `label` is the site's name without its suffix.
export function longerSite(name: string, label: string): boolean {
  const whole = compact(keyWords(name).join(""));
  const site = compact(label);
  return whole.length >= 3 && site.length >= whole.length + 3 && site.startsWith(whole) && !onlyTail(site.slice(whole.length));
}

// Whether a site's name could be the company's: the name or one of its words is in it, or it is in the name.
export function relatedSite(name: string, label: string): boolean {
  const whole = compact(keyWords(name).join(""));
  const site = compact(label);
  if (!site || !whole) return false;
  return site.includes(whole) || (site.length >= 4 && whole.includes(site)) || keyWords(name).some((w) => w.length >= 3 && site.includes(compact(w)));
}

// What an ATS board's own name (its slug) says about whose board it is. `no` when it names something else, so a page
// elsewhere that mentions the company does not make another company's board its own ("tamara" is not Thmanyah's). Null
// when the slug is no name (a tenant code, "careers"): the pages then decide.
export function boardVerdict(name: string, slug: string): NameVerdict | null {
  const board = compact(slug);
  const whole = compact(keyWords(name).join(""));
  if (!board || !whole || /\d/.test(slug) || TAIL.has(board) || NO_EVIDENCE.has(board)) return null;
  if (board === whole || (board.includes(whole) && onlyTail(board.replace(whole, "")))) return "yes";
  const initials = tokens(name).map((t) => t[0]).join("");
  const near = (board.length >= 3 && whole.includes(board)) || (whole.length >= 3 && board.includes(whole)) || (initials.length >= 2 && board === initials)
    || distance(board, whole) <= Math.max(1, Math.floor(whole.length / 6));
  return near ? "unsure" : "no";
}
