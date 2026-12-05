import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { open, sourceRuns } from "../server/db/index.ts";
import { parsePreferences, type Preferences } from "../server/prefs.ts";
import { refreshSource } from "../server/refresh.ts";
import { discoverSources, parseSearchOutput } from "../server/sources.ts";

const NO_FILTERS = (parsePreferences({}) as { ok: true; prefs: Preferences }).prefs;

// The shape ats-search's `search --format json` prints.
const OUTPUT = {
  meta: {
    count: 3,
    total: 3,
    page: 1,
    companies: [
      { company: "Tamara", status: "ok", vendor: "greenhouse", board: "tamara", count: 1 },
      { company: "stc", status: "ok", vendor: "successfactors", board: "careers.stc.com.sa/stc", count: 1 },
      { company: "Foodics", status: "fetch_error", vendor: "workable", board: "foodics", error: "HTTP 503" },
    ],
  },
  results: [
    {
      id: "greenhouse:tamara:5047640101", title: "Data Analyst", company: "Tamara", location: "Riyadh, Saudi Arabia",
      date: "2026-11-28", url: "https://job-boards.eu.greenhouse.io/tamara/jobs/5047640101", vendor: "greenhouse",
      job_id: "5047640101", remote: false, employment_type: null, description: "Build dashboards for the risk team.",
    },
    {
      id: "successfactors:careers.stc.com.sa/stc:857465923", title: "محلل بيانات", company: "stc", location: "Saudi Arabia",
      date: null, url: "https://careers.stc.com.sa/job/Riyadh-Analyst/857465923/", vendor: "successfactors",
      job_id: "857465923", remote: false, employment_type: "full_time",
    },
    { id: "greenhouse:tamara:1", title: "", url: "https://job-boards.eu.greenhouse.io/tamara/jobs/1", vendor: "greenhouse", job_id: "1" },
  ],
};

test("search JSON maps to jobs, carrying a certain key from the vendor's job id, the id detail takes and any posting text", () => {
  const result = parseSearchOutput("ats-search", JSON.stringify(OUTPUT));
  expect(result).toEqual({
    kind: "ok",
    postings: [
      {
        source: "ats-search", url: OUTPUT.results[0]!.url, title: "Data Analyst", company: "Tamara",
        location: "Riyadh, Saudi Arabia", remote: false, postedAt: "2026-11-28", employmentType: null, closesOn: null, vendorKey: "greenhouse:5047640101",
        portalId: "greenhouse:tamara:5047640101", description: "Build dashboards for the risk team.",
      },
      {
        source: "ats-search", url: OUTPUT.results[1]!.url, title: "محلل بيانات", company: "stc", location: "Saudi Arabia",
        remote: false, postedAt: null, employmentType: "full_time", closesOn: null, vendorKey: "successfactors:stc/857465923",
        portalId: "successfactors:careers.stc.com.sa/stc:857465923", description: null,
      },
    ],
    warnings: ["Foodics: fetch_error (HTTP 503)", "1 result without a title or URL dropped"],
  });
});

test("the remote flag is kept only when it is a boolean", () => {
  const base = { title: "Analyst", url: "https://boards.example/jobs/1" };
  const results = [{ ...base, remote: true }, { ...base, remote: false }, base, { ...base, remote: "yes" }, { ...base, remote: 1 }];
  const result = parseSearchOutput("x", JSON.stringify({ results }));
  expect(result.kind === "ok" && result.postings.map((p) => p.remote)).toEqual([true, false, null, null, null]);
});

test("output that is not the search contract is an error, not an empty run", () => {
  expect(parseSearchOutput("x", "No results.")).toMatchObject({ kind: "error" });
  expect(parseSearchOutput("x", JSON.stringify({ meta: {} }))).toEqual({ kind: "error", message: "search JSON has no results list" });
});

const OPTIONS = { linkedin: NO_FILTERS.linkedin, followed: [] };

test("every .agents/skills/*/cli/src/cli.ts is a source named after its skill", () => {
  const root = mkdtempSync(join(tmpdir(), "ksa-sources-"));
  try {
    for (const skill of ["jobindex-search", "ats-search"]) {
      mkdirSync(join(root, ".agents", "skills", skill, "cli", "src"), { recursive: true });
      writeFileSync(join(root, ".agents", "skills", skill, "cli", "src", "cli.ts"), "");
    }
    mkdirSync(join(root, ".agents", "skills", "notes"), { recursive: true });
    expect(discoverSources(root, OPTIONS).map((s) => s.name)).toEqual(["ats-search", "jobindex-search"]);
    expect(discoverSources(join(root, "nowhere"), OPTIONS)).toEqual([]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// Starts a real CLI that hangs, and allows it the 10 s the assertion below allows.
test("a source that hangs is killed at the timeout and its run recorded as an error", async () => {
  const root = mkdtempSync(join(tmpdir(), "ksa-sources-"));
  try {
    const cli = join(root, ".agents", "skills", "stuck", "cli", "src");
    mkdirSync(cli, { recursive: true });
    writeFileSync(join(cli, "cli.ts"), "await Bun.sleep(60_000);\n");
    const store = open(":memory:");
    const started = Date.now();
    const report = await refreshSource(store, discoverSources(root, { ...OPTIONS, timeoutS: 0.5 })[0]!, NO_FILTERS);
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(report).toMatchObject({ outcome: "error", error: "timed out after 0.5s", needsAttention: true });
    expect(sourceRuns(store, "stuck")).toMatchObject([{ outcome: "error", error: "timed out after 0.5s" }]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 20000);
