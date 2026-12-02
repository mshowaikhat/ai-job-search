import { describe, expect, test } from "bun:test";
import { candidates, discover, nextStep, siteOf, type DiscoverOptions } from "../server/discover/discover.ts";
import { CAPTCHA, fakeWeb, html, SHELL, type FakePage } from "./fake_web.ts";

const ORACLE_CX = "https://fa-epph-saasfaprod1.fa.ocs.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_1/jobs";
const BRASSRING = "https://krb-sjobs.brassring.com/TGnewUI/Search/Home/Home?partnerid=30195&siteid=5160";
const JOBS = `<a href="/job/Riyadh-Data-Analyst/10012345/">Data Analyst</a><a href="/job/Jeddah-Engineer/10012346/">Engineer</a>`;
const RMK = (id: string) => `<script>j2w.init({ "ssoCompanyId" : '${id}' });</script>`;

function run(site: Record<string, FakePage>, start: string, over: Partial<DiscoverOptions> = {}, readerCount = 5) {
  const web = fakeWeb(site);
  const counted: string[] = [];
  const result = discover({ url: start }, {
    runner: web.runner,
    maxRung: "headless",
    sessionPrefix: "disc-test",
    count: async (m) => {
      counted.push(m.board);
      return { kind: "ok", count: readerCount };
    },
    ...over,
  });
  return { web, counted, result };
}

describe("discover", () => {
  test("a landing page's Apply link to an Oracle site ends on the Oracle reader, without opening it", async () => {
    const { web, counted, result } = run(
      { "https://www.roshn.sa/en/careers": { plain: html(`<a href="/en/about">About</a><a href="${ORACLE_CX}">APPLY TODAY</a>`) } },
      "https://www.roshn.sa/en/careers",
    );
    const d = await result;
    expect(d.method).toEqual({ kind: "reader", vendor: "oracle", board: "fa-epph-saasfaprod1.fa.ocs.oraclecloud.com/CX_1", url: ORACLE_CX });
    expect(d.trail.map((s) => [s.url, s.result])).toEqual([["https://www.roshn.sa/en/careers", "ok"], [ORACLE_CX, "matched"]]);
    expect(counted).toEqual(["fa-epph-saasfaprod1.fa.ocs.oraclecloud.com/CX_1"]);
    expect(web.fetched).toEqual(["https://www.roshn.sa/en/careers"]);
  });

  test("an Apply link kept in the page's script JSON until hydration still counts", async () => {
    const payload = `<a href="#" role="button">Apply Today</a><script>self.__next_f.push([1,"{\\"ButtonLink\\":\\"${ORACLE_CX.replace(/\//g, "\\/")}\\"}"])</script>`;
    const { result } = run({ "https://www.roshn.sa/en/careers": { plain: html(payload) } }, "https://www.roshn.sa/en/careers");
    expect((await result).method).toMatchObject({ kind: "reader", vendor: "oracle", url: ORACLE_CX });
  });

  test("landing, then Search jobs, then a list: the list URL is the source", async () => {
    const { result } = run(
      {
        "https://careers.acme.sa/": { plain: html(`<a href="/about">Our story</a><a href="/search/?q=">Search jobs</a>`) },
        "https://careers.acme.sa/search/?q=": { plain: html(JOBS) },
      },
      "https://careers.acme.sa/",
    );
    const d = await result;
    expect(d.method).toEqual({ kind: "list", url: "https://careers.acme.sa/search/?q=", vendor: null });
    expect(d.trail.map((s) => [s.depth, s.result, s.jobLinks])).toEqual([[0, "ok", 0], [1, "ok", 2]]);
  });

  test("Arabic link text leads the way, and a list that renders only in a browser climbs to it", async () => {
    const { web, result } = run(
      {
        "https://www.acme.sa/ar": { plain: html(`<a href="/ar/news">الأخبار</a><a href="/ar/jobs">الوظائف</a>`) },
        "https://www.acme.sa/ar/jobs": { plain: SHELL.replace("<div", `<div>${"نص ".repeat(80)}</div><div`), browser: html(JOBS) },
      },
      "https://www.acme.sa/ar",
    );
    const d = await result;
    expect(d.method).toMatchObject({ kind: "list", url: "https://www.acme.sa/ar/jobs" });
    expect(d.trail.at(-1)).toMatchObject({ rung: "headless", jobLinks: 2 });
    expect([...web.sessions].every((s) => s.startsWith("disc-test-"))).toBe(true);
  });

  test("a SuccessFactors site whose reader lists nothing gives way to the job list a browser sees", async () => {
    const { counted, result } = run(
      {
        "https://careers.saudia.com/viewalljobs/": { plain: html(`${RMK("C0003931957P")}<a href="/search/">View all jobs</a>`) },
        "https://careers.saudia.com/search/": { plain: html(`${RMK("C0003931957P")}${JOBS}`) },
      },
      "https://careers.saudia.com/viewalljobs/",
      {},
      0,
    );
    const d = await result;
    expect(d.method).toEqual({ kind: "list", url: "https://careers.saudia.com/search/", vendor: null });
    expect(counted).toEqual(["careers.saudia.com/C0003931957P"]);
    expect(d.trail[0]!.note).toContain("successfactors reader lists 0");
  });

  test("an empty SuccessFactors reader sends discovery to the site's search page, where one posting is a list", async () => {
    const search = "https://jobs.sabic.com/search/?q=&locationsearch=";
    const { result } = run(
      {
        "https://jobs.sabic.com/": { plain: html(`${RMK("SABIC")}<script>var sso = "https://career-sa20.hr.cloud.sap/";</script><a href="/about">About</a>`) },
        [search]: { plain: html(RMK("SABIC")), browser: html(`${RMK("SABIC")}<a href="/job/Counsel/114386-en_US">Counsel</a>`) },
      },
      "https://jobs.sabic.com/",
      {},
      0,
    );
    const d = await result;
    expect(d.method).toEqual({ kind: "list", url: search, vendor: null });
    expect(d.trail.at(-1)).toMatchObject({ rung: "headless", jobLinks: 1 });
  });

  test("one posting-like link on a page that is not a list does not make it one", async () => {
    const { result } = run(
      { "https://www.alahli.com/en/careers": { plain: html(`<a href="https://www.alahli.com/talent/VisJobSchPG?_ri=821">Apply now</a>`) } },
      "https://www.alahli.com/en/careers",
      { maxDepth: 0 },
    );
    expect((await result).method).toEqual({ kind: "none" });
  });

  test("an empty SuccessFactors board with no list anywhere stays on the reader", async () => {
    const { result } = run({ "https://careers.sab.com/": { plain: html(`${RMK("saudibriti")}<a href="/about">About</a>`) } }, "https://careers.sab.com/", {}, 0);
    expect((await result).method).toEqual({ kind: "reader", vendor: "successfactors", board: "careers.sab.com/saudibriti", url: "https://careers.sab.com/?company=saudibriti" });
  });

  test("a link to an ATS without a reader is the list, read through the ladder", async () => {
    const { web, result } = run(
      { "https://myzain.sa.zain.com/careers": { plain: html(`<a href="${BRASSRING}">Search Jobs</a>`) } },
      "https://myzain.sa.zain.com/careers",
    );
    expect((await result).method).toEqual({ kind: "list", url: BRASSRING, vendor: "brassring" });
    expect(web.fetched).toHaveLength(1);
  });

  test("nothing to follow: none, with a next step that runs /add-ats", async () => {
    const { result } = run({ "https://www.acme.sa/": { plain: html(`<a href="/about">About</a><a href="https://www.linkedin.com/company/acme/jobs">Jobs on LinkedIn</a>`) } }, "https://www.acme.sa/");
    const d = await result;
    expect(d.method).toEqual({ kind: "none" });
    expect(nextStep("Acme", d)).toBe("no job list found for Acme after 1 page; run /add-ats for Acme");
  });

  test("robots.txt keeps the browser off a page the plain fetch cannot read", async () => {
    const { web, result } = run({ "https://www.acme.sa/careers": { plain: SHELL, browser: html(JOBS), disallowed: true } }, "https://www.acme.sa/careers");
    const d = await result;
    expect(d.method).toEqual({ kind: "none" });
    expect(d.trail).toEqual([expect.objectContaining({ result: "robots_disallowed" })]);
    expect(web.opened).toEqual([]);
  });

  test("a captcha ends discovery and hands the page back", async () => {
    const { web, result } = run(
      {
        "https://www.acme.sa/": { plain: html(`<a href="/careers">Careers</a><a href="/jobs">Jobs</a>`) },
        "https://www.acme.sa/jobs": { plain: CAPTCHA },
        "https://www.acme.sa/careers": { plain: html(JOBS) },
      },
      "https://www.acme.sa/",
    );
    const d = await result;
    expect(d.method).toEqual({ kind: "none" });
    expect(d.trail.at(-1)).toMatchObject({ url: "https://www.acme.sa/jobs", result: "captcha" });
    expect(nextStep("Acme", d)).toContain("solve it yourself");
    expect(web.fetched).not.toContain("https://www.acme.sa/careers");
  });

  test("depth and page budgets bound the search", async () => {
    const chain: Record<string, FakePage> = {};
    for (let i = 0; i < 6; i++) chain[`https://www.acme.sa/careers/${i}`] = { plain: html(`<a href="/careers/${i + 1}">Careers</a>`) };
    const deep = run(chain, "https://www.acme.sa/careers/0", { maxDepth: 3 });
    expect((await deep.result).trail.map((s) => s.depth)).toEqual([0, 1, 2, 3]);
    const short = run(chain, "https://www.acme.sa/careers/0", { maxPages: 2 });
    expect((await short.result).trail).toHaveLength(2);
  });

  test("a company known only by name starts from web search results", async () => {
    const web = fakeWeb({ "https://www.acme.sa/": { plain: html(`<a href="${ORACLE_CX}">Join us</a>`) } });
    const d = await discover({ name: "Acme" }, {
      runner: web.runner,
      maxRung: "plain",
      search: async (q) => (q === "Acme careers" ? ["https://www.acme.sa/"] : []),
      count: async () => ({ kind: "ok", count: 2 }),
    });
    expect(d.method).toMatchObject({ kind: "reader", vendor: "oracle" });
    expect(d.trail[0]).toMatchObject({ result: "search", url: "Acme careers" });
  });

  test("a search result that is one posting on Ashby or Lever stands for the company's whole list", async () => {
    const found = async (result: string) =>
      (await discover({ name: "Acme" }, { runner: fakeWeb({}).runner, maxRung: "plain", search: async () => [result] })).method;
    expect(await found("https://jobs.ashbyhq.com/Acme/c91018c7-8c82-4c05-83e3-821ae9ade49c"))
      .toEqual({ kind: "list", url: "https://jobs.ashbyhq.com/Acme", vendor: "ashby" });
    expect(await found("https://jobs.lever.co/acme/0f3c2a1e-5b6d-4c7e-8f90-1a2b3c4d5e6f/apply"))
      .toEqual({ kind: "list", url: "https://jobs.lever.co/acme", vendor: "lever" });
  });
});

describe("candidates", () => {
  test("ranks search wording above careers wording and drops other sites", () => {
    const page = html(`<a href="/careers">Careers</a><a href="/search/">Search Jobs</a><a href="https://other.com/jobs">Jobs</a>
      <button data-href="/ar/vacancies">الوظائف الشاغرة</button><form action="/search/" method="get"></form>`);
    const got = candidates(page, "https://www.acme.com.sa/", new Set(["acme.com.sa"]));
    expect(got.map((c) => c.url)).toEqual(["https://www.acme.com.sa/search/", "https://www.acme.com.sa/ar/vacancies", "https://www.acme.com.sa/careers"]);
  });

  test("siteOf keeps the registrable name", () => {
    expect([siteOf("careers.saudia.com"), siteOf("www.stcbank.com.sa"), siteOf("career.elm.sa"), siteOf("myzain.sa.zain.com")])
      .toEqual(["saudia.com", "stcbank.com.sa", "elm.sa", "zain.com"]);
  });
});
