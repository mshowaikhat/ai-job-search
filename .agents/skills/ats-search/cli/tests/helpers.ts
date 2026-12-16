import { join } from "path";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";

const CLI_PATH = join(import.meta.dir, "../src/cli.ts");
const NO_NETWORK = join(import.meta.dir, "no-network.ts");
export const FIXTURES = join(import.meta.dir, "fixtures");

export interface CLIResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

export async function runCLI(args: string[], preload = NO_NETWORK, cwd?: string): Promise<CLIResult> {
  const proc = Bun.spawn([process.execPath, "run", "--preload", preload, CLI_PATH, ...args], {
    stdout: "pipe",
    stderr: "pipe",
    cwd,
  });

  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);

  return { stdout: stdout.trim(), stderr: stderr.trim(), exitCode };
}

/** The key of a POST in BOARD_FIXTURES and in the request log: the method, the URL and the exact JSON body. */
export const post = (url: string, body: unknown) => `POST ${url} ${JSON.stringify(body)}`;

const WD = (host: string, tenant: string, site: string) => `https://${host}/wday/cxs/${tenant}/${site}`;
/** A Workday search request: the body the reader sends for one page. */
export const workdaySearch = (host: string, tenant: string, site: string, appliedFacets: Record<string, string[]>, offset: number, searchText = "") =>
  post(`${WD(host, tenant, site)}/jobs`, { appliedFacets, limit: 20, offset, searchText });

// Ids Workday would give the Saudi Arabia (English and Arabic), Japan and UAE values of a country facet.
export const WD_SA = "c1b6a6e0f4d34d3a9a1f0b7d2e5c8a41";
export const WD_SA_AR = "d2c7b7f105e45e4baa2a1c8e3f6d9b52";
export const WD_UAE = "e3d8c8a216f56f5cbb3b2d9f4a7eac63";
export const WD_FAMILY = "f4e9d9b327a670adcc4c3eaa5b8fbd74";
const YOKO = ["wd3.myworkdaysite.com", "yokogawa", "yokogawa-career-site"] as const;
const SAUDI = { locationCountry: [WD_SA, WD_SA_AR] };

/** The vendor endpoints the CLI may call in tests, each served from a saved response. */
// Elevatus: the career portal's own page, the script that names its API host, then the API, which answers only with the
// portal's company in an Accept-Company header (the loopback server answers 406 without it, as the API does).
const ELEVATUS = "careers.acmebank.example";
export const ELEVATUS_COMPANY = "0b8f6d2e-3c41-4a5b-9e7d-1f2a3b4c5d6e";
const ELEVATUS_API = "https://dammam-core-api.elevatus.io/api/v1";

export const BOARD_FIXTURES: Record<string, string> = {
  [`https://${ELEVATUS}/jobs`]: "elevatus-acme-portal.html",
  [`https://${ELEVATUS}/_next/static/chunks/pages/_app-4f2a9c1d7e3b5a60.js`]: "elevatus-acme-app.js",
  [`${ELEVATUS_API}/jobs?category_uuid=&limit=20&page=0`]: "elevatus-acme-jobs-page0.json",
  [`${ELEVATUS_API}/jobs?category_uuid=&limit=20&page=1`]: "elevatus-acme-jobs-page1.json",
  [`${ELEVATUS_API}/jobs/uri?uri=senior-auditor-1784000002`]: "elevatus-acme-job.json",
  // Workday: a POST search per page. Yokogawa's board has 5 jobs, 3 of them in Saudi Arabia; the
  // unfiltered read is 3 + 2 and the Saudi one 2 + 1 (the later page states no total, as Workday does).
  [workdaySearch(...YOKO, {}, 0)]: "workday-yokogawa-page1.json",
  [workdaySearch(...YOKO, {}, 3)]: "workday-yokogawa-page2.json",
  [workdaySearch(...YOKO, SAUDI, 0)]: "workday-yokogawa-saudi-page1.json",
  [workdaySearch(...YOKO, SAUDI, 2)]: "workday-yokogawa-saudi-page2.json",
  // A portal link that already filters on another facet: read with it, then with Saudi Arabia added.
  [workdaySearch(...YOKO, { jobFamilyGroup: [WD_FAMILY] }, 0)]: "workday-yokogawa-page1.json",
  [workdaySearch(...YOKO, { jobFamilyGroup: [WD_FAMILY], ...SAUDI }, 0)]: "workday-yokogawa-saudi-page1.json",
  [workdaySearch(...YOKO, { jobFamilyGroup: [WD_FAMILY], ...SAUDI }, 2)]: "workday-yokogawa-saudi-page2.json",
  // The id search `detail` makes first, and the job's own endpoint.
  [workdaySearch(...YOKO, {}, 0, "R-100234")]: "workday-yokogawa-id-search.json",
  [workdaySearch(...YOKO, {}, 0, "R-999999")]: "workday-yokogawa-id-search-none.json",
  [`${WD(...YOKO)}/job/Riyadh/Instrumentation-Engineer_R-100234`]: "workday-yokogawa-job.json",
  // A portal with no country facet, one already filtered to the UAE, and one with no Saudi value.
  [workdaySearch("acme.wd3.myworkdayjobs.com", "acme", "careers", {}, 0)]: "workday-acme-page1.json",
  [workdaySearch("acme.wd3.myworkdayjobs.com", "acme", "careers", { locationCountry: [WD_UAE] }, 0)]: "workday-acme-uae-page1.json",
  [workdaySearch("globex.wd1.myworkdayjobs.com", "globex", "External", {}, 0)]: "workday-globex-page1.json",
  "https://boards-api.greenhouse.io/v1/boards/tamara/jobs?content=true": "greenhouse-tamara-jobs.json",
  "https://boards-api.greenhouse.io/v1/boards/tamara/jobs/5047640101": "greenhouse-tamara-job.json",
  "https://apply.workable.com/api/v1/widget/accounts/foodics?details=true": "workable-foodics.json",
  "https://api.smartrecruiters.com/v1/companies/DeliveryHero/postings?limit=100&offset=0": "smartrecruiters-deliveryhero-page1.json",
  "https://api.smartrecruiters.com/v1/companies/DeliveryHero/postings?limit=100&offset=3": "smartrecruiters-deliveryhero-page2.json",
  "https://api.smartrecruiters.com/v1/companies/DeliveryHero/postings/744000163825005": "smartrecruiters-deliveryhero-job.json",
  "https://tabby.pinpointhq.com/postings.json": "pinpoint-tabby.json",
  "https://api.lever.co/v0/postings/acme?mode=json": "lever-acme.json",
  "https://api.lever.co/v0/postings/acme/0f3c2a1e-5b6d-4c7e-8f90-1a2b3c4d5e6f?mode=json": "lever-acme-job.json",
  "https://api.eu.lever.co/v0/postings/acme?mode=json": "lever-acme.json",
  "https://api.ashbyhq.com/posting-api/job-board/acme": "ashby-acme.json",
  "https://csi-global.breezy.hr/json": "breezy-csi-global.json",
  "https://csi-global.breezy.hr/p/da36110ddcec": "breezy-csi-global-job.html",
  "https://faac-group.breezy.hr/json": "breezy-faac-group.json",
  "https://azmtalent.recruitee.com/api/offers/": "recruitee-azmtalent.json",
  "https://azmtalent.recruitee.com/api/offers/2805583": "recruitee-azmtalent-job.json",
  "https://unifonic.recruitee.com/api/offers/": "recruitee-unifonic.json",
  "https://supersub.teamtailor.com/jobs.rss?offset=0": "teamtailor-supersub.rss",
  // Teamtailor pages its feed 100 items at a time: a full first page, then the rest. A site
  // whose feed ignored the offset would serve the first page again; the reader stops there.
  "https://acme.teamtailor.com/jobs.rss?offset=0": "teamtailor-acme-page1.rss",
  "https://acme.teamtailor.com/jobs.rss?offset=100": "teamtailor-acme-page2.rss",
  "https://stuck.teamtailor.com/jobs.rss?offset=0": "teamtailor-acme-page1.rss",
  "https://stuck.teamtailor.com/jobs.rss?offset=100": "teamtailor-acme-page1.rss",
  "https://api.rippling.com/platform/api/ats/v1/board/fluidai-medical-careers/jobs": "rippling-fluidai-medical-careers.json",
  "https://api.rippling.com/platform/api/ats/v1/board/fluidai-medical-careers/jobs/83033c4a-5bbe-4dec-b82f-7d49a50d88f6": "rippling-fluidai-medical-careers-job.json",
  "https://api.rippling.com/platform/api/ats/v1/board/rippling/jobs": "rippling-rippling.json",
  "https://careers.stc.com.sa/search/?q=&locationsearch=&locale=en_US&startrow=0": "successfactors-stc-search-page1.html",
  "https://careers.stc.com.sa/search/?q=&locationsearch=&locale=en_US&startrow=3": "successfactors-stc-search-page2.html",
  "https://careers.stc.com.sa/job/-/857465923/": "successfactors-stc-job.html",
  // The same site with a results label that states no total: the list must still be read to its end.
  "https://careers.nototal.example/search/?q=&locationsearch=&locale=en_US&startrow=0": "successfactors-nototal-page1.html",
  "https://careers.nototal.example/search/?q=&locationsearch=&locale=en_US&startrow=3": "successfactors-nototal-page2.html",
  "https://careers.nototal.example/search/?q=&locationsearch=&locale=en_US&startrow=5": "successfactors-nototal-page3.html",
  "https://careers.sab.com/search/?q=&locationsearch=&locale=en_US&startrow=0": "successfactors-sab-search.html",
  "https://careers.mobily.com.sa/hcmRestApi/resources/latest/recruitingCEJobRequisitions?onlyData=true&expand=requisitionList.secondaryLocations&finder=findReqs;siteNumber=CX_4002,limit=200,offset=0,sortBy=POSTING_DATES_DESC": "oracle-mobily-search.json",
  "https://jobs.worley.com/api/pcsx/search?domain=worley.com&query=&start=0&sort_by=timestamp": "eightfold-worley-search-all.json",
  "https://jobs.worley.com/api/pcsx/position_details?position_id=1133917376272&domain=worley.com": "eightfold-worley-job.json",
  "https://careers.mobily.com.sa/hcmRestApi/resources/latest/recruitingCEJobRequisitionDetails?onlyData=true&expand=secondaryLocations&finder=ById;Id=%222105%22,siteNumber=CX_4002": "oracle-mobily-job.json",
  "https://eeho.fa.us2.oraclecloud.com/hcmRestApi/resources/latest/recruitingCEJobRequisitions?onlyData=true&expand=requisitionList.secondaryLocations&finder=findReqs;siteNumber=CX_45001,limit=200,offset=0,sortBy=POSTING_DATES_DESC": "oracle-oracle-search-page1.json",
  "https://eeho.fa.us2.oraclecloud.com/hcmRestApi/resources/latest/recruitingCEJobRequisitions?onlyData=true&expand=requisitionList.secondaryLocations&finder=findReqs;siteNumber=CX_45001,limit=200,offset=3,sortBy=POSTING_DATES_DESC": "oracle-oracle-search-page2.json",
};

/**
 * Run the real CLI in a child process whose fetch reaches only the endpoints in
 * BOARD_FIXTURES, rewritten to a loopback server; any other URL throws before
 * network access. An endpoint mapped to a number answers with that status.
 */
export async function runWithBoards(
  args: string[],
  { cwd, status = {} }: { cwd?: string; status?: Record<string, number> } = {},
): Promise<{ result: CLIResult; requests: string[] }> {
  const requests: string[] = [];
  const allowed = [...Object.keys(BOARD_FIXTURES), ...Object.keys(status)];
  // A key is a URL, or `POST <url> <json body>`; several POST keys may share one URL.
  const urlOf = (key: string) => (key.startsWith("POST ") ? key.slice(5, key.indexOf(" ", 5)) : key);
  // The vendor host leads the loopback path, so two boards that serve the same path stay apart.
  const localPath = (url: string) => "/" + new URL(url).host + new URL(url).pathname + new URL(url).search;
  const byLocalPath = new Map(allowed.map((key) => [localPath(urlOf(key)), urlOf(key)]));
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const { pathname, search } = new URL(request.url);
      const url = byLocalPath.get(pathname + search);
      if (!url) return new Response("unexpected", { status: 500 });
      const original = request.method === "POST" ? post(url, JSON.parse(await request.text())) : url;
      if (!allowed.includes(original)) return new Response("unexpected", { status: 500 });
      requests.push(original);
      if (url.includes("core-api.elevatus.io") && request.headers.get("Accept-Company") !== ELEVATUS_COMPANY) {
        return new Response(JSON.stringify({ statusCode: 406, message: "Accept-Company not found" }), { status: 406 });
      }
      if (status[original]) return new Response("{}", { status: status[original] });
      return new Response(Bun.file(join(FIXTURES, BOARD_FIXTURES[original])), {
        headers: { "Content-Type": "application/json" },
      });
    },
  });
  const dir = mkdtempSync(join(tmpdir(), "ats-search-boards-"));
  const preload = join(dir, "fetch.ts");
  writeFileSync(preload, `
    const originalFetch = globalThis.fetch;
    const allowed = new Set(${JSON.stringify(allowed)});
    globalThis.fetch = (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      const key = init?.method === "POST" ? "POST " + url + " " + init.body : url;
      if (!allowed.has(key)) throw new Error("Unexpected request in test: " + key);
      const u = new URL(url);
      return originalFetch(${JSON.stringify(server.url.origin)} + "/" + u.host + u.pathname + u.search, init);
    };
  `);
  try {
    return { result: await runCLI(args, preload, cwd), requests };
  } finally {
    server.stop(true);
    rmSync(dir, { recursive: true, force: true });
  }
}

export function parseJSON<T = unknown>(result: CLIResult): T {
  if (result.exitCode !== 0) {
    throw new Error(
      `CLI exited with code ${result.exitCode}. stderr: ${result.stderr}`
    );
  }
  try {
    return JSON.parse(result.stdout) as T;
  } catch {
    throw new Error(
      `Failed to parse JSON. stdout: ${result.stdout}\nstderr: ${result.stderr}`
    );
  }
}
