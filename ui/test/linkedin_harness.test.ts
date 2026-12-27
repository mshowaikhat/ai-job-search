// The LinkedIn request harness (scripts/linkedin_harness.ts) and its fake CLI. The fake's answers are checked on made-up
// cards; the harness itself runs on the corpus of a real profile, which is not in the repository (LINKEDIN_CORPUS):
// without it those tests are skipped.
import { existsSync } from "node:fs";
import { expect, test } from "bun:test";
import { loadCompanies } from "../server/companies.ts";
import { loadPreferences } from "../server/prefs.ts";
import { CORPUS, corpusFiles, type Card } from "../scripts/linkedin_corpus.ts";
import { planned, runHarness } from "../scripts/linkedin_harness.ts";
import { searchCards } from "./fake_linkedin_cli.ts";

const card = (id: string, title: string, location: string, ageDays = 1): Card => ({
  id, url: `https://sa.linkedin.com/jobs/view/${id}`, title, company: "Acme", companyUrl: null, location, ageDays, description: null,
});

test("the fake LinkedIn answers a place with its region's cards, the keywords' cards first, ten a page", () => {
  const cards = [
    card("1", "Accountant", "Al Khobar, Saudi Arabia"),
    card("2", "Software Engineer", "Dammam, Saudi Arabia"),
    card("3", "Software Engineer", "Riyadh, Saudi Arabia"),
    ...Array.from({ length: 12 }, (_, i) => card(`9${i}`, "Driver", "Dhahran, Saudi Arabia")),
  ];
  const first = searchCards(cards, "Dammam, Saudi Arabia", "Software Engineer", 14, 1);
  expect(first.length).toBe(10);
  expect(first[0]!.id).toBe("2");
  expect(first.some((c) => c.id === "3")).toBe(false);
  expect(searchCards(cards, "Al Khobar, Saudi Arabia", "Software Engineer", 14, 2).length).toBe(4);
  expect(searchCards(cards, "Dammam, Saudi Arabia", null, 14, 3)).toEqual([]);
  expect(searchCards(cards, "Saudi Arabia", null, 14, 2).length).toBe(5);
});

test("the fake LinkedIn leaves out cards older than the window, counting the days the press is later", () => {
  const cards = [card("1", "Software Engineer", "Riyadh, Saudi Arabia", 1), card("2", "Software Engineer", "Riyadh, Saudi Arabia", 4)];
  expect(searchCards(cards, "Riyadh, Saudi Arabia", "Software Engineer", 5, 1).map((c) => c.id).sort()).toEqual(["1", "2"]);
  expect(searchCards(cards, "Riyadh, Saudi Arabia", "Software Engineer", 5, 1, 3).map((c) => c.id)).toEqual(["1"]);
});

const present = CORPUS !== "" && existsSync(CORPUS);

test.skipIf(!present)("the corpus's preferences plan 39 role searches (13 terms in 3 places) and 115 company searches, a company with its LinkedIn page stored searched once by its id", () => {
  const files = corpusFiles(CORPUS);
  const prefs = loadPreferences(files.prefs);
  const followed = loadCompanies(files.companies, "followed");
  if (!prefs.ok || !followed.ok) throw new Error("the corpus's preferences or follow list do not load");
  expect(planned(prefs.prefs, followed.companies)).toEqual({ role: 39, company: 115 });
});

test.skipIf(!present)("a press through the real check sends every search it plans, and the harness counts each request once", async () => {
  const [r] = await runHarness(["first"], { corpus: CORPUS, latencyS: 0, companies: 1, roles: 1, addRole: "Data Engineer", lookAfterS: 0, gapS: 0 });
  expect(r!.searches).toEqual(r!.planned);
  expect(r!.requests.role).toBeGreaterThanOrEqual(r!.searches.role);
  expect(r!.requests.company).toBeGreaterThanOrEqual(r!.searches.company);
  expect(r!.requests.total).toBe(r!.requests.role + r!.requests.company + r!.requests.detail);
  expect(r!.companiesChecked).toBe(1);
}, 180_000);
