// A company with no careers page, followed on LinkedIn alone: how the follow list holds it, how a check reads it (by
// name on LinkedIn, never through careers discovery), and what the Companies row says when LinkedIn is off.
import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { followCompany, isFollowed, loadCompanies, parseCompanies, setCareersUrl, type Company } from "../server/companies.ts";
import { finishRun, getCompanySource, open, setCompanySource, startRun, type JobInput } from "../server/db/index.ts";
import { followedSource, LINKEDIN_ONLY_OFF, type CompanyDeps } from "../server/discover/company.ts";
import { followedViews } from "../server/health.ts";
import { parsePreferences, type Preferences } from "../server/prefs.ts";
import { refreshSource, type SourceResult } from "../server/refresh.ts";
import { failureOf, PROBLEMS, readNotes, rowState, sourceLine } from "../src/companies/model.ts";
import type { Followed } from "../src/lib/api.ts";
import { html, listRead } from "./fake_web.ts";

const NO_FILTERS = (parsePreferences({}) as { ok: true; prefs: Preferences }).prefs;
const BARQ: Company = { name: "Barq", aliases: [], careersUrl: null, robotsOverride: null };
const TABBY = { name: "Tabby", aliases: ["تابي"], careers_url: "https://tabby.pinpointhq.com/" };
const OLD_FILE = [
  TABBY,
  { careers_url: "https://jobs.elm.sa/careers" },
  { name: "Acme", careers_url: "https://careers.acme.sa/jobs", robots_override: { on_since: "2026-11-30T09:00:00Z", also_covers: ["https://acme.example/jobs"] } },
];
const tempFile = (raw: unknown) => {
  const path = join(mkdtempSync(join(tmpdir(), "linkedin-only-")), "followed_companies.json");
  writeFileSync(path, JSON.stringify(raw, null, 2) + "\n");
  return path;
};
const written = (path: string) => JSON.parse(readFileSync(path, "utf8")) as unknown[];

test("an old follow list loads as it did, and following a company on LinkedIn alone leaves every old entry as written", () => {
  const path = tempFile(OLD_FILE);
  const before = loadCompanies(path, "followed");
  expect(before).toMatchObject({ ok: true, companies: [{ name: "Tabby" }, { name: "jobs.elm.sa" }, { name: "Acme" }] });
  if (!before.ok) throw new Error("old file did not load");
  expect(before.companies.every((c) => typeof c.careersUrl === "string")).toBe(true);

  const result = followCompany(path, { name: "Barq", careersUrl: null });
  expect(result).toEqual({ ok: true, company: BARQ, added: true });
  expect(written(path)).toEqual([...OLD_FILE, { name: "Barq", linkedin_only: true }]);
  const after = loadCompanies(path, "followed");
  expect(after).toEqual({ ok: true, companies: [...before.companies, BARQ] });
});

test("a company with no careers link is { name, linkedin_only: true }, and nothing else without a link is accepted", () => {
  expect(parseCompanies([{ name: "Barq", linkedin_only: true }], "followed")).toEqual({ ok: true, companies: [BARQ] });
  // The old rule stands for every entry that does not say it follows on LinkedIn alone.
  expect(parseCompanies([{ name: "Barq" }], "followed")).toEqual({ ok: false, errors: ["[0] needs an http(s) careers_url"] });
  expect(parseCompanies([{ name: "Barq", linkedin_only: false }], "followed")).toMatchObject({ ok: false });
  expect(parseCompanies([{ linkedin_only: true }], "followed")).toEqual({ ok: false, errors: ["[0] a linkedin_only company needs a name"] });
  expect(parseCompanies([{ name: "Barq", linkedin_only: true, careers_url: "https://barq.example/jobs" }], "followed")).toEqual({
    ok: false,
    errors: ["[0] linkedin_only is only for a company with no careers_url, and is true"],
  });
  expect(parseCompanies([{ name: "Barq", linkedin_only: true }], "seed")).toEqual({ ok: false, errors: ["[0] linkedin_only is only for a company you follow"] });
  expect(parseCompanies([{ name: "Barq", linkedin_only: true, robots_override: { on_since: "2026-11-30T09:00:00Z" } }], "followed")).toEqual({
    ok: false,
    errors: ["[0] Barq: robots_override needs a careers_url"],
  });
});

test("following on LinkedIn alone twice, or under a name the list already answers to, adds nothing", () => {
  const path = tempFile([TABBY]);
  expect(followCompany(path, { name: "Barq", careersUrl: null })).toMatchObject({ added: true });
  expect(followCompany(path, { name: " barq ", careersUrl: null })).toMatchObject({ ok: true, added: false, company: { name: "Barq" } });
  expect(followCompany(path, { name: "تابي", careersUrl: null })).toMatchObject({ ok: true, added: false, company: { name: "Tabby" } });
  expect(written(path)).toEqual([TABBY, { name: "Barq", linkedin_only: true }]);
});

test("two companies with no link are never the same company for lacking one", () => {
  const thmanyah: Company = { ...BARQ, name: "Thmanyah" };
  expect(isFollowed(thmanyah, [BARQ])).toBe(false);
  expect(isFollowed({ name: "Barq", careersUrl: null }, [BARQ])).toBe(true);
  // A suggestion with no board is judged by its name alone.
  expect(isFollowed({ name: "Other", careersUrl: null }, [BARQ])).toBe(false);
});

test("adding a careers link later turns the entry into a page entry and keeps the rest of it", () => {
  const path = tempFile([TABBY, { name: "Barq", aliases: ["برق"], linkedin_only: true }]);
  const changed = setCareersUrl(path, "Barq", "https://barq.example/careers");
  expect(changed).toMatchObject({ ok: true, company: { name: "Barq", careersUrl: "https://barq.example/careers" } });
  expect(written(path)).toEqual([TABBY, { name: "Barq", aliases: ["برق"], careers_url: "https://barq.example/careers" }]);
  expect(loadCompanies(path, "followed")).toMatchObject({ ok: true, companies: [{ name: "Tabby" }, { name: "Barq", careersUrl: "https://barq.example/careers" }] });
});

// The reads a check can make; each says it was called, so a test can say what was never called.
function deps(linkedin: SourceResult | null) {
  const calls: string[] = [];
  const d: CompanyDeps = {
    async discover(start) {
      calls.push(`discover ${"url" in start ? start.url : start.name}`);
      return { method: { kind: "none" }, trail: [] };
    },
    readReader: async () => (calls.push("reader"), { kind: "error", message: "not read" }),
    readList: async (url) => (calls.push(`list ${url}`), listRead({ kind: "ok", rung: "plain", html: html("<p>no jobs</p>"), finalUrl: url })),
    ...(linkedin && {
      readLinkedIn: async (name: string) => {
        calls.push(`linkedin ${name}`);
        return linkedin;
      },
    }),
  };
  return { d, calls };
}
const card = (n: number): JobInput => ({ source: "linkedin-search", url: `https://sa.linkedin.com/jobs/view/${n}`, title: `Data Analyst ${n}`, company: "Barq" });

test("a company with no careers page is read on LinkedIn by its name, and careers discovery never runs for it", async () => {
  const store = open(":memory:");
  const { d, calls } = deps({ kind: "ok", postings: [card(1), card(2)] });
  const source = followedSource(store, BARQ, d);
  const report = await refreshSource(store, source, NO_FILTERS);

  expect(report).toMatchObject({ source: "company:Barq", outcome: "ok", fetched: 2, needsAttention: false, rediscovered: false });
  expect(calls).toEqual(["linkedin Barq"]);
  // Nothing was found for it, so nothing is stored as how to read its careers page.
  expect(getCompanySource(store, "Barq")).toBeNull();
  expect(source.rediscover).toBeUndefined();
});

test("LinkedIn listing nothing for a company with no careers page is an empty list, which needs no attention", async () => {
  const store = open(":memory:");
  const { d, calls } = deps({ kind: "ok", postings: [] });
  const report = await refreshSource(store, followedSource(store, BARQ, d), NO_FILTERS);
  expect(report).toMatchObject({ outcome: "ok", fetched: 0, needsAttention: false, how: { empty: true } });
  expect(calls).toEqual(["linkedin Barq"]);
});

test("LinkedIn failing for it is the run's error, with no look at a careers page", async () => {
  const store = open(":memory:");
  const { d, calls } = deps({ kind: "error", message: "HTTP 429" });
  const report = await refreshSource(store, followedSource(store, BARQ, d), NO_FILTERS);
  expect(report).toMatchObject({ outcome: "error", error: "HTTP 429" });
  expect(calls).toEqual(["linkedin Barq"]);
});

test("with LinkedIn off, a company with no careers page is not read, and the run says why", async () => {
  const store = open(":memory:");
  const { d, calls } = deps(null);
  const report = await refreshSource(store, followedSource(store, BARQ, d), NO_FILTERS);
  expect(report).toMatchObject({ outcome: "error", error: `Barq ${LINKEDIN_ONLY_OFF}` });
  expect(calls).toEqual([]);
});

test("once it has a careers link, its page is read and LinkedIn is read beside it, on every check", async () => {
  const store = open(":memory:");
  const page = "https://barq.example/careers";
  const listed = html(`<a href="/job/Riyadh-Analyst/2001/">Analyst</a>`);
  const calls: string[] = [];
  const d: CompanyDeps = {
    discover: async (start) => (calls.push("discover"), { method: { kind: "list", url: "url" in start ? start.url : page, vendor: null }, trail: [{ url: page, depth: 0, result: "ok", jobLinks: 1 }] }),
    readReader: async () => ({ kind: "error", message: "not read" }),
    readList: async (url) => (calls.push("list"), listRead({ kind: "ok", rung: "plain", html: listed, finalUrl: url })),
    readLinkedIn: async () => (calls.push("linkedin"), { kind: "ok", postings: [card(1)] }),
  };
  const report = await refreshSource(store, followedSource(store, { ...BARQ, careersUrl: page }, d), NO_FILTERS);
  expect(report.outcome).toBe("ok");
  // LinkedIn is asked as the read starts and waits its turn; the careers page is found, then read.
  expect(calls.filter((c) => c !== "linkedin")).toEqual(["discover", "list"]);
  expect(calls.filter((c) => c === "linkedin")).toHaveLength(1);
  expect(getCompanySource(store, "Barq")).toMatchObject({ startUrl: page, method: { kind: "list" } });
});

const row = (store: ReturnType<typeof open>, linkedinOn: boolean) => followedViews(store, [BARQ], { inbox: [], linkedinOn })[0]!;

test("the Companies list says a company with no careers page is not read while LinkedIn is off, and reads it on LinkedIn when it is on", () => {
  const store = open(":memory:");
  const off = row(store, false);
  expect(off).toMatchObject({ name: "Barq", careersUrl: null, health: { state: "needs_look", reason: "linkedin_off" }, source: { why: "no_list", careers: false, linkedin: false } });

  const on = row(store, true);
  expect(on).toMatchObject({ careersUrl: null, health: { state: "unchecked" }, source: { why: "no_list", careers: false, linkedin: true } });

  const id = startRun(store, "company:Barq");
  finishRun(store, id, { outcome: "ok", fetched: 3, new: 3, merged: 0, hidden: 0 });
  expect(row(store, true).health).toMatchObject({ state: "working", onBoard: 3 });
  // The same read, with LinkedIn switched off since: the row says it is not read now.
  expect(row(store, false).health).toMatchObject({ state: "needs_look", reason: "linkedin_off" });
});

test("an earlier page found for the same name is no part of a company with no careers page", () => {
  const store = open(":memory:");
  setCompanySource(store, "Barq", { startUrl: "https://barq.example/careers", method: { kind: "none" }, trail: [] });
  expect(getCompanySource(store, "Barq")).not.toBeNull();
  expect(row(store, true).health).toEqual({ state: "unchecked" });
});

const asRow = (careersUrl: Followed["careersUrl"], health: Followed["health"], linkedin: boolean): Followed => ({
  name: "Barq", careersUrl, health, inbox: 0, source: { why: "no_list", careers: careersUrl !== null, linkedin, optedOut: false }, read: null, page: null, robotsAllowed: false,
  interest: [], linkedinUrl: null, linkedin: null, held: null,
});
const AT = "2026-12-02T08:00:00.000Z";

test("the row of a company with no careers page has the source line that says LinkedIn is all there is, in every state it is read", () => {
  const none = { refresh: null, tasks: [] };
  const key = (c: Followed) => readNotes(c).map((n) => n.key);
  for (const health of [{ state: "unchecked" }, { state: "working", openJobs: 2, onBoard: 5, board: 5, inPlaces: null, setAside: 3, checkedAt: AT }, { state: "empty", checkedAt: AT }] as const) {
    expect(sourceLine(asRow(null, health, true))).toBe("companies.source.linkedin");
  }
  expect(key(asRow(null, { state: "unchecked" }, true))).toEqual([]);
  expect(key(asRow(null, { state: "working", openJobs: 2, onBoard: 5, board: 5, inPlaces: null, setAside: 3, checkedAt: AT }, true))).toEqual(["companies.read.counts"]);
  expect(key(asRow(null, { state: "empty", checkedAt: AT }, true))).toEqual(["companies.read.empty.linkedin"]);
  expect(rowState(asRow(null, { state: "working", openJobs: 2, onBoard: 5, board: 5, inPlaces: null, setAside: 3, checkedAt: AT }, true), none)).toEqual({ kind: "ok", checkedAt: AT });
  // A company with a careers page, with LinkedIn off, is read from its page only.
  expect(sourceLine(asRow("https://barq.example/careers", { state: "unchecked" }, false))).toBe("companies.source.careers");
});

test("with LinkedIn off the row is a problem that offers Settings and a careers link, and does not claim it is read", () => {
  const off = asRow(null, { state: "needs_look", reason: "linkedin_off", checkedAt: null, error: null }, false);
  expect(rowState(off, { refresh: null, tasks: [] })).toEqual({ kind: "problem", problem: "linkedin_off", lastReachedAt: null });
  expect(PROBLEMS.linkedin_off.fixes).toEqual(["settings", "relink"]);
  expect(readNotes(off)).toEqual([]);
});

test("a follow that found no careers page offers LinkedIn only when the server said LinkedIn is on", () => {
  expect(failureOf("not_found")).toBe("not_found");
  expect(failureOf("not_found_linkedin")).toBe("not_found_linkedin");
  expect(failureOf("only_linkedin")).toBe("only_linkedin");
});
