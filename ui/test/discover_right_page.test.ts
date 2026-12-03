// Finding the RIGHT careers page for a name: a vendor's marketing link is not a careers page, a captcha is judged against
// the name like any other page, and a site that gives no sign of whose it is is doubted, not trusted or thrown out.
import { describe, expect, test } from "bun:test";
import { candidates, captchaOf, discover, nameDoubt, nextStep } from "../server/discover/discover.ts";
import { isVendorMarketing, matchUrl } from "../server/discover/ats.ts";
import { nameVerdict } from "../server/discover/name.ts";
import { CAPTCHA, fakeWeb, html, type FakePage } from "./fake_web.ts";

const JOBS = `<a href="/job/Riyadh-Data-Analyst/10012345/">Data Analyst</a><a href="/job/Jeddah-Engineer/10012346/">Engineer</a>`;
const titled = (title: string, body: string) => html(body).replace("<html>", `<html><head><title>${title}</title></head>`);
const MARKETING = "https://www.talentera.com/?utm_source=client_website&utm_medium=acme&utm_campaign=powered_by_talentera";

const byName = (name: string, site: Record<string, FakePage>, results: string[], count = 5) =>
  discover({ name }, { runner: fakeWeb(site).runner, maxRung: "plain", search: async () => results, count: async () => ({ kind: "ok", count }) });

describe("a recruiting vendor's marketing link is not the company's careers page", () => {
  test("a powered-by link and a vendor's home page are marketing; a board or a list on the vendor's host is not", () => {
    expect(isVendorMarketing(MARKETING)).toBe(true);
    expect(isVendorMarketing("https://www.talentera.com/")).toBe(true);
    expect(isVendorMarketing("https://www.workable.com/?utm_source=x&ref=y")).toBe(true);
    expect(isVendorMarketing("https://www.example.sa/careers?utm_campaign=powered_by_acme")).toBe(true);
    expect(isVendorMarketing("https://apply.workable.com/acme/")).toBe(false);
    expect(isVendorMarketing("https://acme.talentera.com/en/job-search/")).toBe(false);
    expect(matchUrl(MARKETING)).toBeNull();
  });

  test("candidates drop it and keep the company's own careers link", () => {
    const page = `<a href="${MARKETING.replace(/&/g, "&amp;")}">Powered by Talentera</a><a href="https://careers.acmebank.sa/">Careers</a>`;
    expect(candidates(page, "https://www.acmebank.sa/", new Set(["acmebank.sa"])).map((c) => c.url)).toEqual(["https://careers.acmebank.sa/"]);
  });

  test("a bank whose site links to its own careers host and to the vendor's marketing page is found on its own host", async () => {
    const d = await byName("Acme Bank", {
      "https://www.acmebank.sa/": { plain: titled("Acme Bank", `<a href="${MARKETING}">Powered by Talentera</a><a href="https://careers.acmebank.sa/">Careers</a>`) },
      "https://careers.acmebank.sa/": { plain: titled("Careers at Acme Bank", JOBS) },
    }, ["https://www.acmebank.sa/"]);
    expect(d.method).toMatchObject({ kind: "list", url: "https://careers.acmebank.sa/" });
  });

  test("a search result that is the vendor's marketing page is never a seed", async () => {
    const d = await byName("Acme Bank", { "https://careers.acmebank.sa/": { plain: titled("Careers at Acme Bank", JOBS) } }, [MARKETING, "https://careers.acmebank.sa/"]);
    expect(d.method).toMatchObject({ kind: "list", url: "https://careers.acmebank.sa/" });
    expect(d.trail.some((s) => s.url.includes("utm_campaign"))).toBe(false);
  });
});

describe("a site that shows nothing of whose it is", () => {
  const ORACLE = "https://fa-esgl-saasfaprod1.fa.ocs.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_1";

  test("an address with no company in it and no name on its pages is doubted, never trusted and never refused", () => {
    expect(nameVerdict("Salam Sample", { names: [], labels: ["fa-esgl-saasfaprod1.fa.ocs.oraclecloud.com"] })).toBe("unsure");
  });

  test("another company's name on it is still a no", () => {
    expect(nameVerdict("Salam Sample", { names: ["Careers at Bloomgarten"], labels: ["fa-esgl-saasfaprod1.fa.ocs.oraclecloud.com"] })).toBe("no");
  });

  test("the same Oracle address gets the same doubt for two different companies, and a name on its page settles it", async () => {
    for (const name of ["Salam Sample", "Bank Aljazira Sample"]) {
      const d = await byName(name, {}, [ORACLE]);
      expect(d.method).toMatchObject({ kind: "reader", vendor: "oracle" });
      expect(nameDoubt(d.trail)).not.toBeNull();
    }
    const named = await discover({ name: "Salam Sample" }, {
      runner: fakeWeb({ [ORACLE]: { plain: titled("Salam Sample Careers", JOBS) } }).runner, maxRung: "plain", search: async () => [ORACLE],
      count: async () => ({ kind: "ok", count: 3, company: "Salam Sample" }),
    });
    expect(nameDoubt(named.trail)).toBeNull();
  });

  test("an Oracle address the company's own site links to is the company's", async () => {
    const d = await byName("Salam Sample", { "https://www.salamsample.sa/careers": { plain: titled("Salam Sample | Careers", `<a href="${ORACLE}">Apply today</a>`) } }, ["https://www.salamsample.sa/careers"]);
    expect(d.method).toMatchObject({ kind: "reader", vendor: "oracle" });
    expect(nameDoubt(d.trail)).toBeNull();
  });
});

describe("a captcha on a site found by name", () => {
  const BLOOM = {
    "https://www.bloomgarten.de/": { plain: titled("Bloomgarten Bank", `<a href="/apply">Apply</a>`) },
    "https://www.bloomgarten.de/apply": { plain: CAPTCHA },
  };
  const QAMAR = {
    "https://qamar.sa/": { plain: titled("Qamar Lighting | Careers", `<a href="/jobs">Jobs</a>`) },
    "https://qamar.sa/jobs": { plain: CAPTCHA },
  };

  test("another company's captcha is not this company's: the search moves on to the next result", async () => {
    const d = await byName("Qamar Lighting", { ...BLOOM, "https://qamar.sa/careers/jobs/": { plain: titled("Qamar Lighting", JOBS) } },
      ["https://www.bloomgarten.de/", "https://qamar.sa/careers/jobs/"]);
    expect(d.method).toMatchObject({ kind: "list", url: "https://qamar.sa/careers/jobs/" });
    expect(captchaOf(d)).toBeNull();
  });

  test("with nothing else found, it is not a captcha for this company: the page was another company's", async () => {
    const d = await byName("Qamar Lighting", BLOOM, ["https://www.bloomgarten.de/"]);
    expect(d.method).toEqual({ kind: "none" });
    expect(captchaOf(d)).toBeNull();
    expect(nextStep("Qamar Lighting", d)).toContain("does not look like Qamar Lighting");
    expect(nextStep("Qamar Lighting", d)).not.toContain("captcha");
  });

  test("the company's own captcha is its own outcome, with the page address", async () => {
    const d = await byName("Qamar Lighting", QAMAR, ["https://qamar.sa/"]);
    expect(d.method).toEqual({ kind: "none" });
    expect(captchaOf(d)).toBe("https://qamar.sa/jobs");
    expect(nameDoubt(d.trail)).toBeNull();
  });

  test("a captcha on a site that may be the company's carries the doubt with it", async () => {
    const d = await byName("Qamar Lighting", { "https://www.qamarlightings.sa/": { plain: CAPTCHA } }, ["https://www.qamarlightings.sa/"]);
    expect(captchaOf(d)).toBe("https://www.qamarlightings.sa/");
    expect(nameDoubt(d.trail)).not.toBeNull();
  });

  test("a link the person gave that meets a captcha is theirs, whatever it is called", async () => {
    const d = await discover({ url: "https://www.bloomgarten.de/" }, { runner: fakeWeb(BLOOM).runner, maxRung: "plain" });
    expect(captchaOf(d)).toBe("https://www.bloomgarten.de/apply");
  });
});

describe("a word that only says what kind of company it is does not make a site the company's", () => {
  const sees = (names: string[], labels: string[] = []) => ({ names, labels });

  test("another bank is not this bank for being a bank, a national one, or an investment one", () => {
    expect(nameVerdict("Saudi National Bank", sees(["Careers | About SAB | SAB", "Saudi Awwal Bank Jobs"], ["sab"]))).toBe("no");
    expect(nameVerdict("Saudi Investment Bank", sees(["Careers", "Public Investment Fund"], ["pif"]))).toBe("no");
    expect(nameVerdict("Arab National Bank", sees(["Saudi National Bank"], ["alahli"]))).toBe("no");
  });

  test("a name's own words, its initials and a near spelling still make it not sure", () => {
    expect(nameVerdict("Acme Sample Bank", sees(["Acme Sample Co."]))).toBe("unsure");
    expect(nameVerdict("Saudi National Bank", sees([], ["snb"]))).toBe("unsure");
    expect(nameVerdict("Saudi National Bank", sees(["Careers - AlAhli Jobs | Saudi National Bank"]))).toBe("yes");
  });
});
