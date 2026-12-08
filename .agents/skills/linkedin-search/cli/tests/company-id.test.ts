import { afterEach, describe, expect, test } from "bun:test";
import { runCompany } from "../src/commands/company";
import { runSearch } from "../src/commands/search";
import { runCLI } from "./helpers";

// A search by company id (--company-id, LinkedIn's f_C) and the read of a company page's own id (`company`). Every
// request is answered by a stubbed fetch; nothing reaches LinkedIn.

const originalFetch = globalThis.fetch;
const originalStdoutWrite = process.stdout.write;
const originalStderrWrite = process.stderr.write;

afterEach(() => {
  globalThis.fetch = originalFetch;
  process.stdout.write = originalStdoutWrite;
  process.stderr.write = originalStderrWrite;
});

// Answers every request with `body` (status 200 unless given), and keeps the URLs asked.
function answer(body: string, status = 200): string[] {
  const asked: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    asked.push(typeof input === "string" ? input : input.toString());
    return new Response(body, { status });
  }) as typeof fetch;
  return asked;
}

function capture(): { out: () => string; err: () => string } {
  let out = "";
  let err = "";
  process.stdout.write = ((chunk: string | Uint8Array) => ((out += chunk.toString()), true)) as typeof process.stdout.write;
  process.stderr.write = ((chunk: string | Uint8Array) => ((err += chunk.toString()), true)) as typeof process.stderr.write;
  return { out: () => out, err: () => err };
}

describe("search --company-id", () => {
  test("sets f_C and sends no keywords", async () => {
    const asked = answer("");
    expect(await runSearch({ location: "Saudi Arabia", companyId: "1234567", jobage: 14, page: 2, format: "json" })).toBe(0);
    const url = new URL(asked[0]!);
    expect(url.searchParams.get("f_C")).toBe("1234567");
    expect(url.searchParams.has("keywords")).toBe(false);
    expect(url.searchParams.get("location")).toBe("Saudi Arabia");
    expect(url.searchParams.get("start")).toBe("10");
  });

  test("takes a list of ids, and refuses anything but digits and commas", async () => {
    const asked = answer("");
    expect(await runSearch({ location: "Saudi Arabia", companyId: "11,22", jobage: 9999, page: 1, format: "json" })).toBe(0);
    expect(new URL(asked[0]!).searchParams.get("f_C")).toBe("11,22");
    for (const bad of ["acme", "12;34", "", "12,"]) {
      const r = await runCLI(["search", "-l", "Saudi Arabia", "--company-id", bad]);
      expect(r.exitCode).toBe(1);
      expect(JSON.parse(r.stderr).code).toBe("BAD_ARG");
    }
  });
});

describe("company", () => {
  const PAGE = `<html><head><title>Acme | LinkedIn</title></head><body>
    <code>{"entityUrn":"urn:li:organization:4455667"}</code>
    <a href="https://www.linkedin.com/jobs/search?f_C=9900001%2C4455667&amp;geoId=92000000">See all jobs</a>
    <code>urn:li:organization:9900001</code>
    <a href="https://www.linkedin.com/login">Sign in</a></body></html>`;

  test("prints the page's own id, the first organization id on it, not the first of the jobs link's list", async () => {
    const asked = answer(PAGE);
    const io = capture();
    expect(await runCompany({ page: "https://sa.linkedin.com/company/acme-sa/jobs/" })).toBe(0);
    expect(asked).toEqual(["https://www.linkedin.com/company/acme-sa/"]);
    expect(JSON.parse(io.out())).toEqual({ page: "https://www.linkedin.com/company/acme-sa/", id: "4455667" });
  });

  test("takes a bare slug too, and refuses an address that is not a LinkedIn company page", async () => {
    const asked = answer(PAGE);
    capture();
    expect(await runCompany({ page: "acme-sa" })).toBe(0);
    expect(asked).toEqual(["https://www.linkedin.com/company/acme-sa/"]);
    for (const bad of ["https://example.com/company/acme", "https://www.linkedin.com/in/someone", "a b"]) {
      const io = capture();
      expect(await runCompany({ page: bad })).toBe(1);
      expect(JSON.parse(io.err()).code).toBe("BAD_PAGE");
    }
  });

  test("a page that is gone has no id; a sign-in page with no id is marked as one, so the caller tries again later", async () => {
    answer("", 404);
    let io = capture();
    expect(await runCompany({ page: "gone-co" })).toBe(0);
    expect(JSON.parse(io.out())).toEqual({ page: "https://www.linkedin.com/company/gone-co/", id: null });
    answer(`<html><title>Sign Up | LinkedIn</title><a href="/login">Sign in</a></html>`);
    io = capture();
    expect(await runCompany({ page: "walled-co" })).toBe(0);
    expect(JSON.parse(io.out())).toEqual({ page: "https://www.linkedin.com/company/walled-co/", id: null, signin: true });
  });

  test("goes through the same retries, and prints the moment it sends with --print-sent", async () => {
    answer(PAGE);
    const io = capture();
    expect(await runCompany({ page: "acme-sa", printSent: true })).toBe(0);
    expect(JSON.parse(io.err().trim().split("\n")[0]!)).toHaveProperty("sent");
  });

  test("a request that fails after its retries exits 1 with the error on stderr", async () => {
    answer("", 403);
    const io = capture();
    expect(await runCompany({ page: "acme-sa" })).toBe(1);
    expect(JSON.parse(io.err())).toMatchObject({ code: "COMPANY_FAILED", error: expect.stringContaining("403") });
  });

  test("the command line takes the page and --print-sent, and refuses other flags", async () => {
    expect((await runCLI(["company"])).exitCode).toBe(1);
    const r = await runCLI(["company", "acme-sa", "--query", "x"]);
    expect(r.exitCode).toBe(1);
    expect(JSON.parse(r.stderr).code).toBe("UNKNOWN_FLAG");
  });
});
