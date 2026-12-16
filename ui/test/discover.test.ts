import { describe, expect, test } from "bun:test";
import { boardOfLinks, candidates, discover, nameDoubt, nextStep, siteOf, type DiscoverOptions } from "../server/discover/discover.ts";
import { isVendorMarketing, matchUrl } from "../server/discover/ats.ts";
import { nameVerdict } from "../server/discover/name.ts";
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

  test("a careers page that lists its jobs as links to one Ashby board is read through that board", async () => {
    const post = (id: string, text: string) => `<a href="https://jobs.ashbyhq.com/LeanTech/${id}">${text}</a>`;
    const { counted, result } = run(
      {
        "https://www.lean.sa/careers": {
          plain: html(post("8fbf1c2e-1111-4a2b-9c3d-123456789abc", "IT Support Engineer Riyadh, Saudi Arabia · Full-time")
            + post("8fbf1c2e-2222-4a2b-9c3d-123456789abc", "Backend Engineer Riyadh, Saudi Arabia · Full-time")
            + `<a href="/about">About</a>`),
        },
      },
      "https://www.lean.sa/careers",
    );
    const d = await result;
    expect(d.method).toEqual({ kind: "reader", vendor: "ashby", board: "LeanTech", url: "https://jobs.ashbyhq.com/LeanTech" });
    expect(counted).toEqual(["LeanTech"]);
  });

  test("a careers page whose board link reads empty stays the list it is", async () => {
    const post = (id: string) => `<a href="https://jobs.ashbyhq.com/LeanTech/${id}">Engineer</a>`;
    const { result } = run(
      { "https://www.lean.sa/careers": { plain: html(post("8fbf1c2e-1111-4a2b-9c3d-123456789abc") + post("8fbf1c2e-2222-4a2b-9c3d-123456789abc")) } },
      "https://www.lean.sa/careers",
      {},
      0,
    );
    expect((await result).method).toMatchObject({ kind: "list", url: "https://www.lean.sa/careers" });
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
    // The site links to LinkedIn and to no job list of its own: it is reported as that, with the company's LinkedIn page.
    expect(d.linkedin).toBe("https://www.linkedin.com/company/acme");
    expect(nextStep("Acme", d)).toBe(
      "no job list found for Acme after 1 page; its site links only to LinkedIn (https://www.linkedin.com/company/acme), so it can be followed there; run /add-ats for Acme",
    );
  });

  test("robots.txt keeps the browser off a page the plain fetch cannot read", async () => {
    const { web, result } = run({ "https://www.acme.sa/careers": { plain: SHELL, browser: html(JOBS), disallowed: true } }, "https://www.acme.sa/careers");
    const d = await result;
    expect(d.method).toEqual({ kind: "none" });
    expect(d.trail).toEqual([expect.objectContaining({ result: "robots_disallowed" })]);
    expect(web.opened).toEqual([]);
  });

  test("a captcha with no list anywhere else hands the page back", async () => {
    const { web, result } = run(
      {
        "https://www.acme.sa/": { plain: html(`<a href="/careers">Careers</a><a href="/jobs">Jobs</a>`) },
        "https://www.acme.sa/jobs": { plain: CAPTCHA },
        "https://www.acme.sa/careers": { plain: html("<p>Life at Acme</p>") },
      },
      "https://www.acme.sa/",
    );
    const d = await result;
    expect(d.method).toEqual({ kind: "none" });
    expect(d.captcha).toBe("https://www.acme.sa/jobs");
    expect(d.trail).toContainEqual(expect.objectContaining({ url: "https://www.acme.sa/jobs", result: "captcha" }));
    expect(nextStep("Acme", d)).toContain("solve it yourself");
    // The search went on past the captcha: the list may have been elsewhere.
    expect(web.fetched).toContain("https://www.acme.sa/careers");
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

  describe("a site found by name is checked against the name", () => {
    const LIST = (title: string) => html(JOBS).replace("<html>", `<html><head><title>${title}</title></head>`);
    const byName = (name: string, site: Record<string, FakePage>, results: string[]) =>
      discover({ name }, { runner: fakeWeb(site).runner, maxRung: "plain", search: async () => results });

    test("a site that carries the name is found with no doubt", async () => {
      const d = await byName("Acme Sample", { "https://careers.acmesample.sa/jobs/": { plain: LIST("Careers | Acme Sample Co.") } }, ["https://careers.acmesample.sa/jobs/"]);
      expect(d.method).toMatchObject({ kind: "list", url: "https://careers.acmesample.sa/jobs/" });
      expect(nameDoubt(d.trail)).toBeNull();
    });

    test("a near name is followed as not sure, with what the site calls itself", async () => {
      const d = await byName("Acme Sample", { "https://www.acmesamples.com/jobs/": { plain: LIST("Open roles") } }, ["https://www.acmesamples.com/jobs/"]);
      expect(d.method).toMatchObject({ kind: "list", url: "https://www.acmesamples.com/jobs/" });
      expect(nameDoubt(d.trail)).toEqual(["Open roles", "acmesamples.com"]);
    });

    test("an unrelated site is not found, and the next result that carries the name wins", async () => {
      const unrelated = { "https://www.bloomgarten.de/karriere/jobs/": { plain: LIST("Bloomgarten GmbH – Karriere") } };
      const d = await byName("Qamar Lighting", unrelated, ["https://www.bloomgarten.de/karriere/jobs/"]);
      expect(d.method).toEqual({ kind: "none" });
      expect(d.trail.at(-1)).toMatchObject({ result: "name_unlike", names: ["Bloomgarten GmbH – Karriere", "bloomgarten.de"] });
      expect(nextStep("Qamar Lighting", d)).toContain("www.bloomgarten.de (it calls itself Bloomgarten GmbH – Karriere, bloomgarten.de), which does not look like Qamar Lighting");

      const second = await byName("Qamar Lighting", { ...unrelated, "https://qamar.sa/careers/jobs/": { plain: LIST("قمر للإضاءة | Qamar Lighting") } },
        ["https://www.bloomgarten.de/karriere/jobs/", "https://qamar.sa/careers/jobs/"]);
      expect(second.method).toMatchObject({ kind: "list", url: "https://qamar.sa/careers/jobs/" });
      expect(nameDoubt(second.trail)).toBeNull();
    });

    test("initials, a shared word and a name in another script are not sure; only kind-of-company words are no match", () => {
      const seen = (names: string[], labels: string[]) => ({ names, labels });
      expect(nameVerdict("Saudi Telecom Company", seen([], ["stc"]))).toBe("unsure");
      expect(nameVerdict("Acme Sample", seen(["Acme Logistics"], ["acmelogistics"]))).toBe("unsure");
      expect(nameVerdict("شركة قمر", seen(["Qamar Careers"], ["qamar"]))).toBe("unsure");
      expect(nameVerdict("Qamar Holding Company", seen(["Sun Holding Company"], ["sunholding"]))).toBe("no");
      expect(nameVerdict("Zarqa Sunrise Logistics", seen(["Careers | Sunrise Logistics PLC"], ["sunrise"]))).toBe("unsure");
      expect(nameVerdict("Zarqa Sunrise Logistics", seen(["Careers – Sunstar Logistics"], ["sunstarlogistics"]))).toBe("no");
      expect(nameVerdict("Qamar", seen(["Careers – Qamar"], []))).toBe("yes");
    });

    test("the organisation a board names counts, and a link the person gave is never doubted", async () => {
      const web = fakeWeb({});
      const count = async () => ({ kind: "ok" as const, count: 3, company: "Acme Sample" });
      const viaBoard = await discover({ name: "Acme Sample" }, { runner: web.runner, maxRung: "plain", count, search: async () => ["https://apply.workable.com/acme-ksa/"] });
      expect(viaBoard.method).toMatchObject({ kind: "reader", vendor: "workable" });
      expect(nameDoubt(viaBoard.trail)).toBeNull();
      const given = await discover({ url: "https://www.bloomgarten.de/karriere/jobs/" }, { runner: fakeWeb({ "https://www.bloomgarten.de/karriere/jobs/": { plain: LIST("Bloomgarten") } }).runner, maxRung: "plain" });
      expect(given.method.kind).toBe("list");
      expect(given.trail.some((s) => s.result.startsWith("name_"))).toBe(false);
    });
  });

  test("a search result that is one posting on Ashby or Lever names the company's board, read by its reader", async () => {
    const found = async (result: string) =>
      (await discover({ name: "Acme" }, { runner: fakeWeb({}).runner, maxRung: "plain", search: async () => [result], count: async () => ({ kind: "ok", count: 4 }) })).method;
    expect(await found("https://jobs.ashbyhq.com/Acme/c91018c7-8c82-4c05-83e3-821ae9ade49c"))
      .toMatchObject({ kind: "reader", vendor: "ashby", board: "Acme" });
    expect(await found("https://jobs.lever.co/acme/0f3c2a1e-5b6d-4c7e-8f90-1a2b3c4d5e6f/apply"))
      .toMatchObject({ kind: "reader", vendor: "lever", board: "acme" });
  });

  test("a search result on Breezy, Recruitee, Teamtailor or Rippling names the company's board, read by its reader", async () => {
    const found = async (result: string) =>
      (await discover({ name: "Acme" }, { runner: fakeWeb({}).runner, maxRung: "plain", search: async () => [result], count: async () => ({ kind: "ok", count: 4 }) })).method;
    expect(await found("https://acme.breezy.hr/p/da36110ddcec-administrative-assistant")).toMatchObject({ kind: "reader", vendor: "breezy", board: "acme" });
    expect(await found("https://acme.recruitee.com/o/bd-growth-associate-2")).toMatchObject({ kind: "reader", vendor: "recruitee", board: "acme" });
    expect(await found("https://acme.teamtailor.com/jobs/8495606-field-service-engineer")).toMatchObject({ kind: "reader", vendor: "teamtailor", board: "acme" });
    expect(await found("https://ats.rippling.com/acme-careers/jobs/83033c4a-5bbe-4dec-b82f-7d49a50d88f6"))
      .toMatchObject({ kind: "reader", vendor: "rippling", board: "acme-careers" });
  });

  test("the four vendors' own home pages are marketing, not a company's board", () => {
    for (const home of ["https://breezy.hr/", "https://www.recruitee.com/", "https://www.teamtailor.com/", "https://www.rippling.com/"]) {
      expect(isVendorMarketing(home)).toBe(true);
      expect(matchUrl(home)).toBeNull();
    }
  });
  test("a page that links to itself with a fresh session state in its address is opened once", async () => {
    // A framework page (Oracle ADF here) writes its session state into every link it draws (`_adf.ctrl-state`,
    // `_afrLoop`), so each visit links to the same page at a new address. Opened anew each time in the browser, it took
    // most of a check's minute on the owner's install.
    const portal = (state: string) => `https://www.acme.com.sa/portal/faces/Register?org=7&_adf.ctrl-state=${state}&_afrLoop=${state.length}`;
    const { web, result } = run({
      "https://www.acme.com.sa/careers": { plain: html(`<a href="${portal("a1")}">Search jobs</a>`) },
      [portal("a1")]: { plain: SHELL, browser: html(`<a href="${portal("b22")}">Search jobs</a>`) },
      [portal("b22")]: { plain: SHELL, browser: html(`<a href="${portal("c333")}">Search jobs</a>`) },
      [portal("c333")]: { plain: SHELL, browser: html(`<a href="${portal("d4444")}">Search jobs</a>`) },
    }, "https://www.acme.com.sa/careers");
    expect((await result).method).toEqual({ kind: "none" });
    expect(web.opened).toEqual([portal("a1")]);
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

describe("boardOfLinks", () => {
  test("the board most links go to, at the board's own address", () => {
    const a = "https://jobs.ashbyhq.com/LeanTech/8fbf1c2e-1111-4a2b-9c3d-123456789abc";
    expect(boardOfLinks([a, a.replace("1111", "2222"), "https://lean.sa/about"])).toEqual({ kind: "reader", vendor: "ashby", board: "LeanTech", url: "https://jobs.ashbyhq.com/LeanTech" });
  });

  test("no board when the links are split or mostly the company's own", () => {
    expect(boardOfLinks(["https://jobs.ashbyhq.com/LeanTech/1", "https://jobs.lever.co/acme/2", "https://x.sa/job/3"])).toBeNull();
    expect(boardOfLinks(["https://x.sa/job/1", "https://x.sa/job/2"])).toBeNull();
  });
});
