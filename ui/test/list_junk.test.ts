// A job list read off a careers page stores only postings, each with the place it states. A row is a job on evidence
// that it is a posting, not for being a link in a list, and its place comes from the row, the job's page, its address
// or its title, in that order, or stays unknown. Every company and page here is invented.
import { expect, test } from "bun:test";
import { getJob, open, type JobInput } from "../server/db/index.ts";
import type { Method } from "../server/discover/ats.ts";
import { followedSource, type CompanyDeps } from "../server/discover/company.ts";
import { applyPath, jobAnchors } from "../server/fetch/detect.ts";
import { addressPlace, fillPostings, titlePlace, type NoPosting, type PostingFill } from "../server/fetch/fill.ts";
import { notAPosting } from "../server/fetch/posting_page.ts";
import { parsePreferences, type Preferences } from "../server/prefs.ts";
import { refreshSource } from "../server/refresh.ts";
import { readList } from "../server/fetch/list.ts";
import { fakeWeb, html, listRead } from "./fake_web.ts";

const links = (pairs: [string, string][]) => html(pairs.map(([href, words]) => `<a href="${href}">${words}</a>`).join("\n"));
const titles = (page: string, listUrl: string) => jobAnchors(page, listUrl).map((a) => a.title);

// At the list: the link's words.

test("a button, a heading and a screen reader's note are no job title", () => {
  const list = "https://careers.qanat-water.example/en/jobs";
  const page = links([
    ["/en/job/process-engineer/40011", "Process Engineer"],
    ["/en/job/process-engineer/40011/", "Go to job"],
    ["/en/job/site-manager/40012", "Site Manager"],
    ["/en/jobs/offers/40000", "OUR JOB OFFERS"],
    ["/en/jobs/category/40100", "Engineering jobs"],
    ["/en/job/opportunities/40200", "Explore opportunities"],
    ["/en/job/planner/40013", "Maintenance Planner (opens in a new window)"],
  ]);
  expect(titles(page, list)).toEqual(["Process Engineer", "Site Manager", "Maintenance Planner"]);
});

test("a list's categories and departments go even with ids, while one-word roles and a lone field-named posting stay", () => {
  const list = "https://careers.sahra-build.example/search/";
  const page = links([
    ["/job/Riyadh-Geologist/50001/", "Geologist"],
    ["/job/Jeddah-Welder/50002/", "Welder"],
    ["/job/Dammam-Site-Engineer/50003/", "Site Engineer"],
    ["/jobs/category/Environmental/61001/", "Environmental"],
    ["/jobs/category/Water/61002/", "Water"],
    ["/jobs/category/Operations/61003/", "Operations"],
    ["/jobs/category/Engineering/61004/", "Engineering"],
  ]);
  expect(titles(page, list)).toEqual(["Geologist", "Welder", "Site Engineer"]);
  // An internship list may name its one posting by its field; its page judges it (notAPosting).
  expect(titles(links([["/job/Khobar-Intern/70021/", "Data Analytics"]]), "https://careers.sahra-build.example/internships/")).toEqual(["Data Analytics"]);
});

// At the list: the link's address.

test("a link off the list's site is a posting only on a host a job system's reader knows", () => {
  const list = "https://careers.najd-steel.example/vacancies";
  const page = links([
    ["/vacancies/88001-quality-inspector", "Quality Inspector"],
    // Put on the page by someone else: another site, with the job word and an id.
    ["https://free-jobs.example/job/88002", "Senior Electrical Engineer"],
    ["https://cheap-visas.example/career/vacancy/88003", "Mechanical Technician"],
    // The company's board on a job system, and its own jobs site under a longer name.
    ["https://boards.greenhouse.io/najdsteel/jobs/88004", "Procurement Officer"],
    ["https://careers.najd-steel-jobs.example/job/Foreman/88005/", "Production Foreman"],
  ]);
  expect(titles(page, list)).toEqual(["Quality Inspector", "Procurement Officer", "Production Foreman"]);
});

test("a sign-in, an article, and a search or filter of the list are no posting", () => {
  const list = "https://jobs.rimal-energy.example/en/jobs";
  const page = links([
    ["/en/job/Drilling-Supervisor/91001/", "Drilling Supervisor"],
    ["/de_DE/jobs/Login?folderId=91001", "Deutsch"],
    ["/en/careers/blog/2026/91500", "How our drilling teams work offshore"],
    ["/en/jobs?category=Drilling&categoryId=91900", "Drilling and Wells"],
    ["/en/SearchJobs/?91700=%5B123%5D&listFilterMode=1", "Hybrid roles in drilling"],
  ]);
  expect(titles(page, list)).toEqual(["Drilling Supervisor"]);
  // A board embedded in a careers page keeps its postings, which carry the board's id in the query.
  expect(titles(links([["/careers?gh_jid=4567123", "Data Analyst"]]), "https://www.rimal-energy.example/careers")).toEqual(["Data Analyst"]);
});

test("on a list whose postings share a shape, a link alone in a shape of its own goes", () => {
  const list = "https://careers.wahat-foods.example/jobs";
  const page = links([
    ["/job/Store-Supervisor/30001/", "Store Supervisor"],
    ["/job/Sales-Representative/30002/", "Sales Representative"],
    ["/job/Filling-Operator/30003/", "Filling Operator"],
    ["/careers/life/39001", "Life at the factory floor team"],
  ]);
  expect(titles(page, list)).toEqual(["Store Supervisor", "Sales Representative", "Filling Operator"]);
});

// The place: the list row, then the address, then the title.

test("a row's place is read beside its title or inside its card, and a city the app does not know alone is no place", () => {
  const list = "https://careers.sadeem-telecom.example/jobs";
  const page = html(`<ul>
    <li><a href="/job/51001">Network Engineer</a><span>Riyadh, Saudi Arabia</span></li>
    <li><a href="/job/51002"><h3>Cloud Architect</h3><p>Dubai, United Arab Emirates \u00b7 Full-time</p></a></li>
    <li><a href="/job/51003">Sales Manager</a><span>Houston</span></li>
    <li><a href="/job/51004"><p>BAHRAIN</p><h3>UI Designer</h3><ul><li>Egypt</li><li>Remote</li></ul></a></li>
  </ul>`);
  expect(jobAnchors(page, list).map((a) => [a.title, a.place ?? null])).toEqual([
    ["Network Engineer", "Riyadh, Saudi Arabia"],
    ["Cloud Architect Dubai, United Arab Emirates \u00b7 Full-time", "Dubai, United Arab Emirates"],
    ["Sales Manager", null],
    // The card's first text is its team, never read as its place.
    ["BAHRAIN UI Designer Egypt Remote", "Egypt"],
  ]);
});

test("a list read page by page keeps the place of each row", async () => {
  const list = "https://careers.sadeem-telecom.example/jobs/";
  const row = (n: number, place: string) => `<li><a href="/job/Engineer-${n}/5100${n}/">Network Engineer ${n}</a><span>${place}</span></li>`;
  const web = fakeWeb({
    [list]: { plain: html(`<p>Showing 1 - 2 of 3 jobs</p><ul>${row(1, "Riyadh, Saudi Arabia")}${row(2, "Cairo, Egypt")}</ul><a href="?page=2">Next</a>`) },
    [`${list}?page=2`]: { plain: html(`<ul>${row(3, "Doha, Qatar")}</ul>`) },
  });
  const read = await readList(list, { runner: web.runner, maxRung: "plain" });
  expect(read.anchors.map((a) => a.place)).toEqual(["Riyadh, Saudi Arabia", "Cairo, Egypt", "Doha, Qatar"]);
});

test("a posting's address names its place in the shapes careers sites share, and nothing else is guessed", () => {
  expect(addressPlace("https://jobs.tamr-oil.example/job/Vancouver-Process-Engineer-BC/1409055200/", "Process Engineer")).toBe("Vancouver, BC");
  expect(addressPlace("https://jobs.tamr-oil.example/job/Kuala-Lumpur-Regional-Procurement-Manager-14-50400/1456266900/", "Regional Procurement Manager")).toBe("Kuala Lumpur");
  expect(addressPlace("https://careers.souq-go.example/job/data-analyst-in-riyadh-saudi-arabia-jid-11098", "Data Analyst")).toBe("Riyadh, Saudi Arabia");
  expect(addressPlace("https://careers.souq-go.example/job/accountant-in-maadi-egypt-jid-12006", "Accountant")).toBe("Maadi, Egypt");
  expect(addressPlace("https://careers.nakheel-bank.example/en/saudi-arabia/jobs/program-manager-1100081723/", "Program Manager")).toBe("Saudi Arabia");
  expect(addressPlace("https://careers.malt-drinks.example/job/malt-brazil/brazil/lider-de-automacao", "Líder de Automação")).toBe("Brazil");
  expect(addressPlace("https://careers.malt-drinks.example/jobs/egypt/alexandria/12345", "Brewer")).toBe("Alexandria, Egypt");
  // The title fills the slug: no words are left for a place. A folder that is not a place names none.
  expect(addressPlace("https://careers.tamr-oil.example/expat_uk/job/Electrical-Engineer/856051823/", "Electrical Engineer")).toBeNull();
  expect(addressPlace("https://careers.tamr-oil.example/en/job/indaiatuba/operador-de-utilidades/34155/103091414880", "Operador de Utilidades")).toBeNull();
});

test("a place the title ends with is read after its last separator, and a title that only mentions one has none", () => {
  expect(titlePlace("Process Engineer - United States, Houston")).toBe("United States, Houston");
  expect(titlePlace("Other Drilling Fluids Specialist United States, New Iberia")).toBe("United States, New Iberia");
  expect(titlePlace("Data Analyst (Riyadh)")).toBe("Riyadh");
  expect(titlePlace("Sales Manager - Houston")).toBeNull();
  expect(titlePlace("IT Support Engineer - Saudi National")).toBeNull();
  expect(titlePlace("Account Executive - Public Sector Germany - Defense")).toBeNull();
  expect(titlePlace("Oman")).toBeNull();
});

const row = (url: string, title: string, location?: string): JobInput => ({ source: "company:Acme", url, title, company: "Acme", ...(location && { location }) });
const page = (location: string | null, locationFrom: PostingFill["locationFrom"]): PostingFill => ({ text: "Run the plant.", location, locationFrom, postedAt: null });

test("a row's place comes from the row, then the page's JobPosting data, then the address, then the title, then the rest of the page", async () => {
  const RMK = "https://jobs.tamr-oil.example/job/Basra-Geologist-BA-61001/1409043300/";
  const PLAIN = "https://jobs.tamr-oil.example/job/1409043301/";
  const rows = [
    row(RMK, "Geologist", "Basra, Iraq"),
    row(RMK.replace("3300", "3302"), "Geologist"),
    row(RMK.replace("3300", "3303"), "Geologist"),
    row(PLAIN, "Driller - Oman, Nizwa"),
    row(PLAIN.replace("3301", "3304"), "Driller"),
    row(PLAIN.replace("3301", "3305"), "Driller"),
  ];
  const answers: Record<string, PostingFill> = {
    [rows[0]!.url]: page("Basra, Al Basrah, IQ", "structured"),
    [rows[1]!.url]: page("Basra, Al Basrah, IQ", "structured"),
    [rows[2]!.url]: page("Riyadh", "sole_city"),
    [rows[3]!.url]: page("Riyadh", "labelled"),
    [rows[4]!.url]: page("Riyadh", "labelled"),
    [rows[5]!.url]: page(null, null),
  };
  const { postings } = await fillPostings(rows, { worth: () => true, known: () => false, read: async (url) => answers[url]! });
  expect(postings.map((p) => p.location ?? null)).toEqual(["Basra, Iraq", "Basra, Al Basrah, IQ", "Basra, BA", "Oman, Nizwa", "Riyadh", null]);
});

test("a row the fill never opened has the place its address or title names: set aside by its title, past the cap, or out of time", async () => {
  const rows = [row("https://jobs.tamr-oil.example/job/Basra-Geologist-BA-61001/1409043300/", "Geologist"), row("https://jobs.tamr-oil.example/job/2/", "Chef (Riyadh)"), row("https://jobs.tamr-oil.example/job/3/", "Chef")];
  const aborted = Object.assign(new Error("out of time"), { name: "AbortError" });
  for (const opts of [
    { worth: () => false, read: async (): Promise<PostingFill> => page("Riyadh", "structured") },
    { worth: () => true, read: async (): Promise<PostingFill> => Promise.reject(aborted) },
  ]) {
    const { postings } = await fillPostings(rows, { ...opts, known: () => false });
    expect(postings.map((p) => p.location ?? null)).toEqual(["Basra, BA", "Riyadh", null]);
  }
});

// At the job's own page.

const FILLER = "You will run the plant's daily work and own its safety record across every shift we run. ".repeat(6);

test("a page that lists further jobs with no JobPosting data and no way to apply is not a posting", () => {
  const url = "https://careers.qanat-water.example/jobs/category/Water/61002/";
  const category = html(`<h1>Water</h1><p>${FILLER}</p><a href="/job/Pump-Technician/40021/">Pump Technician</a><a href="/job/Plant-Operator/40022/">Plant Operator</a>`);
  expect(notAPosting(category, url)).not.toBeNull();
  // A filter panel's Apply is no way to apply for a job.
  expect(notAPosting(category.replace("<h1>", '<button class="apply-filters">Apply filters</button><h1>'), url)).not.toBeNull();
  // A posting with similar jobs beside its Apply, or with its own JobPosting data, is a posting.
  expect(notAPosting(category.replace("<h1>", '<a href="/job/Water/61002/apply">Apply now</a><h1>'), url)).toBeNull();
  expect(notAPosting(category.replace("<h1>", "<button>Postuler</button><h1>"), url)).toBeNull();
  expect(notAPosting(category.replace("</body>", '<script type="application/ld+json">{"@type":"JobPosting","title":"Water"}</script></body>'), url)).toBeNull();
  expect(applyPath(html("<p>Send us your CV by post.</p>"))).toBe(false);
});

// The whole read: a careers list with junk, through the fill, into the store.

const NO_FILTERS = (parsePreferences({}) as { ok: true; prefs: Preferences }).prefs;
const ACME = { name: "Acme", careersUrl: "https://www.acme-water.example/careers", robotsOverride: null };
const LIST: Method = { kind: "list", url: "https://jobs.acme-water.example/search/", vendor: null };

test("a page-read list stores only its postings, each with the place its row, page, address or title states", async () => {
  const list = html(`<h2>OUR JOB OFFERS</h2><ul>
    <li><a href="/job/Houston-Process-Engineer-TX/70001/">Process Engineer</a></li>
    <li><a href="/job/Plant-Chemist/70002/">Plant Chemist - United States, Houston</a></li>
    <li><a href="/job/Network-Engineer/70003/">Network Engineer</a><span>Riyadh, Saudi Arabia</span></li>
    <li><a href="/job/Field-Technician/70004/">Field Technician</a></li>
    <li><a href="/job/Field-Technician/70004/">Go to job</a></li>
    <li><a href="https://free-jobs.example/job/70009">Senior Engineer</a></li>
  </ul><a href="/go/Early-Careers/70100/">Fresh graduate</a>`);
  const pages: Record<string, PostingFill | NoPosting> = {
    "https://jobs.acme-water.example/job/Field-Technician/70004/": { text: FILLER, location: "Jubail, Saudi Arabia", locationFrom: "structured", postedAt: null },
  };
  const d: CompanyDeps = {
    discover: async () => ({ method: LIST, trail: [{ url: ACME.careersUrl, depth: 0, result: "ok", jobLinks: 6 }] }),
    readReader: async () => ({ kind: "error", message: "no reader" }),
    readList: async () => listRead({ kind: "ok", rung: "plain", html: list, finalUrl: LIST.url }),
    worth: (title) => /technician|graduate/i.test(title),
    readPosting: async (url) => pages[url] ?? { missing: "failed", error: "not scripted" },
  };
  const store = open(":memory:");
  await refreshSource(store, followedSource(store, ACME, d), NO_FILTERS);
  const jobs = store.db.query<{ id: string }, []>("SELECT id FROM jobs").all().map((r) => getJob(store, r.id)!);
  expect(jobs.map((j) => [j.title, j.location]).sort()).toEqual([
    ["Field Technician", "Jubail, Saudi Arabia"],
    ["Network Engineer", "Riyadh, Saudi Arabia"],
    ["Plant Chemist - United States, Houston", "United States, Houston"],
    ["Process Engineer", "Houston, TX"],
  ]);
});
