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

/** The vendor endpoints the CLI may call in tests, each served from a saved response. */
export const BOARD_FIXTURES: Record<string, string> = {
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
  "https://careers.stc.com.sa/search/?q=&locationsearch=&locale=en_US&startrow=0": "successfactors-stc-search-page1.html",
  "https://careers.stc.com.sa/search/?q=&locationsearch=&locale=en_US&startrow=3": "successfactors-stc-search-page2.html",
  "https://careers.stc.com.sa/job/-/857465923/": "successfactors-stc-job.html",
  // The same site with a results label that states no total: the list must still be read to its end.
  "https://careers.nototal.example/search/?q=&locationsearch=&locale=en_US&startrow=0": "successfactors-nototal-page1.html",
  "https://careers.nototal.example/search/?q=&locationsearch=&locale=en_US&startrow=3": "successfactors-nototal-page2.html",
  "https://careers.nototal.example/search/?q=&locationsearch=&locale=en_US&startrow=5": "successfactors-nototal-page3.html",
  "https://careers.sab.com/search/?q=&locationsearch=&locale=en_US&startrow=0": "successfactors-sab-search.html",
  "https://careers.mobily.com.sa/hcmRestApi/resources/latest/recruitingCEJobRequisitions?onlyData=true&expand=requisitionList.secondaryLocations&finder=findReqs;siteNumber=CX_4002,limit=200,offset=0,sortBy=POSTING_DATES_DESC": "oracle-mobily-search.json",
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
  // The vendor host leads the loopback path, so two boards that serve the same path stay apart.
  const localPath = (url: string) => "/" + new URL(url).host + new URL(url).pathname + new URL(url).search;
  const byLocalPath = new Map(allowed.map((url) => [localPath(url), url]));
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const { pathname, search } = new URL(request.url);
      const original = byLocalPath.get(pathname + search);
      if (!original) return new Response("unexpected", { status: 500 });
      requests.push(original);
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
      if (!allowed.has(url)) throw new Error("Unexpected request in test: " + url);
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
