import { describe, expect, test } from "bun:test";
import { collectSite, diffSite, disagrees, formatComparison, type RungLinks } from "../scripts/compare_ladder.ts";
import type { Page } from "../server/fetch/detect.ts";
import type { Outcome, Proc, Rung, Runner } from "../server/fetch/ladder.ts";

const SITE = { name: "Example", url: "https://careers.example.sa/jobs" };
const filler = `<p>${"We are hiring across Riyadh and Jeddah. ".repeat(10)}</p>`;
const listing = (...ids: number[]) =>
  `<html><body>${filler}${ids.map((id) => `<a href="/job/Role/${id}/">Role ${id}</a>`).join("")}</body></html>`;
const CAPTCHA = `<html><head><title>Just a moment...</title></head><body><script>window._cf_chl_opt={}</script></body></html>`;
const page = (html: string): Page => ({ status: 200, finalUrl: SITE.url, html });

// plain answers http(); headless and visible answer agent-browser eval, told apart by --headed on open.
function fakeRunner(pages: Partial<Record<Rung, Page>>, robots = 0) {
  const opens: string[][] = [];
  let mode: Rung = "headless";
  const ok = (data: object): Proc => ({ code: 0, stdout: JSON.stringify({ success: true, data, error: null }), stderr: "" });
  const runner: Runner = {
    async exec(cmd) {
      if (cmd[0]!.startsWith("python")) return { code: robots, stdout: robots ? "DISALLOWED" : "ALLOWED", stderr: "" };
      if (cmd.includes("open")) {
        opens.push(cmd);
        mode = cmd.includes("--headed") ? "visible" : "headless";
      }
      if (cmd.includes("eval")) {
        const p = pages[mode]!;
        return ok({ result: JSON.stringify({ url: p.finalUrl, status: p.status, html: p.html }) });
      }
      return ok({});
    },
    async http() {
      return pages.plain!;
    },
    daemonPid: () => null,
  };
  return { runner, opens };
}

const ok = (rung: Rung): Outcome => ({ kind: "ok", rung, html: "", finalUrl: SITE.url });
const links = (rung: Rung, ...ids: number[]): RungLinks => ({ rung, outcome: ok(rung), links: new Set(ids.map((id) => `https://x/job/${id}`)) });

describe("collectSite", () => {
  test("runs every rung even after one succeeds, under the given session prefix", async () => {
    const f = fakeRunner({ plain: page(listing(1001)), headless: page(listing(1001, 1002)), visible: page(listing(1001, 1002)) });
    const got = await collectSite(SITE, ["plain", "headless", "visible"], f.runner, "C:/p", "cmp");
    expect(got.map((r) => [r.rung, r.links.size])).toEqual([["plain", 1], ["headless", 2], ["visible", 2]]);
    expect(f.opens.map((c) => c[2])).toEqual(["cmp-careers-example-sa", "cmp-careers-example-sa"]);
  });

  test("a captcha ends only the rung that met it", async () => {
    const f = fakeRunner({ plain: page(CAPTCHA), headless: page(listing(1001)) });
    const got = await collectSite(SITE, ["plain", "headless"], f.runner);
    expect(got.map((r) => [r.outcome.kind, r.links.size])).toEqual([["captcha", 0], ["ok", 1]]);
  });

  test("a robots disallow opens no browser", async () => {
    const f = fakeRunner({ plain: page(listing(1001)), headless: page(listing(1002)) }, 1);
    const got = await collectSite(SITE, ["plain", "headless", "visible"], f.runner, "C:/p");
    expect(got.map((r) => r.outcome.kind)).toEqual(["ok", "robots_disallowed", "robots_disallowed"]);
    expect(f.opens).toEqual([]);
  });
});

describe("diffSite", () => {
  test("names the links each rung alone found and how many it missed", () => {
    const d = diffSite(SITE, [links("plain", 1, 2), links("headless", 1, 2, 3, 4), links("visible", 1, 2, 3, 5)]);
    expect(d).toMatchObject({ union: 5, inAll: 2, distance: 0.6 });
    expect(d.rungs.map((r) => [r.rung, r.size, r.only, r.missing])).toEqual([
      ["plain", 2, [], 3],
      ["headless", 4, ["https://x/job/4"], 1],
      ["visible", 4, ["https://x/job/5"], 1],
    ]);
    expect(disagrees(d, 0.2)).toBe(true);
  });

  test("a blocked rung counts as finding nothing, so it disagrees with a rung that found jobs", () => {
    const blocked: RungLinks = { rung: "plain", outcome: { kind: "blocked", rung: "plain", reason: "thin" }, links: new Set() };
    const d = diffSite(SITE, [blocked, links("headless", 1, 2)]);
    expect(d.distance).toBe(1);
    expect(d.rungs[0]).toMatchObject({ size: 0, missing: 2 });
  });

  test("robots-disallowed rungs stay out of the comparison", () => {
    const robots: RungLinks = { rung: "headless", outcome: { kind: "robots_disallowed", url: SITE.url, reason: "x" }, links: new Set() };
    const d = diffSite(SITE, [links("plain", 1), robots]);
    expect(d).toMatchObject({ union: 1, inAll: 1, distance: 0 });
    expect(d.excluded.map((r) => r.rung)).toEqual(["headless"]);
  });

  test("rungs that all found nothing agree", () => {
    expect(diffSite(SITE, [links("plain"), links("headless")]).distance).toBe(0);
  });
});

test("formatComparison writes one row per site and lists the lone finds", () => {
  const agree = diffSite({ name: "A|B", url: "https://a" }, [links("plain", 1), links("headless", 1)]);
  const split = diffSite(SITE, [links("plain"), links("headless", 7)]);
  const out = formatComparison([agree, split], 0.2);
  expect(out).toContain("| A\\|B | 1 (+0 only, -0) | 1 (+0 only, -0) | not measured | 1 | 1 | 0.00 | agree |");
  expect(out).toContain("| Example | 0 (+0 only, -1) | 1 (+1 only, -0) | not measured | 1 | 0 | 1.00 | disagree |");
  expect(out).toContain("- Example, only headless (1): https://x/job/7");
  expect(out).toContain("1 of 2 sites disagree beyond 0.2.");
});
