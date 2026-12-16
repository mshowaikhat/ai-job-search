import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ELEVATUS_COMPANY, WD_FAMILY, WD_SA, WD_SA_AR, WD_UAE, parseJSON, runCLI, runWithBoards, workdaySearch } from "./helpers";

const EXAMPLE = join(import.meta.dir, "../followed_companies.example.json");
const TAMARA = "https://job-boards.eu.greenhouse.io/tamara";
const FOODICS = "https://apply.workable.com/foodics/";
// A vendor with no reader yet.
const ICIMS = "https://careers-acme.icims.com/jobs";
const DELIVERY_HERO = "https://jobs.smartrecruiters.com/DeliveryHero";
const TABBY = "https://tabby.pinpointhq.com/";

const dirs: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "ats-search-cli-"));
  dirs.push(dir);
  return dir;
}
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

interface Output {
  meta: { count: number; total: number; page: number; companies: { company: string; status: string; vendor?: string; count?: number }[] };
  results: { id: string; title: string; company: string; location: string; date: string; url: string; vendor: string; job_id: string }[];
}

const errorOf = (stderr: string) => JSON.parse(stderr) as { error: string; code: string };

describe("search end to end over saved board responses", () => {
  test("reads the example companies and keeps Saudi or remote postings by default", async () => {
    const { result, requests } = await runWithBoards(["search", "-q", "", "--companies", EXAMPLE]);
    const out = parseJSON<Output>(result);
    expect(result.stderr).toBe("");
    expect(requests.sort()).toEqual([
      "https://api.smartrecruiters.com/v1/companies/DeliveryHero/postings?limit=100&offset=0",
      "https://api.smartrecruiters.com/v1/companies/DeliveryHero/postings?limit=100&offset=3",
      "https://apply.workable.com/api/v1/widget/accounts/foodics?details=true",
      "https://boards-api.greenhouse.io/v1/boards/tamara/jobs?content=true",
      "https://careers.mobily.com.sa/hcmRestApi/resources/latest/recruitingCEJobRequisitions?onlyData=true&expand=requisitionList.secondaryLocations&finder=findReqs;siteNumber=CX_4002,limit=200,offset=0,sortBy=POSTING_DATES_DESC",
      "https://careers.sab.com/search/?q=&locationsearch=&locale=en_US&startrow=0",
      "https://careers.stc.com.sa/search/?q=&locationsearch=&locale=en_US&startrow=0",
      "https://careers.stc.com.sa/search/?q=&locationsearch=&locale=en_US&startrow=3",
      "https://tabby.pinpointhq.com/postings.json",
    ]);
    expect(out.meta.companies).toEqual([
      { company: "Tamara", vendor: "greenhouse", board: "tamara", status: "ok", count: 4 },
      { company: "Foodics", vendor: "workable", board: "foodics", status: "ok", count: 3 },
      { company: "Delivery Hero", vendor: "smartrecruiters", board: "DeliveryHero", status: "ok", count: 5 },
      { company: "Tabby", vendor: "pinpoint", board: "tabby", status: "ok", count: 3 },
      { company: "stc", vendor: "successfactors", board: "careers.stc.com.sa/stc", status: "ok", count: 5 },
      { company: "SAB", vendor: "successfactors", board: "careers.sab.com/saudibriti", status: "ok", count: 0 },
      { company: "Mobily", vendor: "oracle", board: "careers.mobily.com.sa/CX_4002", status: "ok", count: 2 },
    ] as never);
    // Newest first, undated (Pinpoint) last; Dubai, Abu Dhabi, Cairo, Barcelona and Singapore are filtered out.
    expect(out.results.map((r) => r.id)).toEqual([
      "successfactors:careers.stc.com.sa/stc:857465923",
      "successfactors:careers.stc.com.sa/stc:857466323",
      "successfactors:careers.stc.com.sa/stc:857465523",
      "successfactors:careers.stc.com.sa/stc:857466623",
      "greenhouse:tamara:5047640101",
      "smartrecruiters:DeliveryHero:744000163825005",
      "smartrecruiters:DeliveryHero:744000163661139",
      "successfactors:careers.stc.com.sa/stc:857464323",
      "smartrecruiters:DeliveryHero:744000163220429",
      "oracle:careers.mobily.com.sa/CX_4002:2113",
      "oracle:careers.mobily.com.sa/CX_4002:2105",
      "workable:foodics:FB74E1BE9C",
      "workable:foodics:C479F570CF",
      "greenhouse:tamara:4997585101",
      "pinpoint:tabby:541833",
      "pinpoint:tabby:574593",
    ]);
    expect(out.results.find((r) => r.id === "greenhouse:tamara:5047640101")).toEqual({
      id: "greenhouse:tamara:5047640101",
      title: "Collections Team Lead",
      company: "Tamara",
      location: "Riyadh",
      date: "2026-11-26",
      url: "https://job-boards.eu.greenhouse.io/tamara/jobs/5047640101",
      vendor: "greenhouse",
      job_id: "5047640101",
      remote: false,
      employment_type: null,
      closing_date: null,
    } as never);
  });

  test("-q keeps matching titles, --location any drops the place filter, --limit caps", async () => {
    const { result } = await runWithBoards(["search", "-q", "accountant", "--location", "any", "--company", TAMARA, "--company", FOODICS]);
    expect(parseJSON<Output>(result).results.map((r) => r.title)).toEqual(["Accountant-ERP", "Accountant"]);

    const limited = parseJSON<Output>((await runWithBoards(["search", "--location", "any", "--company", TAMARA, "--limit", "2", "--page", "2"])).result);
    expect(limited.meta).toMatchObject({ count: 2, total: 4, page: 2 });
    expect(limited.results.map((r) => r.job_id)).toEqual(["4997585101", "4969403101"]);
  });

  test("--with-description keeps the text a board's list carries; without it search leaves it out", async () => {
    type WithText = { results: { title: string; description?: string | null }[] }
    const args = ["search", "-q", "accountant", "--location", "any", "--company", TAMARA, "--company", FOODICS]
    const plain = parseJSON<WithText>((await runWithBoards(args)).result)
    expect(plain.results.every((r) => !("description" in r))).toBe(true)
    const full = parseJSON<WithText>((await runWithBoards([...args, "--with-description"])).result)
    expect(full.results.map((r) => r.title)).toEqual(["Accountant-ERP", "Accountant"])
    for (const r of full.results) expect(r.description?.length ?? 0).toBeGreaterThan(50)
  });

  test("a company no reader detects is reported as no_reader, not dropped", async () => {
    const { result, requests } = await runWithBoards(["search", "--company", ICIMS, "--company", FOODICS]);
    const out = parseJSON<Output>(result);
    expect(out.meta.companies[0]).toEqual({ company: ICIMS, status: "no_reader" });
    expect(out.meta.companies[1]).toMatchObject({ vendor: "workable", status: "ok" });
    expect(requests).toEqual(["https://apply.workable.com/api/v1/widget/accounts/foodics?details=true"]);
  });

  test("a missing board is board_not_found and a failed one is fetch_error", async () => {
    const missing = "https://boards-api.greenhouse.io/v1/boards/gone/jobs?content=true";
    const { result } = await runWithBoards(
      ["search", "--company", "https://boards.greenhouse.io/gone", "--company", FOODICS],
      { status: { [missing]: 404 } },
    );
    expect(parseJSON<Output>(result).meta.companies[0]).toMatchObject({ board: "gone", status: "board_not_found" });

    const failing = "https://apply.workable.com/api/v1/widget/accounts/foodics?details=true";
    const all = await runWithBoards(["search", "--company", FOODICS], { status: { [failing]: 403 } });
    expect(all.result.exitCode).toBe(1);
    expect(errorOf(all.result.stderr).code).toBe("SEARCH_FAILED");
  });

  test("table output lists postings and flags problem companies", async () => {
    const { result } = await runWithBoards(["search", "--company", TAMARA, "--company", ICIMS, "--format", "table"]);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("Collections Team Lead");
    expect(result.stdout).toContain(`! ${ICIMS}: no_reader`);
  });

  test("the default companies file is read from the current directory", async () => {
    const dir = tempDir();
    mkdirSync(join(dir, "profile"));
    writeFileSync(join(dir, "profile/followed_companies.json"), JSON.stringify([{ name: "Foodics", careers_url: FOODICS }]));
    const { result } = await runWithBoards(["search"], { cwd: dir });
    expect(parseJSON<Output>(result).meta.companies).toEqual([
      { company: "Foodics", vendor: "workable", board: "foodics", status: "ok", count: 3 },
    ] as never);
  });
});

describe("SmartRecruiters and Pinpoint boards end to end", () => {
  test("SmartRecruiters is read page by page until totalFound", async () => {
    const { result, requests } = await runWithBoards(["search", "--company", DELIVERY_HERO, "--location", "any"]);
    const out = parseJSON<Output>(result);
    expect(requests).toEqual([
      "https://api.smartrecruiters.com/v1/companies/DeliveryHero/postings?limit=100&offset=0",
      "https://api.smartrecruiters.com/v1/companies/DeliveryHero/postings?limit=100&offset=3",
    ]);
    expect(out.meta.companies[0]).toMatchObject({ vendor: "smartrecruiters", board: "DeliveryHero", status: "ok", count: 5 });
    expect(out.results.map((r) => r.location)).toEqual([
      "Barcelona, Spain",
      "Riyadh, Saudi Arabia",
      "Vienna, Austria (remote)",
      "Singapore",
      "Jeddah, Saudi Arabia",
    ]);
  });

  test("Pinpoint keeps Riyadh and remote postings by default", async () => {
    const { result } = await runWithBoards(["search", "--company", TABBY, "--format", "table"]);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("Senior Analyst, Vendor Management");
    expect(result.stdout).toContain("Belgrade, Remote");
    expect(result.stdout).not.toContain("Dubai");
  });

  test("a 404 from either vendor is board_not_found", async () => {
    const srGone = "https://api.smartrecruiters.com/v1/companies/Gone/postings?limit=100&offset=0";
    const ppGone = "https://gone.pinpointhq.com/postings.json";
    const { result } = await runWithBoards(
      ["search", "--company", "https://jobs.smartrecruiters.com/Gone", "--company", "https://gone.pinpointhq.com/", "--company", TABBY],
      { status: { [srGone]: 404, [ppGone]: 404 } },
    );
    expect(parseJSON<Output>(result).meta.companies.slice(0, 2)).toEqual([
      { company: "https://jobs.smartrecruiters.com/Gone", vendor: "smartrecruiters", board: "Gone", status: "board_not_found" },
      { company: "https://gone.pinpointhq.com/", vendor: "pinpoint", board: "gone", status: "board_not_found" },
    ] as never);
  });
});

describe("Lever and Ashby boards end to end", () => {
  const LEVER = "https://jobs.lever.co/acme";
  const ASHBY = "https://jobs.ashbyhq.com/acme";

  test("both read with one request each, and the default filter keeps the Saudi and remote postings", async () => {
    const { result, requests } = await runWithBoards(["search", "--company", LEVER, "--company", ASHBY]);
    const out = parseJSON<Output>(result);
    expect(requests.sort()).toEqual(["https://api.ashbyhq.com/posting-api/job-board/acme", "https://api.lever.co/v0/postings/acme?mode=json"]);
    expect(out.meta.companies).toEqual([
      { company: LEVER, vendor: "lever", board: "acme", status: "ok", count: 3 },
      { company: ASHBY, vendor: "ashby", board: "acme", status: "ok", count: 3 },
    ] as never);
    expect(out.results.map((r) => `${r.vendor} ${r.title} | ${r.location}`)).toEqual([
      "lever Business Developer, Commercial | Riyadh, Saudi Arabia (on-site)",
      "ashby Business Developer Commercial | Riyadh, Saudi Arabia; Jeddah, Saudi Arabia (on-site)",
      "lever Data Analyst | Amman, Jordan (remote)",
      "lever Product Designer | Dubai; Jeddah (hybrid)",
      "ashby Backend Engineer | Middle East, Jordan (remote)",
    ]);
  });

  test("an EU Lever account reads from the EU host, and a 404 from either vendor is board_not_found", async () => {
    const eu = await runWithBoards(["search", "--company", "https://jobs.eu.lever.co/acme", "--location", "any"]);
    expect(eu.requests).toEqual(["https://api.eu.lever.co/v0/postings/acme?mode=json"]);
    expect(parseJSON<Output>(eu.result).results[0].id).toBe("lever:eu/acme:0f3c2a1e-5b6d-4c7e-8f90-1a2b3c4d5e6f");

    const leverGone = "https://api.lever.co/v0/postings/gone?mode=json";
    const ashbyGone = "https://api.ashbyhq.com/posting-api/job-board/gone";
    const { result } = await runWithBoards(
      ["search", "--company", "https://jobs.lever.co/gone", "--company", "https://jobs.ashbyhq.com/gone", "--company", LEVER],
      { status: { [leverGone]: 404, [ashbyGone]: 404 } },
    );
    expect(parseJSON<Output>(result).meta.companies.slice(0, 2)).toEqual([
      { company: "https://jobs.lever.co/gone", vendor: "lever", board: "gone", status: "board_not_found" },
      { company: "https://jobs.ashbyhq.com/gone", vendor: "ashby", board: "gone", status: "board_not_found" },
    ] as never);
  });

  test("Lever detail calls the single-posting endpoint; Ashby detail finds the job on the board", async () => {
    const lever = await runWithBoards(["detail", "lever:acme:0f3c2a1e-5b6d-4c7e-8f90-1a2b3c4d5e6f", "--format", "plain"]);
    expect(lever.requests).toEqual(["https://api.lever.co/v0/postings/acme/0f3c2a1e-5b6d-4c7e-8f90-1a2b3c4d5e6f?mode=json"]);
    expect(lever.result.stdout).toStartWith("Business Developer, Commercial\nRiyadh, Saudi Arabia (on-site), posted 2026-11-30\nEmployment: full_time");

    const ashby = await runWithBoards(["detail", "ashby:acme:d3bc1ced-3ce4-4086-a050-555055dbb1ff"]);
    expect(parseJSON<{ title: string; description: string }>(ashby.result)).toMatchObject({ title: "Backend Engineer", description: "Build the payments API." });

    const unlisted = await runWithBoards(["detail", "ashby:acme:f0e1d2c3-b4a5-4968-8776-655443322110"]);
    expect(errorOf(unlisted.result.stderr).code).toBe("NOT_FOUND");
  });
});

describe("Breezy, Recruitee, Teamtailor and Rippling boards end to end", () => {
  const CSI = "https://csi-global.breezy.hr/";
  const FAAC = "https://faac-group.breezy.hr/";
  const AZM = "https://azmtalent.recruitee.com/";
  const UNIFONIC = "https://unifonic.recruitee.com/o/senior-software-development-engineer-in-test";
  const SUPERSUB = "https://supersub.teamtailor.com/jobs";
  const FLUIDAI = "https://ats.rippling.com/fluidai-medical-careers/jobs";
  const RIPPLING = "https://ats.rippling.com/en-GB/rippling/jobs";
  const RIP_API = "https://api.rippling.com/platform/api/ats/v1/board";
  const CS_JOB = "83033c4a-5bbe-4dec-b82f-7d49a50d88f6";

  test("each board reads with one request, and the default filter keeps the Saudi and remote postings", async () => {
    const { result, requests } = await runWithBoards(["search", "--company", CSI, "--company", FAAC, "--company", AZM, "--company", UNIFONIC,
      "--company", SUPERSUB, "--company", FLUIDAI, "--company", RIPPLING]);
    const out = parseJSON<Output>(result);
    expect(requests.sort()).toEqual([
      `${RIP_API}/fluidai-medical-careers/jobs`, `${RIP_API}/rippling/jobs`, "https://azmtalent.recruitee.com/api/offers/",
      "https://csi-global.breezy.hr/json", "https://faac-group.breezy.hr/json", "https://supersub.teamtailor.com/jobs.rss?offset=0",
      "https://unifonic.recruitee.com/api/offers/",
    ]);
    expect(out.meta.companies.map((c) => [c.vendor, c.status, c.count])).toEqual([
      ["breezy", "ok", 3], ["breezy", "ok", 3], ["recruitee", "ok", 3], ["recruitee", "ok", 2], ["teamtailor", "ok", 4], ["rippling", "ok", 3], ["rippling", "ok", 2],
    ]);
    expect(out.results.map((r) => `${r.vendor} ${r.title} | ${r.location}`)).toEqual([
      "breezy Administrative Assistant - PWD | Riyadh, Saudi Arabia",
      "breezy Mechanical Technician | Makkah, Saudi Arabia; Riyadh, Saudi Arabia",
      "recruitee BD Growth Associate | Riyadh, Saudi Arabia (hybrid)",
      "breezy Business Development Executive - KSA | Riyadh, Saudi Arabia",
      "breezy Sales Manager - Karnataka | Karnataka, India (remote)",
      "recruitee Enterprise Project Manager | Riyadh, Saudi Arabia (on-site)",
      "teamtailor Senior Category Manager – Sports Equipment & Accessories - Arabic Mandatory (Saudi Arabia) | Jeddah, Saudi Arabia; Riyadh, Saudi Arabia (hybrid)",
      "teamtailor BDR Lead - Middle East & Africa - FinTech SaaS Platform (Lebanon-based) | Beirut, Lebanon (remote)",
      "recruitee Part-Time Arabic Linguist – AI & TTS | Riyadh, Saudi Arabia (on-site)",
      "teamtailor Senior Account Executive — FinTech - Riyadh (Saudi Arabia) - Arabic Speaker | Riyadh, Saudi Arabia",
      "recruitee Senior Software Development Engineer in Test | Cairo, Egypt; Amman, Jordan (remote)",
      // Rippling's list has no dates, so its postings sort last.
      "rippling Customer Success Specialist | Riyadh, Saudi Arabia",
      "rippling Technical Sales Specialist — Healthcare (GCC) | Riyadh, Saudi Arabia",
      "rippling Global Payroll Operations Specialist - UAE | Remote (United Arab Emirates)",
    ]);
  });

  test("Teamtailor reads past its 100-item feed page, and stops when a feed ignores the offset", async () => {
    const paged = await runWithBoards(["search", "--company", "https://acme.teamtailor.com/", "--location", "any"]);
    expect(paged.requests).toEqual(["https://acme.teamtailor.com/jobs.rss?offset=0", "https://acme.teamtailor.com/jobs.rss?offset=100"]);
    expect(parseJSON<Output>(paged.result).meta.companies[0]).toMatchObject({ status: "ok", count: 102 });

    const stuck = await runWithBoards(["search", "--company", "https://stuck.teamtailor.com/", "--location", "any"]);
    expect(stuck.requests).toEqual(["https://stuck.teamtailor.com/jobs.rss?offset=0", "https://stuck.teamtailor.com/jobs.rss?offset=100"]);
    expect(parseJSON<Output>(stuck.result).meta.companies[0]).toMatchObject({ status: "ok", count: 100 });
  });

  test("a 404 from any of the four is board_not_found", async () => {
    const gone = {
      "https://gone.breezy.hr/json": 404,
      "https://gone.recruitee.com/api/offers/": 404,
      "https://gone.teamtailor.com/jobs.rss?offset=0": 404,
      [`${RIP_API}/gone/jobs`]: 404,
    };
    const { result } = await runWithBoards(
      ["search", "--company", "https://gone.breezy.hr/", "--company", "https://gone.recruitee.com/", "--company", "https://gone.teamtailor.com/jobs",
        "--company", "https://ats.rippling.com/gone/jobs", "--company", CSI],
      { status: gone },
    );
    expect(parseJSON<Output>(result).meta.companies.slice(0, 4).map((c) => [c.vendor, c.status])).toEqual([
      ["breezy", "board_not_found"], ["recruitee", "board_not_found"], ["teamtailor", "board_not_found"], ["rippling", "board_not_found"],
    ]);
  });

  test("detail reads each posting's text: Breezy from its page, Recruitee and Rippling from their job endpoints, Teamtailor from its feed", async () => {
    const breezy = await runWithBoards(["detail", "breezy:csi-global:da36110ddcec", "--format", "plain"]);
    expect(breezy.requests).toEqual(["https://csi-global.breezy.hr/json", "https://csi-global.breezy.hr/p/da36110ddcec"]);
    expect(breezy.result.stdout).toStartWith("Administrative Assistant - PWD\nCSI Global in Riyadh, Saudi Arabia, posted 2026-12-01\nEmployment: full_time\n\nPosition: Administrative Assistant (PWD)");

    const recruitee = await runWithBoards(["detail", "recruitee:azmtalent:2805583", "--format", "plain"]);
    expect(recruitee.requests).toEqual(["https://azmtalent.recruitee.com/api/offers/2805583"]);
    expect(recruitee.result.stdout).toStartWith("BD Growth Associate\nSaudi AZM in Riyadh, Saudi Arabia (hybrid), posted 2026-11-02\nEmployment: full_time\n\n1. Primary Core Responsibilities");

    const teamtailor = await runWithBoards(["detail", "teamtailor:supersub:7967446"]);
    expect(teamtailor.requests).toEqual(["https://supersub.teamtailor.com/jobs.rss?offset=0"]);
    expect(parseJSON<{ title: string; description: string }>(teamtailor.result).description).toContain("core early commercial hire based in Riyadh");

    const rippling = await runWithBoards(["detail", `rippling:fluidai-medical-careers:${CS_JOB}`, "--format", "plain"]);
    expect(rippling.requests).toEqual([`${RIP_API}/fluidai-medical-careers/jobs/${CS_JOB}`]);
    expect(rippling.result.stdout).toStartWith("Customer Success Specialist\nNERv Technology Inc. D.B.A. FluidAI Medical in Riyadh, Saudi Arabia, posted 2026-05-27\nEmployment: full_time");
  });

  test("a closed posting is NOT_FOUND for each of the four", async () => {
    const closed = { "https://azmtalent.recruitee.com/api/offers/1": 404, [`${RIP_API}/fluidai-medical-careers/jobs/00000000-0000-0000-0000-000000000000`]: 404 };
    for (const id of ["breezy:csi-global:000000000000", "recruitee:azmtalent:1", "teamtailor:supersub:1",
      "rippling:fluidai-medical-careers:00000000-0000-0000-0000-000000000000"]) {
      const { result } = await runWithBoards(["detail", id], { status: closed });
      expect(errorOf(result.stderr).code).toBe("NOT_FOUND");
    }
  });
});

describe("SuccessFactors career sites end to end", () => {
  const STC = "https://careers.stc.com.sa/?company=stc";
  const STC_PAGE1 = "https://careers.stc.com.sa/search/?q=&locationsearch=&locale=en_US&startrow=0";

  test("search pages are read by startrow until the results total, the board id carries host and company", async () => {
    const { result, requests } = await runWithBoards(["search", "--company", STC, "--format", "table", "--limit", "2"]);
    expect(result.exitCode).toBe(0);
    expect(requests).toEqual([STC_PAGE1, "https://careers.stc.com.sa/search/?q=&locationsearch=&locale=en_US&startrow=3"]);
    expect(result.stdout).toContain("Media Analyst");
    expect(result.stdout).toContain("Saudi Arabia");
    expect(result.stdout).toContain("successfactors:careers.stc.com.sa/stc:857466323");
    expect(result.stdout).not.toContain("Pre-Sales and Bidding Expert");
  });

  test("a results label with no total does not cut the list at its first page", async () => {
    const { result, requests } = await runWithBoards(["search", "--company", "https://careers.nototal.example/?company=stc", "-q", "", "--location", "any", "--format", "json"]);
    expect(result.exitCode).toBe(0);
    const out = parseJSON<Output>(result);
    expect(out.meta.companies[0]).toMatchObject({ status: "ok", count: 5 });
    expect(requests.map((u) => u.slice(-10))).toEqual(["startrow=0", "startrow=3", "startrow=5"]);
  });

  test("a 404 search page is board_not_found and a company id the site does not serve is fetch_error", async () => {
    const gone = "https://careers.example.com/search/?q=&locationsearch=&locale=en_US&startrow=0";
    const { result } = await runWithBoards(
      ["search", "--company", "https://careers.example.com/?company=gone", "--company", "https://careers.stc.com.sa/?company=wrong", "--company", STC],
      { status: { [gone]: 404 } },
    );
    const [missing, wrong] = parseJSON<Output>(result).meta.companies;
    expect(missing).toEqual({ company: "https://careers.example.com/?company=gone", vendor: "successfactors", board: "careers.example.com/gone", status: "board_not_found" } as never);
    expect(wrong).toMatchObject({ status: "fetch_error", error: 'careers.stc.com.sa serves SuccessFactors company "stc", not "wrong"; use ?company=stc' });
  });

  test("detail reads the posting page", async () => {
    const { result, requests } = await runWithBoards(["detail", "successfactors:careers.stc.com.sa/stc:857465923", "--format", "plain"]);
    expect(result.exitCode).toBe(0);
    expect(requests).toEqual(["https://careers.stc.com.sa/job/-/857465923/"]);
    expect(result.stdout).toStartWith("Media Analyst\nstc in Saudi Arabia, posted 2026-11-28\n\nJob Purpose\n");
    expect(result.stdout).toContain("URL: https://careers.stc.com.sa/job/Media-Analyst/857465923/");
  });

  test("a job that has closed is NOT_FOUND, and a board id with a path is BAD_ID", async () => {
    // The live site redirects a closed job to /errorpage/, which robots.txt disallows; it is not followed. A redirect
    // alone proves nothing, so the board is read: a job it no longer lists has closed.
    const closedUrl = "https://careers.stc.com.sa/job/-/999999999/";
    const closed = await runWithBoards(["detail", "successfactors:careers.stc.com.sa/stc:999999999"], { status: { [closedUrl]: 302 } });
    expect(closed.requests[0]).toBe(closedUrl);
    expect(closed.requests.slice(1).every((url) => url.startsWith("https://careers.stc.com.sa/search/"))).toBe(true);
    expect(closed.result.exitCode).toBe(1);
    expect(errorOf(closed.result.stderr).code).toBe("NOT_FOUND");
    // A redirected job the board still lists has not closed: the read failed.
    const listedUrl = "https://careers.stc.com.sa/job/-/857465923/";
    const listed = await runWithBoards(["detail", "successfactors:careers.stc.com.sa/stc:857465923"], { status: { [listedUrl]: 302 } });
    expect(listed.result.exitCode).toBe(1);
    expect(errorOf(listed.result.stderr).code).toBe("DETAIL_FAILED");
    for (const id of ["successfactors:careers.stc.com.sa/../x:1", "successfactors:careers.stc.com.sa/stc/x:1", "successfactors:careers.stc.com.sa:1"]) {
      const bad = await runCLI(["detail", id]);
      expect(errorOf(bad.stderr).code).toBe("BAD_ID");
    }
  });
});

describe("Oracle Recruiting Cloud sites end to end", () => {
  const MOBILY = "https://careers.mobily.com.sa/hcmUI/CandidateExperience/en/sites/CX_4002";
  const ORACLE = "https://eeho.fa.us2.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_45001/";
  const list = (host: string, site: string, offset: number) =>
    `https://${host}/hcmRestApi/resources/latest/recruitingCEJobRequisitions?onlyData=true&expand=requisitionList.secondaryLocations&finder=findReqs;siteNumber=${site},limit=200,offset=${offset},sortBy=POSTING_DATES_DESC`;

  test("a site is read by offset until its total, and the default filter keeps the Saudi postings", async () => {
    const { result, requests } = await runWithBoards(["search", "--company", ORACLE, "--company", MOBILY]);
    const out = parseJSON<Output>(result);
    expect(requests.sort()).toEqual([
      list("careers.mobily.com.sa", "CX_4002", 0),
      list("eeho.fa.us2.oraclecloud.com", "CX_45001", 0),
      list("eeho.fa.us2.oraclecloud.com", "CX_45001", 3),
    ]);
    expect(out.meta.companies).toEqual([
      { company: ORACLE, vendor: "oracle", board: "eeho.fa.us2.oraclecloud.com/CX_45001", status: "ok", count: 5 },
      { company: MOBILY, vendor: "oracle", board: "careers.mobily.com.sa/CX_4002", status: "ok", count: 2 },
    ] as never);
    expect(out.results.map((r) => [r.title, r.location])).toEqual([
      ["Account Cloud Engineer", "RIYADH, Saudi Arabia"],
      ["COOP Trainee", "Saudi Arabia"],
      ["Elite Program", "Riyadh, Central, Saudi Arabia"],
    ]);
  });

  test("a 404 is board_not_found", async () => {
    const gone = list("careers.example.com", "CX_1", 0);
    const { result } = await runWithBoards(
      ["search", "--company", "https://careers.example.com/hcmUI/CandidateExperience/en/sites/CX_1", "--company", MOBILY],
      { status: { [gone]: 404 } },
    );
    expect(parseJSON<Output>(result).meta.companies[0]).toMatchObject({ vendor: "oracle", board: "careers.example.com/CX_1", status: "board_not_found" });
  });

  test("detail reads the details resource, and an id it does not hold is NOT_FOUND", async () => {
    const { result, requests } = await runWithBoards(["detail", "oracle:careers.mobily.com.sa/CX_4002:2105", "--format", "plain"]);
    expect(result.exitCode).toBe(0);
    expect(requests).toEqual([
      "https://careers.mobily.com.sa/hcmRestApi/resources/latest/recruitingCEJobRequisitionDetails?onlyData=true&expand=secondaryLocations&finder=ById;Id=%222105%22,siteNumber=CX_4002",
    ]);
    expect(result.stdout).toStartWith("Elite Program\nRiyadh, Central, Saudi Arabia, posted 2026-11-10\nEmployment: full_time\n\nElite Program\n");
    expect(result.stdout).toContain("URL: https://careers.mobily.com.sa/hcmUI/CandidateExperience/en/sites/CX_4002/job/2105");

    // The live resource answers an unknown id with 200 and an empty items list.
    const unknownUrl = "https://careers.mobily.com.sa/hcmRestApi/resources/latest/recruitingCEJobRequisitionDetails?onlyData=true&expand=secondaryLocations&finder=ById;Id=%229999999%22,siteNumber=CX_4002";
    const unknown = await runWithBoards(["detail", "oracle:careers.mobily.com.sa/CX_4002:9999999"], { status: { [unknownUrl]: 200 } });
    expect(unknown.result.exitCode).toBe(1);
    expect(errorOf(unknown.result.stderr).code).toBe("NOT_FOUND");
    for (const id of ["oracle:careers.mobily.com.sa/../x:1", "oracle:careers.mobily.com.sa/opportunities:1"]) {
      expect(errorOf((await runCLI(["detail", id])).stderr).code).toBe("BAD_ID");
    }
  });
});

describe("Workday career sites end to end", () => {
  const HOST = "wd3.myworkdaysite.com";
  const YOKOGAWA = `https://${HOST}/recruiting/yokogawa/yokogawa-career-site`;
  const YOKOGAWA_BOARD = `${HOST}/yokogawa/yokogawa-career-site`;
  const SAUDI = { locationCountry: [WD_SA, WD_SA_AR] };
  const yoko = (facets: Record<string, string[]>, offset: number) => workdaySearch(HOST, "yokogawa", "yokogawa-career-site", facets, offset);
  const acme = (facets: Record<string, string[]>) => workdaySearch("acme.wd3.myworkdayjobs.com", "acme", "careers", facets, 0);
  type Row = Output["results"][number];

  const utcDay = (daysAgo: number, from = new Date()) => new Date(from.getTime() - daysAgo * 86400000).toISOString().slice(0, 10);
  /** The date a relative `postedOn` resolves to, allowing for the run crossing UTC midnight. */
  const expectDate = (actual: string, daysAgo: number, before: Date) => expect([utcDay(daysAgo, before), utcDay(daysAgo)]).toContain(actual);

  test("a site-domain portal is read for its Saudi Arabia value, page by page, and the app's whole-board arguments keep the rest of the Saudi list", async () => {
    const before = new Date();
    const { result, requests } = await runWithBoards(["search", "--company", YOKOGAWA, "-q", "", "--location", "any", "--with-description"]);
    const out = parseJSON<Output & { results: (Row & { description: string | null })[] }>(result);
    // The first page is read unfiltered for its facets, then the Saudi Arabia ids (English and Arabic) are applied.
    expect(requests).toEqual([yoko({}, 0), yoko(SAUDI, 0), yoko(SAUDI, 2)]);
    expect(out.meta.companies).toEqual([{ company: YOKOGAWA, vendor: "workday", board: YOKOGAWA_BOARD, status: "ok", count: 3 }] as never);
    const byId = new Map(out.results.map((r) => [r.job_id, r]));
    expect([...byId.keys()].sort()).toEqual(["R-100045", "R-100198", "R-100234"]);
    expect(byId.get("R-100234")).toMatchObject({
      id: `workday:${YOKOGAWA_BOARD}:R-100234`,
      title: "Instrumentation Engineer",
      location: "Riyadh, Saudi Arabia",
      url: `${YOKOGAWA}/job/Riyadh/Instrumentation-Engineer_R-100234`,
      vendor: "workday",
      description: null,
    });
    expectDate(byId.get("R-100234")!.date, 0, before);
    expectDate(byId.get("R-100045")!.date, 3, before);
    expectDate(byId.get("R-100198")!.date, 30, before);
  });

  test("a portal link that filters on another facet keeps it and adds Saudi Arabia, and tracking parameters are not filters", async () => {
    const link = `${YOKOGAWA}?jobFamilyGroup=${WD_FAMILY}&utm_source=newsletter&source=LinkedIn`;
    const { result, requests } = await runWithBoards(["search", "--company", link, "--location", "any"]);
    const family = { jobFamilyGroup: [WD_FAMILY] };
    expect(requests).toEqual([yoko(family, 0), yoko({ ...family, ...SAUDI }, 0), yoko({ ...family, ...SAUDI }, 2)]);
    expect(parseJSON<Output>(result).meta.companies[0]).toMatchObject({ board: `${YOKOGAWA_BOARD}?jobFamilyGroup=${WD_FAMILY}`, status: "ok", count: 3 });
  });

  test("a jobs-domain portal link that already picks a country is read with it and nothing is added", async () => {
    const link = `https://acme.wd3.myworkdayjobs.com/en-US/careers?locationCountry=${WD_UAE}`;
    const { result, requests } = await runWithBoards(["search", "--company", link, "--location", "any"]);
    expect(requests).toEqual([acme({ locationCountry: [WD_UAE] })]);
    const out = parseJSON<Output>(result);
    expect(out.meta.companies[0]).toMatchObject({ board: `acme.wd3.myworkdayjobs.com/acme/careers?locationCountry=${WD_UAE}`, status: "ok", count: 1 });
    expect(out.results.map((r) => [r.id, r.location, r.url])).toEqual([
      ["workday:acme.wd3.myworkdayjobs.com/acme/careers:JR-2001", "Dubai, United Arab Emirates", "https://acme.wd3.myworkdayjobs.com/careers/job/Dubai/Data-Analyst_JR-2001"],
    ]);
  });

  test("a portal with no country facet is read whole, and the CLI's default place filter keeps the Saudi job", async () => {
    const link = "https://acme.wd3.myworkdayjobs.com/careers";
    const all = await runWithBoards(["search", "--company", link, "--location", "any"]);
    expect(all.requests).toEqual([acme({})]);
    expect(parseJSON<Output>(all.result).results.map((r) => r.job_id).sort()).toEqual(["JR-2001", "JR-2002", "JR-2003"]);
    const saudi = await runWithBoards(["search", "--company", link]);
    expect(parseJSON<Output>(saudi.result).results.map((r) => r.job_id)).toEqual(["JR-2002"]);
  });

  test("a portal whose country facet has no Saudi value reads as an empty board after one request", async () => {
    const { result, requests } = await runWithBoards(["search", "--company", "https://globex.wd1.myworkdayjobs.com/External", "--location", "any"]);
    expect(requests).toEqual([workdaySearch("globex.wd1.myworkdayjobs.com", "globex", "External", {}, 0)]);
    expect(parseJSON<Output>(result).meta.companies[0]).toMatchObject({ vendor: "workday", status: "ok", count: 0 });
  });

  test("a 404 on the first page is board_not_found", async () => {
    const gone = workdaySearch(HOST, "gone", "site", {}, 0);
    const { result } = await runWithBoards(["search", "--company", `https://${HOST}/recruiting/gone/site`], { status: { [gone]: 404 } });
    expect(parseJSON<Output>(result).meta.companies[0]).toMatchObject({ vendor: "workday", status: "board_not_found" });
  });

  test("detail finds the job's path by searching for its id, then reads the job endpoint", async () => {
    const { result, requests } = await runWithBoards(["detail", `workday:${YOKOGAWA_BOARD}:R-100234`, "--format", "plain"]);
    expect(result.exitCode).toBe(0);
    expect(requests).toEqual([
      workdaySearch(HOST, "yokogawa", "yokogawa-career-site", {}, 0, "R-100234"),
      `https://${HOST}/wday/cxs/yokogawa/yokogawa-career-site/job/Riyadh/Instrumentation-Engineer_R-100234`,
    ]);
    expect(result.stdout).toStartWith("Instrumentation Engineer\nSample Employer in Riyadh, Saudi Arabia; Jubail, Saudi Arabia, posted 2026-12-04\nEmployment: full_time\n\nAbout the role\n");
    expect(result.stdout).toContain("Calibrate field devices");
    expect(result.stdout).not.toContain("Hidden line");
    expect(result.stdout).toContain(`URL: ${YOKOGAWA}/job/Riyadh/Instrumentation-Engineer_R-100234`);
  });

  test("an id the board does not hold is NOT_FOUND, after the id search and a read of the whole board", async () => {
    const { result, requests } = await runWithBoards(["detail", `workday:${YOKOGAWA_BOARD}:R-999999`]);
    expect(requests).toEqual([
      workdaySearch(HOST, "yokogawa", "yokogawa-career-site", {}, 0, "R-999999"),
      yoko({}, 0),
      yoko({}, 3),
    ]);
    expect(result.exitCode).toBe(1);
    expect(errorOf(result.stderr).code).toBe("NOT_FOUND");
  });

  test("a detail id whose board is not a Workday host is BAD_ID, so an id cannot aim the CLI elsewhere", async () => {
    for (const id of [
      "workday:evil.example/yokogawa/site:R-1",
      `workday:${HOST}/../x/y:R-1`,
      `workday:${HOST}/yokogawa:R-1`,
      `workday:${YOKOGAWA_BOARD}?locationCountry=${WD_SA}:R-1`,
    ]) {
      expect(errorOf((await runCLI(["detail", id])).stderr).code).toBe("BAD_ID");
    }
  });
});

describe("detail end to end", () => {
  test("Greenhouse detail calls the single-job endpoint", async () => {
    const { result, requests } = await runWithBoards(["detail", "greenhouse:tamara:5047640101"]);
    const job = parseJSON<{ title: string; description: string }>(result);
    expect(requests).toEqual(["https://boards-api.greenhouse.io/v1/boards/tamara/jobs/5047640101"]);
    expect(job.title).toBe("Collections Team Lead");
    expect(job.description).toContain("Lead and manage a team");
  });

  test("Workable detail finds the posting in the board listing", async () => {
    const { result } = await runWithBoards(["detail", "workable:foodics:C479F570CF", "--format", "plain"]);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toStartWith("Junior AI Forward Engineer, Foodics Online\nFoodics in Amman, Jordan (remote)");
    expect(result.stdout).toContain("URL: https://apply.workable.com/foodics/j/C479F570CF/");
  });

  test("SmartRecruiters detail calls the single-posting endpoint", async () => {
    const { result, requests } = await runWithBoards(["detail", "smartrecruiters:DeliveryHero:744000163825005", "--format", "plain"]);
    expect(result.exitCode).toBe(0);
    expect(requests).toEqual(["https://api.smartrecruiters.com/v1/companies/DeliveryHero/postings/744000163825005"]);
    expect(result.stdout).toStartWith("Marketing Communications Specialist\nDelivery Hero in Riyadh, Saudi Arabia, posted 2026-11-26");
    expect(result.stdout).toContain("Job Description\nMarketing Communication");
    expect(result.stdout).toContain("URL: https://jobs.smartrecruiters.com/DeliveryHero/744000163825005-marketing-communications-specialist");
  });

  test("Pinpoint detail finds the posting in the feed", async () => {
    const { result, requests } = await runWithBoards(["detail", "pinpoint:tabby:541833"]);
    const job = parseJSON<{ title: string; url: string; description: string }>(result);
    expect(requests).toEqual(["https://tabby.pinpointhq.com/postings.json"]);
    expect(job.title).toBe("Senior Analyst, Vendor Management");
    expect(job.url).toBe("https://tabby.pinpointhq.com/en/postings/c68f0e5e-0f9d-4700-a940-68897bb4ce9c");
  });

  test("an unknown posting exits 1 with NOT_FOUND", async () => {
    const { result } = await runWithBoards(["detail", "workable:foodics:NOPE"]);
    expect(result.exitCode).toBe(1);
    expect(errorOf(result.stderr).code).toBe("NOT_FOUND");
  });
});

describe("argument errors exit 1 with a JSON error on stderr", () => {
  const cases: [string, string[], string][] = [
    ["a bogus flag", ["search", "--bogus", "x", "--company", TAMARA], "UNKNOWN_FLAG"],
    ["a fractional --jobage", ["search", "--jobage", "0.5", "--company", TAMARA], "BAD_ARG"],
    ["a bad --format", ["search", "--format", "xml", "--company", TAMARA], "BAD_ARG"],
    ["a repeated --limit", ["search", "--limit", "1", "--limit", "2", "--company", TAMARA], "BAD_ARG"],
    ["--company with --companies", ["search", "--company", TAMARA, "--companies", EXAMPLE], "CONFLICTING_FLAGS"],
    ["a missing --companies file", ["search", "--companies", "nope.json"], "FILE_NOT_FOUND"],
    ["a detail id that is not from search", ["detail", "5047640101"], "BAD_ID"],
    ["a detail id with a path in the board", ["detail", "greenhouse:../x:1"], "BAD_ID"],
    ["an unknown command", ["list"], "BAD_CMD"],
  ];
  for (const [name, args, code] of cases) {
    test(name, async () => {
      const result = await runCLI(args);
      expect(result.exitCode).toBe(1);
      expect(result.stdout).toBe("");
      expect(errorOf(result.stderr).code).toBe(code);
    });
  }

  test("no companies file and no flags explains how to add one", async () => {
    const result = await runCLI(["search", "-q", "engineer"], undefined, tempDir());
    expect(result.exitCode).toBe(1);
    const err = errorOf(result.stderr);
    expect(err.code).toBe("NO_COMPANIES");
    expect(err.error).toContain("profile/followed_companies.json");
    expect(err.error).toContain("--company");
  });

  test("a company followed on LinkedIn alone (linkedin_only, no careers_url) is left out, not rejected", async () => {
    const dir = tempDir();
    mkdirSync(join(dir, "profile"));
    writeFileSync(
      join(dir, "profile/followed_companies.json"),
      JSON.stringify([{ name: "Barq", linkedin_only: true }, { name: "Foodics", careers_url: FOODICS }]),
    );
    const { result } = await runWithBoards(["search"], { cwd: dir });
    expect(parseJSON<Output>(result).meta.companies).toEqual([
      { company: "Foodics", vendor: "workable", board: "foodics", status: "ok", count: 3 },
    ] as never);
  });

  test("a companies file entry without careers_url is rejected", async () => {
    const file = join(tempDir(), "c.json");
    writeFileSync(file, JSON.stringify([{ name: "X" }]));
    const result = await runCLI(["search", "--companies", file]);
    expect(errorOf(result.stderr).code).toBe("BAD_COMPANIES");
  });
});

describe("Eightfold sites end to end", () => {
  const WORLEY = "https://jobs.worley.com/careers?domain=worley.com";
  const SEARCH = "https://jobs.worley.com/api/pcsx/search?domain=worley.com&query=&start=0&sort_by=timestamp";

  test("a whole board is read, and the default filter keeps the Saudi role", async () => {
    const { result, requests } = await runWithBoards(["search", "--company", WORLEY]);
    const out = parseJSON<Output>(result);
    expect(requests).toEqual([SEARCH]);
    expect(out.meta.companies[0]).toMatchObject({ vendor: "eightfold", board: "jobs.worley.com/worley.com", status: "ok", count: 3 });
    expect(out.results.map((r) => r.title)).toEqual(["Project Engineer"]);
  });

  test("with places, a board that fits its first page is read whole, and a many-office role keeps the offices in them", async () => {
    const { result, requests } = await runWithBoards(["search", "--company", WORLEY, "--location", "any", "--place", "Dammam", "--place", "Saudi Arabia"]);
    const out = parseJSON<Output>(result);
    expect(requests).toEqual([SEARCH]);
    expect(out.meta.companies[0]).toMatchObject({ status: "ok", count: 3, places: "whole" });
    expect(out.meta.companies[0]).not.toHaveProperty("board_total");
    expect(out.results.find((r) => r.title === "Project Engineer")?.location).toBe("SA - WAS Site - Maaden Phosphate, Saudi Arabia");
  });

  test("detail returns the position, and an unknown one is NOT_FOUND", async () => {
    const { result } = await runWithBoards(["detail", "eightfold:jobs.worley.com/worley.com:1133917376272", "--format", "plain"]);
    expect(result.stdout).toContain("Project Engineer");
    const missing = await runWithBoards(["detail", "eightfold:jobs.worley.com/worley.com:42"], {
      status: { "https://jobs.worley.com/api/pcsx/position_details?position_id=42&domain=worley.com": 404 },
    });
    expect(errorOf(missing.result.stderr).code).toBe("NOT_FOUND");
  });
});

describe("Elevatus portals end to end", () => {
  const PORTAL = `https://careers.acmebank.example/jobs?company_uuid=${ELEVATUS_COMPANY}`;
  const API = "https://dammam-core-api.elevatus.io/api/v1";

  test("the portal names its API host, every page is read with the company, and the default filter keeps them all", async () => {
    const { result, requests } = await runWithBoards(["search", "--company", PORTAL]);
    const out = parseJSON<Output>(result);
    expect(requests).toEqual([
      "https://careers.acmebank.example/jobs",
      "https://careers.acmebank.example/_next/static/chunks/pages/_app-4f2a9c1d7e3b5a60.js",
      `${API}/jobs?category_uuid=&limit=20&page=0`,
      `${API}/jobs?category_uuid=&limit=20&page=1`,
    ]);
    expect(out.meta.companies[0]).toMatchObject({ vendor: "elevatus", board: `careers.acmebank.example/${ELEVATUS_COMPANY}`, status: "ok", count: 3 });
    expect(out.results.map((r) => [r.title, r.location, r.company])).toEqual([
      ["Retail Operations Specialist", null, "Acme Bank"],
      ["Senior Auditor", "Riyadh", "Acme Bank"],
      ["Credit Risk Analyst", "Jeddah", "Acme Bank"],
    ]);
  });

  test("a page that names another company is an error naming it", async () => {
    const other = PORTAL.replace(ELEVATUS_COMPANY, "11111111-2222-4333-8444-555555555555");
    const { result, requests } = await runWithBoards(["search", "--company", other]);
    expect(requests).toEqual(["https://careers.acmebank.example/jobs"]);
    expect(errorOf(result.stderr)).toMatchObject({ code: "SEARCH_FAILED" });
    expect(errorOf(result.stderr).error).toContain(`company_uuid=${ELEVATUS_COMPANY}`);
  });

  test("detail reads one job by its address, and a closed one is NOT_FOUND", async () => {
    const id = `elevatus:careers.acmebank.example/${ELEVATUS_COMPANY}`;
    const { result } = await runWithBoards(["detail", `${id}:senior-auditor-1784000002`, "--format", "plain"]);
    expect(result.stdout).toContain("Support technology audits.");
    const missing = await runWithBoards(["detail", `${id}:gone-1`], { status: { [`${API}/jobs/uri?uri=gone-1`]: 404 } });
    expect(errorOf(missing.result.stderr).code).toBe("NOT_FOUND");
  });
});
