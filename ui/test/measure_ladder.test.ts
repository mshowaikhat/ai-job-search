import { expect, test } from "bun:test";
import { formatReport, measureSite, parseRungs, type Row } from "../scripts/measure_ladder.ts";
import type { Runner } from "../server/fetch/ladder.ts";

test("parseRungs maps 1-3 to rung names and rejects the rest", () => {
  expect(parseRungs("1,2")).toEqual(["plain", "headless"]);
  expect(() => parseRungs("4")).toThrow();
});

test("formatReport writes a row per site and a per-rung summary", () => {
  const rows: Row[] = [
    {
      site: { name: "Aramco", url: "https://a" },
      cells: {
        plain: { kind: "measured", outcome: { kind: "blocked", rung: "plain", reason: "status", status: 403 }, jobs: null },
        headless: { kind: "measured", outcome: { kind: "ok", rung: "headless", html: "", finalUrl: "https://a" }, jobs: 12 },
      },
    },
    {
      site: { name: "A|B", url: "https://b" },
      cells: {
        plain: { kind: "measured", outcome: { kind: "captcha", rung: "plain", url: "https://b" }, jobs: null },
        headless: { kind: "skipped", why: "after captcha on plain" },
      },
    },
  ];
  expect(formatReport(rows, ["plain", "headless"])).toBe(
    [
      "| Site | plain | headless | visible | plain job links | headless job links |",
      "|---|---|---|---|---|---|",
      "| Aramco | blocked(403) | ok | not measured | - | 12 |",
      "| A\\|B | captcha | skipped (after captcha on plain) | not measured | - | - |",
      "",
      "| Rung | ok | ok with job links | blocked | captcha | needs_visible | robots_disallowed | robots_unconfirmed | error | skipped |",
      "|---|---|---|---|---|---|---|---|---|---|",
      "| plain | 0/2 | 0/2 | 1 | 1 | 0 | 0 | 0 | 0 | 0 |",
      "| headless | 1/2 | 1/2 | 0 | 0 | 0 | 0 | 0 | 0 | 1 |",
      "",
    ].join("\n"),
  );
});

test("measureSite runs each rung on its own and skips the browser rungs on a robots disallow", async () => {
  const runner: Runner = {
    exec: async () => ({ code: 1, stdout: "DISALLOWED for * - do not retry", stderr: "" }),
    http: async (url) => ({ status: 200, finalUrl: url, html: `<p>${"Careers at Example. ".repeat(20)}</p>` }),
    daemonPid: () => null,
  };
  const row = await measureSite({ name: "X", url: "https://x.sa/careers" }, ["plain", "headless"], runner);
  expect(row.cells.plain).toMatchObject({ kind: "measured", outcome: { kind: "ok" }, jobs: 0 });
  expect(row.cells.headless).toMatchObject({ kind: "measured", outcome: { kind: "robots_disallowed" } });
});
