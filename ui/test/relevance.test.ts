// The title gate on titles from the first real check (an entry-level software and cloud profile), where every
// company-board job in the Inbox was off-field and the AI was paid to say so.
import { describe, expect, test } from "bun:test";
import { stageOf, titleGate, type Tier } from "../server/relevance.ts";

const ROLES = [
  "Graduate Development Program", "AI Engineer", "Generative AI Engineer", "Cloud Engineer", "Platform Engineer", "DevOps Engineer", "Site Reliability Engineer",
  "Software Engineer", "Backend Engineer", "Python Developer", "مهندس ذكاء اصطناعي", "مهندس سحابة",
];
const gate = titleGate({ roles: ROLES, experience: ["intern", "entry"], excludeTitleTerms: ["Frontend", "Mobile"] });
const tier = (title: string): Tier => gate(title).tier;

describe("the owner's first Inbox", () => {
  test.each([
    "Media Analyst", "Compliance & Business Integrity", "Marketing Communications Specialist", "Sales Executive", "Field Sales Representative",
    "Customer Service Representative", "Account Management Executive", "Cards Portfolio Specialist", "Enterprise Account Executive",
    "Billing Analyst I", "Commissioning Engineer", "Semiconductor Engineer", "Sales Engineer",
    // From the second check: an engineer or a programme in another field is not worth a look.
    "Factory Safety Engineer", "Project Engineer", "Graphic Designer Internship", "Co-op Trainee (Agriculture Engineering)",
    "Graduate Development Program (GDP) - Buyer",
  ])("%s is off target", (title) => {
    expect(tier(title)).toBe("off_target");
  });

  test.each([
    "Cloud Engineer", "Junior Cloud Engineer", "DevOps Engineer - Riyadh", "Site Reliability Engineer (SRE)", "AI Engineer Intern",
    "Cloud Infrastructure Engineer", "Software Developer", "Backend Python Developer", "مهندس ذكاء اصطناعي", "Graduate Software Engineer",
  ])("%s is on target", (title) => {
    expect(tier(title)).toBe("on_target");
  });

  test.each([
    "Graduate Development Program", "Summer Internship 2027", "Co-op Training Program", "برنامج تطوير الخريجين", "Java Developer", "Data Engineer",
    "Network Engineer", "Transformation Intern - Digital Workplace",
  ])(
    "%s is a maybe, never lost",
    (title) => {
      expect(tier(title)).toBe("maybe");
    },
  );
});

test("a career stage the user does not look for, or a left-out word, sets a title aside with its reason", () => {
  expect(gate("Senior Cloud Engineer")).toEqual({ tier: "off_target", why: { code: "stage", term: "senior" } });
  expect(gate("Lead DevOps Engineer").why.code).toBe("stage");
  expect(gate("Mobile Software Engineer")).toEqual({ tier: "off_target", why: { code: "left_out", term: "Mobile" } });
  expect(gate("Sales Executive")).toEqual({ tier: "off_target", why: { code: "other_field", term: "sales" } });
  expect(gate("Cloud Engineer").why).toEqual({ code: "role", term: "Cloud Engineer" });
  expect(gate("Cloud Infrastructure Engineer").why).toEqual({ code: "field_and_kind", term: "cloud" });
});

test("with no roles nothing is set aside for its field; stages and left-out words still apply", () => {
  const open = titleGate({ roles: [], experience: ["entry"], excludeTitleTerms: [] });
  expect(open("Sales Executive")).toEqual({ tier: "maybe", why: { code: "no_roles", term: null } });
  expect(open("Senior Sales Executive").tier).toBe("off_target");
});

test("a user's own roles claim a field the gate would otherwise set aside", () => {
  expect(titleGate({ roles: ["Sales Engineer"], experience: [], excludeTitleTerms: [] })("Sales Engineer").tier).toBe("on_target");
});

test("a title's career stage, senior words first", () => {
  expect(stageOf("Associate Director, Cloud")?.stage).toBe("senior");
  expect(stageOf("Cloud Engineer Intern")?.stage).toBe("intern");
  expect(stageOf("Junior Developer")?.stage).toBe("entry");
  expect(stageOf("Software Engineer II")?.stage).toBe("mid");
  expect(stageOf("Internal Auditor")).toBeNull();
});

// A new graduate whose roles all say "Engineer" (from the final end-to-end run): software titles that say "Developer"
// or name a nearby field are worth a look, never lost among the set-aside.
describe("an engineer-only software profile", () => {
  const engineer = titleGate({
    roles: ["Backend Engineer", "Software Engineer", "AI Engineer", "Machine Learning Engineer", "Cloud Engineer", "مهندس برمجيات"],
    experience: ["intern", "entry"], excludeTitleTerms: ["sales"],
  });
  test.each(["Backend Developer", "Software Developer", "مطور برمجيات"])("%s is on target", (title) => {
    expect(engineer(title).tier).toBe("on_target");
  });
  test.each(["Java Developer", ".NET Developer", "Flutter and Java Spring Developer", "Site Reliability Engineer", "Frontend Engineer"])(
    "%s is a maybe",
    (title) => {
      expect(engineer(title).tier).toBe("maybe");
    },
  );
  test.each(["Factory Safety Engineer", "Welding Engineer Intern", "Graphic Designer", "Senior Java Developer"])("%s stays off target", (title) => {
    expect(engineer(title).tier).toBe("off_target");
  });
});
