// A Workday career link is read by the ats-search reader, not as a plain list through the ladder.
import { expect, test } from "bun:test";
import { matchUrl, nameFromLink } from "../server/discover/ats.ts";

const SITE = "https://wd3.myworkdaysite.com/recruiting/yokogawa/yokogawa-career-site";
const JOBS = "https://samplepay.wd5.myworkdayjobs.com/en-US/Careers";

test("both Workday URL shapes map to the workday reader with the board it names", () => {
  expect(matchUrl(SITE)).toEqual({ kind: "reader", vendor: "workday", board: "wd3.myworkdaysite.com/yokogawa/yokogawa-career-site", url: SITE });
  expect(matchUrl(JOBS)).toEqual({ kind: "reader", vendor: "workday", board: "samplepay.wd5.myworkdayjobs.com/samplepay/Careers", url: JOBS });
});

test("a link's country filter rides in the board, so the reader reads the company's own filtered list", () => {
  const filtered = `${JOBS}?locationCountry=c1b6a6e0f4d34d3a9a1f0b7d2e5c8a41`;
  expect(matchUrl(filtered)).toMatchObject({ kind: "reader", vendor: "workday", board: "samplepay.wd5.myworkdayjobs.com/samplepay/Careers?locationCountry=c1b6a6e0f4d34d3a9a1f0b7d2e5c8a41" });
});

test("a bare Workday host stays a landing page, and a tenant host names its company", () => {
  expect(matchUrl("https://wd3.myworkdaysite.com/")).toBeNull();
  expect(nameFromLink(JOBS, matchUrl(JOBS)!)).toBe("Samplepay");
});
