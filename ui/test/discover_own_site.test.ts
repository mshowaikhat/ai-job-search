// Careers discovery starts at the company's own site and its careers link (one more hop through "View all jobs"), and only
// then looks at job boards. A site or board that is another company's is refused, and a job aggregator is never a careers
// page. Pages are saved copies in fixtures/discover (as read headless, or inferred where a fixture says so); no live network.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { aggregatorOf } from "../server/discover/aggregators.ts";
import { candidates, discover, nameDoubt, nextStep, ownSiteFirst, type Discovery } from "../server/discover/discover.ts";
import { answerOf, findCompany, known, NAME_ONLY, SETUP_SECTORS } from "../scripts/setup_companies.ts";
import { loadCompanies } from "../server/companies.ts";
import { fakeWeb, html, type FakePage } from "./fake_web.ts";

const fx = (name: string) => readFileSync(join(import.meta.dir, "fixtures", "discover", name), "utf8");
const JOBS = `<a href="/job/Riyadh-Data-Analyst/10012345/">Data Analyst</a><a href="/job/Jeddah-Engineer/10012346/">Engineer</a>`;

// A name searched for: the search answers with `results`, and a reader lists `board` postings for the company it names.
async function find(name: string, site: Record<string, FakePage>, results: string[], board: { count: number; company?: string } = { count: 5 }) {
  const web = fakeWeb(site);
  const queries: string[] = [];
  const d = await discover({ name }, {
    runner: web.runner, maxRung: "plain",
    search: async (q) => (queries.push(q), results),
    count: async () => ({ kind: "ok", ...board }),
  });
  return { d, web, queries };
}

const refused = (d: Discovery) => d.trail.filter((s) => s.result === "name_unlike").map((s) => s.url);

describe("the company's own site comes first, with one more hop", () => {
  const SAPSF = "https://career23.sapsf.com/career?company=stcsstcsol";
  const REGISTER = "https://career23.sapsf.com/career?company=stcsstcsol&site=&lang=en_GB&login_ns=register&jobPipeline=Other&clientId=jobs2web&navBarLevel=MY_PROFILE";
  const SITE = {
    "https://solutions.com.sa/careers/": { plain: fx("solutions_careers.html") },
    [REGISTER]: { plain: fx("sapsf_register.html") },
    "https://careers.solutions.com.sa/viewalljobs/": { plain: fx("solutions_viewalljobs.html") },
  };

  test("stc solutions: the vendor's address that search ranks first waits; the company's site, its sign-up page and View all jobs lead to the list", async () => {
    const { d, web } = await find("stc solutions", SITE, [SAPSF, "https://solutions.com.sa/careers/"]);
    expect(new URL(d.method.kind === "none" ? "https://none.invalid" : d.method.url).hostname).toBe("careers.solutions.com.sa");
    expect(nameDoubt(d.trail)).toBeNull();
    expect(web.fetched[0]).toBe("https://solutions.com.sa/careers/");
    expect(web.fetched).toContain(REGISTER);
  });

  test("the sign-up page of an ATS is never the list itself", async () => {
    const { d } = await find("stc solutions", { [REGISTER]: { plain: fx("sapsf_register.html") } }, [REGISTER]);
    expect(d.method.kind === "list" && d.method.url === REGISTER).toBe(false);
  });

  test("the plain name is searched too when \"careers\" brings no company site", async () => {
    const { queries } = await find("Acme Sample", {}, ["https://jobs.ashbyhq.com/acme-sample"]);
    expect(queries).toEqual(["Acme Sample careers", "Acme Sample"]);
    const own = await find("Acme Sample", { "https://acmesample.sa/": { plain: html(JOBS) } }, ["https://acmesample.sa/"]);
    expect(own.queries).toEqual(["Acme Sample careers"]);
  });

  test("results are tried company site first, then boards, then any other site", () => {
    expect(ownSiteFirst("Acme Sample", ["https://news.example.com/a", "https://apply.workable.com/acme-sample/", "https://acmesample.sa/careers"]))
      .toEqual(["https://acmesample.sa/careers", "https://apply.workable.com/acme-sample/", "https://news.example.com/a"]);
  });

  test("Arabic wording for the next hop is followed, with or without vowel marks", () => {
    const links = (text: string) => candidates(`<a href="/x1">${text}</a>`, "https://acme.sa/", new Set(["acme.sa"])).map((c) => c.url);
    for (const text of ["قدّم الآن", "قدم الآن", "انضم إلينا", "الوظائف المتاحة", "Apply now", "Join us", "Open positions", "Current openings"]) {
      expect(links(text), text).toEqual(["https://acme.sa/x1"]);
    }
  });

  test("a page on the company's own domain passes whatever its title says", async () => {
    const { d } = await find("Acme Sample", { "https://careers.acmesample.sa/": { plain: html(JOBS).replace("<html>", "<html><head><title>Work with us</title></head>") } }, ["https://careers.acmesample.sa/"]);
    expect(d.method).toMatchObject({ kind: "list", url: "https://careers.acmesample.sa/" });
    expect(nameDoubt(d.trail)).toBeNull();
  });
});

describe("another company's board or site is refused", () => {
  const TAMARA = "https://job-boards.eu.greenhouse.io/tamara";
  const MSQUARED = "https://jobs.ashbyhq.com/MSquared";

  test("Thmanyah: Tamara's board is refused, found directly or through a page that only mentions the name", async () => {
    const direct = await find("Thmanyah", {}, [TAMARA], { count: 9, company: "Tamara" });
    expect(direct.d.method).toEqual({ kind: "none" });
    expect(refused(direct.d)).toEqual([TAMARA]);
    expect(nextStep("Thmanyah", direct.d)).toContain("does not look like Thmanyah");

    const page = "https://roundup.example.com/thmanyah-careers";
    const viaPage = await find("Thmanyah", { [page]: { plain: fx("news_about_thmanyah.html") } }, [page], { count: 9, company: "Tamara" });
    expect(viaPage.d.method).toEqual({ kind: "none" });
    expect(refused(viaPage.d)).toEqual([TAMARA]);
  });

  test("iot squared: the MSquared board is refused, and the company's own page is found instead", async () => {
    const only = await find("iot squared", {}, [MSQUARED], { count: 4, company: "M Squared" });
    expect(only.d.method).toEqual({ kind: "none" });
    expect(refused(only.d)).toEqual([MSQUARED]);

    const own = "https://iotsquared.com.sa/careers.php?lng=en";
    const both = await find("iot squared", { [own]: { plain: fx("iotsquared_careers.html") } }, [MSQUARED, own], { count: 4, company: "M Squared" });
    expect(both.d.method).toMatchObject({ kind: "list", url: own });
    expect(both.d.trail.some((s) => s.empty)).toBe(true);
    expect(both.web.fetched).toEqual([own]);
  });

  test("NESR: nesregistry.com, which calls itself NESR, is refused", async () => {
    const url = "https://nesregistry.com/careers";
    const { d } = await find("NESR", { [url]: { plain: fx("nesregistry_careers.html") } }, [url]);
    expect(d.method).toEqual({ kind: "none" });
    expect(refused(d)).toEqual([url]);
  });

  test("Barq: barqsystems.com is refused, though its pages carry the name and a job list", async () => {
    const home = "https://barqsystems.com/en";
    const { d } = await find("Barq", { [home]: { plain: fx("barqsystems_home.html") }, "https://barqsystems.com/en/careers": { plain: fx("barqsystems_careers.html") } }, [home]);
    expect(d.method).toEqual({ kind: "none" });
    expect(refused(d)).toEqual(["https://barqsystems.com/en/careers"]);
  });

  test("a name's own site is not mistaken for another: a plural, a kind word or a country suffix stays the company's", async () => {
    for (const host of ["https://acmesamples.sa/jobs/", "https://acmesamplegroup.sa/jobs/", "https://acmesamplecareers.com/jobs/"]) {
      const { d } = await find("Acme Sample", { [host]: { plain: html(JOBS) } }, [host]);
      expect(d.method.kind, host).toBe("list");
      expect(refused(d), host).toEqual([]);
    }
  });
});

describe("a job aggregator is never a careers page", () => {
  test("the deny list, with LinkedIn's job pages but not its company pages", () => {
    for (const host of ["sabbar.com", "careercorner.ai", "bayt.com", "indeed.com", "glassdoor.com", "naukrigulf.com", "levels.fyi", "wuzzuf.net", "gulftalent.com", "monstergulf.com", "tanqeeb.com"]) {
      expect(aggregatorOf(`https://www.${host}/x/y`), host).toBe(host);
    }
    expect(aggregatorOf("https://sa.indeed.com/viewjob?jk=1")).toBe("indeed.com");
    expect(aggregatorOf("https://www.linkedin.com/jobs/view/123")).toBe("linkedin.com");
    expect(aggregatorOf("https://www.linkedin.com/company/acme/")).toBeNull();
    expect(aggregatorOf("https://acme.sa/careers")).toBeNull();
  });

  test("Saudi Cloud Computing Company on sabbar.com: not followed, and the reason says jobs were seen there", async () => {
    const { d, web } = await find("Saudi Cloud Computing Company", {}, ["https://www.sabbar.com/en/jobs/r-cloud-computing-specialist"]);
    expect(d.method).toEqual({ kind: "none" });
    expect(nextStep("Saudi Cloud Computing Company", d)).toContain("jobs seen on sabbar.com");
    expect(web.fetched.concat(web.opened)).toEqual([]);
    const out = answerOf(["Saudi Cloud Computing Company"], [await findCompany("Saudi Cloud Computing Company", [], async () => d)]);
    expect(out.follow).toEqual([]);
    expect(out.notFollowed).toEqual([{ name: "Saudi Cloud Computing Company", reason: expect.stringContaining("jobs seen on sabbar.com") }]);
  });

  test("Yokogawa on careercorner.ai: the same", async () => {
    const { d } = await find("Yokogawa", {}, ["https://careercorner.ai/companies/yokogawa"]);
    expect(d.method).toEqual({ kind: "none" });
    expect(nextStep("Yokogawa", d)).toContain("jobs seen on careercorner.ai");
  });

  test("an aggregator page about another company says nothing about this one, and the company's own site still wins", async () => {
    const other = await find("Yokogawa", {}, ["https://www.bayt.com/en/saudi-arabia/jobs/hr-manager-123/"]);
    expect(nextStep("Yokogawa", other.d)).not.toContain("jobs seen");
    const own = "https://careers.acmesample.sa/";
    const { d } = await find("Acme Sample", { [own]: { plain: html(JOBS) } }, ["https://www.sabbar.com/en/jobs/acme-sample-analyst", own]);
    expect(d.method).toMatchObject({ kind: "list", url: own });
  });
});

describe("a board that states its company's website shows it beside the link", () => {
  test("Fathom's Ashby board names fathomhealth.com", async () => {
    const board = "https://jobs.ashbyhq.com/fathom";
    const { d } = await find("Fathom", { [board]: { plain: fx("ashby_fathom_board.html") } }, [board], { count: 3, company: "Fathom" });
    expect(d.site).toBe("fathomhealth.com");
    const out = answerOf(["Fathom"], [await findCompany("Fathom", [], async () => d)]);
    expect(out.follow).toEqual([expect.objectContaining({ careersUrl: board, site: "fathomhealth.com", how: expect.stringContaining("fathomhealth.com") })]);
  });
});

describe("the sector lists", () => {
  test("digital banks, the stc group and the Dhahran Techno Valley are named, and dtv is a sector setup accepts", () => {
    expect(SETUP_SECTORS).toContain("dtv");
    expect(NAME_ONLY.banking).toEqual(expect.arrayContaining(["STC Bank", "Vision Bank"]));
    expect(NAME_ONLY.telecom).toEqual(expect.arrayContaining(["stc solutions", "stc Channels", "Sirar by stc", "center3", "Tawal"]));
    expect(NAME_ONLY.dtv!.length).toBeGreaterThan(0);
    const all = Object.values(NAME_ONLY).flat();
    expect(new Set(all.map((n) => n.toLowerCase())).size).toBe(all.length);
  });

  test("D360 Bank and stc solutions are in the seed under their usual names, so they are found at once", () => {
    const seed = loadCompanies(join(import.meta.dir, "..", "scripts", "suggest_seed.json"), "seed");
    const lists = [{ label: "known careers page", companies: seed.ok ? seed.companies : [] }];
    for (const name of ["D360 Bank", "stc solutions", "Solutions by stc"]) expect(known(name, lists), name).not.toBeNull();
  });
});
