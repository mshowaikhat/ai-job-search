// The made-up users behind each `?scenario=` that shots.ts and impeccable.ts shoot. Every scenario is a real server
// state, never a switch inside the UI: the page under test is the page a user gets.
import type { Scenario } from "../src/screens.ts";
import { FIXTURE_COMPANY, FIXTURE_SUGGESTIONS, serveFixture, type FixtureApplication, type FixtureOptions } from "./fixture_workspace.ts";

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

// Applications in every stage but Offer, in both scripts: a draft with a deadline, two waiting past the 30-day nudge
// (one sent 41 days ago, one interview last heard of 33 days ago), and two that ended.
export const NORMAL_TRACKER: FixtureApplication[] = [
  { company: "Example Co", role: "Senior Data Analyst", status: "drafted", daysAgo: 1, deadlineIn: 6 },
  { company: "مثال للتقنية", role: "محلل بيانات", status: "drafted", daysAgo: 3 },
  { company: "Sample Health", role: "Product Designer", status: "applied", daysAgo: 12 },
  { company: "مجموعة مثال الطبية", role: "أخصائي موارد بشرية", status: "applied", daysAgo: 20 },
  { company: "Riyadh Digital Payments", role: "Accountant", status: "applied", daysAgo: 41 },
  { company: "Sample Retail Group", role: "Project Coordinator", status: "interview", daysAgo: 25, noteDaysAgo: 4 },
  { company: "Example Co", role: "Business Analyst", status: "interview", daysAgo: 60, noteDaysAgo: 33 },
  { company: "Sample Bank", role: "Customer Success Lead", status: "rejected", daysAgo: 50, noteDaysAgo: 30 },
  { company: "مثال القابضة", role: "مهندس بيانات", status: "no_response", daysAgo: 90 },
];

// Enough applications to scroll every column under the bars, with long names in both scripts in every stage.
const LONG_ROLES = [
  "Senior Manager, Enterprise Data Governance and Regulatory Reporting",
  "أخصائي أول تطوير الأعمال والشراكات الاستراتيجية في القطاع الحكومي",
  "Data Analyst",
  "مهندس برمجيات",
  "Principal Product Designer for Payments and Digital Banking Experiences",
  "محلل بيانات",
];
const LONG_STATUSES = ["drafted", "applied", "applied", "interview", "offer", "rejected", "applied", "no_response", "interview", "hired", "withdrawn", "drafted"];
const LONG_TRACKER: FixtureApplication[] = Array.from({ length: 36 }, (_, i) => ({
  company: LONG[i % LONG.length]!.name,
  role: LONG_ROLES[i % LONG_ROLES.length]!,
  status: LONG_STATUSES[i % LONG_STATUSES.length]!,
  daysAgo: 2 + i * 3,
  deadlineIn: i % 12 === 0 ? 5 : i % 12 === 11 ? -2 : undefined,
}));

export const SCENARIO_FIXTURES: Record<Scenario, FixtureOptions> = {
  normal: { ranHoursAgo: 2, followed: NORMAL, ...NORMAL_HISTORY, tracker: NORMAL_TRACKER },
  empty: { followed: [] },
  large: { ranHoursAgo: 2, followed: LONG, suggestions: LONG_SUGGESTIONS, history: LONG_HISTORY, tracker: LONG_TRACKER },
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
  // A flow that writes (a Tracker move) gets a server of its own, so no other shot sees what it changed.
  const own: ReturnType<typeof serveFixture>[] = [];
  return {
    base: (scenario: Scenario) => servers[scenario].base,
    refreshing: refreshing.base,
    own(scenario: Scenario) {
      const s = serveFixture(SCENARIO_FIXTURES[scenario]);
      own.push(s);
      return s;
    },
    // The hung read ends first, and its run closes its database before the folders are removed.
    async stop() {
      for (const end of hung) end();
      await Bun.sleep(300);
      for (const s of [...Object.values(servers), refreshing, ...own]) s.stop();
    },
  };
}
