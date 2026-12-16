// A followed company whose LinkedIn page is known is searched by the page's own LinkedIn id (f_C), once for the country,
// and the app's place rule picks the user's places from its jobs. The id is read from the page once and kept; a page
// read that fails, or a page with no id, falls back to the search by name. A company with no page stored gets the one
// its cards all link. Every request goes through test/fake_linkedin_cli.ts; nothing reaches LinkedIn.
import { afterAll, afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fillLinkedInUrl, loadCompanies, replaceLinkedInUrl, type Company } from "../server/companies.ts";
import { inboxJobs, linkedinCompanyId, linkedinCounts, markSearched, open, setLinkedInCompanyId, type Store } from "../server/db/index.ts";
import {
  betterLinkedInPage, companySearches, linkedinQueue, readCompanyOnLinkedIn, runLinkedInSearch, searchKey, type LinkedInSearch, type PageEvidence,
} from "../server/linkedin.ts";
import { parsePreferences, type LinkedInSettings, type Preferences } from "../server/prefs.ts";
import { refreshSource, type Source, type Window } from "../server/refresh.ts";
import { learnLinkedInPages, planRefresh } from "../server/run.ts";
import type { Workspace } from "../server/workspace.ts";
import { fixtureWorkspace } from "../scripts/fixture_workspace.ts";
import type { Card } from "../scripts/linkedin_corpus.ts";
import { FAKE_SETTINGS, REQUEST_LOG, type FakeSettings, type RequestLine } from "./fake_linkedin_cli.ts";

const NAHLA_PAGE = "https://www.linkedin.com/company/nahla-foods-sa";
const NAHLA: Company = { name: "Nahla Foods", aliases: [], careersUrl: null, robotsOverride: null, linkedinUrl: NAHLA_PAGE };
const PLACES = ["Riyadh, Saudi Arabia", "Jeddah, Saudi Arabia"];
const ON: LinkedInSettings = { enabled: true, followedCompanies: true, locations: PLACES };
const DAY = 86_400_000;

const card = (id: string, company: string, slug: string, location: string): Card => ({
  id, url: `https://sa.linkedin.com/jobs/view/${id}`, title: `Analyst ${id}`, company, companyUrl: `https://sa.linkedin.com/company/${slug}?trk=public_jobs`,
  location, ageDays: 1, description: null,
});
// Nahla Foods: 12 jobs in Riyadh and 3 in Jeddah, 15 in all, so a search of the country reads a full page and a short one.
// Sadeem Labs: 3 in Riyadh. Two more companies fill the pages after.
const CARDS: Card[] = [
  ...Array.from({ length: 12 }, (_, i) => card(`10${i}`, "Nahla Foods", "nahla-foods-sa", "Riyadh, Saudi Arabia")),
  ...Array.from({ length: 3 }, (_, i) => card(`20${i}`, "Nahla Foods", "nahla-foods-sa", "Jeddah, Saudi Arabia")),
  ...Array.from({ length: 3 }, (_, i) => card(`30${i}`, "Sadeem Labs", "sadeem-labs", "Riyadh, Saudi Arabia")),
  card("401", "Other Co", "other-co", "Riyadh, Saudi Arabia"),
  card("402", "Another Co", "another-co", "Riyadh, Saudi Arabia"),
];

const dirs: string[] = [];
const stores: Store[] = [];
const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const c of cleanups.splice(0).reverse()) c();
});
afterAll(() => {
  for (const s of stores) s.db.close();
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});
const store = (): Store => {
  const s = open(":memory:");
  stores.push(s);
  return s;
};

// Installs the fake CLI under `root` (a new folder when absent), answering from `cards` with the page ids `companyIds`.
function fakeLinkedIn(companyIds: FakeSettings["companyIds"] = {}, cards: Card[] = CARDS, root = mkdtempSync(join(tmpdir(), "ksa-linkedin-id-"))) {
  if (!dirs.includes(root)) dirs.push(root);
  const corpus = join(root, "corpus");
  mkdirSync(corpus, { recursive: true });
  writeFileSync(join(corpus, "cards.json"), JSON.stringify(cards));
  const cli = join(root, ".agents", "skills", "linkedin-search", "cli", "src", "cli.ts");
  mkdirSync(join(cli, ".."), { recursive: true });
  const fake = resolve(import.meta.dir, "fake_linkedin_cli.ts").replaceAll("\\", "/");
  writeFileSync(cli, `import { main } from "${fake}";\nprocess.exit(await main(process.argv.slice(2)));\n`);
  const settings: FakeSettings = { corpus, latencyS: 0, offsetDays: 0, companyIds };
  writeFileSync(join(root, FAKE_SETTINGS), JSON.stringify(settings));
  // The requests started since the last call, in order.
  const sent = (): RequestLine[] => {
    const path = join(root, REQUEST_LOG);
    let text = "";
    try {
      text = readFileSync(path, "utf8");
    } catch {}
    rmSync(path, { force: true });
    return text.trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as RequestLine).filter((l) => l.at === "start");
  };
  return { root, cli, sent };
}
// A request as the tests compare it.
const shape = ({ kind, location, keywords, companyId, page }: RequestLine) =>
  kind === "company" ? "page read" : companyId ? `id ${companyId} in ${location}, page ${page}` : `"${keywords}" in ${location}, page ${page}`;

const prefsWith = (allowed: string[] = []): Preferences =>
  (parsePreferences({ linkedin: { enabled: true }, locations: { allowed } }) as { ok: true; prefs: Preferences }).prefs;

function read(fake: ReturnType<typeof fakeLinkedIn>, s: Store, company: Company = NAHLA, window: Window = { days: 14 }, more: { learnPage?: (url: string) => void } = {}) {
  const pace = linkedinQueue(s, { gap: 0, log: () => {} });
  return readCompanyOnLinkedIn(fake.cli, fake.root, 30, { settings: ON, company, followed: [company], store: s, pace, ...more }, window);
}

// ---- a page with its id stored ----

test("a company with its page and id stored: one search by id for the country, read until its short page, and no search by name", async () => {
  const fake = fakeLinkedIn({ "nahla-foods-sa": "7001" });
  const s = store();
  setLinkedInCompanyId(s, "nahla-foods-sa", { id: "7001", error: null });
  const result = await read(fake, s);
  expect(fake.sent().map(shape)).toEqual(["id 7001 in Saudi Arabia, page 1", "id 7001 in Saudi Arabia, page 2"]);
  expect(result.kind === "ok" && result.postings.length).toBe(15);
  expect(result.kind === "ok" && result.postings.every((p) => p.company === "Nahla Foods")).toBe(true);
  expect(result.kind === "ok" && result.searched).toEqual([searchKey({ location: "Saudi Arabia", keywords: null, company: NAHLA, companyId: "7001" })]);
});

test("the place rule other sources use keeps the jobs in the user's places and stores none outside them", async () => {
  const fake = fakeLinkedIn({ "nahla-foods-sa": "7001" });
  const s = store();
  setLinkedInCompanyId(s, "nahla-foods-sa", { id: "7001", error: null });
  const source: Source = { name: "company:Nahla Foods", run: async () => ({ kind: "ok", postings: [] }), linkedin: (window) => read(fake, s, NAHLA, window) };
  const report = await refreshSource(s, source, prefsWith(["Riyadh, Saudi Arabia"]));
  // LinkedIn found 15; the 3 outside Riyadh are not stored.
  expect(report).toMatchObject({ outcome: "ok", new: 12, hidden: 0, how: { linkedin: { found: 15 } } });
  expect(s.db.query<{ n: number }, []>("SELECT count(*) AS n FROM jobs").get()!.n).toBe(12);
  const listed = inboxJobs(s);
  expect(listed).toHaveLength(12);
  expect(listed.every((j) => j.location?.startsWith("Riyadh"))).toBe(true);
});

// ---- the id read from the page ----

test("a company with its page and no id: the page is read once, its id kept, and searched by; the next check reads no page", async () => {
  const fake = fakeLinkedIn({ "nahla-foods-sa": "7001" });
  const s = store();
  const first = await read(fake, s);
  expect(fake.sent().map(shape)).toEqual(["page read", "id 7001 in Saudi Arabia, page 1", "id 7001 in Saudi Arabia, page 2"]);
  expect(first.kind === "ok" && first.postings.length).toBe(15);
  expect(linkedinCompanyId(s, "nahla-foods-sa")).toMatchObject({ id: "7001", error: null });
  await read(fake, s);
  expect(fake.sent().map(shape)).toEqual(["id 7001 in Saudi Arabia, page 1", "id 7001 in Saudi Arabia, page 2"]);
  // The page read is a request like the others: counted, as a company's.
  expect(linkedinCounts(s)).toMatchObject([{ kind: "company", sent: 5, refused: 0 }]);
});

test("a page read LinkedIn turns away: searched by name in each place, the reason kept, the refusal counted, and the page read again next check", async () => {
  const fake = fakeLinkedIn({ "nahla-foods-sa": "refused" });
  const s = store();
  const result = await read(fake, s);
  expect(fake.sent().map(shape)).toEqual([
    "page read", `"Nahla Foods" in Riyadh, Saudi Arabia, page 1`, `"Nahla Foods" in Riyadh, Saudi Arabia, page 2`, `"Nahla Foods" in Jeddah, Saudi Arabia, page 1`,
  ]);
  expect(result.kind === "ok" && result.postings.length).toBe(15);
  expect(result.kind === "ok" && result.warnings).toEqual([expect.stringMatching(/LinkedIn id.*429.*by name/)]);
  expect(linkedinCompanyId(s, "nahla-foods-sa")).toMatchObject({ id: null, error: expect.stringContaining("429") });
  expect(linkedinCounts(s)).toMatchObject([{ kind: "company", sent: 4, refused: 1 }]);
  await read(fake, s);
  expect(fake.sent()[0]!.kind).toBe("company");
});

test("a page with no id is searched by name, and its page is read again only after a week", async () => {
  const fake = fakeLinkedIn({ "nahla-foods-sa": null });
  const s = store();
  await read(fake, s);
  expect(fake.sent().map(shape)[0]).toBe("page read");
  expect(linkedinCompanyId(s, "nahla-foods-sa")).toMatchObject({ id: null, error: null });
  const again = await read(fake, s);
  expect(fake.sent().map(shape)).toEqual([`"Nahla Foods" in Riyadh, Saudi Arabia, page 1`, `"Nahla Foods" in Riyadh, Saudi Arabia, page 2`, `"Nahla Foods" in Jeddah, Saudi Arabia, page 1`]);
  expect(again.kind === "ok" && again.warnings).toEqual([expect.stringMatching(/no LinkedIn id.*by name/)]);
  setLinkedInCompanyId(s, "nahla-foods-sa", { id: null, error: null }, new Date(Date.now() - 8 * DAY).toISOString());
  await read(fake, s);
  expect(fake.sent()[0]!.kind).toBe("company");
});

// ---- windows and the hour ----

test("a search by id and a search by name of one company are remembered apart, and each looks back from its own last run", async () => {
  const byId: LinkedInSearch = { location: "Saudi Arabia", keywords: null, company: NAHLA, companyId: "7001" };
  expect(searchKey(byId)).not.toBe(searchKey({ location: "Saudi Arabia", keywords: "Nahla Foods", company: NAHLA }));
  expect(searchKey(byId)).not.toBe(searchKey({ ...byId, companyId: "7002" }));

  const fake = fakeLinkedIn({ "nahla-foods-sa": "7001" });
  const s = store();
  setLinkedInCompanyId(s, "nahla-foods-sa", { id: "7001", error: null });
  const source: Source = { name: "company:Nahla Foods", run: async () => ({ kind: "ok", postings: [] }), linkedin: (window) => read(fake, s, NAHLA, window) };
  const t0 = new Date("2026-12-08T09:00:00.000Z");
  await refreshSource(s, source, prefsWith(), { now: t0 });
  expect(fake.sent().map((l) => Math.round(l.jobage! * 24))).toEqual([336, 336]);
  await refreshSource(s, source, prefsWith(), { now: new Date(t0.getTime() + 2 * 3_600_000) });
  expect(fake.sent().map((l) => Math.round(l.jobage! * 24))).toEqual([26, 26]);
});

// A workspace that follows `followed`, with LinkedIn on in `PLACES` and the fake CLI installed in it.
function workspace(followed: unknown[], companyIds: FakeSettings["companyIds"] = {}): { ws: Workspace; fake: ReturnType<typeof fakeLinkedIn> } {
  const { ws, cleanup } = fixtureWorkspace({ followed, prefs: { roles: ["Data Analyst"], linkedin: ON } });
  cleanups.push(cleanup);
  return { ws, fake: fakeLinkedIn(companyIds, CARDS, ws.repo) };
}

test("a full check inside the hour leaves out a company whose search by id ran, not one whose search by name ran", () => {
  const { ws } = workspace([{ name: "Nahla Foods", linkedin_only: true, linkedin_url: NAHLA_PAGE }]);
  const now = new Date("2026-12-08T12:00:00.000Z");
  const plan = () => {
    const p = planRefresh(ws, { now });
    p.store.db.close();
    return { leftOut: p.leftOut, names: p.sources.map((src) => src.name) };
  };
  const s = open(ws.db, ws.repo);
  setLinkedInCompanyId(s, "nahla-foods-sa", { id: "7001", error: null });
  markSearched(s, companySearches(ON, NAHLA).map(searchKey), new Date(now.getTime() - 10 * 60_000).toISOString());
  s.db.close();
  expect(plan().names).toContain("company:Nahla Foods");

  const t = open(ws.db, ws.repo);
  markSearched(t, companySearches(ON, NAHLA, "7001").map(searchKey), new Date(now.getTime() - 10 * 60_000).toISOString());
  t.db.close();
  expect(plan()).toMatchObject({ leftOut: 1 });
  expect(plan().names).not.toContain("company:Nahla Foods");
});

// ---- a company with no page stored ----

async function check(ws: Workspace, name: string) {
  const p = planRefresh(ws, { only: `company:${name}`, io: { gap: 0 } });
  try {
    for (const source of p.sources) await refreshSource(p.store, source, p.prefs);
  } finally {
    p.store.db.close();
  }
}

test("a company with no page is searched by name as before; when its cards all link one page, that page is kept and the next check searches by its id", async () => {
  const { ws, fake } = workspace([{ name: "Sadeem Labs", linkedin_only: true, aliases: ["Sadeem"] }]);
  await check(ws, "Sadeem Labs");
  expect(fake.sent().map(shape)).toEqual([`"Sadeem Labs" in Riyadh, Saudi Arabia, page 1`, `"Sadeem Labs" in Riyadh, Saudi Arabia, page 2`, `"Sadeem Labs" in Jeddah, Saudi Arabia, page 1`]);
  const followed = JSON.parse(readFileSync(ws.companies, "utf8")) as unknown[];
  expect(followed).toEqual([{ name: "Sadeem Labs", linkedin_only: true, aliases: ["Sadeem"], linkedin_url: "https://www.linkedin.com/company/sadeem-labs" }]);

  await check(ws, "Sadeem Labs");
  const sent = fake.sent();
  expect(sent[0]!.kind).toBe("company");
  expect(sent.slice(1).every((l) => l.kind === "search" && l.companyId && l.keywords === null && l.location === "Saudi Arabia")).toBe(true);
});

test("cards with the company's name that link two pages teach no page", async () => {
  const twins = [...CARDS, card("501", "Sadeem Labs", "sadeem-labs-holding", "Riyadh, Saudi Arabia")];
  const fake = fakeLinkedIn({}, twins);
  const s = store();
  const learned: string[] = [];
  const sadeem: Company = { name: "Sadeem Labs", aliases: [], careersUrl: null, robotsOverride: null };
  await read(fake, s, sadeem, { days: 14 }, { learnPage: (url) => learned.push(url) });
  expect(learned).toEqual([]);
  await read(fakeLinkedIn(), s, sadeem, { days: 14 }, { learnPage: (url) => learned.push(url) });
  expect(learned).toEqual(["https://www.linkedin.com/company/sadeem-labs"]);
});

// ---- a stored page that is another company's (item 4) ----

test("a stored page that is another company's is replaced by the one every card under the company's name links", async () => {
  const group = (id: string) => card(id, "Nahla Group", "nahla-group", "Riyadh, Saudi Arabia");
  const fake = fakeLinkedIn({ "nahla-group": "7100" }, [...CARDS, group("601"), group("602")]);
  const s = store();
  const wrong: Company = { ...NAHLA, linkedinUrl: "https://www.linkedin.com/company/nahla-group" };
  const evidence: PageEvidence = new Map();
  const pace = linkedinQueue(s, { gap: 0, log: () => {} });
  // Its id search finds the group's cards only: none names the company, and none names another page.
  await readCompanyOnLinkedIn(fake.cli, fake.root, 30, { settings: ON, company: wrong, followed: [wrong], store: s, pace, evidence }, { days: 14 });
  expect(betterLinkedInPage(wrong, evidence)).toBeNull();
  // A role search's cards under the company's name all link its own page.
  const role: LinkedInSearch = { location: "Riyadh, Saudi Arabia", keywords: "Analyst", company: null };
  await runLinkedInSearch(fake.cli, fake.root, 30, { days: 14 }, role, [wrong], { pace, pages: evidence });
  expect(betterLinkedInPage(wrong, evidence)).toBe(NAHLA_PAGE);
  // A page right for the company finds cards that name it; cards that split, or one card, say nothing.
  expect(betterLinkedInPage(wrong, new Map([["Nahla Foods", { named: ["nahla-foods-sa", "nahla-foods-sa"], byId: 2 }]]))).toBeNull();
  expect(betterLinkedInPage(wrong, new Map([["Nahla Foods", { named: ["nahla-foods-sa", null], byId: 0 }]]))).toBeNull();
  expect(betterLinkedInPage(wrong, new Map([["Nahla Foods", { named: ["nahla-foods-sa"], byId: 0 }]]))).toBeNull();
});

test("after a check, the replaced page is kept in the company's entry", () => {
  const { ws, cleanup } = fixtureWorkspace({ followed: [{ name: "Nahla Foods", careers_url: "https://nahla.example/careers", linkedin_url: "https://www.linkedin.com/company/nahla-group" }] });
  cleanups.push(cleanup);
  const evidence: PageEvidence = new Map([["Nahla Foods", { named: ["nahla-foods-sa", "nahla-foods-sa"], byId: 0 }]]);
  expect(learnLinkedInPages(ws, evidence)).toHaveLength(1);
  expect(JSON.parse(readFileSync(ws.companies, "utf8"))).toEqual([
    { name: "Nahla Foods", careers_url: "https://nahla.example/careers", linkedin_url: NAHLA_PAGE, linkedin_before: ["https://www.linkedin.com/company/nahla-group"] },
  ]);
  expect(loadCompanies(ws.companies, "followed")).toMatchObject({ ok: true, companies: [{ linkedinUrl: NAHLA_PAGE }] });
  // Twice is the same: the page is already the one the cards link.
  expect(learnLinkedInPages(ws, evidence)).toEqual([]);
  expect(replaceLinkedInUrl(ws.companies, "Nahla Foods", NAHLA_PAGE)).toMatchObject({ ok: true });
  expect(JSON.parse(readFileSync(ws.companies, "utf8"))[0].linkedin_before).toEqual(["https://www.linkedin.com/company/nahla-group"]);
});

test("a page is only filled in: a page already stored, whoever wrote it, stays", () => {
  const dir = mkdtempSync(join(tmpdir(), "ksa-linkedin-fill-"));
  dirs.push(dir);
  const path = join(dir, "followed_companies.json");
  const list = [
    { name: "Sadeem Labs", linkedin_only: true },
    { name: "Nahla Foods", careers_url: "https://nahla.example/careers", linkedin_url: NAHLA_PAGE },
  ];
  writeFileSync(path, JSON.stringify(list, null, 2));
  expect(fillLinkedInUrl(path, "Sadeem Labs", "https://sa.linkedin.com/company/sadeem-labs")).toMatchObject({ ok: true });
  expect(fillLinkedInUrl(path, "Nahla Foods", "https://www.linkedin.com/company/nahla-global")).toMatchObject({ ok: true });
  expect(JSON.parse(readFileSync(path, "utf8"))).toEqual([{ ...list[0], linkedin_url: "https://www.linkedin.com/company/sadeem-labs" }, list[1]]);
  expect(loadCompanies(path, "followed")).toMatchObject({ ok: true, companies: [{ linkedinUrl: "https://www.linkedin.com/company/sadeem-labs" }, { linkedinUrl: NAHLA_PAGE }] });
});
