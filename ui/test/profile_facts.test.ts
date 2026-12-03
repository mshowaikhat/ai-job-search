// What setup_apply.ts does to the profile templates from structured facts, run on the real templates in the repo so a
// change to a template that breaks a renderer shows here.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fillProfile, stripSetupComments, unsupported, type Facts } from "../scripts/profile_facts.ts";
import { placeholdersIn } from "../scripts/setup_apply.ts";

const REPO = join(import.meta.dir, "..", "..");
const SKILLS = ".claude/skills/job-application-assistant";
const template = (path: string) => readFileSync(join(REPO, path), "utf8").replace(/\r\n/g, "\n");

const facts: Facts = {
  name: "Layla Al Example", email: "layla@example.com", phone: "+966 50 000 0000", linkedin: "https://linkedin.com/in/layla-example", github: null,
  headline: null, status: "New graduate, looking for a first job", constraints: null, cvLanguage: "English",
  workAuthorization: "Saudi Arabia: citizen, no sponsorship needed", permitLimits: "none",
  languages: [{ language: "Arabic", level: "Native" }, { language: "English", level: "C1", notes: "studied in English" }],
  education: [{ degree: "BSc in Computer Science", years: "2021-2026", institution: "Example University", topics: "databases, statistics" }],
  experience: [{ title: "Data Intern", company: "Example Co", start: "Jun 2025", end: "Aug 2025", location: "Riyadh", bullets: ["Built weekly sales dashboards in Power BI", "Cleaned order data with SQL"] }],
  skills: { primary: ["SQL", "Python"], secondary: ["Power BI"], domain: ["Retail analytics"], tools: ["Git", "Excel"] },
  skipped: ["behavioral"],
  sections: { Certifications: [], Publications: [], Awards: ["Second place, university hackathon (2025)"] },
};
const answers = { cvLocation: "Riyadh, Saudi Arabia", careerGoals: ["Grow into analytics engineering", "Work on Arabic language data"] };
const fill = (path: string) => fillProfile(path, template(path), facts, answers);

test("CLAUDE.md gets the identity, education, experience, skills and languages from the fields, with no placeholder left for them", () => {
  const text = fill("CLAUDE.md");
  expect(text).toContain("# Job Application Assistant for Layla Al Example");
  // Constraints were left out, so the template's parenthesis goes with them.
  expect(text).toContain("- **Location:** Riyadh, Saudi Arabia\n");
  expect(text).toContain("  | Arabic | Native |\n  | English | C1 |");
  expect(text).toContain("- **CV language:** English\n");
  expect(text).toContain("- **Work authorization:** Saudi Arabia: citizen, no sponsorship needed");
  expect(text).toContain("- **BSc in Computer Science** (2021-2026) - Example University\n  - Topics: databases, statistics");
  expect(text).not.toContain("Thesis");
  expect(text).toContain("- **Data Intern** (Jun 2025 - Aug 2025) - **Example Co** (Riyadh)\n  - Built weekly sales dashboards in Power BI\n  - Cleaned order data with SQL");
  expect(text).toContain("- **Primary:** SQL, Python\n- **Secondary:** Power BI\n- **Domain:** Retail analytics\n- **Software:** Git, Excel");
  expect(text).toContain("- Second place, university hackathon (2025)");
});

test("what the user left out leaves the line, and the section when nothing is left, instead of a placeholder or a guess", () => {
  const text = fill("CLAUDE.md");
  // No headline: its line goes. Certifications and Publications were given as none: the sections go.
  expect(text).not.toContain("LinkedIn headline");
  expect(text).not.toContain("### Certifications");
  expect(text).not.toContain("### Publications");
  // Behavioral questions were skipped: no traits, strengths, growth areas, and no empty heading.
  expect(text).not.toContain("### Behavioral Profile");
  expect(text).not.toMatch(/Strengths|Growth areas|Thrives in/);
  // The sections the facts did not mention are as the template has them.
  expect(text).toContain("### What Excites You");
  expect(text).toContain("[PASSION_1]");
});

test("the template's instruction comments are stripped, and a comment a tool manages stays", () => {
  const text = fill("CLAUDE.md");
  expect(text).not.toContain("<!--");
  expect(text).not.toContain("[PLACEHOLDER]");
  const managed = "<!-- BEGIN ACTIVE-TEMPLATE (managed by /add-template - do not edit by hand) -->\nx\n<!-- END ACTIVE-TEMPLATE -->\n<!-- SETUP: fill me in -->\ntext <!-- inline hint -->\n";
  expect(stripSetupComments(managed)).toBe("<!-- BEGIN ACTIVE-TEMPLATE (managed by /add-template - do not edit by hand) -->\nx\n<!-- END ACTIVE-TEMPLATE -->\ntext\n");
});

test("01-candidate-profile gets its tables and experience block from the same fields", () => {
  const text = fill(`${SKILLS}/01-candidate-profile.md`);
  expect(text).toContain("- **Location:** Riyadh, Saudi Arabia");
  expect(text).toContain("| Arabic | Native |  |\n| English | C1 | studied in English |");
  expect(text).toContain("| BSc in Computer Science | 2021-2026 | Example University | databases, statistics |");
  expect(text).toContain("### Data Intern - Example Co (Jun 2025 - Aug 2025)\nRiyadh\n- Built weekly sales dashboards in Power BI\n- Cleaned order data with SQL");
  expect(text).toContain("### Programming & ML\n- SQL\n- Python\n- Power BI");
  expect(text).not.toContain("[JOB_TITLE]");
  expect(text).not.toContain("[DEGREE]");
});

test("the contact block of the CV and cover letter templates is filled, with no github link left dangling", () => {
  const cv = fill(`${SKILLS}/05-cv-templates.md`);
  expect(cv).toContain("\\name{Layla Al}{Example}");
  expect(cv).toContain("\\address{Riyadh, Saudi Arabia}{}{}");
  expect(cv).toContain("\\phone[mobile]{+966 50 000 0000}");
  expect(cv).toContain("\\email{layla@example.com}");
  expect(cv).toContain("\\extrainfo{\\urlstyle{same}\\begin{tabular}[t]{@{}c@{}}\\href{https://linkedin.com/in/layla-example}{\\nolinkurl{https://linkedin.com/in/layla-example}}\\end{tabular}}");
  expect(cv).toContain("pdftitle={Layla Al Example - CV}");
  const letter = fill(`${SKILLS}/06-cover-letter-templates.md`);
  expect(letter).toContain("\\signature{Layla Al Example}");
  expect(letter).toContain("\\href{mailto:layla@example.com}{layla@example.com}");
  expect(letter).not.toContain("YOUR_LINKEDIN_URL");
  expect(fill("cv/main_example.tex")).toContain("pdftitle={Layla Al Example - CV}");
  // The example CV marks the same facts in its own words ([First], [your.email@example.com]).
  const example = fill("cv/main_example.tex");
  expect(example).toContain("\\name{Layla Al}{Example}");
  expect(example).toContain("\\email{layla@example.com}");
  expect(example).toContain("\\address{Riyadh, Saudi Arabia}{}{}");
  expect(example).toContain("\\phone[mobile]{+966 50 000 0000}");
  expect(example).toContain("\\href{https://linkedin.com/in/layla-example}{\\nolinkurl{https://linkedin.com/in/layla-example}}\\end{tabular}}");
  expect(example).not.toContain("your-username");
});

test("a name with a character LaTeX reads as a command is escaped in the CV, not in the Markdown profile", () => {
  const odd = { name: "Omar Smith & Sons", firstName: "Omar", lastName: "Smith & Sons", phone: "50_000" };
  expect(fillProfile(`${SKILLS}/05-cv-templates.md`, template(`${SKILLS}/05-cv-templates.md`), odd)).toContain("\\name{Omar}{Smith \\& Sons}");
  expect(fillProfile(`${SKILLS}/05-cv-templates.md`, template(`${SKILLS}/05-cv-templates.md`), odd)).toContain("\\phone[mobile]{50\\_000}");
  expect(fillProfile("CLAUDE.md", template("CLAUDE.md"), odd)).toContain("for Omar Smith & Sons");
});

test("04-job-evaluation takes `none` for permit limits and leaves out the career goals the user did not give", () => {
  const text = fill(`${SKILLS}/04-job-evaluation.md`);
  expect(text).toContain("- **Permit limits:** none");
  expect(placeholdersIn(text)).not.toContain("[YOUR_PERMIT_TIMING_LIMITS]");
  expect(text).toContain("- Grow into analytics engineering\n- Work on Arabic language data\n");
  expect(text).not.toContain("YOUR_CAREER_GOAL_3");
  expect(text).toContain("**Strong match areas:** SQL, Python");
  // Skipped behavioral questions leave out the energy lines.
  expect(text).not.toContain("Tasks that energize");
  expect(text).not.toContain("<!--");
});

test("filling a filled file again changes nothing, and a file with no facts to fill is returned as it was", () => {
  for (const path of ["CLAUDE.md", `${SKILLS}/01-candidate-profile.md`, `${SKILLS}/05-cv-templates.md`, `${SKILLS}/04-job-evaluation.md`]) {
    const once = fill(path);
    expect(fillProfile(path, once, facts, answers)).toBe(once);
  }
  const text = template(`${SKILLS}/03-writing-style.md`);
  expect(fillProfile(`${SKILLS}/03-writing-style.md`, text, facts, answers)).toBe(text);
});

test("the file's own line endings are kept", () => {
  const crlf = template("CLAUDE.md").replace(/\n/g, "\r\n");
  const out = fillProfile("CLAUDE.md", crlf, facts, answers);
  expect(out).toContain("\r\n");
  expect(out.replace(/\r\n/g, "")).not.toContain("\n");
});

const cv = "Layla Example. Data Intern at Example Co, June to August 2025. Built weekly sales dashboards in Power BI and cleaned order data with SQL. Studied at Example University. Skills: SQL, Python, Flutter, Git, Excel. Arabic native, English C1.";

test("a word the CV text does not say is flagged, by the line it is on", () => {
  const draft = "## Professional Experience\n\n- **Data Intern** (2025) - **Example Co**\n  - Built dashboards in Power BI and Dart apps\n\n## Technical Skills\n- **Primary:** SQL, Python, Flutter, Dart\n";
  const found = unsupported(draft, [cv]);
  expect(found.map((f) => f.term).sort()).toEqual(["Dart", "Dart"]);
  expect(found[0]!.text).toContain("Dart");
  expect(found.map((f) => f.line)).toEqual([4, 7]);
});

test("a number the CV text does not say is flagged, and a word the user confirmed is not", () => {
  const draft = "### Professional Experience\n- Cut report time by 40% with SQL\n- Cleaned order data with SQL in 2025\n";
  expect(unsupported(draft, [cv]).map((f) => f.term)).toEqual(["40%"]);
  expect(unsupported(draft, [cv], ["40%"])).toEqual([]);
});

test("a verb at the start of a bullet, a word the CV says another way, and the template's own words are not flagged", () => {
  const draft = "## Professional Experience\n- Building dashboards, cleaning data\n- Led a team of Example Co interns\n## Education\n| Degree | Period | Institution | Key Topics |\n|---|---|---|---|\n| BSc in Computer Science | 2021-2026 | Example University | SQL |\n";
  const found = unsupported(draft, [cv + " Led the intern team. BSc Computer Science 2021-2026."]).map((f) => f.term);
  expect(found).toEqual([]);
});

test("only the headings that state facts about the person are checked, so the template's own prose is not", () => {
  const draft = "## Workflow\n- Uses Kubernetes and Terraform everywhere\n## Awards\n- Kubernetes Champion\n";
  expect(unsupported(draft, [cv]).map((f) => f.term)).toEqual(["Kubernetes", "Champion"]);
});
