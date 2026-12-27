// Programmes: which titles are one and of which kind (a company's graduate programme, or HRDF's Tamheer), what the
// yes-or-no answer for each kind does to them, the searches it adds, and that the Inbox and the Tracker carry the mark
// and the closing date.
import { describe, expect, test } from "bun:test";
import { evaluateJobs, inboxGroups, open, saveText, setStatus, upsertJob, type JobInput } from "../server/db/index.ts";
import { parsePreferences } from "../server/prefs.ts";
import { programOf, searchRoles, titleGate, type RelevancePrefs } from "../server/relevance.ts";
import { trackedList } from "../server/tracked.ts";

describe("a programme is known as one, and by its kind", () => {
  test.each([
    "Graduate Development Program", "Graduate Development Program (GDP) 2027", "Leadership Development Program", "Professional Development Programme",
    "Management Trainee", "Fresh Graduates Program", "برنامج تطوير الخريجين", "برنامج الخريجين 2027", "التدريب المنتهي بالتوظيف",
    "Network Security Trainee", "Early Career Trainee - Data Engineering",
    // How channels shorten a graduate development programme.
    "Assurance - Acme GDP", "Future Talent GDP", "Software Engineer - Sample GDP",
  ])("%s is a graduate programme", (title) => {
    expect(programOf(title)?.kind).toBe("graduate");
  });

  test.each(["Tamheer Program", "Tamheer - Data Analyst", "برنامج تمهير", "فرصة تمهير - محلل بيانات"])("%s is Tamheer", (title) => {
    expect(programOf(title)?.kind).toBe("tamheer");
  });

  // Human resources is a field a trainee is placed in, like finance; a programme's staff are told by their staff words.
  test.each(["Human Resources - Tamheer Program", "HR - Graduate Development Program", "الموارد البشرية - برنامج تمهير"])("%s is a programme in HR", (title) => {
    expect(programOf(title)).not.toBeNull();
  });
  test.each(["HR Graduate Program Manager", "مدير الموارد البشرية - برنامج تمهير", "Talent Acquisition Specialist - Tamheer Program"])("%s is the programme's staff", (title) => {
    expect(programOf(title)).toBeNull();
  });

  test("a title that names both is Tamheer: the placement is paid as training, not employment", () => {
    expect(programOf("Tamheer - Graduate Development Program")?.kind).toBe("tamheer");
    expect(programOf("برنامج تطوير الخريجين (تمهير)")?.kind).toBe("tamheer");
  });

  test.each([
    "Program Manager", "Graduate Studies Coordinator", "Graduate Program Coordinator", "Development Program Manager", "Software Development Engineer",
    "Programmer", "Talent Acquisition Specialist - Graduate Programs", "مدير برنامج تمهير", "مدير برامج", "Data Analyst",
    "Software Engineering Intern", "Senior Manager - PlayPath Development Programs", "Head of Graduate Programs",
    // Co-op training is a job type, not a kind of programme, so it is never marked twice.
    "Co-op Training Program", "تدريب تعاوني - علوم الحاسب", "Co-op Trainee - Data", "Trainee Program Coordinator",
    // GDP as a word on its own, staffed or inside another word.
    "GDP Program Coordinator", "GDPR Compliance Analyst",
  ])("%s is not a programme", (title) => {
    expect(programOf(title)).toBeNull();
  });
});

describe("each kind of programme: yes or no", () => {
  const base: RelevancePrefs = { roles: ["Data Analyst", "محلل بيانات"], experience: ["entry"], excludeTitleTerms: [] };
  const gate = (answers: Pick<RelevancePrefs, "graduatePrograms" | "tamheer">) => titleGate({ ...base, ...answers });

  test("yes keeps a programme of that kind with a broad or unnamed track, and one for a stage the user did not pick", () => {
    for (const title of ["Engineering Graduate Program", "Leadership Development Program", "Graduate Trainee Program"]) {
      expect(gate({ graduatePrograms: true })(title).tier).toBe("maybe");
    }
    expect(gate({ tamheer: true })("Tamheer Program").tier).toBe("maybe");
    // Without an answer the same titles meet the rules every title meets.
    expect(gate({})("Engineering Graduate Program").tier).toBe("off_target");
    expect(gate({})("برنامج تمهير")).toEqual({ tier: "off_target", why: { code: "stage", term: "تمهير" } });
  });

  // Seen on a real check, for a new graduate who asked for graduate programmes: Tamara's "Builders Program" (for "a recent
  // graduate or early in your career") and Mobily's "Elite Program" were set aside as "Not one of your target roles".
  test("yes keeps a company's own named programme, and not a role that merely has the word", () => {
    const software: RelevancePrefs = { roles: ["Junior Software Engineer", "Backend Developer"], experience: ["entry"], excludeTitleTerms: [] };
    const gateOf = (answers: Pick<RelevancePrefs, "graduatePrograms">) => titleGate({ ...software, ...answers });
    const yes = gateOf({ graduatePrograms: true });
    for (const title of ["Tamara Builders Program", "Tamara Builders Program - Data", "Elite Program"]) {
      expect(yes(title)).toEqual({ tier: "maybe", why: { code: "programme", term: "program" } });
      expect(gateOf({})(title).tier).toBe("off_target");
      expect(gateOf({ graduatePrograms: false })(title).tier).toBe("off_target");
    }
    for (const title of ["Loyalty Program Analyst", "Senior Program Lead", "Program Coordinator", "Builders Program - Buyer", "Talent Acquisition for the Builders Program", "Co-op Training Program"]) {
      expect(yes(title).tier).toBe("off_target");
    }
  });

  test("the two answers are separate: graduate programmes yes and Tamheer no, and the reverse", () => {
    const gdpOnly = gate({ graduatePrograms: true, tamheer: false });
    expect(gdpOnly("Graduate Development Program").tier).toBe("maybe");
    expect(gdpOnly("Tamheer Program")).toEqual({ tier: "off_target", why: { code: "tamheer_off", term: "tamheer" } });
    expect(gdpOnly("Tamheer - Graduate Development Program").why.code).toBe("tamheer_off");
    const tamheerOnly = gate({ graduatePrograms: false, tamheer: true });
    expect(tamheerOnly("Graduate Development Program")).toEqual({ tier: "off_target", why: { code: "program_off", term: "graduate development program" } });
    expect(tamheerOnly("برنامج تمهير").tier).toBe("maybe");
  });

  test("yes still sets aside a programme for another track and one with a left-out word", () => {
    expect(gate({ graduatePrograms: true })("Sales Graduate Program").tier).toBe("off_target");
    expect(gate({ graduatePrograms: true })("Graduate Development Program (GDP) - Buyer").tier).toBe("off_target");
    expect(titleGate({ ...base, tamheer: true, excludeTitleTerms: ["Tamheer"] })("Tamheer Program").why.code).toBe("left_out");
  });

  test("no sets that kind aside, a role's programme too, and leaves other jobs alone", () => {
    const none = gate({ graduatePrograms: false, tamheer: false });
    expect(none("Data Analyst Graduate Program").why.code).toBe("program_off");
    expect(none("Data Analyst").tier).toBe("on_target");
    expect(none("Program Manager").why.code).not.toBe("program_off");
  });

  test("yes adds each kind's searches to LinkedIn's roles, once, and only when there are roles", () => {
    expect(searchRoles({ roles: ["Data Analyst"], experience: [], graduatePrograms: true })).toEqual(["Data Analyst", "Graduate Program", "Development Program"]);
    expect(searchRoles({ roles: ["Data Analyst"], experience: [], tamheer: true })).toEqual(["Data Analyst", "Tamheer"]);
    expect(searchRoles({ roles: ["Graduate Development Program"], experience: [], graduatePrograms: true, tamheer: true })).toEqual(["Graduate Development Program", "Graduate Program", "Tamheer"]);
    expect(searchRoles({ roles: ["Data Analyst"], experience: [], graduatePrograms: false, tamheer: false })).toEqual(["Data Analyst"]);
    expect(searchRoles({ roles: [], experience: [], graduatePrograms: true })).toEqual([]);
  });

  test("a title that names only the level is worth a look for someone at that level, and off target for others", () => {
    for (const title of ["Fresh Graduate", "Fresh Graduate Opportunities", "حديثي التخرج"]) {
      expect(titleGate({ ...base, experience: ["entry"] })(title).tier).toBe("maybe");
      expect(titleGate({ ...base, experience: ["senior"] })(title).tier).toBe("off_target");
    }
    expect(titleGate({ ...base, experience: ["entry"] })("Fresh Graduate Nurse").tier).toBe("off_target");
  });

  test("someone looking for a first job also gets its searches, and a later level adds none", () => {
    expect(searchRoles({ roles: ["Data Analyst"], experience: ["intern", "entry"] })).toEqual(["Data Analyst", "Intern", "Trainee", "Fresh Graduate"]);
    expect(searchRoles({ roles: ["Data Analyst"], experience: ["entry", "mid"] })).toEqual(["Data Analyst", "Fresh Graduate"]);
    expect(searchRoles({ roles: ["Marketing Intern"], experience: ["intern"] })).toEqual(["Marketing Intern", "Trainee"]);
    expect(searchRoles({ roles: ["Data Analyst"], experience: ["senior"] })).toEqual(["Data Analyst"]);
    expect(searchRoles({ roles: [], experience: ["intern"] })).toEqual([]);
  });

  test("the preferences file holds each as true or false, and refuses anything else", () => {
    expect(parsePreferences({ graduatePrograms: true, tamheer: false })).toMatchObject({ ok: true, prefs: { graduatePrograms: true, tamheer: false } });
    const none = parsePreferences({}) as { prefs: object };
    expect(none.prefs).not.toHaveProperty("graduatePrograms");
    expect(none.prefs).not.toHaveProperty("tamheer");
    expect(parsePreferences({ tamheer: "yes" }).ok).toBe(false);
  });
});

describe("the Inbox and the Tracker", () => {
  let n = 0;
  const posting = (title: string, over: Partial<JobInput> = {}): JobInput => ({
    source: "fixture", url: `https://jobs.example.com/programs/${++n}`, company: "Example Co", title, location: "Riyadh, Saudi Arabia",
    postedAt: "2026-11-20", ...over,
  });

  test("a job carries its kind of programme and the closing date its posting states, and a saved job takes it to Apply by", () => {
    const store = open(":memory:", "/nonexistent-repo");
    const program = upsertJob(store, posting("Graduate Development Program", { description: "Join our programme. Closing date: 15 December 2026." })).id;
    const tamheer = upsertJob(store, posting("برنامج تمهير")).id;
    const job = upsertJob(store, posting("Data Analyst")).id;
    const prefs = parsePreferences({ roles: ["Data Analyst"], graduatePrograms: true, tamheer: true });
    if (!prefs.ok) throw new Error(prefs.errors.join());
    evaluateJobs(store, prefs.prefs);
    // A posting text fetched later is read for its date too.
    saveText(store, job, `${"We are hiring a data analyst. ".repeat(10)}Apply before 2026-12-20.`, "page");

    const main = inboxGroups(store).main;
    expect(main.find((j) => j.id === program)).toMatchObject({ program: "graduate", closesOn: "2026-12-15" });
    expect(main.find((j) => j.id === tamheer)).toMatchObject({ program: "tamheer", closesOn: null });
    expect(main.find((j) => j.id === job)).toMatchObject({ program: null, closesOn: "2026-12-20" });

    setStatus(store, program, "saved");
    expect(trackedList(store).find((t) => t.key === `job:${program}`)).toMatchObject({ deadline: "2026-12-15" });
  });
});
