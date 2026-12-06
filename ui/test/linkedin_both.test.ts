// A followed company read on its careers page AND on LinkedIn: the same job from both shows once with the careers
// page's link as the main one, requests to LinkedIn are spaced, a company is searched by its LinkedIn page when that is
// stored, the follow list keeps the page and the person's opt-out, and a site that links only to LinkedIn is reported.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { followCompany, linkedinCompanySlug, loadCompanies, parseCompanies, setCareersUrl, setLinkedIn, type Company } from "../server/companies.ts";
import { inboxJobs, open, type JobInput } from "../server/db/index.ts";
import { silentMerges, type MergeJob } from "../server/dedup.ts";
import { followedSource, type CompanyDeps } from "../server/discover/company.ts";
import { discover, nextStep } from "../server/discover/discover.ts";
import { keepMatching, paced, readCompanyOnLinkedIn, type LinkedInSearch } from "../server/linkedin.ts";
import { parsePreferences, type LinkedInSettings, type Preferences } from "../server/prefs.ts";
import { refreshSource } from "../server/refresh.ts";
import { parseSearchOutput } from "../server/sources.ts";
import { answerOf, findCompany } from "../scripts/setup_companies.ts";
import { fakeWeb, html, listRead } from "./fake_web.ts";

const PREFS = (parsePreferences({ linkedin: { enabled: true } }) as { ok: true; prefs: Preferences }).prefs;
const ON: LinkedInSettings = { ...PREFS.linkedin, locations: ["Riyadh, Saudi Arabia"] };
const company = (name: string, over: Partial<Company> = {}): Company => ({ name, aliases: [], careersUrl: `https://${name.toLowerCase()}.example/careers`, robotsOverride: null, ...over });

// ---- the same job from both sources shows once, and the careers page's link is the main one ----

const merging = (id: string, over: Partial<MergeJob> = {}): MergeJob => ({
  id, url: id, company: "Tabby", title: "Data Analyst", location: "Riyadh, Saudi Arabia", hidden: false, textLength: 0, firstSeen: "2026-12-01T00:00:00Z", ...over,
});

test("the same job from the careers page and from LinkedIn is one job, and the careers page's copy is the one kept, whatever else it has", () => {
  // A careers page read as a plain list has no board id: its key is its link. LinkedIn's copy is older and has the longer text.
  const careers = merging("url:https://careers.tabby.example/job/riyadh-data-analyst/2001", { location: null, textLength: 0, firstSeen: "2026-12-02T00:00:00Z" });
  const linkedin = merging("linkedin:4101", { textLength: 1800, firstSeen: "2026-12-01T00:00:00Z" });
  expect(silentMerges([linkedin, careers], [])).toEqual([{ job: "linkedin:4101", into: careers.id, kind: "identical" }]);
  expect(silentMerges([careers, linkedin], [])).toEqual([{ job: "linkedin:4101", into: careers.id, kind: "identical" }]);
  // A copy the filters hide still never wins over one they show.
  expect(silentMerges([{ ...careers, hidden: true }, linkedin], [])).toEqual([{ job: careers.id, into: "linkedin:4101", kind: "identical" }]);
});

test("through a check: the Inbox lists the job once, at the careers link, with LinkedIn as its other copy", async () => {
  const store = open(":memory:");
  const tabby = company("Tabby", { careersUrl: "https://careers.tabby.example/jobs" });
  const page = html(`<a href="/job/Riyadh-Data-Analyst/2001/">Data Analyst</a>`);
  const careersUrl = "https://careers.tabby.example/job/Riyadh-Data-Analyst/2001/";
  const card: JobInput = { source: "linkedin-search", url: "https://sa.linkedin.com/jobs/view/data-analyst-at-tabby-4101", title: "Data Analyst", company: "Tabby", location: "Riyadh, Saudi Arabia", description: "Longer text from LinkedIn. ".repeat(30) };
  const deps: CompanyDeps = {
    discover: async (start) => ({ method: { kind: "list", url: "url" in start ? start.url : tabby.careersUrl!, vendor: null }, trail: [{ url: tabby.careersUrl!, depth: 0, result: "ok", jobLinks: 1 }] }),
    readReader: async () => ({ kind: "error", message: "no reader" }),
    readList: async (url) => listRead({ kind: "ok", rung: "plain", html: page, finalUrl: url }),
    readLinkedIn: async () => ({ kind: "ok", postings: [card] }),
  };
  const report = await refreshSource(store, followedSource(store, tabby, deps), PREFS);
  expect(report).toMatchObject({ outcome: "ok", fetched: 1, new: 2, silentMerges: 1 });

  const listed = inboxJobs(store);
  expect(listed).toHaveLength(1);
  expect(listed[0]!.url).toBe(careersUrl);
  expect(listed[0]!.copies.map((c) => c.url)).toEqual([card.url]);
});

// ---- requests to LinkedIn are spaced across a check ----

test("every LinkedIn request waits until the gap has passed since the one before, whichever company it is for", async () => {
  let now = 1_000;
  const waited: number[] = [];
  const pace = paced(2_000, () => now, async (ms) => {
    waited.push(ms);
    now += ms;
  });
  const request = async () => {};
  await pace(request); // the first request of the check goes at once
  await pace(request); // the next one waits the whole gap
  now += 500;
  await pace(request); // 500 ms already passed doing something else
  now += 5_000;
  await pace(request); // long enough ago: no wait
  expect(waited).toEqual([2_000, 1_500]);
});

test("requests asked for at the same moment, by companies read side by side, go one at a time and one gap apart", async () => {
  const pace = paced(40);
  const went: number[] = [];
  let inFlight = 0;
  let most = 0;
  const answers = await Promise.all(Array.from({ length: 4 }, (_, i) => pace(async () => {
    went.push(performance.now());
    most = Math.max(most, ++inFlight);
    await Bun.sleep(i === 0 ? 60 : 5);
    inFlight--;
    return i;
  })));
  expect(answers).toEqual([0, 1, 2, 3]);
  expect(most).toBe(1);
  const gaps = went.slice(1).map((t, i) => t - went[i]!);
  expect(gaps).toHaveLength(3);
  // The first request outlasts the gap, so the second waits for its end.
  expect(gaps[0]).toBeGreaterThanOrEqual(55);
  for (const gap of gaps) expect(gap).toBeGreaterThanOrEqual(35);
});

test("a request that fails ends its turn, and the next one still runs", async () => {
  const pace = paced(1);
  await expect(pace(async () => Promise.reject(new Error("429")))).rejects.toThrow("429");
  expect(await pace(async () => "next")).toBe("next");
});

// ---- a company is searched by its LinkedIn page when that is stored ----

const card = (n: number, name: string, companyUrl: string | null): JobInput => ({
  source: "linkedin-search", url: `https://sa.linkedin.com/jobs/view/${n}`, title: `Analyst ${n}`, company: name, ...(companyUrl && { companyUrl }),
});

test("the slug of a LinkedIn company page is read from any country host and any page of the company", () => {
  expect(linkedinCompanySlug("https://www.linkedin.com/company/sirarbystc")).toBe("sirarbystc");
  expect(linkedinCompanySlug("https://sa.linkedin.com/company/SirarByStc/jobs/?trk=x")).toBe("sirarbystc");
  expect(linkedinCompanySlug("https://www.linkedin.com/in/someone")).toBeNull();
  expect(linkedinCompanySlug("https://example.com/company/sirarbystc")).toBeNull();
  expect(linkedinCompanySlug("not a link")).toBeNull();
});

test("with its LinkedIn page stored, a company's search keeps the cards of that page and not another company of the same name", () => {
  const barq = company("Barq", { linkedinUrl: "https://www.linkedin.com/company/barq-sa" });
  const search: LinkedInSearch = { location: "Saudi Arabia", keywords: "Barq", company: barq };
  const cards = [
    card(1, "Barq", "https://sa.linkedin.com/company/barq-sa"),
    // Another company that LinkedIn also calls "Barq": the same name, another page.
    card(2, "Barq", "https://sa.linkedin.com/company/barq-systems"),
    card(3, "Barq Systems", "https://sa.linkedin.com/company/barq-systems"),
    // The card calls the company something else; its page is the stored one.
    card(4, "برق | Barq Delivery", "https://sa.linkedin.com/company/barq-sa?trk=public_jobs"),
  ];
  const kept = keepMatching(cards, search, [barq]);
  expect(kept.map((p) => p.url.split("/").at(-1))).toEqual(["1", "4"]);
  expect(kept.every((p) => p.company === "Barq")).toBe(true);
  // The link is only for telling companies apart: it is not stored.
  expect(kept.some((p) => "companyUrl" in p)).toBe(false);
});

test("without a stored page the search keeps the cards that name the company, as before", () => {
  const barq = company("Barq");
  const search: LinkedInSearch = { location: "Saudi Arabia", keywords: "Barq", company: barq };
  const kept = keepMatching([card(1, "Barq", "https://sa.linkedin.com/company/barq-sa"), card(2, "Barq Systems", "https://sa.linkedin.com/company/barq-systems")], search, [barq]);
  expect(kept.map((p) => p.url.split("/").at(-1))).toEqual(["1"]);
});

test("a role search names a followed company's card by its page too, whatever the card calls it", () => {
  const sirar = company("Sirar by stc", { linkedinUrl: "https://www.linkedin.com/company/sirarbystc" });
  const city: LinkedInSearch = { location: "Riyadh, Saudi Arabia", keywords: null, company: null };
  const kept = keepMatching([card(1, "Sirar", "https://sa.linkedin.com/company/sirarbystc"), card(2, "Other", "https://sa.linkedin.com/company/other")], city, [sirar]);
  expect(kept.map((p) => p.company)).toEqual(["Sirar by stc", "Other"]);
});

test("a card's company link reaches the search from the CLI's JSON", () => {
  const out = JSON.stringify({ meta: { count: 1, page: 1 }, results: [{ id: "7", title: "Analyst", company: "Barq", companyUrl: "https://sa.linkedin.com/company/barq-sa", location: "Riyadh", date: "2026-11-26", url: "https://sa.linkedin.com/jobs/view/7" }] });
  const parsed = parseSearchOutput("linkedin-search", out);
  expect(parsed.kind === "ok" && parsed.postings[0]).toMatchObject({ company: "Barq", companyUrl: "https://sa.linkedin.com/company/barq-sa" });
});

// A fake linkedin-search CLI: every call serves one page with cards of two companies named Barq.
let root = "";
let calls = "";
beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "ksa-linkedin-both-"));
  calls = join(root, "calls.log");
  const dir = join(root, ".agents", "skills", "linkedin-search", "cli", "src");
  mkdirSync(dir, { recursive: true });
  const cards = [
    { id: "1", title: "Analyst", company: "Barq", companyUrl: "https://sa.linkedin.com/company/barq-sa", location: "Riyadh, Saudi Arabia", date: "2026-11-26", url: "https://sa.linkedin.com/jobs/view/1" },
    { id: "2", title: "Analyst", company: "Barq", companyUrl: "https://sa.linkedin.com/company/barq-systems", location: "Riyadh, Saudi Arabia", date: "2026-11-26", url: "https://sa.linkedin.com/jobs/view/2" },
  ];
  writeFileSync(
    join(dir, "cli.ts"),
    `import { appendFileSync } from "node:fs";
appendFileSync(${JSON.stringify(calls)}, JSON.stringify(process.argv.slice(2)) + "\\n");
console.log(JSON.stringify({ meta: { count: 2, page: 1 }, results: ${JSON.stringify(cards)} }));`,
  );
});
afterAll(() => rmSync(root, { recursive: true, force: true }));
const cli = () => join(root, ".agents", "skills", "linkedin-search", "cli", "src", "cli.ts");

test("a company with its page stored is read on LinkedIn through the CLI by its name and filtered to its page, never by name alone", async () => {
  rmSync(calls, { force: true });
  const paces: number[] = [];
  let n = 0;
  const barq = company("Barq", { linkedinUrl: "https://www.linkedin.com/company/barq-sa" });
  const result = await readCompanyOnLinkedIn(cli(), root, 30, { settings: ON, company: barq, followed: [barq], pace: (request) => (paces.push(n++), request()) }, { days: 7 });
  expect(result.kind === "ok" && result.postings.map((p) => p.url.split("/").at(-1))).toEqual(["1"]);
  // One request was made, and it was paced.
  const made = readFileSync(calls, "utf8").trim().split("\n").map((l) => JSON.parse(l) as string[]);
  expect(made).toHaveLength(1);
  expect(made[0]!.slice(made[0]!.indexOf("-q"), made[0]!.indexOf("-q") + 2)).toEqual(["-q", "Barq"]);
  expect(paces).toEqual([0]);
});

// ---- the follow list keeps the LinkedIn page and the person's choice ----

const tempFile = (raw: unknown) => {
  const path = join(mkdtempSync(join(tmpdir(), "linkedin-both-")), "followed_companies.json");
  writeFileSync(path, JSON.stringify(raw, null, 2) + "\n");
  return path;
};
const written = (path: string) => JSON.parse(readFileSync(path, "utf8")) as unknown[];
const TABBY = { name: "Tabby", aliases: ["تابي"], careers_url: "https://tabby.pinpointhq.com/" };

test("linkedin_url and linkedin: false are read from the file, and an entry without them reads as it did", () => {
  const parsed = parseCompanies(
    [TABBY, { name: "Sirar", careers_url: "https://sirar.example/jobs", linkedin_url: "https://www.linkedin.com/company/sirarbystc/jobs/", linkedin: false }, { name: "Barq", linkedin_only: true, linkedin_url: "https://sa.linkedin.com/company/barq-sa" }],
    "followed",
  );
  expect(parsed).toEqual({
    ok: true,
    companies: [
      { name: "Tabby", aliases: ["تابي"], careersUrl: "https://tabby.pinpointhq.com/", robotsOverride: null },
      { name: "Sirar", aliases: [], careersUrl: "https://sirar.example/jobs", robotsOverride: null, linkedinUrl: "https://www.linkedin.com/company/sirarbystc", linkedinOff: true },
      { name: "Barq", aliases: [], careersUrl: null, robotsOverride: null, linkedinUrl: "https://www.linkedin.com/company/barq-sa" },
    ],
  });
});

test("a bad linkedin_url, a linkedin that is not true or false, and an opt-out with no careers page are refused with the entry named", () => {
  expect(parseCompanies([{ ...TABBY, linkedin_url: "https://example.com/company/tabby" }], "followed")).toEqual({
    ok: false, errors: ["[0] Tabby: linkedin_url must be a LinkedIn company page such as https://www.linkedin.com/company/acme"],
  });
  expect(parseCompanies([{ ...TABBY, linkedin: "no" }], "followed")).toEqual({ ok: false, errors: ["[0] Tabby: linkedin must be true or false"] });
  expect(parseCompanies([{ ...TABBY, linkedin: false }], "seed")).toEqual({ ok: false, errors: ["[0] Tabby: linkedin is only for a company you follow"] });
  expect(parseCompanies([{ name: "Barq", linkedin_only: true, linkedin: false }], "followed")).toMatchObject({ ok: false });
});

test("following a company stores its LinkedIn page, and the opt-out is one key that comes and goes without touching the rest", () => {
  const path = tempFile([TABBY]);
  const sirar = followCompany(path, { name: "Sirar by stc", careersUrl: null, linkedinUrl: "https://www.linkedin.com/company/sirarbystc" });
  expect(sirar).toMatchObject({ ok: true, added: true, company: { name: "Sirar by stc", careersUrl: null, linkedinUrl: "https://www.linkedin.com/company/sirarbystc" } });
  expect(written(path)).toEqual([TABBY, { name: "Sirar by stc", linkedin_only: true, linkedin_url: "https://www.linkedin.com/company/sirarbystc" }]);

  // A careers link added later keeps the LinkedIn page.
  setCareersUrl(path, "Sirar by stc", "https://sirar.example/jobs");
  expect(written(path)[1]).toEqual({ name: "Sirar by stc", careers_url: "https://sirar.example/jobs", linkedin_url: "https://www.linkedin.com/company/sirarbystc" });

  expect(setLinkedIn(path, "Tabby", false)).toMatchObject({ ok: true });
  expect(written(path)[0]).toEqual({ ...TABBY, linkedin: false });
  expect(loadCompanies(path, "followed")).toMatchObject({ ok: true, companies: [{ name: "Tabby", linkedinOff: true }, { name: "Sirar by stc" }] });
  expect(setLinkedIn(path, "Tabby", true)).toMatchObject({ ok: true });
  expect(written(path)[0]).toEqual(TABBY);
  expect(setLinkedIn(path, "Nobody", false)).toEqual({ ok: false, missing: true });
  // Nothing was lost on the way: the other entry reads as it did.
  expect(written(path)[1]).toMatchObject({ name: "Sirar by stc" });
});

// ---- a careers page that only links to LinkedIn ----

const FOOTER = `<a href="/about">About</a><a href="https://www.linkedin.com/company/sirarbystc/jobs/">Jobs on LinkedIn</a><a href="https://twitter.com/sirar">X</a>`;

test("a site whose only way to jobs is a LinkedIn link is reported with the company's LinkedIn page, and the next step says so", async () => {
  const web = fakeWeb({ "https://www.sirar.example/": { plain: html(FOOTER) } });
  const d = await discover({ url: "https://www.sirar.example/" }, { runner: web.runner, maxRung: "plain", search: async () => [] });
  expect(d.method).toEqual({ kind: "none" });
  expect(d.linkedin).toBe("https://www.linkedin.com/company/sirarbystc");
  expect(nextStep("Sirar by stc", d)).toContain("its site links only to LinkedIn (https://www.linkedin.com/company/sirarbystc), so it can be followed there");
});

test("searched by name, the LinkedIn page found must carry the name: a parent's or a partner's page in the footer is not the company's", async () => {
  const web = fakeWeb({ "https://www.sirar.example/": { plain: html(`${FOOTER}<a href="https://www.linkedin.com/company/stc">stc</a>`) } });
  const run = (name: string) => discover({ name }, { runner: web.runner, maxRung: "plain", search: async () => ["https://www.sirar.example/"] });
  expect((await run("Sirar by stc")).linkedin).toBe("https://www.linkedin.com/company/sirarbystc");
  expect((await run("Sirar")).linkedin).toBe("https://www.linkedin.com/company/sirarbystc");
  // A company the site's links do not name has none.
  expect((await run("Unrelated Co")).linkedin).toBeUndefined();
});

test("setup offers a company whose site only links to LinkedIn for LinkedIn, like one with no page, and keeps the page", async () => {
  const web = fakeWeb({ "https://www.sirar.example/": { plain: html(FOOTER) } });
  const search = (name: string) => discover({ name }, { runner: web.runner, maxRung: "plain", search: async () => ["https://www.sirar.example/"] });
  const found = await findCompany("Sirar by stc", [], search);
  expect(found).toMatchObject({ name: "Sirar by stc", linkedinUrl: "https://www.linkedin.com/company/sirarbystc" });
  const answer = answerOf(["Sirar by stc"], [found]);
  expect(answer.follow).toEqual([]);
  expect(answer.notFollowed).toEqual([
    { name: "Sirar by stc", reason: expect.stringContaining("links only to LinkedIn"), linkedinUrl: "https://www.linkedin.com/company/sirarbystc", onlyLinkedin: true },
  ]);
});

test("a company found on its careers page keeps the LinkedIn page its site linked to", async () => {
  const web = fakeWeb({ "https://www.acme.example/careers": { plain: html(`<a href="/job/Riyadh-Analyst/2001/">Analyst</a><a href="/job/Riyadh-Cook/2002/">Cook</a><a href="https://www.linkedin.com/company/acme-sa">in</a>`) } });
  const found = await findCompany("Acme", [], (name) => discover({ name }, { runner: web.runner, maxRung: "plain", search: async () => ["https://www.acme.example/careers"] }));
  expect(found).toMatchObject({ name: "Acme", careersUrl: "https://www.acme.example/careers", linkedinUrl: "https://www.linkedin.com/company/acme-sa" });
  expect(answerOf(["Acme"], [found]).follow[0]).toMatchObject({ linkedinUrl: "https://www.linkedin.com/company/acme-sa" });
});

test("a company's LinkedIn search is asked as its careers page starts, so the company takes as long as the slower of the two", async () => {
  const store = open(":memory:");
  const page = "https://barq.example/careers";
  const said: string[] = [];
  const d: CompanyDeps = {
    discover: async () => ({ method: { kind: "list", url: page, vendor: null }, trail: [{ url: page, depth: 0, result: "ok", jobLinks: 1 }] }),
    readReader: async () => ({ kind: "error", message: "not read" }),
    readList: async (url) => {
      said.push("page asked");
      await Bun.sleep(40);
      said.push("page answered");
      return listRead({ kind: "ok", rung: "plain", html: html(`<a href="/job/Riyadh-Analyst/2001/">Analyst</a>`), finalUrl: url });
    },
    readLinkedIn: async () => {
      said.push("LinkedIn asked");
      await Bun.sleep(40);
      return { kind: "ok", postings: [{ source: "linkedin-search", url: "https://www.linkedin.com/jobs/view/4101", title: "Analyst", company: "Barq" }] };
    },
  };
  const report = await refreshSource(store, followedSource(store, { ...company("Barq"), careersUrl: page }, d), PREFS);
  expect(report).toMatchObject({ outcome: "ok", fetched: 1, new: 2 });
  expect(said.indexOf("LinkedIn asked")).toBeLessThan(said.indexOf("page answered"));
});
