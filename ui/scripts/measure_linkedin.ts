// bun scripts/measure_linkedin.ts [--companies <file>] [--days <n>] [--keywords "a,b"] [--out <file>]
//
// Measures what the LinkedIn source returns for Saudi Arabia: cards per city
// search, the share whose company matches a followed company, whether a deeper
// page past MAX_PAGES still has cards, and what each followed-company search
// keeps after the alias filter. Writes a Markdown report. Live: it calls
// LinkedIn, one request at a time. `--companies` defaults to the suggestion
// seed list, standing in for a follow list.
import { writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { companyMatcher, loadCompanies } from "../server/companies.ts";
import { LINKEDIN, MAX_PAGES, PAGE_SIZE, linkedinSearches, runLinkedInSearch } from "../server/linkedin.ts";
import { DEFAULT_TIMEOUT_S } from "../server/sources.ts";

const REPO_ROOT = join(import.meta.dir, "..", "..");
const CITIES = ["Riyadh, Saudi Arabia", "Jeddah, Saudi Arabia", "Dammam, Saudi Arabia"];
const PROBE_PAGE = 20;

const pct = (n: number, d: number) => (d ? `${Math.round((100 * n) / d)}%` : "n/a");

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      companies: { type: "string", default: join(import.meta.dir, "suggest_seed.json") },
      days: { type: "string", default: "30" },
      keywords: { type: "string", default: "" },
      out: { type: "string" },
    },
  });
  const loaded = loadCompanies(resolve(values.companies), "followed");
  if (!loaded.ok) throw new Error(loaded.errors.join("\n"));
  const followed = loaded.companies;
  const match = companyMatcher(followed);
  const days = Number(values.days);
  const cli = join(REPO_ROOT, ".agents", "skills", LINKEDIN, "cli", "src", "cli.ts");
  const keywords = values.keywords.split(",").map((k) => k.trim()).filter(Boolean);
  const searches = linkedinSearches({ enabled: true, followedCompanies: true, locations: CITIES }, keywords, followed);
  const run = (s: (typeof searches)[number], opts?: { firstPage?: number; maxPages?: number }) =>
    runLinkedInSearch(cli, REPO_ROOT, DEFAULT_TIMEOUT_S, days, s, followed, opts);

  const lines = [
    `# LinkedIn Saudi results, measured ${new Date().toISOString().slice(0, 16)}Z`,
    "",
    `Window ${days} days, ${PAGE_SIZE} cards a page, MAX_PAGES ${MAX_PAGES}. Follow list: ${values.companies.split(/[\\/]/).at(-1)} (${followed.length} companies).`,
    `Keywords: ${keywords.length ? keywords.join(", ") : "none (each city's newest postings)"}.`,
    "",
    "## City searches",
    "",
    `| Search | Pages | Cards | Distinct companies | Matched a followed company | Page ${PROBE_PAGE} has cards | Error |`,
    "|---|---|---|---|---|---|---|",
  ];
  let cards = 0;
  let matched = 0;
  for (const s of searches.filter((x) => !x.company)) {
    const c = await run(s);
    const hits = c.kept.filter((p) => match(p.company)).length;
    const probe = await run(s, { firstPage: PROBE_PAGE, maxPages: 1 });
    cards += c.fetched;
    matched += hits;
    const distinct = new Set(c.kept.map((p) => p.company ?? "")).size;
    const label = s.keywords ? `"${s.keywords}" in ${s.location}` : s.location;
    lines.push(`| ${label} | ${c.pages} | ${c.fetched} | ${distinct} | ${hits} (${pct(hits, c.fetched)}) | ${probe.error ? "error" : probe.fetched} | ${c.error ?? ""} |`);
  }
  lines.push(`| **All cities** | | **${cards}** | | **${matched} (${pct(matched, cards)})** | | |`, "");

  lines.push(
    "## Followed-company searches (name in Saudi Arabia)",
    "",
    "| Company | Pages | Cards | Kept by the alias filter | Kept per page | Error |",
    "|---|---|---|---|---|---|",
  );
  let fetched = 0;
  let kept = 0;
  for (const s of searches.filter((x) => x.company)) {
    const c = await run(s);
    fetched += c.fetched;
    kept += c.kept.length;
    lines.push(`| ${s.company!.name} | ${c.pages} | ${c.fetched} | ${c.kept.length} (${pct(c.kept.length, c.fetched)}) | ${c.keptPerPage.join(" ")} | ${c.error ?? ""} |`);
  }
  lines.push(`| **All** | | **${fetched}** | **${kept} (${pct(kept, fetched)})** | | |`, "");

  const report = lines.join("\n");
  if (values.out) writeFileSync(resolve(values.out), report);
  console.log(report);
}

await main();
