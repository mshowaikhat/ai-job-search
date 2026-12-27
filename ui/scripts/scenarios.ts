// The made-up users behind the screenshots (scripts/shots.ts). Every scenario is a real server state, never a switch
// inside the UI: the page under test is the page a user gets.
import { slowError } from "../server/discover/failure.ts";
import type { Source } from "../server/refresh.ts";
import { COMPANY_CAP_MS } from "../server/run.ts";
import { LANGS, type Lang } from "../server/scoring/score.ts";
import {
  FIXTURE_COMPANY, FIXTURE_SUGGESTIONS, serveFixture, type FixtureApplication, type FixtureJob, type FixtureOptions, type FixtureRule, type FixtureSkip, type FixtureSuggestion, type Said,
} from "./fixture_workspace.ts";
import { SHOWCASE } from "./showcase_data.ts";

export const SCENARIOS = ["normal", "empty", "loading", "error", "large"] as const;
export type Scenario = (typeof SCENARIOS)[number];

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
  LONG.map((c, i): [string, (number | "error")[]] => [c.name, i === 0 ? [9, 0] : i === 1 ? [3, "error"] : i === 8 ? [5, "error"] : [i + 2, i * 3 + 1]]),
);
const LONG_SUGGESTIONS: FixtureSuggestion[] = [
  { name: "Kingdom Advanced Manufacturing and Industrial Automation Company", careersUrl: "https://careers.example-mfg.com", open: 128, matches: 37, sector: "automotive", city: "riyadh" },
  { name: "الهيئة العامة للمثال الرقمي والابتكار التقني", careersUrl: "https://jobs.example-gov.sa", open: 42, matches: 11 },
  ...FIXTURE_SUGGESTIONS,
];

const CHOICE = { runtime: "claude", model: "sonnet", effort: null } as const;
// What scoring wrote about a job, in the language the user scored in (a run writes the summary, reasons and gaps in
// its language): each reason and gap a short plain phrase, never a bare keyword.
const said = (en: string, ar: string): Said => ({ en, ar });
const CLOSE = said("A data role close to what you do now.", "دور في البيانات قريب مما تعمل عليه الآن.");
const fits = (score: number, reasons: Said[], gaps: Said[] = [], summary = CLOSE) => ({ score, reasons, gaps, summary });
// Monthly pay in riyals as an English posting writes it, with the numbers a source reads from it.
const grouped = (n: number) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
const sar = (min: number, max?: number) => ({
  text: max ? `SAR ${grouped(min)} to ${grouped(max)} a month` : `SAR ${grouped(min)} a month`,
  min, max, currency: "SAR", period: "month" as const,
});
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
// The same kind of posting written in Arabic, and each posting as Translate gives it in the other language (made up,
// never a model's output).
const POSTING_AR = `عن الدور
نبحث عن محلل بيانات أول ينضم إلى فريق البيانات في الرياض. ستبني لوحات معلومات، وتجيب عن أسئلة الإدارات باستخدام SQL، وتساعد الفرق على اتخاذ قراراتها بالبيانات.

ما ستقوم به
- بناء لوحات المعلومات وتحديثها لإدارتي المالية والعمليات.
- كتابة استعلامات SQL للإجابة عن أسئلة من مختلف الإدارات.
- عرض النتائج على المديرين بالعربية والإنجليزية.

ما نبحث عنه
- خبرة ثلاث سنوات أو أكثر في البيانات أو التحليلات.
- إتقان SQL، وPower BI أو Tableau.
- إجادة العربية والإنجليزية.`;
const TRANSLATED = {
  ar: `عن الدور
نبحث عن محلل ينضم إلى فريق البيانات في الرياض. ستبني لوحات معلومات، وتجيب عن أسئلة الأعمال باستخدام SQL، وتساعد الفرق على اتخاذ القرارات بالبيانات.

ما ستقوم به
- بناء لوحات المعلومات وتحديثها لإدارتي المالية والعمليات.
- كتابة استعلامات SQL للإجابة عن أسئلة من أنحاء الشركة.
- عرض النتائج على المديرين بالعربية والإنجليزية.

ما نبحث عنه
- ثلاث سنوات أو أكثر في دور للبيانات أو التحليلات.
- إتقان SQL، وPower BI أو Tableau.
- إجادة الإنجليزية، والعربية ميزة إضافية.`,
  en: `About the role
We are looking for a senior data analyst to join our data team in Riyadh. You will build dashboards, answer questions from departments with SQL, and help teams make their decisions with data.

What you will do
- Build and update dashboards for finance and operations.
- Write SQL queries to answer questions from across departments.
- Present results to managers in Arabic and English.

What we look for
- Three or more years in data or analytics.
- Strong SQL, and Power BI or Tableau.
- Fluent Arabic and English.`,
};

// Two weak matches ("Lower matches") and three the AI scored poor ("Set aside") join the six above, so every group of the
// Inbox has jobs in it, in both scripts.
const INBOX_NORMAL_BASE: FixtureJob[] = [
  { title: "Senior Data Analyst", company: "Example Co", location: "Riyadh", salary: sar(18_000, 24_000), employmentType: "full_time", postedDaysAgo: 0, foundDaysAgo: 0,
    score: fits(86, [said("Matches your SQL and dashboard experience", "يطابق خبرتك في SQL ولوحات المعلومات"), said("In Riyadh, inside your commute", "في الرياض، ضمن مسافة تنقلك")],
      [said("Asks for insurance experience you have not listed", "يطلب خبرة في التأمين لم تذكرها")]), description: POSTING },
  { title: "محلل بيانات أول", company: "مثال للتقنية", location: "الرياض", employmentType: "full_time", postedDaysAgo: 1, foundDaysAgo: 0,
    score: fits(78, [said("Uses the SQL and dashboards you work with", "يستخدم SQL ولوحات المعلومات التي تعمل بها"), said("Based in Riyadh", "مقر العمل في الرياض")], [],
      said("A data analysis role close to what you do now.", "دور في تحليل البيانات قريب مما تعمل عليه.")), description: POSTING_AR },
  { title: "Business Intelligence Developer", company: "Riyadh Digital Payments", location: "Riyadh", remote: true, postedDaysAgo: 2, foundDaysAgo: 0,
    score: fits(64, [said("Power BI, which you know, is listed first", "يضع Power BI الذي تعرفه أولًا")], [said("Wants five years; you have four", "يطلب خمس سنوات ولديك أربع")]) },
  { title: "Product Analyst", company: "Sample Health", location: "Jeddah", postedDaysAgo: null, foundDaysAgo: 0 },
  { title: "Data Engineer", company: "Example Co", location: "Riyadh", salary: sar(20_000), employmentType: "contract", postedDaysAgo: 5, foundDaysAgo: 4, seen: true,
    score: fits(71, [said("Asks for the Python and SQL you use daily", "يطلب Python وSQL اللذين تستخدمهما يوميًا")], [said("Spark is required and new to you", "يشترط Spark وهو جديد عليك")]) },
  { title: "أخصائي تقارير مالية", company: "مثال للتقنية", location: "الخبر", postedDaysAgo: 6, foundDaysAgo: 5, seen: true,
    score: fits(58, [said("Builds on your financial reporting work", "يبني على خبرتك في التقارير المالية")], [said("An accounting degree is required", "يشترط شهادة في المحاسبة")]) },
  { title: "Marketing Data Specialist", company: "Sample Health", location: "Riyadh", postedDaysAgo: 8, foundDaysAgo: 7,
    score: fits(41, [said("You would build dashboards, as you do now", "ستبني لوحات معلومات كما تفعل الآن")], [said("Mostly campaign work", "معظمه عمل على الحملات"), said("Needs a marketing degree", "يتطلب شهادة في التسويق")]) },
  { title: "Operations Analyst", company: "Riyadh Digital Payments", location: "Dammam", postedDaysAgo: 9, foundDaysAgo: 8, seen: true },
  { title: "Sales Data Coordinator", company: "Sample Retail Group", location: "Jeddah", postedDaysAgo: 10, foundDaysAgo: 9, seen: true,
    score: fits(36, [said("Uses spreadsheets and basic SQL", "يستخدم جداول البيانات وSQL الأساسي")], [said("Mostly sales support, not analysis", "معظمه دعم للمبيعات لا تحليل")]) },
  { title: "مساعد بيانات", company: "مجموعة مثال الطبية", location: "جدة", postedDaysAgo: 11, foundDaysAgo: 9, seen: true,
    score: fits(33, [said("Some data entry and reporting", "بعض إدخال البيانات وإعداد التقارير")], [said("Entry level, below your experience", "مستوى مبتدئ دون خبرتك")]) },
  { title: "Data Entry Clerk", company: "Sample Retail Group", location: "Riyadh", postedDaysAgo: 12, foundDaysAgo: 10, seen: true,
    score: fits(22, [said("Uses spreadsheets, as you do", "يستخدم جداول البيانات كما تفعل")], [said("Typing work with no analysis", "عمل كتابي بلا تحليل"), said("Well below your seniority", "أقل بكثير من مستواك الوظيفي")]) },
  { title: "محلل بيانات مبتدئ", company: "مثال القابضة", location: "الدمام", postedDaysAgo: 12, foundDaysAgo: 10, seen: true,
    score: fits(18, [said("Based in Dammam, near you", "مقره في الدمام قريبًا منك")], [said("Junior role, below your seniority", "وظيفة مبتدئة دون مستواك الوظيفي")]) },
  { title: "Customer Support Agent", company: "Example Logistics", location: "Dammam", postedDaysAgo: 13, foundDaysAgo: 11, seen: true,
    score: fits(12, [said("A full-time, permanent post", "وظيفة دائمة بدوام كامل")], [said("Not a data role", "ليست وظيفة في البيانات")]) },
];
// Every job has its posting text but Product Analyst's (waiting for it), so unscored jobs can be scored.
const hasArabic = (text: string) => /[؀-ۿ]/.test(text);
const INBOX_NORMAL: FixtureJob[] = INBOX_NORMAL_BASE.map((j) =>
  j.description || j.title === "Product Analyst" ? j : { ...j, description: hasArabic(j.title) ? POSTING_AR : POSTING },
);

// Jobs the app sets aside, each for its own reason: a title that is none of the person's roles, one in another field, a
// posting for a current student (the person said they are not one), and a scored posting that asks for more years of
// experience than the person allows.
const STUDENT_POSTING = `${POSTING}

Who can apply
- You are currently pursuing a Bachelor's degree at a university in the Kingdom.`;
export const ASIDE_REASONS: FixtureJob[] = [
  { title: "Event Planner", company: "Sample Retail Group", location: "Riyadh", postedDaysAgo: 2, foundDaysAgo: 0, description: POSTING },
  { title: "Registered Nurse", company: "Sample Health", location: "Jeddah", postedDaysAgo: 2, foundDaysAgo: 0, description: POSTING },
  { title: "Data Analyst", company: "Sample Bank", location: "Riyadh", postedDaysAgo: 2, foundDaysAgo: 0, description: STUDENT_POSTING },
  { title: "Data Entry Analyst", company: "Sample Retail Group", location: "Riyadh", postedDaysAgo: 2, foundDaysAgo: 0, description: POSTING },
  {
    title: "Lead Data Analyst", company: "Sample Bank", location: "Riyadh", postedDaysAgo: 2, foundDaysAgo: 0, description: POSTING,
    score: { ...fits(68, [said("Asks for the SQL and Power BI you use", "يطلب SQL وPower BI اللذين تستخدمهما")], [said("Wants eight years of experience", "يطلب ثماني سنوات من الخبرة")]), years: 8 },
  },
];
// The word lists keep "Data Entry Analyst"; the AI read it as another kind of role.
export const ASIDE_VERDICTS = { "Data Entry Analyst": "drop" } as const;

// A new graduate's Inbox while the AI has still to read three jobs: two good matches, two jobs for fresh graduates with a
// weak score, a weak match that is not one, two unscored jobs they could get and one whose words ask for five years.
const levelPosting = (asks: string) => `About the role
You will join the data team in Riyadh, build dashboards and answer questions from departments with SQL.

What you will do
- Build and update dashboards for finance and operations.
- Write SQL queries that answer questions from across the company.
- Check the numbers with the people who use them, and explain what changed.
- Present results to managers in Arabic and English.

What we look for
- ${asks}
- Good SQL and a clear way of explaining numbers.
- Fluent Arabic and English.`;
const LEVEL_INBOX: FixtureJob[] = [
  { title: "Data Analyst", company: "Example Co", location: "Riyadh", postedDaysAgo: 1, foundDaysAgo: 2, seen: true, description: levelPosting("A Bachelor's degree in a numerate field."),
    score: { ...fits(78, [said("Matches your SQL and dashboard work", "يطابق خبرتك في SQL ولوحات المعلومات")]), years: "not_stated" } },
  { title: "Business Intelligence Developer", company: "Sample Health", location: "Riyadh", postedDaysAgo: 2, foundDaysAgo: 2, description: levelPosting("Up to two years of experience."),
    score: { ...fits(61, [said("Power BI, which you know, is listed first", "يضع Power BI الذي تعرفه أولًا")]), years: 0 } },
  { title: "Database Associate, Fresh Graduate", company: "Sample Bank", location: "Riyadh", postedDaysAgo: 2, foundDaysAgo: 2, description: levelPosting("Fresh graduates are welcome."),
    score: { ...fits(41, [said("Open to fresh graduates", "متاحة لحديثي التخرج")], [said("Mostly database upkeep", "معظمه صيانة قواعد البيانات")]), years: 0 } },
  { title: "محلل بيانات حديث التخرج", company: "مثال للتقنية", location: "الرياض", postedDaysAgo: 3, foundDaysAgo: 2, description: levelPosting("Fresh graduates are welcome."),
    score: { ...fits(36, [said("Open to fresh graduates", "متاحة لحديثي التخرج")], [said("Asks for tools new to you", "يطلب أدوات جديدة عليك")]), years: 0 } },
  { title: "Marketing Data Analyst", company: "Sample Retail Group", location: "Riyadh", postedDaysAgo: 4, foundDaysAgo: 2, description: levelPosting("A marketing degree."),
    score: { ...fits(37, [said("You would build dashboards", "ستبني لوحات معلومات")], [said("Needs a marketing degree", "يتطلب شهادة في التسويق")]), years: "not_stated" } },
  { title: "Data Analyst, Customer Reports", company: "Example Logistics", location: "Riyadh", postedDaysAgo: 0, foundDaysAgo: 0, description: levelPosting("A Bachelor's degree in any field.") },
  { title: "Data Analyst, Operations", company: "Riyadh Digital Payments", location: "Riyadh", postedDaysAgo: 0, foundDaysAgo: 0, description: levelPosting("A Bachelor's degree in any field.") },
  { title: "Data Analyst, Treasury", company: "Sample Bank", location: "Riyadh", postedDaysAgo: 0, foundDaysAgo: 0, description: levelPosting("At least 5 years of experience in banking.") },
];
const LEVEL_WANTS = { roles: ["Data Analyst", "Business Intelligence Developer", "محلل بيانات"], experience: ["intern", "entry"], student: false };

// A new graduate who asked for graduate programs: programs found today beside the usual list, three stating when they
// close (in two days, in nine, and one that has closed), one whose board says it closed before its text was read, an
// ordinary job that closes in five days, and a saved program whose closing date the Tracker shows as Apply by.
const closesIn = (days: number) => new Date(Date.now() + days * 86_400_000);
const enDay = (days: number) => closesIn(days).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });
const isoDay = (days: number) => closesIn(days).toISOString().slice(0, 10).replace(/-/g, "/");
const PROGRAM_POSTING = (closing: string) => `About the program
A two-year graduate development program for new graduates in computer science, information systems and statistics. You rotate through data, cloud and cyber security teams, with a mentor and a training plan.

Who can apply
- Saudi nationals who graduated in the last two years.
- A bachelor's degree with a GPA of 3.5 out of 5 or above.

What you will learn
- Build dashboards and reports for the business teams you rotate through.
- Write SQL and Python to answer questions from data, with a mentor who reviews your work.
- Present what you found to managers, in Arabic and English.

${closing}`;
// Jobs from a Telegram channel: a flyer above a short post, a post that is only a picture, and a post whose apply link is
// on LinkedIn, which is off.
const TELEGRAM_EXTRA: FixtureJob[] = [
  { title: "Data Analyst - Graduate Program", company: "Example Energy Co", location: "Dhahran", postedDaysAgo: 0, foundDaysAgo: 0, telegram: "picture",
    description: PROGRAM_POSTING("Apply through the link in the post.") },
  { title: "Sample Graduate Jobs, 2026-12-15", company: "Sample Graduate Jobs", postedDaysAgo: 0, foundDaysAgo: 0, telegram: "pictureOnly" },
  { title: "Accounting - Internship Program", company: "Example Trading Co", postedDaysAgo: 1, foundDaysAgo: 0, telegram: "linkedinOff" },
];

const PROGRAMS_EXTRA: FixtureJob[] = [
  { title: "Graduate Development Program 2027", company: "Example Energy Co", location: "Dhahran", postedDaysAgo: 1, foundDaysAgo: 0, employmentType: "full_time",
    score: fits(78, [said("Rotations in data and cloud, the work you studied", "تنقّل بين فرق البيانات والسحابة، وهو ما درسته")], [said("Asks for a GPA you have not listed", "يطلب معدلًا لم تذكره")]),
    description: PROGRAM_POSTING(`Closing date: ${enDay(2)}`) },
  { title: "برنامج تطوير الخريجين", company: "مثال للتقنية", location: "الرياض", postedDaysAgo: 2, foundDaysAgo: 0,
    description: `${POSTING_AR}

آخر موعد للتقديم: ${isoDay(9)}م` },
  { title: "Tamheer Program - Data and Analytics", company: "Sample Health", location: "Riyadh", postedDaysAgo: 3, foundDaysAgo: 0, description: PROGRAM_POSTING("Apply through the Tamheer portal.") },
  { title: "Co-op Training Program (Summer 2027)", company: "Riyadh Digital Payments", location: "Riyadh", postedDaysAgo: 20, foundDaysAgo: 0,
    description: PROGRAM_POSTING(`Applications close on ${enDay(-3)}`) },
  { title: "Summer Internship Program 2026", company: "Example Energy Co", location: "Dhahran", postedDaysAgo: 30, foundDaysAgo: 0, closesInDays: -4 },
  { title: "Junior Data Analyst", company: "Sample Retail Group", location: "Riyadh", postedDaysAgo: 4, foundDaysAgo: 0,
    description: `${POSTING}

Apply by ${enDay(5)}` },
];
const PROGRAMS_SAVED: FixtureJob = { title: "Leadership Development Program", company: "Sample Bank", location: "Riyadh", postedDaysAgo: 6, foundDaysAgo: 5, seen: true, savedDaysAgo: 1,
  description: PROGRAM_POSTING(`Deadline: ${enDay(12)}`) };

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
  salary: i % 4 === 0 ? sar(15_000, 19_000) : undefined,
  postedDaysAgo: i % 7 === 0 ? null : i % 20,
  foundDaysAgo: i < 40 ? 0 : 1 + (i % 9),
  seen: i % 3 === 0,
  score: i % 5 === 4 ? undefined : fits(40 + ((i * 7) % 55), [said("Asks for the SQL you use daily", "يطلب SQL الذي تستخدمه يوميًا")], []),
}));

// Jobs saved from the Inbox and not yet applied to, the Tracker's "To review": one a strong match with its posting,
// one in Arabic, one saved before it was scored or its posting read.
const SAVED: FixtureJob[] = [
  { title: "Data Analyst, Finance", company: "Sample Bank", location: "Riyadh", salary: sar(17_000, 21_000), employmentType: "full_time", postedDaysAgo: 3, foundDaysAgo: 2, seen: true, savedDaysAgo: 0,
    score: fits(82, [said("Finance reporting, which you do now", "تقارير مالية كالتي تعدّها الآن"), said("Asks for the SQL and Power BI you use", "يطلب SQL وPower BI اللذين تستخدمهما")],
      [said("Wants banking experience you have not listed", "يطلب خبرة مصرفية لم تذكرها")]), description: POSTING },
  { title: "محلل ذكاء الأعمال", company: "مثال القابضة", location: "الرياض", postedDaysAgo: 5, foundDaysAgo: 4, seen: true, savedDaysAgo: 2,
    score: fits(74, [said("Builds the dashboards you build now", "يبني لوحات المعلومات التي تبنيها الآن")], [said("Asks for telecom experience", "يطلب خبرة في الاتصالات")]), description: POSTING_AR },
  { title: "Reporting Analyst", company: "Example Logistics", location: "Dammam", postedDaysAgo: 6, foundDaysAgo: 5, seen: true, savedDaysAgo: 4 },
];

// Applications in every stage, in both scripts: a draft with a deadline, two waiting past the 30-day nudge (one sent
// 41 days ago, one interview last heard of 33 days ago), an interview with its day set, an offer, and two that ended.
export const NORMAL_TRACKER: FixtureApplication[] = [
  { company: "Example Co", role: "Senior Data Analyst", status: "drafted", daysAgo: 1, deadlineIn: 6 },
  { company: "مثال للتقنية", role: "محلل بيانات", status: "drafted", daysAgo: 3 },
  { company: "Sample Health", role: "Product Designer", status: "applied", daysAgo: 12 },
  { company: "مجموعة مثال الطبية", role: "أخصائي موارد بشرية", status: "applied", daysAgo: 20 },
  { company: "Riyadh Digital Payments", role: "Accountant", status: "applied", daysAgo: 41 },
  { company: "Sample Retail Group", role: "Project Coordinator", status: "interview", daysAgo: 25, noteDaysAgo: 4 },
  { company: "Example Co", role: "Business Analyst", status: "interview", daysAgo: 60, noteDaysAgo: 33 },
  { company: "Example Logistics", role: "Operations Data Lead", status: "interview", daysAgo: 18, interviewIn: 3 },
  { company: "Sample Pay", role: "Senior BI Analyst", status: "offer", daysAgo: 45, noteDaysAgo: 2 },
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

// Jobs passed on for three reasons the AI already turned into rules, and two it has not seen yet.
const passed = (title: string, company: string, location: string, reasons: FixtureSkip["reasons"], reviewed = true): FixtureSkip => ({ title, company, location, reasons, reviewed });
const SKIPS: FixtureSkip[] = [
  passed("Senior Data Manager", "Example Co", "Riyadh", ["seniority"]),
  passed("Head of Analytics", "Sample Health", "Riyadh", ["seniority"]),
  passed("Senior Manager, Reporting", "Riyadh Digital Payments", "Riyadh", ["seniority", "salary"]),
  passed("Data Analyst", "Sample Retail Group", "Jeddah", ["location"]),
  passed("محلل ذكاء أعمال", "مثال للتقنية", "جدة", ["location"]),
  passed("Sales Analyst", "Example Co", "Riyadh", ["role_type"]),
  passed("Sales Operations Analyst", "Sample Health", "Riyadh", ["role_type"]),
  passed("Marketing Analyst", "Sample Retail Group", "Dammam", ["role_type"]),
  passed("Customer Data Specialist", "Sample Health", "Riyadh", ["other"], false),
  passed("Data Entry Clerk", "Sample Retail Group", "Riyadh", ["seniority"], false),
];
// Four Presales jobs removed without a reason, and two still listed: enough for the app to propose setting them aside.
const PRESALES_REMOVED: FixtureSkip[] = [
  { ...passed("Presales Engineer", "Sample Health", "Riyadh", ["other"], false), note: "Presales means travel every week" },
  passed("Presales Consultant", "Example Co", "Riyadh", ["other"], false),
  passed("Senior Presales Specialist", "Riyadh Digital Payments", "Riyadh", ["other"], false),
  passed("Presales Solutions Architect", "Sample Retail Group", "Jeddah", ["other"], false),
];
const PRESALES_LISTED: FixtureJob[] = [
  { title: "Presales Data Analyst", company: "Riyadh Digital Payments", location: "Riyadh", employmentType: "full_time", postedDaysAgo: 1, foundDaysAgo: 0, description: POSTING },
  { title: "Data Analyst, Presales", company: "Sample Health", location: "Jeddah", employmentType: "full_time", postedDaysAgo: 2, foundDaysAgo: 1, description: POSTING },
];
// Six skips the AI has not seen: enough for the nudge.
const UNREVIEWED = SKIPS.slice(0, 6).map((s) => ({ ...s, reviewed: false }));
// Two to review, two in use (one switched off), one turned down.
const RULES: FixtureRule[] = [
  { phrase: said("Fewer jobs at Example Co", "وظائف أقل لدى Example Co"), match: { company: ["Example Co"] }, state: "rejected" },
  { phrase: said("Fewer marketing roles", "وظائف تسويق أقل"), match: { title: ["marketing", "تسويق"] }, state: "approved", enabled: false },
  { phrase: said("Fewer senior manager roles", "مناصب إدارية عليا أقل"), match: { title: ["manager", "head of", "مدير"] }, state: "approved" },
  { phrase: said("Fewer sales roles", "وظائف مبيعات أقل"), match: { title: ["sales", "مبيعات"] }, state: "proposed" },
  { phrase: said("Fewer roles in Jeddah", "وظائف أقل في جدة"), match: { location: ["Jeddah", "جدة"] }, state: "proposed" },
];
// Many rules in every state, the longest phrases a rule may have in both scripts, and one source of many jobs.
const LONG_PHRASES = [
  said("Fewer senior manager, head of department and director roles in large holding companies outside Riyadh", "مناصب أقل لمديري الإدارات والمديرين التنفيذيين في الشركات القابضة الكبيرة خارج مدينة الرياض"),
  said("Fewer roles in Jeddah", "وظائف أقل في جدة"),
  said("Fewer sales, business development and account management roles", "وظائف أقل في المبيعات وتطوير الأعمال وإدارة حسابات العملاء"),
];
const RULES_LARGE: FixtureRule[] = Array.from({ length: 18 }, (_, i): FixtureRule => ({
  phrase: LONG_PHRASES[i % LONG_PHRASES.length]!,
  match: [{ title: ["manager", "head of"] }, { location: ["Jeddah", "جدة"] }, { title: ["sales", "analyst"] }][i % 3]!,
  state: i < 6 ? "rejected" : i < 12 ? "approved" : "proposed",
  enabled: i % 4 !== 0,
}));

export const SCENARIO_FIXTURES: Record<Scenario, FixtureOptions> = {
  // Marked all seen yesterday, so the New group is the four found since ("4 new since yesterday"); the large user never
  // marked, so theirs is the last check's.
  normal: { ranHoursAgo: 2, followed: NORMAL, ...NORMAL_HISTORY, inbox: [...INBOX_NORMAL, ...SAVED], scoring: CHOICE, tracker: NORMAL_TRACKER, skips: SKIPS, rules: RULES},
  empty: { followed: [] },
  large: { ranHoursAgo: 2, followed: LONG, suggestions: LONG_SUGGESTIONS, history: LONG_HISTORY, inbox: INBOX_LARGE, scoring: CHOICE, tracker: LONG_TRACKER, skips: SKIPS, rules: RULES_LARGE },
  loading: { ranHoursAgo: 2, api: "hang" },
  error: { ranHoursAgo: 2, api: "fail" },
};

// The Refresh list under stress (DESIGN: the list is stress-tested): one company, sixty with long names in both
// scripts, every read failing for a different reason, no network at all, and a second check started from the list
// while it is open. Each is a real server whose reads answer the way the name says.
export type RefreshBreak = "one" | "sixty" | "failed" | "failed-jobs" | "offline";
const LONG_PARTS = [
  "International Industrial Investment and Development Holding Company",
  "الشركة السعودية المتحدة للخدمات اللوجستية والتخزين المتكامل",
  "Sample Bank",
  "مثال للتقنية",
  "Northern Region Renewable Energy and Water Desalination Company",
  "مصرف المثال الإسلامي للاستثمار والتمويل",
];
const SIXTY = Array.from({ length: 60 }, (_, i) => company(`${LONG_PARTS[i % LONG_PARTS.length]} ${i + 1}`, `jobs${i + 1}.example.com`));
const FAILURES = ["timed out after 120s", "HTTP 404 from the careers page", "unexpected token in JSON", "timed out after 120s", "HTTP 410 gone", "parse error"];
type Read = Awaited<ReturnType<Source["run"]>>;

function refreshBreak(kind: RefreshBreak, hung: Set<() => void>) {
  const hang = () => new Promise<Read>((resolve) => hung.add(() => resolve({ kind: "ok", postings: [] })));
  const okRead = async (): Promise<Read> => ({ kind: "ok", postings: [] });
  const fail = (message: string) => async (): Promise<Read> => ({ kind: "error", message });
  if (kind === "one") return serveFixture({ ranHoursAgo: 2, followed: [FIXTURE_COMPANY] }, () => [{ name: "company:Example Co", run: hang }]);
  if (kind === "sixty") {
    return serveFixture({ ranHoursAgo: 2, followed: SIXTY }, () =>
      SIXTY.map((c, i) => ({ name: `company:${c.name}`, run: i < 20 ? (i % 7 === 3 ? fail(FAILURES[i % FAILURES.length]!) : okRead) : hang })),
    );
  }
  // Every read fails; a check started again from the list reads the first company forever, so it is caught running.
  let rounds = 0;
  const message = (i: number) => (kind === "offline" ? "fetch failed: getaddrinfo ENOTFOUND jobs.example.com" : FAILURES[i % FAILURES.length]!);
  // Checked well two hours ago, so the button is at rest and pressing it starts the check. "failed-jobs" has jobs in
  // the Inbox from before, which must stay listed when the check fails.
  return serveFixture({ ranHoursAgo: 2, followed: NORMAL, ...(kind === "failed-jobs" ? { inbox: INBOX_NORMAL } : {}) }, () => {
    rounds++;
    return NORMAL.map((c, i) => ({ name: `company:${c.name}`, run: rounds > 1 && i === 0 ? hang : fail(message(i)) }));
  });
}

// Settings while a save is under way, after a save failed, while the check for updates runs, when it could not reach the
// releases page, when it finds a newer version (with local changes, and without), when it finds this copy is the newest,
// and when the app's own look already found one and the toast said so.
const SETTINGS_STATES = {
  saving: { save: "hang" }, saveFailed: { save: "fail" }, updating: { update: "hang" }, updateFailed: { update: "fail" },
  updateNewer: { update: "newer" }, updateNewerClean: { update: "newerClean" }, updateCurrent: { update: "current" },
  updateKnown: { notice: "told" },
} as const;

// One server per scenario and language (the user scored in the language they read in), plus one whose refresh is
// still running: one company read, one that never answers.
export function serveScenarios() {
  const servers = Object.fromEntries(
    Object.entries(SCENARIO_FIXTURES).flatMap(([s, options]) => LANGS.map((lang) => [`${s}-${lang}`, serveFixture({ ...options, lang })])),
  ) as Record<`${Scenario}-${Lang}`, ReturnType<typeof serveFixture>>;
  const hung = new Set<() => void>();
  // Checked well two hours ago, so pressing Refresh starts the check rather than opening the last one's failures.
  const refreshing = serveFixture({ ranHoursAgo: 2, followed: NORMAL }, () => [
    { name: "company:Example Co", run: async () => ({ kind: "ok", postings: [] }) },
    { name: "company:Sample Health", run: () => new Promise((resolve) => hung.add(() => resolve({ kind: "ok", postings: [] }))) },
  ]);
  // The Inbox with four jobs waiting for a score: with no AI chosen, and with one chosen whose run never ends.
  const waiting = INBOX_NORMAL.map(({ score: _, ...job }) => job).slice(0, 4);
  const notChosen = serveFixture({ ranHoursAgo: 2, followed: NORMAL, ...NORMAL_HISTORY, inbox: waiting });
  const scoring = serveFixture({ ranHoursAgo: 2, followed: NORMAL, ...NORMAL_HISTORY, inbox: waiting, scoring: CHOICE, scorer: "hang" });
  // The Settings states for a person to open (shots.ts takes a fresh one per shot).
  const settingsBase = { ranHoursAgo: 2, followed: NORMAL, ...NORMAL_HISTORY, scoring: CHOICE } as const;
  const settings = {
    saving: serveFixture({ ...settingsBase, ...SETTINGS_STATES.saving }),
    saveFailed: serveFixture({ ...settingsBase, ...SETTINGS_STATES.saveFailed }),
    updating: serveFixture({ ...settingsBase, ...SETTINGS_STATES.updating }),
    updateFailed: serveFixture({ ...settingsBase, ...SETTINGS_STATES.updateFailed }),
    updateNewer: serveFixture({ ...settingsBase, ...SETTINGS_STATES.updateNewer }),
    updateNewerClean: serveFixture({ ...settingsBase, ...SETTINGS_STATES.updateNewerClean }),
    updateKnown: serveFixture({ ...settingsBase, ...SETTINGS_STATES.updateKnown }),
  };
  // "Less of this" before any rule: six skips waiting, the nudge due (in the Inbox beside its jobs), with an AI chosen
  // or not, and an AI that never answers or answers with something that is not rules.
  const lessBase = { ranHoursAgo: 2, followed: NORMAL, ...NORMAL_HISTORY, skips: UNREVIEWED } satisfies FixtureOptions;
  const lessReady = Object.fromEntries(LANGS.map((lang) => [lang, serveFixture({ ...lessBase, inbox: INBOX_NORMAL, scoring: CHOICE, lang })])) as Record<Lang, ReturnType<typeof serveFixture>>;
  const lessNotChosen = serveFixture(lessBase);
  const lessHang = serveFixture({ ...lessBase, scoring: CHOICE, proposer: "hang" });
  const lessFail = serveFixture({ ...lessBase, scoring: CHOICE, proposer: "fail" });
  const less = { ready: (lang: Lang) => lessReady[lang].base, notChosen: lessNotChosen.base, hang: lessHang.base, fail: lessFail.base };
  // Translate in each language: an AI that answers with the made-up translation, one that never answers, one that fails,
  // and none chosen. The posting to translate is the first job's (English) in Arabic and the second's (Arabic) in English.
  const translateBase = { ranHoursAgo: 2, followed: NORMAL, ...NORMAL_HISTORY, inbox: INBOX_NORMAL } satisfies FixtureOptions;
  const translateKinds = { done: { scoring: CHOICE, translator: TRANSLATED }, running: { scoring: CHOICE, translator: "hang" }, failed: { scoring: CHOICE, translator: "fail" }, notChosen: {} } as const;
  const translating = Object.fromEntries(
    Object.entries(translateKinds).flatMap(([kind, options]) => LANGS.map((lang) => [`${kind}-${lang}`, serveFixture({ ...translateBase, ...options, lang })])),
  ) as Record<`${keyof typeof translateKinds}-${Lang}`, ReturnType<typeof serveFixture>>;
  // A flow that writes (a Tracker move) gets a server of its own, so no other shot sees what it changed.
  const own: ReturnType<typeof serveFixture>[] = [];
  const urls = () => ({ ...Object.fromEntries(Object.entries(servers).map(([k, v]) => [k, v.base])), refreshing: refreshing.base, notChosen: notChosen.base, scoring: scoring.base,
    ...Object.fromEntries(Object.entries(settings).map(([k, v]) => [`settings-${k}`, v.base])) });
  return {
    urls,
    base: (scenario: Scenario, lang: Lang) => servers[`${scenario}-${lang}`].base,
    // A fresh server per call, so a session's own clicks start its own check.
    refreshBreak(kind: RefreshBreak) {
      const s = refreshBreak(kind, hung);
      own.push(s);
      return s;
    },
    refreshing: refreshing.base,
    notChosen: notChosen.base,
    scoring: scoring.base,
    // A fresh server per call, so one session's update or save never shows in another's shot.
    settings(kind: keyof typeof SETTINGS_STATES) {
      const s = serveFixture({ ...settingsBase, ...SETTINGS_STATES[kind] });
      own.push(s);
      return s.base;
    },
    less,
    translate: (kind: keyof typeof translateKinds, lang: Lang) => translating[`${kind}-${lang}`].base,
    own(scenario: Scenario, lang: Lang = "en") {
      const s = serveFixture({ ...SCENARIO_FIXTURES[scenario], lang });
      own.push(s);
      return s;
    },
    // Settings with scheduled checks paused for nine days, and a check that, once started, reads its one company
    // forever, so a look further back is caught running. A fresh server per call, since Resume and a check change it.
    paused(lang: Lang) {
      const s = serveFixture({ ...settingsBase, lang, pausedForDays: 9 }, () => [
        { name: "company:Example Co", run: () => new Promise((resolve) => hung.add(() => resolve({ kind: "ok", postings: [] }))) },
      ]);
      own.push(s);
      return s.base;
    },
    // The hung read ends first, and its run closes its database before the folders are removed.
    // A check reads its sources one after another, so ending one hung read lets the next one hang: end them until none
    // is left (sixty companies take as many rounds).
    async stop() {
      for (let round = 0; round < 200 && hung.size; round++) {
        const ending = [...hung];
        hung.clear();
        for (const end of ending) end();
        await Bun.sleep(20);
      }
      await Bun.sleep(300);
      for (const s of [...Object.values(servers), refreshing, notChosen, scoring, ...Object.values(settings), ...Object.values(lessReady), lessNotChosen, lessHang, lessFail, ...Object.values(translating), ...own]) s.stop();
    },
  };
}

// The servers behind shots.ts: one made-up user per kind, started on demand (a shot that writes, such as Save, gets a
// fresh one), serving the page built into `dist`. Each kind is a real server state, never a switch inside the UI.
export const SHOT_KINDS = [
  "normal", "updateNotice", "lastFailed", "lastFailedKinds", "firstRun", "done", "noSources", "loading", "loadFailed", "inboxFailed", "large", "looking", "scoring", "translate", "setupNeeded",
  "prefs", "prefsBare", "prefsLearned", "prefsSuggesting", "prefsSuggestFailed", "settingsFailed", "settingsSaving", "settingsSaveFailed", "settingsUpdating", "settingsUpdateFailed", "settingsUpdateNewer", "settingsUpdateNewerClean", "settingsUpdateCurrent", "settingsUpdateKnown", "settingsCost", "asideReasons", "level",
  "settingsNoAi", "settingsOff", "settingsPaused", "settingsPauseEnded", "settingsTaskFailing", "settingsOpencode", "settingsNotInstalled",
  "companies", "companiesNew", "companiesProblems", "companiesRobots", "companiesWindow", "companiesEmpty", "companiesInterest", "companiesInterestMany", "companiesInterestDoors", "companiesLooking", "companiesSearching", "companiesSearchFailed", "companiesNoneFound", "companiesFollowing",
  "companiesNotFound", "companiesOnlyLinkedin", "companiesFailed", "companiesLarge", "companiesLinkedinOnly", "companiesLinkedinOff", "companiesHeld",
  // Names under one letter that each ask for something different, and Look now pressed on several companies at once.
  "companiesCluster", "companiesLookingSeveral",
  // Careers pages the finder was not sure of (an unsure mark and a held page with jobs waiting), and a refused search.
  "companiesPages", "companiesSearchRefused",
  // Following by a description: looking it up, the companies its pages name to pick from, a search the web turned
  // away, and no AI chosen yet.
  "companiesDescribing", "companiesChoices", "companiesDescribeRefused", "companiesNoAi",
  "trackerEmpty", "trackerFailed", "programs",
  // Jobs from a Telegram channel listed in Settings, with their posts' pictures.
  "telegram",
  // A scoring run that ends once asked to stop; one whose AI program is not signed in; a check that finds three jobs.
  "scoringStops", "scoringSignedOut", "found",
  // The same check, whose scoring stops at its per-check limit with jobs left to score.
  "foundLimit",
  // A check at the step where the AI decides on titles; a check and a scoring run of another program; scores that come
  // while the list keeps its order.
  "titles", "elsewhereChecking", "elsewhereScoring", "scoresLanding",
  // The same check pressed again within the hour: LinkedIn left out, and "Read LinkedIn again" beside the button.
  "readAgain",
  // The believable job search behind the README pictures (scripts/showcase_data.ts).
  "showcase",
] as const;
export type ShotKind = (typeof SHOT_KINDS)[number];

// The Companies screen. Its usual user follows the normal six with LinkedIn on: four read well, one has no list of jobs
// at its careers link, one was followed since the last look; a search three hours ago suggested four more.
const WATCHING: FixtureOptions = {
  ...SCENARIO_FIXTURES.normal,
  linkedin: true,
  found: { ...NORMAL_HISTORY.found, "Example Co": { kind: "reader", vendor: "workday", board: "example-co.wd3.myworkdayjobs.com/example/Careers", url: "https://example-co.wd3.myworkdayjobs.com/Careers" } },
  history: {
    ...NORMAL_HISTORY.history,
    // A job system asked for the user's places only.
    "Example Co": [4, { fetched: 6, how: { reader: "workday", start: "plain", remembered: false, steps: [], places: "asked" } }],
    // A list that fills in with JavaScript, and says it holds more than the ten that were read.
    "مثال للتقنية": [10, {
      fetched: 10,
      how: { start: "plain", remembered: false, steps: [{ rung: "plain", code: "empty" }, { rung: "headless", code: "found" }], pages: 1, claimed: 25, capped: "partial" },
    }],
    "Sample Health": [5, 4],
    // A careers page asked through its own place filter.
    "Riyadh Digital Payments": [7, { fetched: 3, how: { start: "plain", remembered: true, steps: [{ rung: "plain", code: "found" }], pages: 1, claimed: 3, capped: null, places: "asked" } }],
  },
  suggestedHoursAgo: 3,
};
// Every way a careers page can fail: one that listed no jobs this time, one with no list of jobs, one read through its
// ATS that has not answered for two looks (LinkedIn does not search that one by name), and one whose robots.txt keeps
// the app out.
const AIRLINE = company("Example Airlines", "careers.example-air.sa");
const PROBLEMS: FixtureOptions = {
  ...SCENARIO_FIXTURES.normal,
  linkedin: true,
  followed: [...NORMAL, AIRLINE],
  found: {
    ...NORMAL_HISTORY.found,
    "Example Airlines": { kind: "none" },
    "Riyadh Digital Payments": { kind: "reader", vendor: "workable", board: "riyadh-digital-payments", url: "https://apply.workable.com/riyadh-digital-payments" },
  },
  trails: { "Example Airlines": [{ url: AIRLINE.careers_url, depth: 0, result: "robots_disallowed" }] },
  suggestedHoursAgo: 3,
};
// The same, with the airline's careers page one that checks for a real browser, and Browser window set to never open one.
const WINDOW: FixtureOptions = {
  ...PROBLEMS,
  trails: { "Example Airlines": [{ url: AIRLINE.careers_url, depth: 0, result: "needs_visible" }] },
};
// The same, with one company the person allowed to be read although its robots.txt asks apps to stay out, and read so.
const ROBOTS: FixtureOptions = {
  ...PROBLEMS,
  followed: PROBLEMS.followed!.map((c) => ((c as { name: string }).name === "Sample Health" ? { ...(c as object), robots_override: { on_since: "2026-12-02T09:00:00Z" } } : c)),
  history: {
    ...PROBLEMS.history,
    "Sample Health": [{ fetched: 5, how: { start: "headless", remembered: false, steps: [{ rung: "headless", code: "found" }], pages: 1, claimed: null, capped: null, robots: { by: "company", reason: "DISALLOWED for * - do not retry" } } }],
  },
};
// The same as the usual user, with one company whose careers page says it lists no jobs right now.
const EMPTY_LIST: FixtureOptions = {
  ...WATCHING,
  found: { ...WATCHING.found, "Sample Retail Group": { kind: "list", url: "https://careers.sample-retail.example/careers", vendor: null } },
  history: {
    ...WATCHING.history,
    "Sample Retail Group": [{ fetched: 0, how: { start: "plain", remembered: false, steps: [{ rung: "plain", code: "found" }], pages: 1, claimed: null, capped: null, empty: true } }],
  },
};
// Register-interest doors (doors.ts): one company has no job list at all and only takes a profile through a form, one
// reads well and also has a careers mailbox, one reads well and its form was already filled in by hand. They are listed
// in one folded section above the rows.
const INTEREST: FixtureOptions = {
  ...WATCHING,
  found: {
    ...WATCHING.found,
    "Sample Retail Group": { kind: "list", url: "https://careers.sample-retail.example/careers", vendor: null },
    "Sample Health": { kind: "list", url: "https://careers.example-health.org/careers", vendor: null },
  },
  history: { ...WATCHING.history, "Sample Retail Group": [3, 3] },
  doors: {
    "مجموعة مثال الطبية": [{ program: "jobs", how: "form", url: "https://careers.example-medical.sa/careers", label: "Join our talent network" }],
    "Sample Retail Group": [
      { program: "jobs", how: "list", url: "https://careers.sample-retail.example/careers", label: "Open roles" },
      { program: "jobs", how: "mailbox", url: "mailto:careers@sample-retail.example", label: "careers@sample-retail.example" },
    ],
    "Sample Health": [
      { program: "jobs", how: "list", url: "https://careers.example-health.org/careers", label: "Open roles" },
      { program: "graduate", how: "form", url: "https://careers.example-health.org/graduates", label: "Graduate programme", done: true },
    ],
  },
};
// Eight companies, three of them with a register-interest task: the section stays one folded line above them.
const INTEREST_MANY: FixtureOptions = {
  ...INTEREST,
  followed: [...NORMAL, company("Sample Bank", "careers.sample-bank.example"), company("Example Logistics", "jobs.example-logistics.com")],
  found: {
    ...INTEREST.found,
    "Sample Bank": { kind: "list", url: "https://careers.sample-bank.example/careers", vendor: null },
    "Example Logistics": { kind: "list", url: "https://jobs.example-logistics.com/careers", vendor: null },
  },
  history: { ...INTEREST.history, "Sample Bank": [6, 6], "Example Logistics": [2, 2] },
  doors: {
    "مجموعة مثال الطبية": INTEREST.doors!["مجموعة مثال الطبية"]!,
    "Sample Retail Group": INTEREST.doors!["Sample Retail Group"]!,
    "Example Logistics": [
      { program: "jobs", how: "list", url: "https://jobs.example-logistics.com/careers", label: "Open roles" },
      { program: "jobs", how: "form", url: "https://jobs.example-logistics.com/register", label: "Register your CV" },
    ],
  },
};
// The owner's case: one followed entry (a list of fintech companies, followed by its name) whose site showed six ways to
// register interest at six companies, so every row has the same company name; the kind of door and where it leads tell
// them apart. One of them was skipped, and one suggestion too, so both skipped lists have something to show.
const DOORS_LIST = "https://fintech-list.example/saudi-fintech";
const INTEREST_DOORS: FixtureOptions = {
  ...WATCHING,
  followed: [...NORMAL, { name: "fintech saudi companies", careers_url: DOORS_LIST }],
  found: { ...WATCHING.found, "fintech saudi companies": { kind: "none" } },
  doors: {
    "fintech saudi companies": [
      { program: "jobs", how: "mailbox", url: "mailto:careers@sample-pay.example", label: "careers@sample-pay.example" },
      { program: "jobs", how: "form", url: "https://jobs.example-wallet.sa/talent-network", label: "Join our talent network" },
      { program: "jobs", how: "mailbox", url: "mailto:talent.acquisition@riyadh-lending-company.example.sa", label: "talent.acquisition@riyadh-lending-company.example.sa" },
      { program: "graduate", how: "form", url: "https://careers.sample-bank.example/graduates", label: "Graduate programme" },
      { program: "jobs", how: "form", url: "https://www.example-insurtech.sa/careers/register", label: "Register your CV" },
      { program: "jobs", how: "mailbox", url: "mailto:hr@example-remit.sa", label: "hr@example-remit.sa", skipped: true },
    ],
  },
  skippedSuggestions: ["Example Logistics"],
};
// The same as the usual user with every source line: most companies are read on their careers page and on LinkedIn; one
// the person turned LinkedIn off for is read on its careers page only; one has a LinkedIn that did not answer in the last
// read; and three have no careers page and are followed on LinkedIn alone: one read there (five jobs), one LinkedIn
// lists nothing for, and one not read yet. With LinkedIn off, every company with a page is read on it only, and the three
// without one are not read.
const LINKEDIN_ONLY: FixtureOptions = {
  ...WATCHING,
  followed: [
    ...NORMAL.map((c) => ((c as { name: string }).name === "Sample Health" ? { ...(c as object), linkedin: false } : c)),
    { name: "Example Studio", linkedin_only: true, linkedin_url: "https://www.linkedin.com/company/example-studio" },
    { name: "استوديو مثال", linkedin_only: true },
    { name: "Sample Launch", linkedin_only: true },
  ],
  history: {
    ...WATCHING.history,
    "Example Studio": [3, 5],
    "استوديو مثال": [{ fetched: 0, how: { start: "plain", remembered: false, steps: [], empty: true } }],
    "مثال للتقنية": [10, {
      fetched: 10,
      how: {
        start: "plain", remembered: false, steps: [{ rung: "plain", code: "empty" }, { rung: "headless", code: "found" }], pages: 1, claimed: null, capped: null,
        linkedin: { careers: null, found: 0, error: "Request failed: 429 Too Many Requests" },
      },
    }],
  },
};
// The usual user's list after a look that held three companies back (server/rotation.ts): Riyadh Digital Payments,
// whose last two looks failed, is read once a day; مثال للتقنية, read in the hidden browser, and Sample Retail Group,
// not looked at yet, wait for a later look because the browser lane was full.
const HELD: FixtureOptions = {
  ...WATCHING,
  history: { ...WATCHING.history, "Riyadh Digital Payments": [7, "error", "error"] },
  held: { "Riyadh Digital Payments": "failing", "مثال للتقنية": "later", "Sample Retail Group": "later" },
};
// Names that start with S sit together, each asking for something different: a careers page the finder held back as
// not sure it is the company's, one that has not answered for two looks, and one whose careers page is on another site.
const CLUSTER: FixtureOptions = {
  ...WATCHING,
  followed: [...NORMAL, company("Sample Logistics", "careers.sample-logistics.example"), company("Sample Pharma", "jobs.example-pharma.example"), company("Sample Steel", "steel-jobs.example")],
  history: { ...WATCHING.history, "Sample Logistics": [3, "error", "error"], "Sample Pharma": [6], "Sample Steel": [2] },
  pages: { "Sample Pharma": { state: "held", waiting: 2, doubt: { kind: "signin" } }, "Sample Steel": { state: "unsure" } },
};
const COMPANY_SHOTS: Partial<Record<ShotKind, FixtureOptions>> = {
  companiesCluster: CLUSTER,
  companiesLookingSeveral: WATCHING,
  companies: WATCHING,
  // Never searched for suggestions: the panel offers the search.
  companiesNew: { ...WATCHING, suggestedHoursAgo: undefined },
  companiesProblems: PROBLEMS,
  companiesRobots: ROBOTS,
  companiesWindow: WINDOW,
  companiesEmpty: EMPTY_LIST,
  companiesInterest: INTEREST,
  companiesInterestMany: INTEREST_MANY,
  companiesInterestDoors: INTEREST_DOORS,
  companiesLooking: WATCHING,
  companiesSearching: { ...WATCHING, suggestedHoursAgo: undefined, suggester: "hang" },
  companiesSearchFailed: { ...WATCHING, suggester: "fail" },
  companiesNoneFound: { ...WATCHING, suggestions: [] },
  companiesFollowing: { ...WATCHING, discoverer: "hang" },
  companiesNotFound: { ...WATCHING, discoverer: "lost" },
  companiesOnlyLinkedin: { ...WATCHING, discoverer: "onlyLinkedin" },
  companiesDescribing: { ...WATCHING, describer: "hang" },
  companiesChoices: { ...WATCHING, describer: "choices" },
  companiesDescribeRefused: { ...WATCHING, describer: "refused" },
  companiesNoAi: { ...WATCHING, scoring: undefined },
  companiesFailed: { ...WATCHING, failRoutes: ["/api/companies"] },
  companiesLarge: { ...SCENARIO_FIXTURES.large, linkedin: true, suggestedHoursAgo: 26 },
  companiesLinkedinOnly: LINKEDIN_ONLY,
  companiesLinkedinOff: { ...LINKEDIN_ONLY, linkedin: false },
  companiesHeld: HELD,
  // The held company's two Inbox jobs and one more wait: the 3 its last read listed. Example Co's page was judged after it
  // was followed: the check doubts it, and its jobs stay in the Inbox.
  companiesPages: { ...WATCHING, pages: { "Example Co": { state: "unsure", doubt: { kind: "owner", owner: "Example Holdings", lang: "en" } }, "Sample Health": { state: "unsure" }, "Riyadh Digital Payments": { state: "held", waiting: 1, doubt: { kind: "untied", site: "riyadhdigitalpay.sa" } } } },
  companiesSearchRefused: { ...WATCHING, discoverer: "refused" },
};

// A look under way from the Companies screen: the first two companies have answered, the third never does, and the
// rest wait their turn (and answer at once when the third is let go, so the look can end).
function companiesLooking(hung: Set<() => void>): Source[] {
  return NORMAL.map((c, i): Source => ({
    name: `company:${c.name}`,
    run: i === 2 ? () => new Promise((resolve) => hung.add(() => resolve({ kind: "ok", postings: [] }))) : async () => ({ kind: "ok", postings: [] }),
  }));
}

// Look now pressed on four companies, one after another: Example Co has answered, Sample Health failed, and the other two
// are still being read (they never answer until the server stops).
export const SEVERAL_LOOKS = ["Riyadh Digital Payments", "Example Co", "Sample Health", "Sample Retail Group"];
function companiesLookingSeveral(hung: Set<() => void>): Source[] {
  return NORMAL.map((c): Source => ({
    name: `company:${c.name}`,
    run:
      c.name === "Example Co" ? async () => ({ kind: "ok", postings: [] })
      : c.name === "Sample Health" ? async () => ({ kind: "error", message: "timed out after 120s" })
      : () => new Promise((resolve) => hung.add(() => resolve({ kind: "ok", postings: [] }))),
  }));
}

// A check under way: the companies answer at once, then a LinkedIn sweep of twelve searches stops after four of them.
function lookingSources(hung: Set<() => void>): Source[] {
  const linkedin: Source = {
    name: "linkedin-search",
    searches: 12,
    run: (_window, onSearch) =>
      new Promise((resolve) => {
        for (let i = 0; i < 4; i++) onSearch?.();
        hung.add(() => resolve({ kind: "ok", postings: [] }));
      }),
  };
  const companies = NORMAL.map((c): Source => ({ name: `company:${c.name}`, run: async () => ({ kind: "ok", postings: [] }) }));
  return [...companies, linkedin];
}

// Four jobs wait for a score and a scorer that reads two of them and never finishes: a scoring run under way once
// POST /api/score has been sent.
const SCORING_INBOX = INBOX_NORMAL.map((j) =>
  ["Business Intelligence Developer", "Data Engineer", "أخصائي تقارير مالية"].includes(j.title) ? { ...j, score: undefined } : j,
);

// A per-check limit of one job, and a made-up AI that scores each of the waiting jobs when it gets to it: a check that
// scores one and leaves two waiting.
const PER_CHECK = { ...CHOICE, perCheck: 1 };
const PER_CHECK_SCORES = { delayMs: 0, scores: Object.fromEntries(["Business Intelligence Developer", "Data Engineer", "أخصائي تقارير مالية"].map((t) => [t, fits(72, [CLOSE])])) };

// What one check finds: two jobs for the person and one their preferences leave out.
const FOUND: Source[] = [{
  name: "company:Example Co",
  run: async () => ({
    kind: "ok",
    postings: [
      { source: "company:Example Co", url: "https://jobs.example.com/careers/201", company: "Example Co", title: "Data Analyst, Customer Insights", location: "Riyadh" },
      { source: "company:Example Co", url: "https://jobs.example.com/careers/202", company: "Example Co", title: "محلل بيانات", location: "الرياض" },
      { source: "company:Example Co", url: "https://jobs.example.com/careers/203", company: "Example Co", title: "Sales Data Analyst", location: "Riyadh" },
    ],
  }),
}];

// The three waiting jobs scored above every other while the run goes on.
const LANDING_SCORES = { delayMs: 200, holds: true, scores: Object.fromEntries(["Business Intelligence Developer", "Data Engineer", "أخصائي تقارير مالية"].map((t) => [t, fits(95, [CLOSE])])) } as const;

// Three titles near the person's roles that no rule decides, so the AI is asked.
const UNDECIDED: Source[] = [{
  name: "company:Example Co",
  run: async () => ({
    kind: "ok",
    postings: ["Reporting Specialist", "Insights Associate", "Performance Coordinator"].map((title, n) => ({ source: "company:Example Co", url: `https://jobs.example.com/careers/${301 + n}`, company: "Example Co", title, location: "Riyadh" })),
  }),
}];

// What the made-up person told setup they want, for the Preferences and Settings screens: enough that every group of
// the Inbox has jobs in it for a reason a preference can change (a remote job, a place outside the list, a junior
// title, a left-out word) beside the ones only the AI's reading decides. The "normal" user of the Inbox shots has none.
export const WANTS = {
  roles: ["Data Analyst", "Business Intelligence Developer", "محلل بيانات"],
  experience: ["mid", "senior"],
  workModes: ["onsite", "hybrid"],
  employmentTypes: ["full_time", "contract"],
  locations: { allowed: ["Riyadh", "Jeddah"] },
  salaryMin: { amount: 12_000, currency: "SAR", period: "month" },
  excludeTitleTerms: ["sales", "مبيعات"],
};
const SCHEDULE = { cadence: "weekdays", time: "18:00", notify: true };

// The Preferences and Settings states: the person above, then the same person with one thing different.
function prefsShots(normal: FixtureOptions): Partial<Record<ShotKind, FixtureOptions>> {
  const wants: FixtureOptions = { ...normal, prefs: WANTS };
  return {
    // One company was last read for the person's places only: the Places row says a change reaches it at its next look.
    prefs: { ...wants, found: WATCHING.found, history: { ...normal.history, "Example Co": WATCHING.history!["Example Co"]! } },
    // Before any preference, rule or removed job: every choice on, nothing to list.
    prefsBare: { ...normal, skips: [], rules: [] },
    prefsLearned: { ...wants, skips: [...SKIPS, ...PRESALES_REMOVED], inbox: [...INBOX_NORMAL, ...PRESALES_LISTED, ...SAVED] },
    prefsSuggesting: { ...wants, skips: UNREVIEWED, rules: [], proposer: "hang" },
    prefsSuggestFailed: { ...wants, skips: UNREVIEWED, rules: [], proposer: "fail" },
    settingsFailed: { ...wants, failRoutes: ["/api/settings"] },
    settingsSaving: { ...wants, ...SETTINGS_STATES.saving },
    settingsSaveFailed: { ...wants, ...SETTINGS_STATES.saveFailed },
    settingsUpdating: { ...wants, ...SETTINGS_STATES.updating },
    settingsUpdateFailed: { ...wants, ...SETTINGS_STATES.updateFailed },
    settingsUpdateNewer: { ...wants, ...SETTINGS_STATES.updateNewer },
    settingsUpdateNewerClean: { ...wants, ...SETTINGS_STATES.updateNewerClean },
    settingsUpdateCurrent: { ...wants, ...SETTINGS_STATES.updateCurrent },
    settingsUpdateKnown: { ...wants, ...SETTINGS_STATES.updateKnown },
    // The Inbox jobs were scored in a run the AI reported a cost for: the line beside "Score after each look".
    settingsCost: { ...wants, inbox: INBOX_NORMAL, costUsd: 0.42 },
    // A title that is none of the person's roles and one in another field: Set aside says why, job by job.
    asideReasons: { ...wants, prefs: { ...WANTS, student: false, maxYearsAsked: 3 }, inbox: [...INBOX_NORMAL, ...ASIDE_REASONS], titleVerdicts: ASIDE_VERDICTS },
    // A graduate job with a weak score among the matches, and the jobs the AI has still to read on their own.
    level: { ...normal, prefs: LEVEL_WANTS, inbox: LEVEL_INBOX, titleVerdicts: { "Database Associate, Fresh Graduate": "keep" }, skips: [], rules: [], tracker: undefined },
    settingsNoAi: { ...wants, scoring: undefined },
    settingsOff: { ...wants, task: "absent", prefs: { ...WANTS, schedule: { ...SCHEDULE, enabled: false } } },
    settingsPaused: { ...wants, pausedForDays: 9 },
    // A pause whose day has come: the file still holds it, and the scheduled checks run again.
    settingsPauseEnded: { ...wants, pausedForDays: -1 },
    settingsTaskFailing: { ...wants, task: "failing" },
    // The AI the person chose has since been removed from this computer.
    settingsNotInstalled: { ...wants, missing: "claude" },
    settingsOpencode: { ...wants, scoring: { runtime: "opencode", model: "opencode/beam-free", effort: null }, prefs: { ...WANTS, linkedin: { enabled: true }, browser: { maxRung: "visible" } } },
  };
}

export function serveShot(kind: ShotKind, lang: Lang, dist: string) {
  const hung = new Set<() => void>();
  // The normal user's checks all worked, so the bar says "Last looked 2 hours ago"; "lastFailed" is the one whose last check
  // read one company, Riyadh Digital Payments, and failed, so the bar says it failed (one company failing among others that
  // were read leaves the bar calm).
  const failing: FixtureOptions = { ...SCENARIO_FIXTURES.normal, history: { "Riyadh Digital Payments": [7, "error", "error"] } };
  const normal: FixtureOptions = { ...failing, history: { ...NORMAL_HISTORY.history, "Riyadh Digital Payments": [7, 3] } };
  const options: FixtureOptions =
    prefsShots(normal)[kind]
    ?? COMPANY_SHOTS[kind]
    ?? (kind === "showcase" ? SHOWCASE
    : kind === "normal" || kind === "looking" ? normal
    : kind === "updateNotice" ? { ...normal, notice: true }
    : kind === "lastFailed" ? failing
    : kind === "lastFailedKinds" ? { ...failing, found: { ...normal.found, "Sample Health": { kind: "none" } }, history: { "Example Co": [4, { error: "HTTP 503" }], "Sample Health": [5, { error: "no job list found for Sample Health after 3 pages; run /add-ats for Sample Health" }], "Sample Retail Group": [3, { error: slowError(COMPANY_CAP_MS) }] } }
    : kind === "firstRun" ? { followed: NORMAL, scoring: CHOICE }
    : kind === "done" ? { ranHoursAgo: 2, followed: NORMAL, ...NORMAL_HISTORY, scoring: CHOICE }
    : kind === "noSources" ? SCENARIO_FIXTURES.empty
    : kind === "loading" ? SCENARIO_FIXTURES.loading
    : kind === "loadFailed" ? SCENARIO_FIXTURES.error
    : kind === "large" ? SCENARIO_FIXTURES.large
    : kind === "inboxFailed" ? { ...normal, failRoutes: ["/api/inbox"] }
    : kind === "scoring" ? { ...normal, inbox: SCORING_INBOX, scorer: "hang" }
    : kind === "scoringStops" ? { ...normal, inbox: SCORING_INBOX, scorer: "stops" }
    : kind === "scoringSignedOut" ? { ...normal, inbox: SCORING_INBOX, scorer: "signedOut" }
    : kind === "found" ? { ...normal, prefs: WANTS }
    : kind === "foundLimit" ? { ...normal, inbox: SCORING_INBOX, scoring: PER_CHECK, scorer: PER_CHECK_SCORES }
    : kind === "titles" ? { ...normal, prefs: WANTS, titleJudge: "hang" }
    : kind === "elsewhereChecking" ? { ...normal, elsewhere: "checking" }
    : kind === "elsewhereScoring" ? { ...normal, inbox: SCORING_INBOX, elsewhere: "scoring" }
    : kind === "scoresLanding" ? { ...normal, inbox: SCORING_INBOX, scorer: LANDING_SCORES }
    : kind === "readAgain" ? { ...normal, prefs: WANTS, leftOut: 30 }
    : kind === "translate" ? { ...normal, translator: TRANSLATED }
    // Jobs in the Inbox and nothing tracked yet; and a tracker file the app cannot read.
    : kind === "trackerEmpty" ? { ...normal, inbox: INBOX_NORMAL, tracker: undefined }
    : kind === "trackerFailed" ? { ...normal, failRoutes: ["/api/tracker"] }
    : kind === "telegram" ? { ...normal, inbox: [...TELEGRAM_EXTRA, ...(normal.inbox ?? [])], prefs: { telegram: { channels: ["SampleGradJobs", "Sample_Coop_Jobs"] } } }
    : kind === "programs" ? { ...normal, inbox: [...PROGRAMS_EXTRA, ...(normal.inbox ?? []), PROGRAMS_SAVED], prefs: { graduatePrograms: true, tamheer: true } }
    : { ...normal, setup: "needed" });
  const sources = kind === "looking" ? () => lookingSources(hung) : kind === "companiesLooking" ? () => companiesLooking(hung) : kind === "companiesLookingSeveral" ? () => companiesLookingSeveral(hung) : kind === "found" || kind === "foundLimit" || kind === "readAgain" ? () => FOUND : kind === "titles" ? () => UNDECIDED : undefined;
  const server = serveFixture({ ...options, lang, dist }, sources);
  return {
    base: server.base,
    // A source that never answers ends first, so its run closes its database before the folders are removed.
    async stop() {
      for (const end of hung) end();
      hung.clear();
      await Bun.sleep(150);
      server.stop();
    },
  };
}
