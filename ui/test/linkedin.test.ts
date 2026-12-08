import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Company } from "../server/companies.ts";
import { getJob, open, type JobInput } from "../server/db/index.ts";
import { certainKey } from "../server/dedup.ts";
import { companySearches, keepMatching, linkedinSearches, readCompanyOnLinkedIn, type LinkedInSearch } from "../server/linkedin.ts";
import { parsePreferences, type LinkedInSettings, type Preferences } from "../server/prefs.ts";
import { refreshSource } from "../server/refresh.ts";
import { titleGate } from "../server/relevance.ts";
import { discoverSources, parseSearchOutput } from "../server/sources.ts";

// Real `search --format json` output of community-portals' linkedin-search, captured 2026-11-30.
const FIXTURES = join(import.meta.dir, "fixtures", "linkedin");
const TABBY_SEARCH = join(FIXTURES, "search-tabby-saudi-arabia.json");
const RIYADH_SEARCH = join(FIXTURES, "search-riyadh.json");

const PREFS = (parsePreferences({ linkedin: { enabled: true } }) as { ok: true; prefs: Preferences }).prefs;
const ON: LinkedInSettings = { ...PREFS.linkedin, locations: ["Riyadh, Saudi Arabia"] };
const TABBY: Company = { name: "Tabby", aliases: ["تابي"], careersUrl: "https://tabby.pinpointhq.com/", robotsOverride: null };
const STC: Company = { name: "stc", aliases: ["Saudi Telecom Company"], careersUrl: "https://careers.stc.com.sa/?company=stc", robotsOverride: null };

function postings(path: string): JobInput[] {
  const result = parseSearchOutput("linkedin-search", readFileSync(path, "utf8"));
  if (result.kind !== "ok") throw new Error(result.message);
  return result.postings;
}
const citySearch: LinkedInSearch = { location: "Riyadh, Saudi Arabia", keywords: null, company: null };
const tabbySearch: LinkedInSearch = { location: "Saudi Arabia", keywords: "Tabby", company: TABBY };

test("LinkedIn cards map to jobs keyed by LinkedIn's own job id", () => {
  const jobs = postings(TABBY_SEARCH);
  expect(jobs).toHaveLength(10);
  const raw = JSON.parse(readFileSync(TABBY_SEARCH, "utf8")).results;
  jobs.forEach((job, i) => {
    expect(job).toMatchObject({ source: "linkedin-search", title: raw[i].title, company: raw[i].company, url: raw[i].url, remote: null, vendorKey: null });
    expect(job.postedAt).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(certainKey(job)).toBe(`linkedin:${raw[i].id}`);
  });
});

test("a followed-company search keeps only that company's cards, matched through its aliases", () => {
  const all = postings(TABBY_SEARCH);
  const kept = keepMatching(all, tabbySearch, [TABBY, STC]);
  expect(all.filter((p) => p.company === "Zid | زد")).toHaveLength(1);
  expect(kept).toHaveLength(9);
  expect(new Set(kept.map((p) => p.company))).toEqual(new Set(["Tabby"]));
});

test("a city search keeps every card and names a followed company by its own name", () => {
  const all = postings(RIYADH_SEARCH);
  const qiddiya: Company = { name: "Qiddiya", aliases: ["القدية"], careersUrl: "https://qiddiya.example/careers", robotsOverride: null };
  const kept = keepMatching(all, citySearch, [qiddiya]);
  expect(kept).toHaveLength(all.length);
  expect(kept.filter((p) => p.company === "Qiddiya")).toHaveLength(1);
  expect(all.some((p) => p.company === "Qiddiya | القدية")).toBe(true);
});

test("a name match is whole: another company that starts with a followed name is dropped", () => {
  const card = (company: string): JobInput => ({ source: "linkedin-search", url: "https://sa.linkedin.com/jobs/view/1", title: "Analyst", company });
  const search = { location: "Saudi Arabia", keywords: "stc", company: STC };
  const kept = keepMatching([card("stc pay"), card("STC"), card("Saudi Telecom Company"), card("stc | الاتصالات السعودية")], search, [STC]);
  expect(kept).toHaveLength(3);
});

test("each role runs in each location", () => {
  const settings = { ...ON, locations: ["Riyadh, Saudi Arabia", "Jeddah, Saudi Arabia"] };
  expect(linkedinSearches(settings, ["data analyst", "محلل بيانات"]).map((s) => [s.keywords, s.location, s.company?.name ?? null])).toEqual([
    ["data analyst", "Riyadh, Saudi Arabia", null],
    ["محلل بيانات", "Riyadh, Saudi Arabia", null],
    ["data analyst", "Jeddah, Saudi Arabia", null],
    ["محلل بيانات", "Jeddah, Saudi Arabia", null],
  ]);
  expect(linkedinSearches(ON, [])).toEqual([citySearch]);
});

test("a company is searched by name in each of the person's places, and in Saudi Arabia when they named none", () => {
  const settings = { ...ON, locations: ["Riyadh, Saudi Arabia", "Jeddah, Saudi Arabia"] };
  expect(companySearches(settings, TABBY).map((s) => [s.keywords, s.location, s.company?.name])).toEqual([
    ["Tabby", "Riyadh, Saudi Arabia", "Tabby"],
    ["Tabby", "Jeddah, Saudi Arabia", "Tabby"],
  ]);
  expect(companySearches({ ...ON, locations: [] }, TABBY)).toEqual([tabbySearch]);
  // A place another place covers is searched once.
  expect(companySearches({ ...ON, locations: ["Dammam, Saudi Arabia", "Eastern Province, Saudi Arabia"] }, TABBY).map((s) => s.location)).toEqual(["Eastern Province, Saudi Arabia"]);
});

test("a place inside another listed place is not searched again", () => {
  // The owner's first check: Dammam inside the Eastern Province returned the same cards twice.
  const settings = { ...ON, locations: ["Dammam, Saudi Arabia", "Eastern Province, Saudi Arabia", "Riyadh, Saudi Arabia"] };
  expect(linkedinSearches(settings, ["Cloud Engineer"]).map((s) => s.location))
    .toEqual(["Eastern Province, Saudi Arabia", "Riyadh, Saudi Arabia"]);
});

test("a company search keeps the company's cards whatever their title: the gate sets aside after they are stored", () => {
  const card = (title: string): JobInput => ({ source: "linkedin-search", url: `https://sa.linkedin.com/jobs/view/${title.length}`, title, company: "Tabby" });
  const kept = keepMatching([card("Backend Engineer"), card("Sales Executive"), card("Customer Service Representative")], tabbySearch, [TABBY]);
  expect(kept.map((p) => p.title)).toEqual(["Backend Engineer", "Sales Executive", "Customer Service Representative"]);
});

// A fake linkedin-search CLI serving the fixtures: pages 1 and 2 are full,
// page 3 holds 3 cards. "-q Tabby" serves the Tabby search, "-q Broken" fails,
// anything else the Riyadh page. Each call's arguments go to calls.log.
const FAKE_CLI = `
import { appendFileSync, readFileSync } from "node:fs";
const args = process.argv.slice(2);
const get = (flag) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : null);
appendFileSync(${JSON.stringify("CALLS")}, JSON.stringify(args) + "\\n");
const q = get("-q");
if (q === "Broken") {
  console.error(JSON.stringify({ error: "Request failed: 429 Too Many Requests", code: "SEARCH_FAILED" }));
  process.exit(1);
}
const body = JSON.parse(readFileSync(q === "Tabby" ? ${JSON.stringify(TABBY_SEARCH)} : ${JSON.stringify(RIYADH_SEARCH)}, "utf8"));
if (Number(get("--page")) >= 3) body.results = body.results.slice(0, 3);
console.log(JSON.stringify(body));
`;

let root = "";
let calls = "";
beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "ksa-linkedin-"));
  calls = join(root, "calls.log");
  for (const skill of ["linkedin-search", "ats-search"]) mkdirSync(join(root, ".agents", "skills", skill, "cli", "src"), { recursive: true });
  writeFileSync(join(root, ".agents", "skills", "linkedin-search", "cli", "src", "cli.ts"), FAKE_CLI.replace('"CALLS"', JSON.stringify(calls)));
  writeFileSync(join(root, ".agents", "skills", "ats-search", "cli", "src", "cli.ts"), "");
});
afterAll(() => rmSync(root, { recursive: true, force: true }));
const callLog = (): string[][] => readFileSync(calls, "utf8").trim().split("\n").map((l) => JSON.parse(l));

test("linkedin-search is a refresh source only when LinkedIn is on", () => {
  expect(discoverSources(root, { linkedin: PREFS.linkedin, followed: [] }).map((s) => s.name)).toEqual(["ats-search", "linkedin-search"]);
  expect(discoverSources(root, { linkedin: { ...PREFS.linkedin, enabled: false }, followed: [] }).map((s) => s.name)).toEqual(["ats-search"]);
});

test("a refresh pages each role search and stores the cards, naming a followed company by its own name", async () => {
  rmSync(calls, { force: true });
  const [source] = discoverSources(root, { linkedin: ON, followed: [TABBY] }).filter((s) => s.name === "linkedin-search");
  const store = open(":memory:");
  const report = await refreshSource(store, source!, PREFS, { days: 7 });

  const pages = callLog().map((args) => [args[args.indexOf("-l") + 1], args.includes("-q") ? args[args.indexOf("-q") + 1] : null, args[args.indexOf("--page") + 1]]);
  // The fake serves the same cards on every page: page 2 brings nothing new to the check, which ends the search. No
  // company is searched by name here: that is the fallback for a careers page (readCompanyOnLinkedIn).
  expect(pages).toEqual([["Riyadh, Saudi Arabia", null, "1"], ["Riyadh, Saudi Arabia", null, "2"]]);
  for (const args of callLog()) expect(args.slice(args.indexOf("--jobage"), args.indexOf("--jobage") + 2)).toEqual(["--jobage", "7"]);
  expect(report).toMatchObject({ outcome: "ok", fetched: 20, new: 10, warnings: [] });
});

const cli = () => join(root, ".agents", "skills", "linkedin-search", "cli", "src", "cli.ts");
const fallback = (company: Company, locations = ON.locations) =>
  readCompanyOnLinkedIn(cli(), root, 30, { settings: { ...ON, locations }, company, followed: [company, STC], store: open(":memory:") }, { days: 7 });

test("a company's fallback reads its LinkedIn jobs in the person's places and keeps its cards by alias", async () => {
  rmSync(calls, { force: true });
  const result = await fallback(TABBY, ["Riyadh, Saudi Arabia", "Jeddah, Saudi Arabia"]);
  const pages = callLog().map((args) => [args[args.indexOf("-l") + 1], args[args.indexOf("-q") + 1], args[args.indexOf("--page") + 1]]);
  // The fake serves the same cards for each place; the second place brings nothing new, and the postings are kept once.
  expect(pages).toEqual([["Riyadh, Saudi Arabia", "Tabby", "1"], ["Riyadh, Saudi Arabia", "Tabby", "2"], ["Jeddah, Saudi Arabia", "Tabby", "1"]]);
  expect(result.kind === "ok" && result.postings).toHaveLength(9);
  expect(result.kind === "ok" && new Set(result.postings.map((p) => p.company))).toEqual(new Set(["Tabby"]));
});

test("a company LinkedIn has no cards for is an empty read, and one it cannot search is an error", async () => {
  const nowhere: Company = { name: "Nowhere", aliases: [], careersUrl: "https://nowhere.example/", robotsOverride: null };
  const broken: Company = { name: "Broken", aliases: [], careersUrl: "https://broken.example/", robotsOverride: null };
  expect(await fallback(nowhere)).toMatchObject({ kind: "ok", postings: [] });
  expect(await fallback(broken)).toMatchObject({ kind: "error", message: '"Broken" in Riyadh, Saudi Arabia: Request failed: 429 Too Many Requests [SEARCH_FAILED]' });
});

test("a role search ends at the first page with no card the title gate keeps", async () => {
  rmSync(calls, { force: true });
  const gate = titleGate({ roles: ["Underwater Basket Weaver"], experience: [], excludeTitleTerms: [] });
  const [source] = discoverSources(root, { linkedin: { ...ON, followedCompanies: false }, roles: ["Underwater Basket Weaver"], followed: [], gate })
    .filter((s) => s.name === "linkedin-search");
  await refreshSource(open(":memory:"), source!, PREFS, { days: 7 });
  expect(callLog().map((args) => args[args.indexOf("--page") + 1])).toEqual(["1"]);
});

test("LinkedIn errors only when every search failed", async () => {
  const broken: Company = { name: "Broken", aliases: [], careersUrl: "https://broken.example/", robotsOverride: null };
  const [source] = discoverSources(root, { linkedin: ON, roles: ["Broken"], followed: [broken] }).filter((s) => s.name === "linkedin-search");
  const report = await refreshSource(open(":memory:"), source!, PREFS);
  expect(report).toMatchObject({ outcome: "error", error: '"Broken" in Riyadh, Saudi Arabia: Request failed: 429 Too Many Requests [SEARCH_FAILED]', needsAttention: true });
});
