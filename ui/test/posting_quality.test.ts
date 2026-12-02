// Postings that should not be taken as they come: old ones, events and lists of jobs, and agencies' (items 37, 48 and 49
// of the owner's second-device notes). The titles and company names are the kinds the owner's list held.
import { expect, test } from "bun:test";
import { isAgency } from "../server/agency.ts";
import { inboxEntries, inboxOrder, open, saveScores, startScoreRun, syncVerdicts, upsertJob, type JobInput } from "../server/db/index.ts";
import { applyFilters, FRESH_DAYS } from "../server/filters.ts";
import { parsePreferences, type Preferences } from "../server/prefs.ts";
import { notAJob, titleGate } from "../server/relevance.ts";

const prefs = (raw: object = {}): Preferences => {
  const parsed = parsePreferences(raw);
  if (!parsed.ok) throw new Error(parsed.errors.join("; "));
  return parsed.prefs;
};
const job = (postedAt: string | null) => ({ title: "Cloud Engineer", location: "Riyadh, Saudi Arabia", salaryMin: null, salaryMax: null, salaryCurrency: null, postedAt });
const TODAY = new Date(2026, 11, 3, 10, 0);

test("a posting dated more than 14 days ago is set aside as old; an undated one and a recent one are not", () => {
  expect(FRESH_DAYS).toBe(14);
  expect(applyFilters(job("2026-11-19"), prefs(), TODAY).failed).toEqual([]);
  expect(applyFilters(job("2026-11-18"), prefs(), TODAY).failed).toEqual(["age"]);
  expect(applyFilters(job("2026-04-16"), prefs(), TODAY).failed).toEqual(["age"]);
  expect(applyFilters(job(null), prefs(), TODAY).failed).toEqual([]);
  expect(applyFilters(job("2026-12-03"), prefs(), TODAY).failed).toEqual([]);
});

test("a job that ages past the rule is set aside by the next day's verdicts without any other change", () => {
  const store = open(":memory:");
  const p = prefs({ roles: ["Cloud Engineer"] });
  const day = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);
  upsertJob(store, { source: "company:Acme", url: "https://careers.acme.sa/jobs/101", company: "Acme", title: "Cloud Engineer", postedAt: day(13) });
  upsertJob(store, { source: "company:Acme", url: "https://careers.acme.sa/jobs/102", company: "Acme", title: "Cloud Engineer II", postedAt: day(20) });
  syncVerdicts(store, p);
  const rows = Object.fromEntries(inboxEntries(store).map((e) => [e.title, e.setAside]));
  expect(rows["Cloud Engineer"]).toBeNull();
  expect(rows["Cloud Engineer II"]).toEqual({ kind: "filter", filters: ["age"] });
});

test("an event or a list of jobs is not a job, whatever the user's roles", () => {
  const gate = titleGate(prefs({ roles: ["Software Engineer"] }));
  for (const title of [
    "WE ARE HIRING | 11 CAREER OPPORTUNITIES IN CONSTRUCTION & INFRASTRUCTURE",
    "Prince Sultan University Career Expo 2024",
    "Cabin Crew Recruitment Event",
    "Walk-in Interviews for Engineers",
    "معرض الوظائف 2026",
  ]) {
    expect([title, gate(title).tier, gate(title).why.code]).toEqual([title, "off_target", "not_a_job"]);
  }
  // One job is still one job: a title that merely holds one of the words.
  for (const title of ["Software Engineer", "Recruitment Specialist", "Event Coordinator", "Career Development Engineer", "3 Years Experience Software Engineer"]) {
    expect([title, notAJob(title)]).toEqual([title, null]);
  }
  expect(titleGate(prefs())("Career Expo 2024")).toMatchObject({ tier: "off_target", why: { code: "not_a_job" } });
});

test("a recruiter's or anonymous company is an agency; a named employer is not", () => {
  for (const name of [
    "Confidential", "Stealth Startup", "Talents First - Executive Search & Selection", "Eram Talent", "LeadingEdge HR Solutions", "Hays",
    "Maharah Human Resources", "Michael Page", "Randstad Saudi Arabia", "شركة النخبة للتوظيف",
  ]) {
    expect([name, isAgency(name)]).toEqual([name, true]);
  }
  for (const name of [
    "Saudi National Bank", "stc", "Tabby", "Datamatics Technologies", "Airbus", "Human Resources Development Fund", "Ministry of Human Resources", "Zain KSA",
    "Qualcomm", null,
  ]) {
    expect([name, isAgency(name)]).toEqual([name, false]);
  }
});

test("an agency's posting is listed below a named employer's, whatever its fit, and is marked", () => {
  const store = open(":memory:");
  const post = (company: string, n: number): JobInput => ({ source: "linkedin-search", url: `https://www.linkedin.com/jobs/view/44000000${n}`, company, title: "Cloud Engineer", location: "Riyadh, Saudi Arabia" });
  const ids = [["Hays", 1], ["Saudi National Bank", 2], ["Tabby", 3]].map(([c, n]) => upsertJob(store, post(c as string, n as number)).id);
  const run = startScoreRun(store, { runtime: "claude", model: "m", effort: null, lang: "en", jobs: 2 });
  const score = (jobId: string, aiScore: number) => ({ jobId, aiScore, reasons: [], gaps: [], summary: "", lang: "en" as const, guard: "clean" });
  saveScores(store, run, [score(ids[0]!, 90), score(ids[1]!, 60)]);
  syncVerdicts(store, prefs({ roles: ["Cloud Engineer"] }));
  const rows = inboxEntries(store);
  expect(rows.map((r) => [r.company, r.agency])).toEqual([["Saudi National Bank", false], ["Tabby", false], ["Hays", true]]);
  expect(inboxOrder({ id: "a", tier: "on_target", fresh: true, score: null, postedAt: null, firstSeen: "x", agency: true }, { id: "b", tier: "on_target", fresh: true, score: null, postedAt: null, firstSeen: "x" })).toBeGreaterThan(0);
});
