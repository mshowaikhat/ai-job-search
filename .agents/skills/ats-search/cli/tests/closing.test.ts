// When a posting has closed: the last day to apply a board states, and what `detail` reads as a
// closed posting. Only a 404, or the board no longer listing the job, is a closed posting; a
// redirect says nothing either way.
import { afterEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { parseGreenhouseJob } from "../src/readers/greenhouse";
import { parseOraclePage, parseOraclePosting } from "../src/readers/oracle";
import { parsePinpointPostings } from "../src/readers/pinpoint";
import { parseSuccessFactorsJob, successfactors } from "../src/readers/successfactors";
import { FIXTURES } from "./helpers";

const html = (name: string) => Bun.file(join(FIXTURES, name)).text();
const MOBILY = "careers.mobily.com.sa/CX_4002";
const STC = "careers.stc.com.sa/stc";

describe("the last day to apply a board states", () => {
  test("Oracle: the list's PostingEndDate and the details' ExternalPostedEndDate", () => {
    const page = parseOraclePage({ items: [{ TotalJobsCount: 1, requisitionList: [{ Id: "7", Title: "T", PostingEndDate: "2026-12-20" }] }] }, MOBILY);
    expect(page.postings[0].closing_date).toBe("2026-12-20");
    const job = parseOraclePosting({ Id: "7", Title: "T", ExternalPostedEndDate: "2026-11-30T20:59:00+00:00" }, MOBILY);
    expect(job?.closing_date).toBe("2026-11-30");
  });

  test("Greenhouse's application_deadline and Pinpoint's deadline_at", () => {
    const gh = parseGreenhouseJob({ id: 1, title: "T", absolute_url: "https://x/1", application_deadline: "2026-12-15T00:00:00.000Z" }, "b");
    expect(gh?.closing_date).toBe("2026-12-15");
    const pp = parsePinpointPostings({ data: [{ id: "1", title: "T", url: "https://x.pinpointhq.com/en/postings/u", deadline_at: "2026-12-01T23:59:00Z" }] }, "x");
    expect(pp[0].closing_date).toBe("2026-12-01");
  });

  test("SuccessFactors' validThrough on the posting page", async () => {
    const job = parseSuccessFactorsJob(await html("successfactors-stc-job.html"), STC, "857465923");
    expect(job?.closing_date).toBe("2026-12-02");
  });

  test("none stated, or a value that is not a day, is null", () => {
    expect(parseOraclePosting({ Id: "7", Title: "T", ExternalPostedEndDate: null }, MOBILY)?.closing_date).toBeNull();
    expect(parseGreenhouseJob({ id: 1, title: "T", absolute_url: "https://x/1", application_deadline: "soon" }, "b")?.closing_date).toBeNull();
  });
});

describe("SuccessFactors detail: a redirect is not a closed posting", () => {
  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
  });
  const sso = `<script>j2w.init({ "ssoCompanyId" : 'stc' });</script>`;
  const row = (id: string) => `<tr class="data-row"><td><a class="jobTitle-link" href="/job/T/${id}/">Analyst</a></td></tr>`;
  const search = (ids: string[]) => `${sso}<table>${ids.map(row).join("")}</table><span class="paginationLabel">Results 1 – ${ids.length} of <b>${ids.length}</b></span>`;
  const serve = (routes: (url: string) => Response) => {
    globalThis.fetch = (async (input: string | URL | Request) => routes(String(input instanceof Request ? input.url : input))) as typeof fetch;
  };
  const redirect = () => new Response(null, { status: 302, headers: { location: "/errorpage/" } });

  test("a redirect for a job the board still lists is an error, not a closed posting", async () => {
    serve((url) => (url.includes("/job/-/") ? redirect() : new Response(search(["857465923", "1"]), { status: 200 })));
    await expect(successfactors.detail!(STC, "857465923")).rejects.toThrow(/redirect/);
  });

  test("a redirect for a job the board no longer lists is a closed posting", async () => {
    serve((url) => (url.includes("/job/-/") ? redirect() : new Response(search(["1"]), { status: 200 })));
    expect(await successfactors.detail!(STC, "857465923")).toBeNull();
  });

  test("a redirect where the board cannot be read either says nothing", async () => {
    serve(() => redirect());
    await expect(successfactors.detail!(STC, "857465923")).rejects.toThrow();
  });

  test("a 404 is a closed posting", async () => {
    serve(() => new Response("not here", { status: 404 }));
    expect(await successfactors.detail!(STC, "857465923")).toBeNull();
  });

  test("a 403 is an error, never a closed posting", async () => {
    serve(() => new Response("denied", { status: 403 }));
    await expect(successfactors.detail!(STC, "857465923")).rejects.toThrow("403");
  });
});
