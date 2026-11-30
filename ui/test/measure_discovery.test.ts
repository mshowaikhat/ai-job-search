import { expect, test } from "bun:test";
import { verdictFor } from "../scripts/measure_discovery.ts";

const ROSHN = "https://fa-epph-saasfaprod1.fa.ocs.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_1/jobs";

test("verdicts compare readers by board, lists by host and path, and readers by host", () => {
  const oracle = { kind: "reader", vendor: "oracle", board: "fa-epph-saasfaprod1.fa.ocs.oraclecloud.com/CX_1", url: `${ROSHN}?mode=x` } as const;
  expect(verdictFor(oracle, ROSHN)).toBe("same");
  const elm = { kind: "reader", vendor: "successfactors", board: "career.elm.sa/ALELM", url: "https://career.elm.sa/?company=ALELM" } as const;
  expect(verdictFor(elm, "https://career.elm.sa/elm/search/?q=")).toBe("same");
  expect(verdictFor({ kind: "list", url: "https://careers.acme.sa/search/?q=1", vendor: null }, "https://careers.acme.sa/search")).toBe("same");
  expect(verdictFor({ kind: "list", url: "https://careers.acme.sa/c/other-jobs", vendor: null }, "https://careers.acme.sa/search")).toBe("different");
  expect(verdictFor({ kind: "list", url: "https://career23.sapsf.com/career?company=x", vendor: "successfactors" }, "https://career23.sapsf.com/")).toBe("same");
  expect(verdictFor({ kind: "none" }, "https://careers.acme.sa/search")).toBe("missed");
  expect(verdictFor({ kind: "none" }, null)).toBe("both none");
});
