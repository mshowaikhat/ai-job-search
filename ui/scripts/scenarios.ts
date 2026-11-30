// The made-up users behind each `?scenario=` that shots.ts and impeccable.ts shoot. Every scenario is a real server
// state, never a switch inside the UI: the page under test is the page a user gets.
import type { Scenario } from "../src/screens.ts";
import { FIXTURE_COMPANY, FIXTURE_SUGGESTIONS, serveFixture, type FixtureOptions } from "./fixture_workspace.ts";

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

export const SCENARIO_FIXTURES: Record<Scenario, FixtureOptions> = {
  normal: { ranHoursAgo: 2, followed: NORMAL, ...NORMAL_HISTORY },
  empty: { followed: [] },
  large: { ranHoursAgo: 2, followed: LONG, suggestions: LONG_SUGGESTIONS, history: LONG_HISTORY },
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
  return {
    base: (scenario: Scenario) => servers[scenario].base,
    refreshing: refreshing.base,
    // The hung read ends first, and its run closes its database before the folders are removed.
    async stop() {
      for (const end of hung) end();
      await Bun.sleep(300);
      for (const s of [...Object.values(servers), refreshing]) s.stop();
    },
  };
}
