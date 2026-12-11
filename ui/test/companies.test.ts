import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { companyMatcher, loadCompanies, parseCompanies, type Company } from "../server/companies.ts";

const ACME = { name: "Acme", careers_url: "https://careers.acme.sa/jobs" };

test("the follow list parses into companies, and a bad entry is named", () => {
  expect(parseCompanies([{ name: "Tabby", aliases: ["تابي", 3, ""], careers_url: "https://tabby.pinpointhq.com/" }], "followed")).toEqual({
    ok: true,
    companies: [{ name: "Tabby", aliases: ["تابي"], careersUrl: "https://tabby.pinpointhq.com/", robotsOverride: null }],
  });
  expect(parseCompanies([{ name: "x" }], "followed")).toEqual({ ok: false, errors: ["[0] needs an http(s) careers_url"] });
  expect(parseCompanies([{ name: "", careers_url: ACME.careers_url }], "followed")).toEqual({ ok: false, errors: ["[0] name must be a non-empty string when given"] });
  expect(parseCompanies({}, "followed")).toEqual({ ok: false, errors: ["must be a list of companies"] });
});

test("a company with no name is named after its careers host, as ats-search reads it", () => {
  expect(parseCompanies([{ careers_url: " https://jobs.elm.sa/careers " }], "followed")).toMatchObject({
    ok: true,
    companies: [{ name: "jobs.elm.sa", careersUrl: "https://jobs.elm.sa/careers" }],
  });
});

test("a missing follow list follows no company, a missing seed is an error, and errors name the file", () => {
  const dir = mkdtempSync(join(tmpdir(), "companies-"));
  expect(loadCompanies(join(dir, "none.json"), "followed")).toEqual({ ok: true, companies: [] });
  expect(loadCompanies(join(dir, "none.json"), "seed").ok).toBe(false);
  const bad = join(dir, "bad.json");
  writeFileSync(bad, `﻿[{"name":"x"}]`);
  expect(loadCompanies(bad, "followed")).toEqual({ ok: false, errors: [`${bad}[0] needs an http(s) careers_url`] });
});

test("a company without robots_override has the override off", () => {
  expect(parseCompanies([ACME], "followed")).toEqual({
    ok: true,
    companies: [{ name: "Acme", aliases: [], careersUrl: ACME.careers_url, robotsOverride: null }],
  });
});

test("a followed company's override records when it was switched on and covers its careers_url", () => {
  const raw = [{ ...ACME, robots_override: { on_since: "2026-11-30T12:00:00+03:00", also_covers: ["https://acme.wd3.myworkdayjobs.com/acme"] } }];
  expect(parseCompanies(raw, "followed")).toMatchObject({
    ok: true,
    companies: [{ robotsOverride: { since: "2026-11-30T09:00:00.000Z", covers: [ACME.careers_url, "https://acme.wd3.myworkdayjobs.com/acme"] } }],
  });
});

test("an override on a company the user does not follow is a parse error", () => {
  const parsed = parseCompanies([{ ...ACME, robots_override: { on_since: "2026-11-30T09:00:00Z" } }], "seed");
  expect(parsed).toEqual({ ok: false, errors: ["[0] Acme: robots_override is only for a company you follow"] });
});

test.each([
  ["true instead of an object", true, "must be an object"],
  ["no switch-on time", {}, "on_since must be the date and time"],
  ["a time that is not a date", { on_since: "yesterday" }, "on_since must be the date and time"],
  ["an unknown key", { on_since: "2026-11-30", hosts: ["*"] }, "hosts is not a setting"],
  ["a cover that is not a URL", { on_since: "2026-11-30", also_covers: ["*.acme.sa"] }, "also_covers must be a list of http(s) URLs"],
])("an override with %s is a parse error", (_name, override, message) => {
  const parsed = parseCompanies([{ ...ACME, robots_override: override }], "followed");
  expect(parsed.ok).toBe(false);
  expect(parsed.ok ? [] : parsed.errors).toEqual([expect.stringContaining(message)]);
});

test("a company name matches by name or alias, whole, on either side of LinkedIn's bar", () => {
  const stc: Company = { name: "stc", aliases: ["Saudi Telecom Company", "الاتصالات السعودية"], careersUrl: "https://careers.stc.com.sa/", robotsOverride: null };
  const match = companyMatcher([stc]);
  for (const text of ["STC", "saudi telecom company", "stc | الاتصالات السعودية", "Acme | stc"]) expect(match(text)).toBe(stc);
  for (const text of ["stc pay", "stc Bahrain", "", null]) expect(match(text)).toBeUndefined();
});

test("a seed company may name any sector and a city from the fixed list; the card's sector is set only for one it has words for", () => {
  const parsed = parseCompanies([{ ...ACME, name: "B", sector: "Mining!" }, { ...ACME, name: "C", city: "cairo" }], "seed");
  expect(parsed.ok ? [] : parsed.errors).toEqual([expect.stringContaining("B: sector must be one lower-case word"), expect.stringContaining("C: city must be one of")]);
  expect(parseCompanies([{ ...ACME, sector: "telecom", city: "riyadh" }, { ...ACME, name: "M", sector: "mining" }], "seed")).toEqual({
    ok: true,
    companies: [
      { name: "Acme", aliases: [], careersUrl: ACME.careers_url, robotsOverride: null, sector: "telecom", sectorSlug: "telecom", city: "riyadh" },
      { name: "M", aliases: [], careersUrl: ACME.careers_url, robotsOverride: null, sectorSlug: "mining" },
    ],
  });
  const seed = loadCompanies(join(import.meta.dir, "..", "scripts", "suggest_seed.json"), "seed");
  expect(seed.ok && seed.companies.find((c) => c.name === "stc")).toMatchObject({ sector: "telecom", city: "riyadh" });
});
