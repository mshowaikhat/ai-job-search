import { expect, test } from "bun:test";
import { parseCompanies } from "../server/follow.ts";

const ACME = { name: "Acme", careers_url: "https://careers.acme.sa/jobs" };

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
