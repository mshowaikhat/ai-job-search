import { expect, test } from "bun:test";
import { companyMatcher, parseCompanies } from "../server/companies.ts";

test("the follow list parses into companies, and a bad entry is named", () => {
  expect(parseCompanies([{ name: "Tabby", aliases: ["تابي", 3, ""], careers_url: "https://tabby.pinpointhq.com/" }], "f.json")).toEqual({
    ok: true,
    companies: [{ name: "Tabby", aliases: ["تابي"], careersUrl: "https://tabby.pinpointhq.com/" }],
  });
  expect(parseCompanies([{ name: "x" }], "f.json")).toEqual({ ok: false, errors: ["f.json[0] needs a name and a careers_url"] });
  expect(parseCompanies({}, "f.json")).toEqual({ ok: false, errors: ["f.json must be a list of companies"] });
});

test("a company name matches by name or alias, whole, on either side of LinkedIn's bar", () => {
  const stc = { name: "stc", aliases: ["Saudi Telecom Company", "الاتصالات السعودية"], careersUrl: "https://careers.stc.com.sa/" };
  const match = companyMatcher([stc]);
  for (const text of ["STC", "saudi telecom company", "stc | الاتصالات السعودية", "Acme | stc"]) expect(match(text)).toBe(stc);
  for (const text of ["stc pay", "stc Bahrain", "", null]) expect(match(text)).toBeUndefined();
});
