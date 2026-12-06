// What a failed read of a company's page is told as: the engine's own errors are read back into kinds, each kind has a
// plain sentence with its next step in both languages, and the engine's English is never shown as what the page said.
import { expect, test } from "bun:test";
import { discover, nextStep } from "../server/discover/discover.ts";
import { failureWhat, slowError, type FailureKind } from "../server/discover/failure.ts";
import { MESSAGES } from "../src/messages/index.ts";
import { fakeWeb, SHELL } from "./fake_web.ts";

test.each<[string, FailureKind, number | null]>([
  ["no job list found for Acme after 1 page; run /add-ats for Acme", "no_list", null],
  ["no careers page for Qamar found: the search led to www.x.de (it calls itself X), which does not look like Qamar; give the careers link if you have it", "wrong_site", null],
  ["captcha at https://careers.acme.sa/jobs; open it and solve it yourself", "captcha", null],
  ["robots.txt disallows https://careers.acme.sa/jobs", "robots", null],
  ["blocked on the plain rung (forbidden 403)", "refused", null],
  ["HTTP 503", "http", 503],
  ["board not found", "board", null],
  [slowError(60_000), "slow", null],
  ["fetch failed", "other", null],
  ["", "other", null],
])("the stored error %j is read as %s", (error, kind, status) => {
  expect(failureWhat(error)).toEqual({ kind, status });
});

test("the errors discovery writes are the ones read back, so a reworded error cannot slip past the sentences", async () => {
  const web = fakeWeb({ "https://careers.acme.sa/": { plain: SHELL }, "https://careers.acme.sa/jobs": { plain: SHELL } });
  const d = await discover({ url: "https://careers.acme.sa/" }, { runner: web.runner, maxRung: "plain", sessionPrefix: "failure-test" });
  expect(d.method.kind).toBe("none");
  expect(failureWhat(nextStep("Acme", d)).kind).toBe("no_list");
});

const en = MESSAGES.en;
const ar = MESSAGES.ar;

test("every kind with a sentence has one in English and in Arabic, with its next step, and none says the page said it", () => {
  const kinds = ["no_list", "wrong_site", "captcha", "robots", "refused", "http", "board", "slow"] as const;
  for (const kind of kinds) {
    const key = `problems.why.${kind}` as const;
    expect(en[key].length).toBeGreaterThan(20);
    expect(ar[key].length).toBeGreaterThan(20);
    // The English path of the engine ("/add-ats") is not for the person.
    expect(en[key]).not.toContain("/add-ats");
    expect(ar[key]).not.toContain("/add-ats");
  }
  expect(en["problems.detail"]).not.toMatch(/It said/);
  expect(ar["problems.detail"]).not.toContain("قال");
  expect(ar["companies.read.detail"]).not.toContain("قالت الصفحة");
});
