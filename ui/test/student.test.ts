// Student-only postings: a posting that asks for someone currently enrolled in a degree is set aside for a user who is
// not a student, and held below Good, with the gap named, for a user who has not said. The detection is code, tested on
// fixture postings.
import { describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { evaluateJobs, getScore, inboxGroups, open, saveText, scoringQueue, upsertJob, type JobInput, type Store } from "../server/db/index.ts";
import { requiresEnrolment, studentGate, studentOf, whyText } from "../server/relevance.ts";
import { parsePreferences } from "../server/prefs.ts";
import { BELOW_GOOD, capped, ENROLMENT_GAP, fitOf, overall, scoreJobs, type BatchRunner, type Gate } from "../server/scoring/score.ts";

const FILLER = " The team builds data products used across the kingdom. You will write SQL, build dashboards and work with analysts.".repeat(4);
const QUALCOMM = `FY27 Intern, Software. Qualifications: Currently pursuing a Bachelor's or Master's degree in Computer Science or a related field.${FILLER}`;
const OPEN_TO_GRADUATES = `Data Analyst Intern. Open to students currently pursuing a degree and to recent graduates.${FILLER}`;
const DEGREE_OR_ENROLLED = `Data Analyst. A Bachelor's degree in a numerate field, or currently pursuing one with two years of work.${FILLER}`;
const PLAIN_ROLE = `Data Analyst. Five years of SQL. A Bachelor's degree. The company serves universities and current students worldwide.${FILLER}`;
const MUST_ENROL = `Summer placement. You must be enrolled in an accredited university programme and return to your studies in autumn.${FILLER}`;
const ARABIC = `تدريب صيفي لطالب جامعي على مقاعد الدراسة في تخصص علوم الحاسب.${FILLER}`;

describe("requiresEnrolment reads what a posting asks", () => {
  test.each([
    ["the intern posting that asked for a current student", QUALCOMM, "currently pursuing"],
    ["a must-be-enrolled posting", MUST_ENROL, "must be enrolled"],
    ["an Arabic posting for a university student", ARABIC, "طالب جامعي"],
  ])("%s", (_, text, term) => {
    expect(requiresEnrolment(text)).toBe(term);
  });

  test.each([
    ["one that also welcomes graduates", OPEN_TO_GRADUATES],
    ["one that offers it as one choice among others", DEGREE_OR_ENROLLED],
    ["one that only mentions students", PLAIN_ROLE],
    ["no text at all", ""],
  ])("and not %s", (_, text) => {
    expect(requiresEnrolment(text)).toBeNull();
    expect(requiresEnrolment(null)).toBeNull();
  });

  test("only a user who said they are not a student has the rule", () => {
    expect(studentGate(false)(QUALCOMM)).toEqual({ tier: "off_target", why: { code: "student_only", term: "currently pursuing" } });
    expect(studentGate(true)(QUALCOMM)).toBeNull();
    expect(studentGate(null)(QUALCOMM)).toBeNull();
    expect(studentGate(false)(PLAIN_ROLE)).toBeNull();
    expect(whyText({ code: "student_only", term: "x" })).toBe("Asks for a current student; you are not one");
  });

  test("the answer is the preference the file holds, and a missing one is unknown", () => {
    const prefs = (raw: object) => {
      const parsed = parsePreferences(raw);
      if (!parsed.ok) throw new Error(parsed.errors.join("; "));
      return parsed.prefs;
    };
    expect(studentOf(prefs({}))).toBeNull();
    expect(studentOf(prefs({ student: false }))).toBe(false);
    expect(studentOf(prefs({ student: true }))).toBe(true);
    // The file cannot hold anything else: a wrong kind of answer is refused when it is read.
    expect(parsePreferences({ student: "no" })).toMatchObject({ ok: false });
  });
});

let n = 0;
const posting = (title: string, description: string | undefined): JobInput => ({
  source: "fixture", url: `https://jobs.example.com/student/${++n}`, company: "Example Co", title, location: "Riyadh, Saudi Arabia", postedAt: "2026-11-20", description,
});
const prefsOf = (student: boolean | undefined) => {
  const parsed = parsePreferences({ roles: ["Software Engineer", "Data Analyst"], experience: ["intern", "entry"] });
  if (!parsed.ok) throw new Error(parsed.errors.join());
  return { ...parsed.prefs, ...(student === undefined ? {} : { student }) };
};
const reason = (store: Store, id: string) => inboxGroups(store).setAside.find((j) => j.id === id)?.setAside;

describe("a user who is not a student", () => {
  test("never sees the student-only posting in their list: it is set aside with its own reason, scored or not", () => {
    const store = open(":memory:", "/nonexistent-repo");
    const intern = upsertJob(store, posting("Software Engineering Intern", QUALCOMM)).id;
    const open_ = upsertJob(store, posting("Data Analyst Intern", OPEN_TO_GRADUATES)).id;
    evaluateJobs(store, prefsOf(false));
    expect(reason(store, intern)).toEqual({ kind: "off_target", why: { code: "student_only", term: "currently pursuing" } });
    expect(inboxGroups(store).main.map((j) => j.id)).toEqual([open_]);
    // It no longer waits for a score.
    expect(scoringQueue(store).map((j) => j.id)).toEqual([open_]);
  });

  test("a posting text fetched later is judged when it is stored", () => {
    const store = open(":memory:", "/nonexistent-repo");
    const id = upsertJob(store, posting("Software Engineering Intern", undefined)).id;
    evaluateJobs(store, prefsOf(false));
    // The preferences were applied once, as syncVerdicts does, and recorded for the text that comes after them.
    store.db.query("INSERT INTO derived_state (id, prefs_hash, student) VALUES (1, 'x', 0)").run();
    expect(inboxGroups(store).main.map((j) => j.id)).toEqual([id]);
    saveText(store, id, QUALCOMM, "detail");
    expect(reason(store, id)).toMatchObject({ kind: "off_target", why: { code: "student_only" } });
  });

  test("answering yes, or not at all, sets nothing aside", () => {
    for (const student of [true, undefined]) {
      const store = open(":memory:", "/nonexistent-repo");
      const id = upsertJob(store, posting("Software Engineering Intern", QUALCOMM)).id;
      evaluateJobs(store, prefsOf(student));
      expect(inboxGroups(store).main.map((j) => j.id)).toEqual([id]);
    }
  });
});

describe("scoring a student-only posting", () => {
  const fakeGate: Gate = (text, out) => (writeFileSync(out, text), { verdict: "clean" });
  const answer = (student: boolean | null) => {
    const store = open(":memory:", "/nonexistent-repo");
    const id = upsertJob(store, posting("Software Engineering Intern", QUALCOMM)).id;
    const open_ = upsertJob(store, posting("Data Analyst", PLAIN_ROLE)).id;
    const sent: { candidate: unknown }[] = [];
    const runner: BatchRunner = async ({ input }) => {
      const batch = JSON.parse(input) as { candidate: unknown; jobs: { key: string }[] };
      sent.push(batch);
      return {
        answer: {
          results: batch.jobs.map((j) => ({
            key: j.key, status: "scored", scores: { technical: 80, experience: 70, behavioral: 60, career: 90 }, location_verdict: "PASS", language_gate: "PASS",
            language_note: null, deadline: null, summary: "A role that fits you.",
            strengths: [{ en: "Matches your SQL work", ar: "يناسب خبرتك" }],
            gaps: [{ en: "A", ar: "أ" }, { en: "B", ar: "ب" }, { en: "C", ar: "ج" }].map((g) => ({ en: `Gap ${g.en}`, ar: `فجوة ${g.ar}` })),
          })),
        },
        usage: { model: null, costUsd: null, tokensIn: null, tokensOut: null },
      };
    };
    return scoreJobs(store, { choice: { runtime: "claude", model: "haiku", effort: null }, runner, gate: fakeGate, lang: "en", rubric: "R", student }).then(() => ({ store, id, open_, sent }));
  };

  test("the scorer is told whether the user is a student", async () => {
    expect((await answer(null)).sent[0]!.candidate).toEqual({ student: "unknown" });
    expect((await answer(false)).sent[0]!.candidate).toEqual({ student: "no" });
    expect((await answer(true)).sent[0]!.candidate).toEqual({ student: "yes" });
  });

  test("when the user has not said, the job is held below Good and 'What is missing' names the requirement first", async () => {
    const { store, id, open_ } = await answer(null);
    const held = getScore(store, id)!;
    // 78 without the hold: Good.
    expect(getScore(store, open_)!.aiScore).toBe(78);
    expect(held.aiScore).toBeLessThanOrEqual(BELOW_GOOD);
    expect(fitOf(held.aiScore)).not.toBe("good");
    expect(held.gaps[0]).toBe(ENROLMENT_GAP.unknown.en);
    expect(held.gaps).toHaveLength(3);
  });

  test("when the user is a student, nothing is held", async () => {
    const { store, id } = await answer(true);
    expect(getScore(store, id)!.aiScore).toBe(78);
    expect(getScore(store, id)!.gaps).not.toContain(ENROLMENT_GAP.unknown.en);
  });

  test("capped keeps the dimensions in proportion and the overall at or under the ceiling", () => {
    const scores = { technical: 80, experience: 70, behavioral: 60, career: 90 };
    const held = capped(scores, BELOW_GOOD);
    expect(overall(held)).toBeLessThanOrEqual(BELOW_GOOD);
    expect(overall(held)).toBeGreaterThanOrEqual(BELOW_GOOD - 2);
    expect(capped({ technical: 40, experience: 40, behavioral: 40, career: 40 }, BELOW_GOOD)).toEqual({ technical: 40, experience: 40, behavioral: 40, career: 40 });
  });
});
