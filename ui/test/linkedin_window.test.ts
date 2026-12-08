// Each LinkedIn search looks back from its own last run (refresh.ts searchHours, db linkedin_searches), not from the
// whole source's, and is marked as run only once its jobs are stored after a search that LinkedIn did not refuse.
import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Company } from "../server/companies.ts";
import { lastSearched, linkedinCounts, open, type Store } from "../server/db/index.ts";
import { linkedinQueue, linkedinSource, readCompanyOnLinkedIn, searchKey, type LinkedInSearch } from "../server/linkedin.ts";
import { parsePreferences, type LinkedInSettings, type Preferences } from "../server/prefs.ts";
import { refreshSource, searchHours, type Source } from "../server/refresh.ts";

const PREFS = (parsePreferences({ linkedin: { enabled: true } }) as { ok: true; prefs: Preferences }).prefs;
const ON: LinkedInSettings = { ...PREFS.linkedin, locations: ["Riyadh, Saudi Arabia"] };
const ACME: Company = { name: "Acme", aliases: [], careersUrl: "https://acme.example/careers", robotsOverride: null };
const HOUR = 3_600_000;
const T0 = new Date("2026-12-01T09:00:00.000Z");
const later = (ms: number) => new Date(T0.getTime() + ms);

// A linkedin-search CLI that logs each call's arguments and answers one card a search (a short page, so one request a
// search). "-q Refused" is refused with a 429, "-q Signin" gets LinkedIn's sign-in page with no cards.
const dir = mkdtempSync(join(tmpdir(), "ksa-linkedin-window-"));
const calls = join(dir, "calls.log");
const cli = join(dir, ".agents", "skills", "linkedin-search", "cli", "src", "cli.ts");
mkdirSync(join(cli, ".."), { recursive: true });
writeFileSync(cli, `import { appendFileSync } from "node:fs";
const args = process.argv.slice(2);
const get = (flag) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : null);
appendFileSync(${JSON.stringify(calls)}, JSON.stringify(args) + "\\n");
const q = get("-q") ?? "";
if (q === "Refused") {
  console.error(JSON.stringify({ error: "Request failed: 429 Too Many Requests", code: "SEARCH_FAILED" }));
  process.exit(1);
}
const id = [...(q + get("-l"))].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 1e9, 7);
const results = q === "Signin" ? [] : [{ id: String(id), title: q + " Analyst", company: q === "Acme" ? "Acme" : "Other", url: "https://sa.linkedin.com/jobs/view/" + id }];
console.log(JSON.stringify({ meta: { count: results.length, page: 1, ...(q === "Signin" && { signin: true }) }, results }));
`);
const opened: Store[] = [];
afterAll(() => {
  for (const s of opened) s.db.close();
  rmSync(dir, { recursive: true, force: true });
});
const store = (): Store => {
  const s = open(":memory:");
  opened.push(s);
  return s;
};

// The window each search was sent with, by its keywords: `--jobage-minutes` in hours, or `--jobage` in days.
function sent(): Record<string, string> {
  const lines = readFileSync(calls, "utf8").trim().split("\n").map((l) => JSON.parse(l) as string[]);
  rmSync(calls);
  const flag = (args: string[], name: string) => (args.includes(name) ? args[args.indexOf(name) + 1]! : null);
  return Object.fromEntries(lines.map((a) => {
    const minutes = flag(a, "--jobage-minutes");
    return [flag(a, "-q") ?? "", minutes ? `${Number(minutes) / 60}h` : `${flag(a, "--jobage")}d`];
  }));
}

const roles = (s: Store, names: string[]): Source => linkedinSource(cli, dir, 30, { settings: ON, roles: names, followed: [], pace: linkedinQueue(s, { gap: { min: 0, max: 0 }, log: () => {} }) });
const role = (keywords: string): LinkedInSearch => ({ location: ON.locations[0]!, keywords, company: null });

test("a search never run looks back 14 days; one that ran, the time since plus a day, in whole hours, up to 30 days", () => {
  expect(searchHours(null, T0)).toBe(14 * 24);
  expect(searchHours(T0, later(30 * 60_000))).toBe(25);
  expect(searchHours(T0, later(3 * 24 * HOUR))).toBe(96);
  expect(searchHours(T0, later(3 * 24 * HOUR + 1))).toBe(97);
  expect(searchHours(T0, later(90 * 24 * HOUR))).toBe(30 * 24);
});

test("a search is remembered by its kind, keywords and place, whatever their case and spacing", () => {
  expect(searchKey(role("Data  Analyst "))).toBe(searchKey(role("data analyst")));
  expect(searchKey(role("Acme"))).not.toBe(searchKey({ ...role("Acme"), company: ACME }));
  expect(searchKey(role("Data Analyst"))).not.toBe(searchKey({ ...role("Data Analyst"), location: "Jeddah, Saudi Arabia" }));
});

test("each role search looks back from its own last run: 30 minutes later a day and an hour, a role added then 14 days", async () => {
  const s = store();
  await refreshSource(s, roles(s, ["Data Analyst"]), PREFS, { now: T0 });
  expect(sent()).toEqual({ "Data Analyst": "336h" });
  expect(lastSearched(s, searchKey(role("Data Analyst")))).toEqual(T0);

  await refreshSource(s, roles(s, ["Data Analyst", "Cloud Engineer"]), PREFS, { now: later(30 * 60_000) });
  expect(sent()).toEqual({ "Data Analyst": "25h", "Cloud Engineer": "336h" });

  await refreshSource(s, roles(s, ["Data Analyst", "Cloud Engineer"]), PREFS, { now: later(30 * 60_000 + 3 * 24 * HOUR) });
  expect(sent()).toEqual({ "Data Analyst": "96h", "Cloud Engineer": "96h" });
});

test("a refused search keeps its older time, and the next run looks back from there", async () => {
  const s = store();
  await refreshSource(s, roles(s, ["Data Analyst", "Refused"]), PREFS, { now: T0 });
  sent();
  expect(lastSearched(s, searchKey(role("Refused")))).toBeNull();
  await refreshSource(s, roles(s, ["Data Analyst", "Refused"]), PREFS, { now: later(2 * HOUR) });
  expect(sent()).toEqual({ "Data Analyst": "26h", Refused: "336h" });
  expect(lastSearched(s, searchKey(role("Data Analyst")))).toEqual(later(2 * HOUR));
  expect(lastSearched(s, searchKey(role("Refused")))).toBeNull();
});

test("a sign-in page in place of results is a refusal: counted refused and not marked as run", async () => {
  const s = store();
  await refreshSource(s, roles(s, ["Signin"]), PREFS, { now: T0 });
  sent();
  expect(lastSearched(s, searchKey(role("Signin")))).toBeNull();
  expect(linkedinCounts(s)).toMatchObject([{ kind: "role", sent: 1, refused: 1 }]);
});

test("a company's Look now marks its searches once its jobs are stored; a window the person chose holds for every search", async () => {
  const s = store();
  const company = (): Source => ({
    name: "company:Acme",
    run: async () => ({ kind: "ok", postings: [] }),
    linkedin: (window) => readCompanyOnLinkedIn(cli, dir, 30, { settings: ON, company: ACME, followed: [ACME] }, window),
  });
  const report = await refreshSource(s, company(), PREFS, { now: T0 });
  expect(sent()).toEqual({ Acme: "336h" });
  expect(report).toMatchObject({ outcome: "ok", new: 1 });
  expect(lastSearched(s, searchKey({ ...role("Acme"), company: ACME }))).toEqual(T0);
  await refreshSource(s, company(), PREFS, { now: later(HOUR), days: 7 });
  expect(sent()).toEqual({ Acme: "7d" });
});

test("the suggestions run, which stores nothing, marks no search as run", async () => {
  const s = store();
  const result = await roles(s, ["Data Analyst"]).run({ days: 30 });
  expect(result.kind).toBe("ok");
  expect(sent()).toEqual({ "Data Analyst": "30d" });
  expect(lastSearched(s, searchKey(role("Data Analyst")))).toBeNull();
});
