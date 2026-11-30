// The made-up users behind each `?scenario=` that shots.ts and impeccable.ts shoot. Every scenario is a real server
// state, never a switch inside the UI: the page under test is the page a user gets.
import type { Scenario } from "../src/screens.ts";
import { FIXTURE_COMPANY, FIXTURE_SUGGESTIONS, serveFixture, type FixtureJob, type FixtureOptions } from "./fixture_workspace.ts";

const company = (name: string, host: string) => ({ name, careers_url: `https://${host}/careers` });

// Six followed companies, two of them Arabic, checked two hours ago, nothing new, in every state a company can be in:
// two read well (one through its ATS), one that found no jobs this time, one whose jobs page was not found, one that
// has not answered for two checks, and one not checked yet.
const NORMAL = [
  FIXTURE_COMPANY,
  company("مثال للتقنية", "jobs.example.sa"),
  company("Sample Health", "careers.example-health.org"),
  company("مجموعة مثال الطبية", "careers.example-medical.sa"),
  company("Riyadh Digital Payments", "jobs.example-pay.sa"),
  company("Sample Retail Group", "careers.sample-retail.example"),
];
const NORMAL_HISTORY = {
  history: { "Example Co": [4, 6], "مثال للتقنية": [10, 12], "Sample Health": [5, 0], "Riyadh Digital Payments": [7, "error", "error"] },
  found: {
    "Example Co": { kind: "reader", vendor: "greenhouse", board: "example-co", url: "https://job-boards.greenhouse.io/example-co" },
    "مثال للتقنية": { kind: "list", url: "https://jobs.example.sa/careers", vendor: null },
    "مجموعة مثال الطبية": { kind: "none" },
  },
} satisfies Pick<FixtureOptions, "history" | "found">;

// Long names in both scripts and enough rows to scroll under the bars.
const LONG = [
  company("International Industrial Investment and Development Holding Company", "careers.example-holding.com"),
  company("الشركة السعودية المتحدة للخدمات اللوجستية والتخزين المتكامل", "jobs.example-logistics.sa"),
  company("Example Co", "jobs.example.com"),
  company("شركة مثال", "careers.example.net"),
  company("Northern Region Renewable Energy and Water Desalination Company", "jobs.example-energy.com"),
  company("مجموعة مثال الطبية", "careers.example-medical.sa"),
  company("Sample Bank", "careers.sample-bank.example"),
  company("Riyadh Digital Payments", "jobs.example-pay.sa"),
  company("مصرف المثال الإسلامي للاستثمار والتمويل", "careers.example-finance.sa"),
  company("Example Logistics", "jobs.example-logistics.com"),
  company("Sample Retail Group", "careers.sample-retail.example"),
  company("شركة الحلول السحابية", "jobs.example-cloud.sa"),
];
// Most read well; a long name in each script needs a look or cannot be reached, so long names meet long facts.
const LONG_HISTORY = Object.fromEntries(
  LONG.map((c, i): [string, (number | "error")[]] => [c.name, i === 0 ? [9, 0] : i === 1 ? [3, "error"] : i === 8 ? ["error"] : [i + 2, i * 3 + 1]]),
);
const LONG_SUGGESTIONS = [
  { name: "Kingdom Advanced Manufacturing and Industrial Automation Company", careersUrl: "https://careers.example-mfg.com", open: 128, matches: 37 },
  { name: "الهيئة العامة للمثال الرقمي والابتكار التقني", careersUrl: "https://jobs.example-gov.sa", open: 42, matches: 11 },
  ...FIXTURE_SUGGESTIONS,
];

const CHOICE = { runtime: "claude", model: "sonnet", effort: null } as const;
const fits = (score: number, reasons: string[], gaps: string[] = [], summary = "A data role close to what you do now.") => ({ score, reasons, gaps, summary });
const POSTING = `About the role
We are looking for an analyst to join our data team in Riyadh. You will build dashboards, answer questions from the business with SQL, and help teams make decisions from data.

What you will do
- Build and maintain dashboards for finance and operations.
- Write SQL to answer questions from across the company.
- Present findings to managers in Arabic and English.

What we look for
- Three or more years in a data or analytics role.
- Strong SQL, and Power BI or Tableau.
- Fluent English; Arabic is a plus.`;

// Eight jobs across the four states a row can be in: from the latest check or earlier, opened or not, scored in each
// band or not yet; titles in both scripts, one with no posting date, pay stated or not.
const INBOX_NORMAL: FixtureJob[] = [
  { title: "Senior Data Analyst", company: "Example Co", location: "Riyadh", salary: "SAR 18,000 to 24,000 a month", postedDaysAgo: 0, foundDaysAgo: 0,
    score: fits(86, ["Matches your SQL and dashboard experience", "In Riyadh, inside your commute"], ["Asks for insurance experience you have not listed"]), description: POSTING },
  { title: "محلل بيانات أول", company: "مثال للتقنية", location: "الرياض", postedDaysAgo: 1, foundDaysAgo: 0,
    score: fits(78, ["خبرتك في SQL ولوحات المعلومات", "الدور في الرياض"], [], "دور في تحليل البيانات قريب مما تعمل عليه.") },
  { title: "Business Intelligence Developer", company: "Riyadh Digital Payments", location: "Riyadh", remote: true, postedDaysAgo: 2, foundDaysAgo: 0, score: fits(64, ["Power BI is listed first"], ["Wants five years; you have four"]) },
  { title: "Product Analyst", company: "Sample Health", location: "Jeddah", postedDaysAgo: null, foundDaysAgo: 0 },
  { title: "Data Engineer", company: "Example Co", location: "Riyadh", salary: "SAR 20,000 a month", postedDaysAgo: 5, foundDaysAgo: 4, seen: true, score: fits(71, ["Python and SQL"], ["Spark is required"]) },
  { title: "أخصائي تقارير مالية", company: "مثال للتقنية", location: "الخبر", postedDaysAgo: 6, foundDaysAgo: 5, seen: true, score: fits(58, ["التقارير المالية"], ["المحاسبة شرط أساسي"]) },
  { title: "Marketing Data Specialist", company: "Sample Health", location: "Riyadh", postedDaysAgo: 8, foundDaysAgo: 7, score: fits(41, ["Dashboards"], ["Mostly campaign work", "Needs a marketing degree"]) },
  { title: "Operations Analyst", company: "Riyadh Digital Payments", location: "Dammam", postedDaysAgo: 9, foundDaysAgo: 8, seen: true },
];

// About 480 jobs, a few with very long titles in each script, so the list scrolls far under the bars.
const LONG_TITLES = [
  "Senior Manager, Enterprise Data Governance, Analytics Platforms and Regulatory Reporting Transformation",
  "أخصائي أول تحليل البيانات وذكاء الأعمال لإدارة التحول الرقمي والتقارير التنظيمية في القطاع المصرفي",
  "Data Analyst",
];
const INBOX_LARGE: FixtureJob[] = Array.from({ length: 480 }, (_, i) => ({
  title: i < LONG_TITLES.length ? LONG_TITLES[i]! : `${["Data Analyst", "محلل بيانات", "BI Developer", "Reporting Specialist"][i % 4]} ${i + 1}`,
  company: LONG[i % LONG.length]!.name,
  location: i % 3 ? "Riyadh" : "الرياض",
  salary: i % 4 === 0 ? "SAR 15,000 to 19,000 a month" : undefined,
  postedDaysAgo: i % 7 === 0 ? null : i % 20,
  foundDaysAgo: i < 40 ? 0 : 1 + (i % 9),
  seen: i % 3 === 0,
  score: i % 5 === 4 ? undefined : fits(40 + ((i * 7) % 55), ["SQL"], []),
}));

export const SCENARIO_FIXTURES: Record<Scenario, FixtureOptions> = {
  normal: { ranHoursAgo: 2, followed: NORMAL, ...NORMAL_HISTORY, inbox: INBOX_NORMAL, scoring: CHOICE },
  empty: { followed: [] },
  large: { ranHoursAgo: 2, followed: LONG, suggestions: LONG_SUGGESTIONS, history: LONG_HISTORY, inbox: INBOX_LARGE, scoring: CHOICE },
  loading: { ranHoursAgo: 2, api: "hang" },
  error: { ranHoursAgo: 2, api: "fail" },
};

// One server per scenario, plus one whose refresh is still running: one company read, one that never answers.
export function serveScenarios() {
  const servers = Object.fromEntries(Object.entries(SCENARIO_FIXTURES).map(([s, options]) => [s, serveFixture(options)])) as Record<Scenario, ReturnType<typeof serveFixture>>;
  const hung = new Set<() => void>();
  const refreshing = serveFixture({ ranHoursAgo: 2, followed: NORMAL, ...NORMAL_HISTORY }, () => [
    { name: "company:Example Co", run: async () => ({ kind: "ok", postings: [] }) },
    { name: "company:Sample Health", run: () => new Promise((resolve) => hung.add(() => resolve({ kind: "ok", postings: [] }))) },
  ]);
  // The Inbox with four jobs waiting for a score: with no AI chosen, and with one chosen whose run never ends.
  const waiting = INBOX_NORMAL.map(({ score: _, ...job }) => job).slice(0, 4);
  const notChosen = serveFixture({ ranHoursAgo: 2, followed: NORMAL, ...NORMAL_HISTORY, inbox: waiting });
  const scoring = serveFixture({ ranHoursAgo: 2, followed: NORMAL, ...NORMAL_HISTORY, inbox: waiting, scoring: CHOICE, scorer: "hang" });
  return {
    base: (scenario: Scenario) => servers[scenario].base,
    refreshing: refreshing.base,
    notChosen: notChosen.base,
    scoring: scoring.base,
    // The hung read ends first, and its run closes its database before the folders are removed.
    async stop() {
      for (const end of hung) end();
      await Bun.sleep(300);
      for (const s of [...Object.values(servers), refreshing, notChosen, scoring]) s.stop();
    },
  };
}
