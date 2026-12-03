import { expect, test } from "bun:test";
import { blockOfTrail } from "../server/discover/company.ts";
import type { TrailStep } from "../server/discover/discover.ts";

const START = "https://careers.bank.example/en/job-search-results/";

// Seen on a real check: Arab National Bank's careers page loaded and said "Sorry, no posted jobs yet", and the Companies
// row still read "Its careers page asks apps not to read it" because a search-form address discovery tried from the
// page was disallowed by robots.txt.
test("a careers page that answered is not called blocked because an address tried from it was disallowed", () => {
  const trail: TrailStep[] = [
    { url: START, depth: 0, result: "ok", rung: "plain", jobLinks: 0 },
    { url: `${START}get`, depth: 1, result: "error", note: "HTTP 404" },
    { url: "https://careers.bank.example/en/job-search-advanced/get", depth: 2, result: "robots_disallowed", note: "DISALLOWED" },
  ];
  expect(blockOfTrail(trail)).toBeNull();
});

test("a careers link that itself turned the app away is blocked, and a captcha deeper in is still a captcha", () => {
  expect(blockOfTrail([{ url: START, depth: 0, result: "robots_disallowed" }])).toBe("robots");
  expect(blockOfTrail([{ url: START, depth: 0, result: "blocked", rung: "headless" }])).toBe("refused");
  expect(blockOfTrail([{ url: START, depth: 0, result: "ok", jobLinks: 0 }, { url: `${START}apply`, depth: 1, result: "captcha" }])).toBe("captcha");
  expect(blockOfTrail([{ url: START, depth: 0, result: "ok", jobLinks: 0 }])).toBeNull();
});
