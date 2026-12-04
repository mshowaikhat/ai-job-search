// What setup_companies.ts hands /setup: a find the user has not confirmed is not followed, a captcha is its own outcome
// with the page and what to do about it, and the printed answer is short enough to read.
import { describe, expect, test } from "bun:test";
import { closeForPerson, openForPerson } from "../server/discover/captcha.ts";
import { captchaOf, discover, type Discovery, type TrailStep } from "../server/discover/discover.ts";
import type { Proc, Runner } from "../server/fetch/ladder.ts";
import { join } from "node:path";
import { loadCompanies } from "../server/companies.ts";
import { isVendorMarketing } from "../server/discover/ats.ts";
import { nameKey } from "../server/text.ts";
import { answerOf, compactTrail, findCompany, known } from "../scripts/setup_companies.ts";
import { parseAnswers } from "../scripts/setup_apply.ts";
import { CAPTCHA, fakeWeb, html } from "./fake_web.ts";

const none = { name: "Bank", aliases: [], careersUrl: "https://careers.known.sa/", robotsOverride: null };
const lists = [{ label: "known careers page", companies: [none] }];
const ok = (url: string): Discovery => ({ method: { kind: "list", url, vendor: null }, trail: [{ url: "x careers", depth: 0, result: "search" }, { url, depth: 0, result: "ok" }] });
const step = (result: TrailStep["result"], url: string, names?: string[]): TrailStep => ({ url, depth: 0, result, ...(names && { names }) });
const search = (d: Discovery) => async () => d;

describe("findCompany", () => {
  test("a site that may not be the company's is a find to confirm, not a follow", async () => {
    const d: Discovery = { method: { kind: "reader", vendor: "ashby", board: "fathom", url: "https://jobs.ashbyhq.com/fathom" }, trail: [step("name_unsure", "https://jobs.ashbyhq.com/fathom", ["Fathom Health"]), step("search", "q")] };
    const r = await findCompany("Fathom Sample", lists, search(d));
    const out = answerOf(["Fathom Sample"], [r]);
    expect(out.follow).toEqual([]);
    expect(out.confirm).toEqual([expect.objectContaining({ name: "Fathom Sample", careersUrl: "https://jobs.ashbyhq.com/fathom", doubt: ["Fathom Health"] })]);
    expect(out.notFollowed).toEqual([]);
  });

  test("a clear find and a known company are follows", async () => {
    const found = await findCompany("Acme Sample", lists, search(ok("https://careers.acme.sa/jobs")));
    const knownHit = await findCompany("Bank", lists, async () => { throw new Error("no search for a known company"); });
    const out = answerOf(["Acme Sample", "Bank"], [found, knownHit]);
    expect(out.follow.map((c) => c.name)).toEqual(["Acme Sample", "Bank"]);
    expect(out.confirm).toEqual([]);
  });

  test("a captcha is its own outcome with the page, what to do about it, and no 'not found' reason", async () => {
    const d: Discovery = { method: { kind: "none" }, trail: [step("search", "q"), step("captcha", "https://careers.acme.sa/jobs")], captcha: "https://careers.acme.sa/jobs" };
    const out = answerOf(["Acme Sample"], [await findCompany("Acme Sample", lists, search(d))]);
    expect(out.captcha).toEqual([{
      name: "Acme Sample", url: "https://careers.acme.sa/jobs", reason: "its careers page is behind a captcha",
      open: './ui/scripts/bunrun.cmd scripts/setup_companies.ts --open-captcha "https://careers.acme.sa/jobs"',
      retry: './ui/scripts/bunrun.cmd scripts/setup_companies.ts --json --visible-url "https://careers.acme.sa/jobs" "Acme Sample"',
    }]);
    expect(out.notFollowed).toEqual([]);
    expect(out.follow).toEqual([]);
  });

  test("a search that found no page stays not found, with its reason", async () => {
    const out = answerOf(["Qamar"], [await findCompany("Qamar", lists, search({ method: { kind: "none" }, trail: [step("search", "q")] }))]);
    expect(out.notFollowed).toEqual([{ name: "Qamar", reason: expect.stringContaining("no job list found for Qamar") }]);
    expect(out.captcha).toEqual([]);
  });

  test("setup_apply refuses the answer while a confirm or captcha company is left out, so none is followed unasked", async () => {
    const d: Discovery = { method: { kind: "list", url: "https://x.sa/jobs", vendor: null }, trail: [step("name_unsure", "https://x.sa/jobs", ["Other"])] };
    const out = answerOf(["Maybe Sample"], [await findCompany("Maybe Sample", lists, search(d))]);
    const parsed = parseAnswers({ companies: out });
    expect(parsed.ok).toBe(false);
    expect(JSON.stringify(parsed)).toContain("Maybe Sample");
    // The answer the user's yes produces is accepted.
    const yes = { ...out, follow: out.confirm.map(({ doubt: _d, ...c }) => c), confirm: [] };
    expect(parseAnswers({ companies: yes }).ok).toBe(true);
  });
});

describe("the printed trail", () => {
  const long: Discovery = {
    method: { kind: "list", url: "https://careers.acme.sa/jobs", vendor: null },
    trail: [step("name_unsure", "https://careers.acme.sa/jobs", ["Acme"]), step("search", "q"), ...Array.from({ length: 60 }, (_, i) => step("ok", `https://careers.acme.sa/p${i}`, ["Acme"])), step("ok", "https://careers.acme.sa/jobs")],
  };

  test("is cut to the doubt, the search and the page found, and the doubt still leads", () => {
    const short = compactTrail(long);
    expect(short.trail.map((s) => s.result)).toEqual(["name_unsure", "search", "ok"]);
    expect(short.trail.at(-1)?.url).toBe("https://careers.acme.sa/jobs");
    expect(short.method).toEqual(long.method);
  });

  test("the answer carries the short trail, and --full-trail the whole one", () => {
    const r = { name: "Acme", careersUrl: "https://careers.acme.sa/jobs", how: "found by searching", found: long };
    expect(JSON.stringify(answerOf(["Acme"], [r])).length).toBeLessThan(900);
    expect(answerOf(["Acme"], [r], true).follow[0]!.found!.trail).toHaveLength(63);
  });
});

describe("the captcha hand-off", () => {
  const recorder = () => {
    const calls: string[][] = [];
    const proc = (stdout: string): Proc => ({ code: 0, stdout, stderr: "" });
    const runner: Runner = { async exec(cmd) { calls.push(cmd); return proc(JSON.stringify({ success: true, data: {} })); }, async http() { throw new Error("no http"); }, daemonPid: () => null };
    return { calls, runner };
  };

  test("the page opens in a visible window on the app's own profile, under a session of its own", async () => {
    const { calls, runner } = recorder();
    expect(await openForPerson("https://careers.acme.sa/jobs", "profile-dir", runner)).toEqual({ ok: true });
    expect(calls[0]).toEqual(expect.arrayContaining(["--headed", "--profile", "profile-dir", "open", "https://careers.acme.sa/jobs"]));
    await closeForPerson(runner);
    expect(calls[1]).toEqual(["agent-browser", "--session", calls[0]![2]!, "close"]);
  });

  test("a window that did not open says why", async () => {
    const runner: Runner = { async exec() { return { code: 1, stdout: JSON.stringify({ success: false, error: "no display" }), stderr: "" }; }, async http() { throw new Error("no"); }, daemonPid: () => null };
    expect(await openForPerson("https://careers.acme.sa/", "p", runner)).toEqual({ ok: false, message: "no display" });
  });

  test("the retry starts at the visible rung, where the pass is kept, and reads the page the plain fetch could not", async () => {
    const site = { "https://qamar.sa/": { plain: CAPTCHA, browser: html(`<title>Qamar Lighting</title><a href="/job/Riyadh-Analyst/10012345/">Analyst</a><a href="/job/Jeddah-Engineer/10012346/">Engineer</a>`) } };
    const web = fakeWeb(site);
    const first = await discover({ name: "Qamar Lighting" }, { runner: web.runner, maxRung: "plain", search: async () => ["https://qamar.sa/"] });
    expect(captchaOf(first)).toBe("https://qamar.sa/");
    const retry = fakeWeb(site);
    const again = await discover({ name: "Qamar Lighting" }, { runner: retry.runner, maxRung: "visible", minRung: "visible", profileDir: "p", search: async () => ["https://qamar.sa/"] });
    expect(again.method).toMatchObject({ kind: "list" });
    expect(retry.fetched).toEqual([]);
    expect(retry.opened).toEqual(["https://qamar.sa/"]);
  });
});

describe("the known-company list", () => {
  const seed = loadCompanies(join(import.meta.dir, "..", "scripts", "suggest_seed.json"), "seed");
  const companies = seed.ok ? seed.companies : [];

  test("every name and alias is one company's, and every link is https and not a vendor's ad", () => {
    const keys = companies.flatMap((c) => [c.name, ...c.aliases].map(nameKey));
    expect(keys.filter((k, i) => keys.indexOf(k) !== i)).toEqual([]);
    for (const c of companies) {
      expect(c.careersUrl?.startsWith("https://")).toBe(true);
      expect(isVendorMarketing(c.careersUrl!)).toBe(false);
    }
  });

  test("the banks and telecoms a person names are found at once, by any of their usual names", () => {
    for (const name of ["Saudi National Bank", "SNB", "Al Rajhi Bank", "Riyad Bank", "Banque Saudi Fransi", "Saudi Investment Bank", "Arab National Bank", "Alinma Bank", "Bank AlBilad", "Bank AlJazira", "Mobily", "Zain KSA"]) {
      expect(known(name, [{ label: "known careers page", companies }]), name).not.toBeNull();
    }
    expect(companies.filter((c) => c.sector === "banking").length).toBeGreaterThanOrEqual(10);
    expect(companies.filter((c) => c.sector === "telecom").length).toBeGreaterThanOrEqual(3);
  });
});
