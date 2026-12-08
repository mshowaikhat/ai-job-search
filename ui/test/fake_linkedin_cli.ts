// A stand-in for linkedin-search's CLI that answers `search`, `detail` and `company` from a corpus of stored cards
// (scripts/linkedin_corpus.ts) and never reaches LinkedIn. The request harness (scripts/linkedin_harness.ts) installs it
// as a workspace's `.agents/skills/linkedin-search/cli/src/cli.ts`, so the app runs it exactly as it runs the real one.
//
// How it answers, as a model of LinkedIn's guest search:
// - A search in a place returns the cards in that place's region (Dammam and Al Khobar return the same Eastern Province
//   cards; a search of the country alone returns every card) posted within `--jobage` days or `--jobage-minutes`.
// - Cards are ranked by how many of the keywords their title and company hold, then in a fixed order that is not by date.
//   Cards that hold none of the keywords still fill the pages after the ones that do, as LinkedIn's results do.
// - Ten cards a page; a page past the last card is empty.
// - A search by `--company-id` returns the cards whose company page has that id, in the place.
// - `company <page>` prints the page's id: the one `companyIds` names for its slug, else a number made from the slug. In
//   `companyIds`, null is a page with no id and "refused" a read LinkedIn turned away after its retries.
// - `detail` prints the card's stored description, or a made-up one long enough to be a posting.
//
// Each run appends a start and an end line to `linkedin_requests.jsonl` in its working folder and takes `latencyS` from
// `linkedin_fake.json` there, which also names the corpus and how many days older the cards are (`offsetDays`). Told
// `--print-sent`, it prints its start on stderr as the real CLI prints the moment it sends (`{"sent": <ms>}`).
import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { loadCards, type Card } from "../scripts/linkedin_corpus.ts";
import { CITIES, REGIONS } from "../server/place_names.ts";
import { places, tokens } from "../server/text.ts";

export const FAKE_SETTINGS = "linkedin_fake.json";
export const REQUEST_LOG = "linkedin_requests.jsonl";
export type FakeSettings = { corpus: string; latencyS: number; offsetDays: number; companyIds?: Record<string, string | null | "refused"> };
export type RequestLine = {
  at: "start" | "end"; n: string; t: number; kind: "search" | "detail" | "company";
  location?: string; keywords?: string | null; companyId?: string | null; page?: number; jobage?: number; cards?: number; id?: string;
};

const PAGE_SIZE = 10;
const DAY_MS = 86_400_000;

// The regions a place text lies in: the regions it names and the regions of the cities it names.
function regionsOf(text: string): Set<string> {
  const out = new Set<string>();
  for (const p of places(text)) {
    if (p in REGIONS) out.add(p);
    else if (p in CITIES) for (const [region, entry] of Object.entries(REGIONS)) if (entry.cities.includes(p)) out.add(region);
  }
  return out;
}

function hash(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0;
  return h;
}

const slugOf = (page: string | null): string | null => (page ? (/\/company\/([^/?#]+)/i.exec(page)?.[1]?.toLowerCase() ?? null) : null);

// A company page's id: the one `named` gives its slug, else one made from the slug.
export function companyIdOf(page: string | null, named: FakeSettings["companyIds"] = {}): string | null {
  const slug = slugOf(page);
  if (!slug) return null;
  return slug in named ? named[slug]! : String(hash(slug) % 1_000_000_000);
}

// `company` set: only the cards whose company page has one of its ids.
export function searchCards(
  cards: readonly Card[], location: string, keywords: string | null, jobage: number, page: number, offsetDays = 0,
  company: { ids: readonly string[]; named?: FakeSettings["companyIds"] } | null = null,
): Card[] {
  const where = regionsOf(location);
  const ofCompany = (c: Card) => !company || company.ids.includes(companyIdOf(c.companyUrl, company.named) ?? "");
  const inPlace = (c: Card) => ofCompany(c) && (where.size === 0 || [...regionsOf(c.location ?? "")].some((r) => where.has(r)));
  const words = keywords ? tokens(keywords) : [];
  const score = (c: Card) => {
    const have = new Set(tokens(`${c.title} ${c.company ?? ""}`));
    return words.filter((w) => have.has(w)).length;
  };
  const ranked = cards
    .filter((c) => c.ageDays + offsetDays <= jobage && inPlace(c))
    .map((c) => ({ c, score: score(c), order: hash(c.id) }))
    .sort((a, b) => b.score - a.score || a.order - b.order);
  return ranked.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE).map((r) => r.c);
}

const FILLER = "The team builds and runs the services behind the product, works with design and data, and owns its work in production. ";
export const describe = (c: Card): string => c.description ?? `${c.title} at ${c.company ?? "the company"}. ${FILLER.repeat(5)}`;

function flag(args: readonly string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

export async function main(args: string[]): Promise<number> {
  const cwd = process.cwd();
  const settings = JSON.parse(readFileSync(join(cwd, FAKE_SETTINGS), "utf8")) as FakeSettings;
  const cards = loadCards(settings.corpus);
  const n = `${process.pid}-${Date.now()}`;
  const log = (line: Omit<RequestLine, "n" | "t">) => appendFileSync(join(cwd, REQUEST_LOG), JSON.stringify({ ...line, n, t: Date.now() }) + "\n");
  const [command, ...rest] = args;
  const start = (line: Omit<RequestLine, "n" | "t" | "at">) => {
    const t = Date.now();
    appendFileSync(join(cwd, REQUEST_LOG), JSON.stringify({ at: "start", ...line, n, t }) + "\n");
    if (rest.includes("--print-sent")) process.stderr.write(JSON.stringify({ sent: t }) + "\n");
  };
  if (command === "search") {
    const location = flag(rest, "-l") ?? "";
    const keywords = flag(rest, "-q") ?? null;
    const companyId = flag(rest, "--company-id") ?? null;
    const page = Number(flag(rest, "--page") ?? "1");
    const minutes = flag(rest, "--jobage-minutes");
    const jobage = minutes ? Number(minutes) / (24 * 60) : Number(flag(rest, "--jobage") ?? "30");
    start({ kind: "search", location, keywords, companyId, page, jobage });
    await Bun.sleep(settings.latencyS * 1000);
    const company = companyId ? { ids: companyId.split(","), named: settings.companyIds } : null;
    const found = searchCards(cards, location, keywords, jobage, page, settings.offsetDays, company);
    const today = Date.now();
    const results = found.map((c) => ({
      id: c.id, title: c.title, company: c.company, companyUrl: c.companyUrl, location: c.location, url: c.url,
      date: new Date(today - (c.ageDays + settings.offsetDays) * DAY_MS).toISOString().slice(0, 10),
    }));
    process.stdout.write(JSON.stringify({ meta: { count: results.length, page }, results }) + "\n");
    log({ at: "end", kind: "search", cards: results.length });
    return 0;
  }
  if (command === "detail") {
    const id = rest[0] ?? "";
    start({ kind: "detail", id });
    await Bun.sleep(settings.latencyS * 1000);
    const card = cards.find((c) => c.url === id || c.id === id || id.endsWith(`-${c.id}`));
    log({ at: "end", kind: "detail" });
    if (!card) {
      process.stderr.write(JSON.stringify({ error: `no job ${id}`, code: "NOT_FOUND" }) + "\n");
      return 1;
    }
    const detail = {
      id: card.id, title: card.title, company: card.company, companyUrl: card.companyUrl, location: card.location, url: card.url, date: null,
      description: describe(card), seniority: null, employmentType: "Full-time", jobFunction: null, industries: null, workMode: null,
      posted: `${card.ageDays + settings.offsetDays} days ago`, applicants: null, isActive: true,
    };
    process.stdout.write(JSON.stringify(detail) + "\n");
    return 0;
  }
  if (command === "company") {
    const page = `https://www.linkedin.com/company/${slugOf(rest[0] ?? "") ?? rest[0]}/`;
    start({ kind: "company", id: page });
    await Bun.sleep(settings.latencyS * 1000);
    const id = companyIdOf(page, settings.companyIds);
    log({ at: "end", kind: "company" });
    if (id === "refused") {
      process.stderr.write(JSON.stringify({ error: "Request failed: 429 Too Many Requests", code: "COMPANY_FAILED" }) + "\n");
      return 1;
    }
    process.stdout.write(JSON.stringify({ page, id }) + "\n");
    return 0;
  }
  process.stderr.write(JSON.stringify({ error: `Unknown command "${command}"`, code: "BAD_CMD" }) + "\n");
  return 1;
}

if (import.meta.main) process.exit(await main(process.argv.slice(2)));
