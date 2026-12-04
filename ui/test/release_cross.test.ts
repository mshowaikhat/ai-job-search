// What holds only when the branches of the Saudi 1.2 release work together: register-interest doors with LinkedIn read
// beside the careers page, a company followed on LinkedIn alone that discovery and doors never touch, a door job and
// its LinkedIn copy shown once, and Workday portals recognised in one place.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getCompanySource, inboxJobs, open, setCompanySource, type JobInput } from "../server/db/index.ts";
import { followedSource, type CompanyDeps } from "../server/discover/company.ts";
import { isAtsHost, matchUrl } from "../server/discover/ats.ts";
import type { Door } from "../server/discover/doors.ts";
import { followedViews } from "../server/health.ts";
import { parsePreferences, type Preferences } from "../server/prefs.ts";
import { refreshSource } from "../server/refresh.ts";
import { loadCompanies } from "../server/companies.ts";
import { workspace } from "../server/workspace.ts";
import { apply, parseAnswers } from "../scripts/setup_apply.ts";
import { html, listRead } from "./fake_web.ts";

const PREFS = (parsePreferences({ linkedin: { enabled: true } }) as { ok: true; prefs: Preferences }).prefs;
const ACME = { name: "Acme", aliases: [], careersUrl: "https://www.acme.sa/careers", robotsOverride: null };
const MAIN = "https://www.acme.sa/careers/jobs/";
const INTERN = "https://www.acme.sa/careers/internships/";
const FORM = "https://www.acme.sa/careers/future/";

const deps = (over: Partial<CompanyDeps> = {}): CompanyDeps => ({
  discover: async () => ({ method: { kind: "none" }, trail: [] }),
  readReader: async () => ({ kind: "error", message: "no reader" }),
  readList: async (url) => listRead({ kind: "ok", rung: "plain", html: html(url === INTERN ? `<a href="/job/Khobar-Intern/80021/">Data Analytics</a>` : `<a href="/job/Riyadh-Analyst/80001/">Data Analyst</a>`), finalUrl: url }),
  ...over,
});

test("a company with doors is read on LinkedIn too, and its internship job and the LinkedIn copy of it are one job, at the careers link, with its door", async () => {
  const store = open(":memory:");
  const doors: Door[] = [
    { program: "jobs", how: "list", url: MAIN, label: "Jobs" },
    { program: "internship", how: "list", url: INTERN, label: "Internship Program" },
    { program: "jobs", how: "form", url: FORM, label: "Future opportunities" },
  ];
  setCompanySource(store, "Acme", { startUrl: ACME.careersUrl, method: { kind: "list", url: MAIN, vendor: null }, trail: [], doors });
  const card: JobInput = {
    source: "linkedin-search", url: "https://sa.linkedin.com/jobs/view/data-analytics-intern-at-acme-5101", title: "Data Analytics", company: "Acme",
    location: "Khobar, Saudi Arabia", description: "Longer text from LinkedIn. ".repeat(30),
  };
  let asked = 0;
  const readLinkedIn: CompanyDeps["readLinkedIn"] = async () => {
    asked++;
    return { kind: "ok", postings: [card] };
  };
  const report = await refreshSource(store, followedSource(store, ACME, deps({ readLinkedIn })), PREFS);
  expect(asked).toBe(1);
  expect(report).toMatchObject({ outcome: "ok", silentMerges: 1 });

  const listed = inboxJobs(store).filter((j) => j.title === "Data Analytics");
  expect(listed).toHaveLength(1);
  expect(listed[0]!.url).toBe("https://www.acme.sa/job/Khobar-Intern/80021/");
  expect(listed[0]!.door).toBe("internship");
  expect(listed[0]!.copies.map((c) => c.url)).toEqual([card.url]);
});

test("a site that only takes a profile reads no careers jobs and still reads LinkedIn when it is on, and says nothing of LinkedIn when it is off", async () => {
  const store = open(":memory:");
  const form: Door = { program: "jobs", how: "form", url: FORM, label: "Future opportunities" };
  setCompanySource(store, "Acme", { startUrl: ACME.careersUrl, method: { kind: "none" }, trail: [], doors: [form] });
  const card: JobInput = { source: "linkedin-search", url: "https://sa.linkedin.com/jobs/view/analyst-at-acme-5102", title: "Analyst", company: "Acme", location: "Riyadh, Saudi Arabia" };
  const on = await refreshSource(store, followedSource(store, ACME, deps({ discover: async () => ({ method: { kind: "none" }, trail: [], doors: [form] }), readLinkedIn: async () => ({ kind: "ok", postings: [card] }) })), PREFS);
  expect(on).toMatchObject({ outcome: "ok", fetched: 0, new: 1, how: { linkedin: { found: 1, error: null } } });
  const views = followedViews(store, [ACME], { inbox: [], linkedinOn: true });
  expect(views[0]).toMatchObject({ health: { state: "interest" }, interest: [{ url: FORM, how: "form" }], source: { careers: true, linkedin: true } });
  expect(followedViews(store, [ACME], { inbox: [], linkedinOn: false })[0]).toMatchObject({ source: { careers: true, linkedin: false } });
});

test("a company followed on LinkedIn alone is never discovered, never gets doors, and is read on LinkedIn by name", async () => {
  const store = open(":memory:");
  const barq = { name: "Barq", aliases: [], careersUrl: null, robotsOverride: null };
  const card: JobInput = { source: "linkedin-search", url: "https://sa.linkedin.com/jobs/view/analyst-at-barq-5201", title: "Analyst", company: "Barq", location: "Riyadh, Saudi Arabia" };
  const asked: string[] = [];
  const boom = async (): Promise<never> => {
    throw new Error("a company with no careers page is never discovered or read as a page");
  };
  const report = await refreshSource(store, followedSource(store, barq, deps({
    discover: boom, readList: boom, readReader: boom,
    readLinkedIn: async (name) => {
      asked.push(name);
      return { kind: "ok", postings: [card] };
    },
  })), PREFS);
  expect(report).toMatchObject({ outcome: "ok", fetched: 1 });
  expect(asked).toEqual(["Barq"]);
  expect(getCompanySource(store, "Barq")).toBeNull();
  const view = followedViews(store, [barq], { inbox: [], linkedinOn: true })[0]!;
  expect(view.interest).toEqual([]);
  expect(view.health.state).not.toBe("interest");
});

let repo: string;
beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), "release-cross-"));
});
afterEach(() => rmSync(repo, { recursive: true, force: true }));

test("setup keeps a LinkedIn-only company apart from a register-interest one: only the second has a task, and neither can be both", async () => {
  const url = "https://www.nesr-samples.com/careers.html";
  const found = { method: { kind: "none" }, trail: [{ url, depth: 0, result: "ok", jobLinks: 0 }], doors: [{ program: "jobs", how: "form", url, label: "NESR - Careers" }] };
  const companies = {
    named: ["NESR Sample", "Example Startup"],
    follow: [{ name: "Example Startup", linkedinOnly: true }],
    interest: [{ name: "NESR Sample", careersUrl: url, found, linkedinUrl: "https://www.linkedin.com/company/nesr-sample" }],
    notFollowed: [],
  };
  const base = { linkedin: { enabled: true, followedCompanies: true, locations: ["Riyadh, Saudi Arabia"] } };
  const parsed = parseAnswers({ ...base, companies });
  if (!parsed.ok) throw new Error(parsed.errors.join("\n"));
  const r = await apply(repo, parsed.answers, { system: false });
  expect(r.problems).toEqual([]);
  expect(r.done).toContain("Now following on LinkedIn only, since they have no careers page: Example Startup.");
  expect(r.done).toContain(`  NESR Sample: ${url}`);
  expect(r.done.some((l) => l.includes("Example Startup:"))).toBe(false);

  const ws = workspace(repo);
  const list = loadCompanies(ws.companies, "followed");
  if (!list.ok) throw new Error(list.errors.join("\n"));
  const store = open(ws.db, repo);
  const views = followedViews(store, list.companies, { inbox: [], linkedinOn: true });
  store.db.close();
  expect(views.find((v) => v.name === "NESR Sample")).toMatchObject({ health: { state: "interest" }, linkedinUrl: "https://www.linkedin.com/company/nesr-sample", source: { linkedin: true } });
  expect(views.find((v) => v.name === "Example Startup")).toMatchObject({ careersUrl: null, interest: [], source: { careers: false, linkedin: true } });

  // A LinkedIn-only entry has no page to have found anything on, and an interest entry always has one.
  expect(parseAnswers({ ...base, companies: { ...companies, follow: [{ name: "Example Startup", linkedinOnly: true, found }] } }).ok).toBe(false);
  expect(parseAnswers({ ...base, companies: { ...companies, interest: [{ name: "NESR Sample", linkedinOnly: true }] } }).ok).toBe(false);
});

test("Workday portals are one reader's: both URL shapes are an ATS host and read by the Workday reader, and nothing else claims them", () => {
  const site = "https://wd3.myworkdaysite.com/recruiting/yokogawa/yokogawa-career-site";
  const tenant = "https://samplepay.wd5.myworkdayjobs.com/en-US/Careers";
  for (const url of [site, tenant]) {
    expect(isAtsHost(new URL(url).hostname)).toBe(true);
    expect(matchUrl(url)).toMatchObject({ kind: "reader", vendor: "workday", url });
  }
  // The bare host is a landing page, not a company's list.
  expect(matchUrl("https://wd3.myworkdaysite.com/")).toBeNull();
});
