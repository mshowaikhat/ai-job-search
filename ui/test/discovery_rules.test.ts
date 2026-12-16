// Discovery's rules for which page is a company's careers page, each tested on its class with made-up sites: news and
// fraud notices are never one, one bad address never ends a search, a captcha off the way to the list does not end it,
// programme pages wait behind the main list, the person's country comes first and another country's mailbox is not
// offered, an invalid certificate is said plainly, an Oracle site's name is read as its number, the list's robots.txt is
// told at pick time, and a reader written while the app runs is used. No live network.
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { matchPage, matchUrl, readersIn } from "../server/discover/ats.ts";
import { candidates, discover, nextStep, type DiscoverOptions } from "../server/discover/discover.ts";
import { interestOn } from "../server/discover/doors.ts";
import { CERT_ERROR } from "../server/discover/failure.ts";
import { loadCompanies } from "../server/companies.ts";
import { attempt, robotsOnce, type Runner } from "../server/fetch/ladder.ts";
import { CAPTCHA, fakeWeb, html, type FakePage } from "./fake_web.ts";

const JOBS = `<a href="/job/Riyadh-Data-Analyst/10012345/">Data Analyst</a><a href="/job/Jeddah-Engineer/10012346/">Engineer</a>`;

function byName(name: string, site: Record<string, FakePage>, results: string[], over: Partial<DiscoverOptions> = {}) {
  const web = fakeWeb(site);
  const result = discover({ name }, { runner: web.runner, maxRung: "plain", search: async () => results, count: async () => ({ kind: "ok", count: 5 }), ...over });
  return { web, result };
}

function byUrl(url: string, site: Record<string, FakePage>, over: Partial<DiscoverOptions> = {}) {
  const web = fakeWeb(site);
  const result = discover({ url }, { runner: web.runner, maxRung: "plain", count: async () => ({ kind: "ok", count: 5 }), ...over });
  return { web, result };
}

const listUrl = (d: Awaited<ReturnType<typeof discover>>) => (d.method.kind === "none" ? null : d.method.url);

describe("news, press, investor and fraud pages are never a careers page", () => {
  test("a news article that lists job links is passed over as a search result, and the careers page is found", async () => {
    const NEWS = "https://www.acme.com.hk/NewsViewAction.do?id=42";
    const BOARD = "https://www.acme.com/en/investors/announcements/board-nomination";
    const CAREERS = "https://www.acme.com/careers";
    const { web, result } = byName("Acme", { [NEWS]: { plain: html(JOBS) }, [BOARD]: { plain: html(JOBS) }, [CAREERS]: { plain: html(JOBS) } }, [NEWS, BOARD, CAREERS]);
    expect(listUrl(await result)).toBe(CAREERS);
    expect(web.fetched).not.toContain(NEWS);
    expect(web.fetched).not.toContain(BOARD);
  });

  test("a followed link that is a press release is read only for its links on", async () => {
    const PRESS = "https://www.acme.sa/en/press-releases/acme-hires-100";
    const { result } = byUrl(PRESS, { [PRESS]: { plain: html(`${JOBS}<a href="/careers/openings">Open positions</a>`) }, "https://www.acme.sa/careers/openings": { plain: html(JOBS) } });
    const d = await result;
    expect(listUrl(d)).toBe("https://www.acme.sa/careers/openings");
    expect(d.trail[0]).toMatchObject({ url: PRESS, offTopic: true });
  });

  test("links to news, media and fraud notices are not followed", () => {
    const page = html(`<a href="/media/news/jobs-fair">Jobs fair</a><a href="/careers/fraudulent-job-offer-warning/fraudulent-job-offer-form">Report a fraudulent job offer</a><a href="/careers/search">Search jobs</a>`);
    expect(candidates(page, "https://www.acme.sa/careers", new Set(["acme.sa"])).map((c) => c.url)).toEqual(["https://www.acme.sa/careers/search"]);
  });

  test("a captcha on a fraud-report form is never reached, and the list behind the careers page is found", async () => {
    const { result } = byUrl("https://www.acme.sa/careers", {
      "https://www.acme.sa/careers": { plain: html(`<a href="/careers/fraudulent-job-offer-warning/fraudulent-job-offer-form">Report a fraudulent job offer</a><a href="/careers/life-at-acme">Careers at Acme</a>`) },
      "https://www.acme.sa/careers/fraudulent-job-offer-warning/fraudulent-job-offer-form": { plain: CAPTCHA },
      "https://www.acme.sa/careers/life-at-acme": { plain: html(JOBS) },
    });
    const d = await result;
    expect(d.captcha).toBeUndefined();
    expect(listUrl(d)).toBe("https://www.acme.sa/careers/life-at-acme");
  });
});

describe("one bad address never ends a company's search", () => {
  test("a search result with a broken percent-escape is read as written", async () => {
    const { result } = byName("Acme", { "https://www.acme.sa/careers": { plain: html(JOBS) } }, ["https://www.glassdoor.com/Jobs/Acme-%E0%A4%A-Jobs.htm", "https://www.acme.sa/careers"]);
    expect(listUrl(await result)).toBe("https://www.acme.sa/careers");
  });

  test("a link with a broken percent-escape on a page is scored, not thrown on", async () => {
    const { result } = byUrl("https://www.acme.sa/", { "https://www.acme.sa/": { plain: html(`<a href="/careers/%E0%A4%A">Jobs</a><a href="/careers/all">Search jobs</a>`) }, "https://www.acme.sa/careers/all": { plain: html(JOBS) } });
    expect(listUrl(await result)).toBe("https://www.acme.sa/careers/all");
  });

  test("a result whose search throws is noted, and the next result is tried", async () => {
    const BOARD = "https://careers.acme.sa/?company=acmeprod";
    const { result } = byName("Acme", { "https://www.acme.sa/careers": { plain: html(JOBS) } }, [BOARD, "https://www.acme.sa/careers"], {
      count: async () => {
        throw new URIError("URI malformed");
      },
    });
    const d = await result;
    expect(listUrl(d)).toBe("https://www.acme.sa/careers");
    expect(d.trail).toContainEqual(expect.objectContaining({ url: BOARD, result: "error", note: "URI malformed" }));
  });
});

describe("a captcha off the way to the list", () => {
  test("is noted and the search goes on; with no list anywhere it is the answer", async () => {
    const site = (careers: string) => ({
      "https://www.acme.sa/": { plain: html(`<a href="/careers">Careers</a><a href="/jobs">Jobs</a>`) },
      "https://www.acme.sa/jobs": { plain: CAPTCHA },
      "https://www.acme.sa/careers": { plain: careers },
    });
    const found = await byUrl("https://www.acme.sa/", site(html(JOBS))).result;
    expect(listUrl(found)).toBe("https://www.acme.sa/careers");
    expect(found.trail).toContainEqual(expect.objectContaining({ url: "https://www.acme.sa/jobs", result: "captcha" }));
    const blocked = await byUrl("https://www.acme.sa/", site(html("<p>About our people</p>"))).result;
    expect(blocked.captcha).toBe("https://www.acme.sa/jobs");
  });
});

describe("programme pages wait behind the main list", () => {
  test("an early-careers search result is tried after the main job search", async () => {
    const EARLY = "https://careers.acme.com/early-careers";
    const MAIN = "https://careers.acme.com/jobs/search";
    const { result } = byName("Acme", { [EARLY]: { plain: html(JOBS) }, [MAIN]: { plain: html(JOBS) } }, [EARLY, MAIN]);
    expect(listUrl(await result)).toBe(MAIN);
  });

  test("a graduate or internship link is followed after a general careers link", () => {
    const page = html(`<a href="/early-careers">Early careers jobs</a><a href="/internships">Internship jobs</a><a href="/careers/search">Careers</a>`);
    expect(candidates(page, "https://www.acme.sa/", new Set(["acme.sa"])).map((c) => c.url)[0]).toBe("https://www.acme.sa/careers/search");
  });
});

describe("the person's country comes first", () => {
  test("a regional page (en-me, country=SA) is followed before another region's", () => {
    const page = html(`<a href="/en-us/careers/job-opportunities">Job opportunities</a><a href="/en-me/careers/job-opportunities?country=SA">Job opportunities</a>`);
    expect(candidates(page, "https://www.acme.com/", new Set(["acme.com"])).map((c) => c.url)[0]).toBe("https://www.acme.com/en-me/careers/job-opportunities?country=SA");
  });

  test("of the search results, the one for the person's country is tried first", async () => {
    const US = "https://www.acme.com/en-us/careers/job-opportunities";
    const SA = "https://www.acme.com/en-sa/careers/job-opportunities";
    const site = { [US]: { plain: html(JOBS) }, [SA]: { plain: html(JOBS) } };
    expect(listUrl(await byName("Acme", site, [US, SA]).result)).toBe(SA);
    const AE = "https://www.acme.com/en-ae/careers/job-opportunities";
    expect(listUrl(await byName("Acme", { ...site, [AE]: { plain: html(JOBS) } }, [US, SA, AE], { country: "United Arab Emirates" }).result)).toBe(AE);
  });

  test("a mailbox for another country, or for another country's nationalisation programme, is not offered", () => {
    const doors = (address: string) => interestOn(html(`<p>Send your CV to ${address}</p>`), "https://www.acme.com/careers").doors.map((d) => d.url);
    expect(doors("emiratization.cv@acme.com")).toEqual([]);
    expect(doors("uae.careers@acme.com")).toEqual([]);
    expect(doors("careers@acme.ae")).toEqual([]);
    expect(doors("careers@acme.com")).toEqual(["mailto:careers@acme.com"]);
    expect(doors("ksa.careers@acme.com")).toEqual(["mailto:ksa.careers@acme.com"]);
    expect(doors("saudization@acme.com")).toEqual(["mailto:saudization@acme.com"]);
  });
});

describe("an invalid TLS certificate is its own outcome", () => {
  const expired: Runner = {
    exec: async () => ({ code: 0, stdout: "ALLOWED", stderr: "" }),
    http: async () => {
      throw Object.assign(new Error("certificate has expired"), { code: "CERT_HAS_EXPIRED" });
    },
    daemonPid: () => null,
  };

  test("the ladder says the certificate is not valid, and discovery's next step names the site", async () => {
    const url = "https://careers.acme.sa/";
    const out = await attempt("plain", url, { runner: expired, robots: robotsOnce(url, expired) });
    expect(out).toMatchObject({ kind: "error", message: `${CERT_ERROR}certificate has expired` });
    const d = await discover({ url }, { runner: expired, maxRung: "plain" });
    expect(nextStep("Acme", d)).toContain("careers.acme.sa has a security certificate that is not valid");
  });

  test("a browser's certificate error reads the same", async () => {
    const browser: Runner = { ...expired, http: async () => { throw new Error("agent-browser: net::ERR_CERT_DATE_INVALID at https://careers.acme.sa/"); } };
    const out = await attempt("plain", "https://careers.acme.sa/", { runner: browser, robots: robotsOnce("https://careers.acme.sa/", browser) });
    expect(out.kind === "error" && out.message.startsWith(CERT_ERROR)).toBe(true);
  });
});

describe("an Oracle site addressed by name", () => {
  test("is read by the Oracle reader at the site number its page names", () => {
    const page = `<html><head><link rel="preload" href="/hcmRestApi/resources/latest/recruitingCESites?siteNumber=CX_1"></head></html>`;
    const named = "https://abcd.fa.ocs.oraclecloud.com/hcmUI/CandidateExperience/en/sites/Acme/jobs";
    expect(matchUrl(named)).toBeNull();
    expect(matchPage(page, named)).toEqual({
      kind: "reader", vendor: "oracle", board: "abcd.fa.ocs.oraclecloud.com/CX_1", url: "https://abcd.fa.ocs.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_1/jobs",
    });
  });
});

describe("an Elevatus portal on the company's own host", () => {
  const COMPANY = "0b8f6d2e-3c41-4a5b-9e7d-1f2a3b4c5d6e";
  const data = (layout: unknown) => `<script id="__NEXT_DATA__" type="application/json">${JSON.stringify({ props: { portalLayout: layout } })}</script>`;
  const portal = `<html><head><link rel="icon" href="https://me-cdnp.elevatus.io/career_portal/a.png"/></head><body>${data({ company_uuid: { id: COMPANY, name: "Acme Bank" } })}</body></html>`;

  test("is read by the Elevatus reader for the company its page names", () => {
    const url = "https://careers.acmebank.example/jobs";
    expect(matchUrl(url)).toBeNull();
    expect(matchPage(portal, url)).toEqual({
      kind: "reader", vendor: "elevatus", board: `careers.acmebank.example/${COMPANY}`, url: `https://careers.acmebank.example/jobs?company_uuid=${COMPANY}`,
    });
  });

  test("a Next.js page that is not Elevatus's is not", () => {
    expect(matchPage(portal.replace("elevatus.io", "cdn.example"), "https://careers.acmebank.example/jobs")).toBeNull();
    expect(matchPage(`<html>${data({ company_uuid: { id: "acme" } })} elevatus.io</html>`, "https://careers.acmebank.example/jobs")).toBeNull();
  });
});

describe("robots.txt at pick time", () => {
  const CLOSED = "https://career-sa20.hr.cloud.sap/career?company=ACMEPROD";

  test("a list on a site whose robots.txt asks apps to stay out says so, unless the person allowed it", async () => {
    const site = { [CLOSED]: { disallowed: true } };
    const d = await byUrl(CLOSED, site).result;
    expect(d.method).toMatchObject({ kind: "list", url: CLOSED, vendor: "successfactors" });
    expect(d.robots).toBe("disallowed");
    expect((await byUrl(CLOSED, site, { robotsOverride: { covers: "all" } }).result).robots).toBeUndefined();
    expect((await byUrl(CLOSED, { [CLOSED]: { unconfirmed: true } }).result).robots).toBe("unconfirmed");
    expect((await byUrl(CLOSED, {}).result).robots).toBeUndefined();
  });

  test("no known company's careers link is on a SuccessFactors host its reader treats as closed", () => {
    const seed = loadCompanies(join(import.meta.dir, "..", "scripts", "suggest_seed.json"), "seed");
    const closed = (seed.ok ? seed.companies : []).filter((c) => {
      const m = c.careersUrl ? matchUrl(c.careersUrl) : null;
      return m?.kind === "list" && m.vendor === "successfactors";
    });
    expect(seed.ok).toBe(true);
    expect(closed.map((c) => c.name)).toEqual([]);
  });
});

describe("readers written while the app runs", () => {
  test("are used once the readers folder changes, with no restart", async () => {
    const dir = mkdtempSync(join(tmpdir(), "readers-"));
    try {
      writeFileSync(join(dir, "index.ts"), "export const detect = (_url: string) => null;\n");
      const readers = await readersIn(dir);
      expect(readers.detect("https://jobs.acme.example/")).toBeNull();
      writeFileSync(join(dir, "acme.ts"), `export const reader = { vendor: "acme", list: async () => [] };\n`);
      writeFileSync(join(dir, "index.ts"), `import { reader } from "./acme.ts";\nexport const detect = (url: string) => (url.includes("acme.example") ? { reader, board: "acme" } : null);\n`);
      await readers.refresh();
      expect(readers.detect("https://jobs.acme.example/")).toMatchObject({ board: "acme", reader: { vendor: "acme" } });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
