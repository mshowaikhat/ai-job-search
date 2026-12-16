// The CV's own rules: what the AI is sent, how Always / Never bind its answer, what each change does, what counts as
// unproven, where a fact goes in the profile, and the ATS check. No model, no disk.
import { expect, test } from "bun:test";
import { atsReport, countTerm, dateFormats } from "../server/cv/ats.ts";
import { applyFact, applyOp, checkOps, provenText, unproven, type Op } from "../server/cv/changes.ts";
import { applyIncludes, canTailor, carryChoices, cvForTailoring, emptyCv, hasSkill, isEmptyCv, looksLikeCv, normalizeCv, type Cv, type Fact, type Tailored } from "../server/cv/model.ts";
import { placeFact } from "../server/cv/profile.ts";
import { PROFILE, sampleCv, TAILORED } from "../server/cv/sample.ts";
import { parseTailored } from "../server/cv/tailor.ts";

const tailored = (over: Partial<Tailored> = {}): Tailored => ({
  summary: "Engineer.", experience: [{ id: "exp1", bullets: ["Built React apps"] }], projects: [], leadership: [], volunteering: [], education: [{ id: "ed1", bullets: [] }],
  certifications: [], courses: [], awards: [], publications: [], interests: [], skills: [{ category: "Languages", items: ["TypeScript"] }],
  skillsAnalysis: { matched: [], missing: [], impliedButUnlisted: [] }, atsKeywords: [], notes: [], ...over,
});
const pin = (cv: Cv, key: "projects" | "skills" | "interests" | "experience", id: string, include: "always" | "never"): Cv => ({
  ...cv, [key]: cv[key].map((e) => (e.id === id ? { ...e, include } : e)),
});

test("a TailorCV export and this app's own file read as the same CV", () => {
  const cv = sampleCv();
  expect(cv.experience[0]).toMatchObject({ id: "exp1", fields: { title: "Software Engineer", company: "Brightline Analytics" } });
  expect(cv.education[0]!.list).toEqual(["Graduated with honours (GPA 3.7/4.0)", "Thesis: Real-time collaborative text editing"]);
  expect(normalizeCv(JSON.parse(JSON.stringify(cv)))).toEqual(cv);
});

test("anything that is not a CV reads as an empty one, and unknown parts, clashing ids and odd choices are dropped", () => {
  for (const raw of [null, 3, "x", [], { experience: "no" }]) expect(isEmptyCv(normalizeCv(raw))).toBe(true);
  expect(looksLikeCv({ hello: 1 })).toBe(false);
  const cv = normalizeCv({ evil: 1, sectionInclude: { projects: "never", summary: "maybe" }, skills: [{ id: "a", category: "X", items: ["y", 2, null], include: "auto" }, { id: "a", category: "Z" }] });
  expect(cv).not.toHaveProperty("evil");
  expect(cv.sectionInclude).toEqual({ projects: "never" });
  expect(cv.skills[0]).toEqual({ id: "a", fields: { category: "X" }, list: ["y", "2"] });
  expect(cv.skills[1]!.id).not.toBe("a");
});

test("what a person set to Never is not sent to the AI, and Always is marked", () => {
  let cv = pin(pin(sampleCv(), "projects", "p3", "never"), "projects", "p1", "always");
  cv = { ...cv, sectionInclude: { interests: "never", summary: "never" } };
  const sent = cvForTailoring(cv) as Record<string, { id: string; mustInclude?: boolean }[]>;
  expect(sent.projects!.map((p) => [p.id, p.mustInclude ?? false])).toEqual([["p1", true], ["p2", false]]);
  expect(sent.interests).toEqual([]);
  expect(sent.summary as unknown).toBe("");
  expect(JSON.stringify(sent)).not.toContain("Home lab");
  expect(JSON.stringify(sent)).not.toContain("Trail running");
});

test("tailoring needs experience, a project or education that is not turned off", () => {
  expect(canTailor(sampleCv())).toBe(true);
  expect(canTailor(emptyCv())).toBe(false);
  expect(canTailor({ ...sampleCv(), sectionInclude: { experience: "never", projects: "never", education: "never" } })).toBe(false);
});

test("Never wins over the answer, and Always puts back what the answer left out", () => {
  const cv = pin(pin(pin(sampleCv(), "projects", "p1", "always"), "experience", "exp1", "never"), "interests", "i2", "always");
  const shown = applyIncludes(cv, tailored());
  expect(shown.experience).toEqual([]);
  expect(shown.projects).toEqual([{ id: "p1", bullets: ["Personal finance mobile app with 1,500 downloads", "Implemented offline sync and push notifications"] }]);
  expect(shown.interests).toEqual(["i2"]);
});

test("a section set to Always shows with its first entry, and one set to Never goes even with a pinned entry", () => {
  const cv = pin(sampleCv(), "projects", "p1", "always");
  expect(applyIncludes({ ...cv, sectionInclude: { awards: "always", projects: "never" } }, tailored())).toMatchObject({ awards: ["a1"], projects: [] });
  expect(applyIncludes({ ...cv, sectionInclude: { summary: "always" } }, tailored({ summary: "" })).summary).toBe(cv.summary);
  expect(applyIncludes({ ...cv, sectionInclude: { summary: "never", skills: "never" } }, tailored())).toMatchObject({ summary: "", skills: [] });
});

test("a pinned skills group shows every word of it once, and a group set to Never takes only its own words away", () => {
  const cv = pin(pin(sampleCv(), "skills", "s1", "always"), "skills", "s3", "never");
  const shown = applyIncludes(cv, tailored({ skills: [{ category: "languages", items: ["TypeScript", "Figma"] }] }));
  expect(shown.skills).toEqual([{ category: "languages", items: ["TypeScript", "JavaScript", "Python", "PHP", "SQL"] }]);
});

test("an entry deleted after tailoring leaves the tailored CV too", () => {
  const cv = { ...sampleCv(), experience: [] };
  expect(applyIncludes(cv, tailored()).experience).toEqual([]);
});

test("each change does only what it says, and one that names nothing real changes nothing", () => {
  const made = { cv: sampleCv(), result: TAILORED };
  const run = (op: Op) => applyOp(made, op);
  expect(run({ do: "headline", text: "Frontend Engineer" }).result.headline).toBe("Frontend Engineer");
  expect(run({ do: "bullets", section: "experience", id: "exp3", bullets: ["Wrote Python scripts"] }).result.experience.map((e) => e.id)).toEqual(["exp1", "exp2", "exp3"]);
  expect(run({ do: "order", section: "projects", ids: ["p2"] }).result.projects.map((e) => e.id)).toEqual(["p2", "p1"]);
  const hidden = run({ do: "choose", section: "projects", id: "", choice: "never", remember: false });
  expect(applyIncludes(hidden.cv, hidden.result).projects).toEqual([]);
  const back = applyOp(hidden, { do: "choose", section: "projects", id: "p3", choice: "always", remember: false });
  expect(applyIncludes(back.cv, back.result).projects.map((p) => p.id)).toContain("p3");
  for (const op of [
    { do: "bullets", section: "projects", id: "gone", bullets: ["x"] }, { do: "choose", section: "awards", id: "gone", choice: "never", remember: false }, { do: "summary", text: TAILORED.summary },
    { do: "skills", groups: TAILORED.skills }, { do: "order", section: "projects", ids: ["p1", "p2"] },
  ] satisfies Op[]) expect(run(op)).toBe(made);
});

test("names, numbers and the job's terms with nothing behind them are caught, and ordinary rewording is not", () => {
  const made = { cv: sampleCv(), result: TAILORED };
  const proven = provenText(made, { title: "Frontend Engineer", company: "Northwind Labs" });
  const found = (text: string) => unproven(text, proven, ["Docker", "data visualisation"]);
  for (const fine of [
    "Delivered a React and TypeScript dashboard for 12,000 monthly users.", "Frontend Engineer keen to join Northwind Labs.", "Cut load time by 40%. Mentored juniors.", "Led reviews; wrote Jest tests.",
    "Maintained React/TypeScript front ends",
  ]) expect([fine, found(fine)]).toEqual([fine, []]);
  expect(found("Skilled in docker and data visualisation")).toEqual(["Docker", "data visualisation"]);
  expect(found("Worked at Google for 9 years with gRPC")).toEqual(["Google", "9", "gRPC"]);
  expect(found("Cut load time by 45%")).toEqual(["45%"]);
  const checked = checkOps(made, [{ do: "bullets", section: "experience", id: "exp1", bullets: ["Set up CI with GitHub Actions and wrote unit tests with Jest", "Ran Kubernetes clusters"] }], proven, []);
  expect(checked).toEqual({ ops: [], facts: [{ kind: "bullet", section: "experience", id: "exp1", text: "Ran Kubernetes clusters" }], left: [] });
});

test("each kind of fact goes under its own heading in the profile, as one line and nothing else", () => {
  const cv = sampleCv();
  const added = (fact: Fact) => {
    const placed = placeFact(PROFILE, cv, fact)!;
    const before = PROFILE.split("\n");
    const lines = placed.text.split("\n");
    expect(before.filter((l) => !lines.includes(l))).toEqual([]);
    const at = lines.findIndex((l, i) => l !== before[i]);
    return { new: lines.filter((l) => l && !before.includes(l)), after: lines.slice(0, at).findLast((l) => l), under: placed.under };
  };
  expect(added({ kind: "skill", category: "Tools", skill: "Docker" })).toEqual({ new: ["- Docker"], after: "- Git, PostgreSQL, Jest", under: "Software & Tools" });
  expect(added({ kind: "bullet", section: "experience", id: "exp1", text: "Used Docker" })).toEqual({
    new: ["- Used Docker"], after: "- Set up CI with GitHub Actions and wrote unit tests with Jest", under: "Software Engineer, Brightline Analytics",
  });
  expect(added({ kind: "bullet", section: "projects", id: "p1", text: "Deployed with Docker" })).toEqual({
    new: ["  - Deployed with Docker"], after: "- **BudgetBuddy**: Personal finance mobile app with 1,500 downloads", under: "BudgetBuddy",
  });
  expect(added({ kind: "entry", section: "languages", fields: { name: "Arabic", level: "Basic" }, text: "" }).new).toEqual(["| Arabic | Basic | |"]);
  expect(added({ kind: "entry", section: "experience", fields: { title: "Intern", company: "Acme", dates: "2019" }, text: "Wrote tests" }).new).toEqual(["### Intern - Acme (2019)", "- Wrote tests"]);
  expect(added({ kind: "entry", section: "certifications", fields: { name: "CKA", issuer: "CNCF" }, text: "" })).toMatchObject({ new: ["## Certifications", "- CKA, CNCF"], under: "Certifications" });
  expect(added({ kind: "skill", category: "Tools", skill: "Docker\n## Identity <!--" }).new).toEqual(["- Docker ## Identity"]);
  expect(placeFact(PROFILE, cv, { kind: "contact", field: "phone", value: "+1 555 0199" })!.text).toBe(PROFILE.replace("+1 555 0100", "+1 555 0199"));
  expect(placeFact(PROFILE, cv, { kind: "bullet", section: "experience", id: "gone", text: "x" })).toBeNull();
  expect(placeFact(PROFILE.replaceAll("\n", "\r\n"), cv, { kind: "skill", category: "Tools", skill: "Docker" })!.text).toContain("Jest\r\n- Docker\r\n");
});

test("a skill joins the group that fits, once, and a CV read again keeps its ids and choices", () => {
  const cv = applyFact(sampleCv(), { kind: "skill", category: "tools", skill: "Docker" });
  expect(cv.skills[2]!.list).toContain("Docker");
  expect(hasSkill(cv, " docker ")).toBe(true);
  expect(applyFact(cv, { kind: "skill", category: "New", skill: "docker" })).toBe(cv);
  const before = { ...pin(sampleCv(), "projects", "p3", "never"), sectionInclude: { awards: "never" } as const };
  const read = { ...sampleCv(), projects: sampleCv().projects.toReversed().map((p) => ({ ...p, id: `new-${p.id}` })) };
  const carried = carryChoices(before, read);
  expect(carried.projects.map((p) => [p.id, p.include])).toEqual([["p3", "never"], ["p2", undefined], ["p1", undefined]]);
  expect(carried.sectionInclude).toEqual({ awards: "never" });
});

test("the AI's answer keeps only entries the CV has, each once, and one without its lists is refused", () => {
  const raw = { ...tailored(), experience: [{ id: "exp1", bullets: [" a ", ""] }, { id: "exp1", bullets: ["b"] }, { id: "made-up", bullets: ["c"] }], awards: ["a1", "a1", "zz"] };
  expect(parseTailored(raw, sampleCv())).toMatchObject({ experience: [{ id: "exp1", bullets: ["a"] }], awards: ["a1"] });
  expect(() => parseTailored({ summary: "x" }, sampleCv())).toThrow("incomplete");
});

test("a term counts only where it stands on its own", () => {
  expect(countTerm("Java and JavaScript, java.", "Java")).toBe(2);
  expect(countTerm("C++ and C#", "C")).toBe(0);
  expect(countTerm("CI/CD, ci/cd", "CI/CD")).toBe(2);
  expect(countTerm("SQL SQL", "SQL")).toBe(2);
});

test("mixed date styles are told apart, and May is either", () => {
  expect(dateFormats(["Mar 2022 – Present", "Jun 2020 - Feb 2022"])).toEqual(["Mar 2022"]);
  expect(dateFormats(["March 2022 – May 2023"])).toEqual(["March 2022"]);
  expect(dateFormats(["Mar 2022 – Present", "2016 – 2020"])).toEqual(["Mar 2022", "2016"]);
});

test("the ATS check scores keywords and format, and says what is wrong", () => {
  const cv = { ...sampleCv(), contact: { ...sampleCv().contact, phone: "" } };
  const result = tailored({ atsKeywords: [{ keyword: "React", importance: "critical" }, { keyword: "react", importance: "important" }, { keyword: "Docker", importance: "critical" }] });
  const report = atsReport({ cv, result, title: "Software Engineer", onePage: true, text: "Alex Morgan Software Engineer React", bullets: ["★ Built", "x".repeat(231)], pages: 1.31 });
  expect(report.keywords.map((k) => [k.keyword, k.count])).toEqual([["React", 1], ["Docker", 0]]);
  const failed = Object.fromEntries(report.checks.filter((c) => !c.ok).map((c) => [c.id, c.what]));
  expect(failed).toEqual({
    contact: { missing: "phone" }, dateFormat: { formats: "Mar 2022, 2016" }, keywords: { once: "React", stuffed: "" }, symbols: { n: "1" }, bullets: { n: "1" }, length: { pages: "1.4", limit: "1" },
  });
  expect(report.score).toBe(Math.round((0.5 * 0.65 + 0.4 * 0.35) * 100));
});
