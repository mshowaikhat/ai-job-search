import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseJSON, runCLI, runWithBoards } from "./helpers";

const EXAMPLE = join(import.meta.dir, "../followed_companies.example.json");
const TAMARA = "https://job-boards.eu.greenhouse.io/tamara";
const FOODICS = "https://apply.workable.com/foodics/";
const LEVER = "https://jobs.lever.co/acme";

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
      "https://apply.workable.com/api/v1/widget/accounts/foodics?details=true",
      "https://boards-api.greenhouse.io/v1/boards/tamara/jobs?content=true",
    ]);
    expect(out.meta.companies).toEqual([
      { company: "Tamara", vendor: "greenhouse", board: "tamara", status: "ok", count: 4 },
      { company: "Foodics", vendor: "workable", board: "foodics", status: "ok", count: 3 },
    ] as never);
    // Newest first; Dubai, Abu Dhabi and Cairo postings are filtered out.
    expect(out.results.map((r) => r.id)).toEqual([
      "greenhouse:tamara:5047640101",
      "workable:foodics:FB74E1BE9C",
      "workable:foodics:C479F570CF",
      "greenhouse:tamara:4997585101",
    ]);
    expect(out.results[0]).toEqual({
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
    } as never);
  });

  test("-q keeps matching titles, --location any drops the place filter, --limit caps", async () => {
    const { result } = await runWithBoards(["search", "-q", "accountant", "--location", "any", "--company", TAMARA, "--company", FOODICS]);
    expect(parseJSON<Output>(result).results.map((r) => r.title)).toEqual(["Accountant-ERP", "Accountant"]);

    const limited = parseJSON<Output>((await runWithBoards(["search", "--location", "any", "--company", TAMARA, "--limit", "2", "--page", "2"])).result);
    expect(limited.meta).toMatchObject({ count: 2, total: 4, page: 2 });
    expect(limited.results.map((r) => r.job_id)).toEqual(["4997585101", "4969403101"]);
  });

  test("a company no reader detects is reported as no_reader, not dropped", async () => {
    const { result, requests } = await runWithBoards(["search", "--company", LEVER, "--company", FOODICS]);
    const out = parseJSON<Output>(result);
    expect(out.meta.companies[0]).toEqual({ company: LEVER, status: "no_reader" });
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
    const { result } = await runWithBoards(["search", "--company", TAMARA, "--company", LEVER, "--format", "table"]);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("Collections Team Lead");
    expect(result.stdout).toContain(`! ${LEVER}: no_reader`);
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
    expect(result.stdout).toStartWith("Junior AI Forward Engineer, Foodics Online\nFoodics · Amman, Jordan (remote)");
    expect(result.stdout).toContain("URL: https://apply.workable.com/foodics/j/C479F570CF/");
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

  test("a companies file entry without careers_url is rejected", async () => {
    const file = join(tempDir(), "c.json");
    writeFileSync(file, JSON.stringify([{ name: "X" }]));
    const result = await runCLI(["search", "--companies", file]);
    expect(errorOf(result.stderr).code).toBe("BAD_COMPANIES");
  });
});
