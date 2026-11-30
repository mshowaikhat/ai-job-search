// The job sources the owner found by hand on 2026-11-30, by following
// careers -> apply -> search on each company's site. A SuccessFactors career
// site's URL names no tenant, so those rows add the one marker its pages serve.
import { expect, test } from "bun:test";
import { matchPage, matchUrl, type SourceMethod } from "../server/discover/ats.ts";

const RMK = (id: string) => `<script>j2w.init({ "ssoCompanyId" : '${id}' });</script>`;

const OWNER_FOUND: [string, string, string | null, SourceMethod][] = [
  ["SABIC", "https://jobs.sabic.com/search/?q=&locationsearch=", "SABIC",
    { kind: "reader", vendor: "successfactors", board: "jobs.sabic.com/SABIC", url: "https://jobs.sabic.com/?company=SABIC" }],
  ["ROSHN", "https://fa-epph-saasfaprod1.fa.ocs.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_1/jobs", null,
    { kind: "reader", vendor: "oracle", board: "fa-epph-saasfaprod1.fa.ocs.oraclecloud.com/CX_1",
      url: "https://fa-epph-saasfaprod1.fa.ocs.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_1/jobs" }],
  ["Almarai", "https://career5.successfactors.eu/career?company=AlMaraiP", null,
    { kind: "list", vendor: "successfactors", url: "https://career5.successfactors.eu/career?company=AlMaraiP" }],
  ["Saudia", "https://careers.saudia.com/search/", "C0003931957P",
    { kind: "reader", vendor: "successfactors", board: "careers.saudia.com/C0003931957P", url: "https://careers.saudia.com/?company=C0003931957P" }],
  ["Zain", "https://krb-sjobs.brassring.com/TGnewUI/Search/Home/Home?partnerid=30195&siteid=5160", null,
    { kind: "list", vendor: "brassring", url: "https://krb-sjobs.brassring.com/TGnewUI/Search/Home/Home?partnerid=30195&siteid=5160" }],
  ["ACWA Power", "https://careers.acwapower.com/search/", "acwapowerc",
    { kind: "reader", vendor: "successfactors", board: "careers.acwapower.com/acwapowerc", url: "https://careers.acwapower.com/?company=acwapowerc" }],
  ["Elm", "https://career.elm.sa/elm/search/?q=&locationsearch=", "ALELM",
    { kind: "reader", vendor: "successfactors", board: "career.elm.sa/ALELM", url: "https://career.elm.sa/?company=ALELM" }],
];

test.each(OWNER_FOUND)("%s maps to its reader or list", (_name, url, tenant, expected) => {
  const found = matchUrl(url) ?? (tenant ? matchPage(RMK(tenant), url) : null);
  expect(found).toEqual(expected);
});

test("a SuccessFactors-hosted site serves no reader: robots.txt disallows it", () => {
  expect(matchPage(RMK("AlMaraiP"), "https://career5.successfactors.eu/career?company=AlMaraiP")).toBeNull();
});
