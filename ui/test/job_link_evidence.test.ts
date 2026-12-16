// A link on a careers list is refused only on evidence that it is not a posting, never for lacking proof that it is
// one: proof would cost a page per job. Evidence at the list is the link's own words and address; evidence at a job's
// own page, when it is opened anyway, is what the page says. Every company and page here is invented.
import { expect, test } from "bun:test";
import { evaluateJobs, inboxEntries, inboxGroups, open, upsertJob, type JobInput } from "../server/db/index.ts";
import { followedSource, type CompanyDeps } from "../server/discover/company.ts";
import type { Method } from "../server/discover/ats.ts";
import { enrichTexts, liveFetcher, readJobPage, type TextTarget } from "../server/enrich.ts";
import { jobAnchors } from "../server/fetch/detect.ts";
import type { Outcome } from "../server/fetch/ladder.ts";
import { closedNotice, notAPosting, postingFacts } from "../server/fetch/posting_page.ts";
import { parsePreferences, type Preferences } from "../server/prefs.ts";
import { refreshSource } from "../server/refresh.ts";
import { fakeWeb, html, listRead } from "./fake_web.ts";

const titles = (page: string, listUrl: string) => jobAnchors(page, listUrl).map((a) => a.title);
const links = (pairs: [string, string][]) => html(pairs.map(([href, words]) => `<a href="${href}">${words}</a>`).join("\n"));

// Part 1: at the list.

test("the junk links of a real run are refused at the list: page numbers, calls to action, navigation and filter words", () => {
  // A site search whose result pages carry the job word and a three-digit offset.
  const search = "https://www.oasis-energy.example/search.html?q=Careers";
  expect(titles(links([["/search.html?q=Careers&offset=100", "6"], ["/search.html?q=Careers&offset=120", "7"]]), search)).toEqual([]);
  // A call to action that leads to a job system's private requisition.
  const home = "https://careers.najm-telecom.example/search/";
  expect(titles(links([["https://career9.sapsf.example/sfcareer/jobreqcareerpvt?jobId=4711&company=najm", "Click Here"]]), home)).toEqual([]);
  // The site's own search, and a column heading that wraps a link.
  expect(titles(links([["/go/Search-Jobs/5550101/", "Search Jobs"]]), "https://careers.sahel-bank.example/viewalljobs/")).toEqual([]);
  expect(titles(links([["/job/wrapper-request/2223334440/jobs.dune-oil.example", "FUNCTION"]]), "https://jobs.dune-oil.example/")).toEqual([]);
  // Apply, share and sign-in links beside each posting, in either script.
  const board = "https://jobs.palm-retail.example/en/jobs";
  const page = links([
    ["/en/careers/JobDetail/Store-Colleague/310452", "Store Colleague"],
    // A title that holds a word of the lists is still a title.
    ["/en/careers/JobDetail/Search-Engineer/310460", "Search Engineer"],
    ["/en/careers/RedirectApply?jobId=310452", "Apply"],
    ["https://wa.me/?text=https%3A%2F%2Fjobs.palm-retail.example%2Fen%2Fcareers%2FJobDetail%2FStore-Colleague%2F310452", "WhatsApp"],
    ["/en/jobs/Login?folderId=310452", "Apply now"],
    ["/ar/jobs/Login?folderId=310452", "قدم الآن"],
    ["https://career5.successfactors.example/careers?company=C0000012345P&navBarLevel=MY_PROFILE", "My Profile"],
  ]);
  expect(titles(page, board)).toEqual(["Store Colleague", "Search Engineer"]);
});

test("a category or facet that ends in its count of jobs is refused, and so is a link whose only id is the board's own name", () => {
  const list = "https://hcm.example.com/hcmUI/CandidateExperience/en/sites/Z360BankCareerPage";
  const page = links([
    [`${list}/jobs`, "All Jobs ( 11 )"],
    [`${list}/jobs?lastSelectedFacet=CATEGORIES&selectedCategoriesFacet=400000000000204`, "Technology ( 9 )"],
    [`${list}/jobs?lastSelectedFacet=CATEGORIES&selectedCategoriesFacet=400000000000225`, "Compliance, AML, &amp; Control ( 1 )"],
    [`${list}/events`, "All Events ( 1 )"],
    [`${list}/join-talent-community`, "Join our talent community"],
    [`${list}/jobs/openings`, "Openings at the bank"],
  ]);
  expect(titles(page, list)).toEqual([]);
});

test("ids in a query stay postings, as do one job system's postings in two locales and a posting at the list's own address", () => {
  const slb = links([
    ["https://careers.rimal-services.example/jobdescription.aspx?id=EF40112-en_US%201", "Field Engineer Dhahran"],
    ["https://careers.rimal-services.example/jobdescription.aspx?id=WDR00450021", "Procurement Coordinator"],
    ["https://careers.rimal-services.example/jobdescription.aspx?id=90311", "HSE Intern"],
  ]);
  expect(titles(slb, "https://careers.rimal-services.example/")).toHaveLength(3);
  const locales = links([
    ["https://careers.wadi-oil.example/expat_us/job/Planning-Specialist/700112233/", "Planning Specialist"],
    ["https://careers.wadi-oil.example/expat_uk/job/Instrumentation-Engineer/700445566/", "Instrumentation Engineer"],
  ]);
  expect(titles(locales, "https://www.wadi-oil-jobs.example/")).toHaveLength(2);
  // A board embedded in the company's own careers page: each posting is that page with the board's id in the query.
  const embedded = links([["/careers?gh_jid=4567123", "Data Analyst"], ["/careers?page=2", "2"]]);
  expect(titles(embedded, "https://www.qamar.example/careers")).toEqual(["Data Analyst"]);
});

test("a title is read with its HTML entities decoded", () => {
  const page = links([
    ["/jobs/Careers/900100000000000123/Finance-Reporting-Lead", "Finance &amp; Reporting Lead"],
    ["/jobdescription.aspx?id=EF40977-en_US%201", "Analista de Produ&#231;&#227;o"],
    ["/en/job/ipojuca/tecnico/55001/200300400500", "T&#xE9;cnico de Laborat&#xF3;rio"],
  ]);
  expect(titles(page, "https://jobs.example.org/jobs/Careers")).toEqual(["Finance & Reporting Lead", "Analista de Produção", "Técnico de Laboratório"]);
});

test("a posting the list marks as filled or closed beside its title is refused at the list; an open one beside it stays", () => {
  const row = (id: string, title: string, badge = "") =>
    `<li><h3><a class="title" href="/jobs/Careers/${id}/x?source=CareerSite">${title}</a> ${badge}</h3><p>Lagos, Nigeria</p></li>`;
  const page = html(`<ul>${[
    row("900100000000000201", "Web Developer"),
    row("900100000000000202", "DevOps Engineer", `<span class="pos-fill">Position filled</span>`),
    row("900100000000000203", "Office Supervisor", `<span>Closed</span>`),
    row("900100000000000204", "مهندس شبكات", `<span>مغلقة</span>`),
    // A title that holds the word is still a title, and a closing date to come is no badge.
    row("900100000000000205", "Closed Loop Controls Engineer"),
    row("900100000000000206", "Data Analyst", `<span>Closes on 15 December 2026</span>`),
  ].join("")}</ul>`);
  expect(titles(page, "https://jobs.example.org/jobs/Careers")).toEqual(["Web Developer", "Closed Loop Controls Engineer", "Data Analyst"]);
});

test("a sign-in page's account links are refused at the list", () => {
  const login = "https://career9.sapsf.example/career?company=ACMEprod&loginFlowRequired=true";
  const page = links([
    ["/career?company=ACMEprod&requestParams=aB7x123Yz9&forgot=1", "Forgot your password?"],
    ["/career?company=ACMEprod&requestParams=aB7x123Yz9&create=1", "Create an account"],
  ]);
  expect(titles(page, login)).toEqual([]);
});

// Part 2: at a job's own page.

const FILLER = "You will join the team that runs the network for the whole Kingdom and own its daily work. ".repeat(6);
const posting = (extra = "") => html(`<main><h1>Network Engineer</h1><p>${FILLER}</p>${extra}</main>`);

test("a page that says it lists no jobs, or that is a list with a stated total, is not a posting", () => {
  const category = html(`<h1>Fresh graduate</h1><p>There are currently no open positions matching this category or location.</p>`);
  expect(notAPosting(category, "https://careers.najm-telecom.example/go/Early-Career/6600123/")).not.toBeNull();
  const list = html(`<p>Showing 1 - 2 of 42 jobs</p><a href="/job/Analyst/2001/">Analyst</a><a href="/job/Engineer/2002/">Engineer</a>`);
  expect(notAPosting(list, "https://jobs.example.org/job/Analyst/2000/")).not.toBeNull();
  // A posting with links to similar jobs beside its Apply is still a posting, and its own JobPosting data settles it.
  const similar = posting(`<a href="/job/Network/2000/apply">Apply now</a><h2>Similar jobs</h2><a href="/job/Analyst/2001/">Analyst</a><a href="/job/Engineer/2002/">Engineer</a>`);
  expect(notAPosting(similar, "https://jobs.example.org/job/Network/2000/")).toBeNull();
  const ld = `<script type="application/ld+json">{"@type":"JobPosting","title":"Analyst"}</script>`;
  expect(notAPosting(category.replace("</body>", `${ld}</body>`), "https://jobs.example.org/job/1/")).toBeNull();
});

test("a closed notice on a line of its own closes a posting, in English or Arabic; a closing date to come does not", () => {
  expect(closedNotice("Nairobi, Kenya\nPosted on 02/11/2026\nNo longer accepting applications\nShare this job")).not.toBeNull();
  expect(closedNotice(posting("<p>This position has been filled.</p>"))).not.toBeNull();
  expect(closedNotice(posting("<div>انتهى التقديم على هذه الوظيفة</div>"))).not.toBeNull();
  expect(closedNotice(posting("<p>لم يعد هذا الإعلان متاحاً</p>"))).not.toBeNull();
  expect(closedNotice(posting("<p>Applications close on 15 December 2026.</p>"))).toBeNull();
  expect(closedNotice(posting("<p>ينتهي التقديم في 15 ديسمبر 2026</p>"))).toBeNull();
  // A sentence inside a long paragraph is not a notice about this posting.
  expect(closedNotice(`We hire all year. ${FILLER} Once a role has been filled we are no longer accepting applications for it, but we keep your CV.`)).toBeNull();
});

test("a place the page labels outside the user's country is kept as that place, so the place filter fails it", () => {
  const page = html(`<main><h1>DevOps Engineer</h1><ul><li>City Nairobi</li><li>Province Nairobi</li><li>Country Kenya</li></ul><p>${FILLER}</p></main>`);
  expect(postingFacts(page).location).toBe("Nairobi, Kenya");
  expect(postingFacts(html("<p>Country: Egypt</p>")).location).toBe("Egypt");
  // A label whose value names no place is still not taken.
  expect(postingFacts(html("<p>Location: see the description below</p>")).location).toBeNull();
  const prefs = (parsePreferences({ roles: ["DevOps Engineer"], locations: { allowed: ["Riyadh"] } }) as { ok: true; prefs: Preferences }).prefs;
  const store = open(":memory:");
  const { id } = upsertJob(store, { source: "company:Acme", url: "https://jobs.acme.example/jobs/1", company: "Acme", title: "DevOps Engineer", location: postingFacts(page).location });
  evaluateJobs(store, prefs, [id]);
  expect(inboxEntries(store).find((e) => e.id === id)!.setAside).toEqual({ kind: "filter", filters: ["location"] });
});

const target = (url: string): TextTarget => ({ id: "j", source: "company:Acme", url, portalId: null, title: "Network Engineer" });
const NO_CLI = async () => ({ code: 1, stdout: "", stderr: "" });

test("the plain fetch's own 404 or 410 is a posting taken down, with no browser opened after it", async () => {
  for (const status of [404, 410]) {
    const web = fakeWeb({ "https://jobs.acme.example/job/1": { status, plain: "<html>Not found</html>", browser: posting() } });
    const ladder = { runner: web.runner, maxRung: "headless" as const };
    expect(await readJobPage("https://jobs.acme.example/job/1", ladder)).toMatchObject({ missing: "gone" });
    expect((await liveFetcher("/repo", ladder, { linkedin: true, run: NO_CLI })(target("https://jobs.acme.example/job/1"))).kind).toBe("gone");
    expect(web.opened).toEqual([]);
  }
});

test("the text step closes a posting whose page says it is closed, and hides a page that is not a posting", async () => {
  const web = fakeWeb({
    "https://jobs.acme.example/job/closed": { plain: posting("<p>No longer accepting applications</p>") },
    "https://jobs.acme.example/go/Early-Career/6600123/": { plain: html(`<h1>Fresh graduate</h1><p>${FILLER}</p><p>There are currently no open positions matching this category or location.</p>`) },
    "https://jobs.acme.example/job/open": { plain: posting() },
  });
  const ladder = { runner: web.runner, maxRung: "plain" as const };
  const fetch = liveFetcher("/repo", ladder, { linkedin: true, run: NO_CLI });
  expect((await fetch(target("https://jobs.acme.example/job/closed"))).kind).toBe("gone");
  expect((await fetch(target("https://jobs.acme.example/go/Early-Career/6600123/"))).kind).toBe("gone");
  expect((await fetch(target("https://jobs.acme.example/job/open"))).kind).toBe("ok");
});

const ACME = { name: "Acme", careersUrl: "https://www.acme.example/careers", robotsOverride: null };
const LIST: Method = { kind: "list", url: "https://jobs.acme.example/search/", vendor: null };
const NO_FILTERS = (parsePreferences({}) as { ok: true; prefs: Preferences }).prefs;
const listed = (page: string): Outcome => ({ kind: "ok", rung: "plain", html: page, finalUrl: LIST.url });

test("a job page opened at the list that is not a posting, or is closed, hides the job; one robots.txt keeps out says so on the job", async () => {
  const page = links([
    ["/go/Early-Career/6600123/", "Fresh graduate"],
    ["/job/Network-Engineer/2001/", "Network Engineer"],
    ["/job/Data-Engineer/2002/", "Data Engineer"],
    ["/job/Cloud-Engineer/2003/", "Cloud Engineer"],
  ]);
  const web = fakeWeb({
    "https://jobs.acme.example/go/Early-Career/6600123/": { plain: html(`<h1>Fresh graduate</h1><p>${FILLER}</p><p>There are currently no open positions matching this category or location.</p>`) },
    "https://jobs.acme.example/job/Network-Engineer/2001/": { plain: posting() },
    "https://jobs.acme.example/job/Data-Engineer/2002/": { plain: posting("<p>This job is no longer available.</p>") },
    "https://jobs.acme.example/job/Cloud-Engineer/2003/": { plain: posting(), disallowed: true },
  });
  const opened: string[] = [];
  const d: CompanyDeps = {
    discover: async () => ({ method: LIST, trail: [{ url: ACME.careersUrl, depth: 0, result: "ok", jobLinks: 4 }] }),
    readReader: async () => ({ kind: "error", message: "no reader" }),
    readList: async () => listRead(listed(page)),
    worth: () => true,
    readPosting: async (url) => {
      opened.push(url);
      // The browser rung for the last page, which robots.txt keeps out.
      return readJobPage(url, { runner: web.runner, maxRung: url.includes("Cloud") ? "headless" : "plain" }, url.includes("Cloud") ? "headless" : null);
    },
  };
  const store = open(":memory:");
  await refreshSource(store, followedSource(store, ACME, d), NO_FILTERS);
  const shown = inboxGroups(store);
  const all = [...shown.main, ...shown.lower, ...shown.setAside];
  expect(all.map((e) => e.title).sort()).toEqual(["Cloud Engineer", "Network Engineer"]);
  expect(all.find((e) => e.title === "Cloud Engineer")!.text.state).toBe("blocked");
  expect(all.find((e) => e.title === "Network Engineer")!.text.state).toBe("ready");

  // The next look opens none of them again: each has its text or its answer.
  opened.length = 0;
  await refreshSource(store, followedSource(store, ACME, d), NO_FILTERS);
  expect(opened).toEqual([]);
});

test("a stored job whose text step finds it closed leaves every group", async () => {
  const web = fakeWeb({ "https://jobs.acme.example/job/9001": { plain: posting("<p>This position has been filled.</p>") } });
  const store = open(":memory:");
  const job: JobInput = { source: "company:Acme", url: "https://jobs.acme.example/job/9001", company: "Acme", title: "Network Engineer" };
  const { id } = upsertJob(store, job);
  evaluateJobs(store, NO_FILTERS, [id]);
  expect(inboxEntries(store).map((e) => e.id)).toContain(id);
  await enrichTexts(store, liveFetcher("/repo", { runner: web.runner, maxRung: "plain" }, { linkedin: true, run: NO_CLI }), { prefs: NO_FILTERS });
  expect(inboxEntries(store).map((e) => e.id)).not.toContain(id);
});
