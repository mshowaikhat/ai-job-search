// Which jobs reach the main list for a person who looks for a first job: the years and the student wording read from a
// posting's text before any AI reads it, graduate jobs lifted out of Lower, and unscored jobs on their own while an AI is
// chosen. Every count that names a group says the same.
import { describe, expect, test } from "bun:test";
import { preferencesView } from "../server/changes.ts";
import {
  getScore, inboxCount, inboxEntries, inboxGroups, inboxTally, inboxView, open, ownTitle, recordLook, saveScores, scoringQueue, setStatus, skip, startScoreRun,
  syncVerdicts, textQueue, upsertJob, type Store,
} from "../server/db/index.ts";
import { parsePreferences, type Preferences } from "../server/prefs.ts";

const FILLER = " You will write SQL, build dashboards and work with analysts across the business.".repeat(6);
const prefs = (raw: object = {}): Preferences => {
  const parsed = parsePreferences({ roles: ["Data Analyst"], experience: ["intern", "entry"], ...raw });
  if (!parsed.ok) throw new Error(parsed.errors.join("; "));
  return parsed.prefs;
};
const AI = { scoring: { runtime: "claude", model: "haiku", effort: null } };

let n = 0;
const add = (store: Store, text: string | null, title = "Data Analyst") =>
  upsertJob(store, { source: "test", url: `https://example.com/${++n}`, title, company: `Example ${n}`, location: "Riyadh", ...(text === null ? {} : { description: `${text}\n${FILLER}` }) }).id;

function score(store: Store, id: string, total: number, years?: number | "not_stated") {
  const run = startScoreRun(store, { runtime: "claude", model: "haiku", effort: null, lang: "en", jobs: 1 });
  saveScores(store, run, [{
    jobId: id, aiScore: total, reasons: ["SQL"], gaps: [], ar: null, summary: null, guard: "clean", lang: "en",
    verdicts: { location: "PASS", language: "PASS", languageNote: null, deadline: null }, ...(years === undefined ? {} : { years }),
  }]);
}
const where = (store: Store, id: string) => {
  const e = inboxEntries(store).find((x) => x.id === id)!;
  return e.setAside ? { group: e.group, ...e.setAside } : { group: e.group };
};
// The preview's groups are the list's.
const agrees = (store: Store, p: Preferences) => {
  const { main, unscored, lower, setAside } = inboxGroups(store);
  expect(preferencesView(store, p, []).counts).toEqual({ main: main.length, unscored: unscored.length, lower: lower.length, setAside: setAside.length });
};

describe("the years a posting's words ask for, before an AI reads it", () => {
  test("never set it aside: it goes last, and the AI still reads it", () => {
    const store = open(":memory:");
    const p = prefs({ ...AI, maxYearsAsked: 2 });
    const [senior, open_] = [add(store, "Requirements: 5+ years of experience."), add(store, "A degree is needed.")];
    syncVerdicts(store, p);
    expect(inboxGroups(store).unscored.map((j) => j.id)).toEqual([open_, senior]);
    expect(scoringQueue(store).map((j) => j.id).sort()).toEqual([open_, senior].sort());
    agrees(store, p);
  });

  // Each reads as years asked of the applicant, and is not. A pattern that misses one more like them may cost the job its
  // place in the order, never its place in the list.
  test.each([
    ["With 12 years of experience in the Saudi market, Acme is a leading contractor. No experience needed."],
    ["You will work with a team of engineers with over 10 years of experience."],
    ["Experience: 5 years maximum."],
    ["You don't need 5 years of experience to apply."],
    ["شركة رائدة بخبرة تزيد عن 10 سنوات في مجال المقاولات."],
    ["خبرة لا تتجاوز 5 سنوات."],
  ])("read wrongly hide nothing: %p", (text) => {
    for (const ai of [{}, AI]) {
      const store = open(":memory:");
      const p = prefs({ ...ai, maxYearsAsked: 0 });
      const id = add(store, text);
      syncVerdicts(store, p);
      expect(where(store, id)).toEqual({ group: "scoring" in ai ? "unscored" : "main" });
      score(store, id, 70);
      expect(where(store, id)).toEqual({ group: "main" });
      agrees(store, p);
    }
  });

  test.each([[1, "main"], ["not_stated", "main"], [6, "set_aside"]] as const)("give way to the AI's once it has read them: %p", (read, group) => {
    const store = open(":memory:");
    const id = add(store, "Requirements: 5+ years of experience.");
    syncVerdicts(store, prefs({ maxYearsAsked: 2 }));
    score(store, id, 80, read);
    expect(where(store, id).group).toBe(group);
    agrees(store, prefs({ maxYearsAsked: 2 }));
  });

  test("put a job scored before the AI was asked for years below the ones at the person's level", () => {
    const store = open(":memory:");
    const [senior, junior] = [add(store, "Requirements: 5+ years of experience."), add(store, "A degree is needed.")];
    syncVerdicts(store, prefs());
    score(store, senior, 80);
    score(store, junior, 50);
    expect(inboxGroups(store).main.map((j) => j.id)).toEqual([junior, senior]);
  });
});

describe("a posting for current students", () => {
  const TEXT = "You’re a college student enrolled in an accredited engineering program.";
  test.each([["with a score", "Data Analyst Intern"], ["with a score and a title off target", "Nurse Intern"]])("is set aside for a person who is not one, %s", (_, title) => {
    const store = open(":memory:");
    const id = add(store, TEXT, title);
    syncVerdicts(store, prefs({ student: false }));
    score(store, id, 61, 0);
    expect(where(store, id)).toMatchObject({ group: "set_aside", kind: "off_target", why: { code: "student_only" } });
    agrees(store, prefs({ student: false }));
  });

  test.each([
    ["This internship is open to university students and graduates."],
    ["Provide academic support to students enrolled in the programme."],
    ["Teach students enrolled in our academy."],
  ])("is not read into %p", (text) => {
    const store = open(":memory:");
    const id = add(store, text);
    syncVerdicts(store, prefs({ student: false }));
    expect(where(store, id)).toEqual({ group: "main" });
  });

  test.each([[true], [undefined]])("moves nothing when the answer is %p", (student) => {
    const store = open(":memory:");
    const id = add(store, TEXT, "Data Analyst Intern");
    syncVerdicts(store, prefs(student === undefined ? {} : { student }));
    score(store, id, 61, 0);
    expect(where(store, id)).toEqual({ group: "main" });
  });
});

describe("a graduate job the score puts in Lower", () => {
  const listed = (p: Preferences, total: number, { text = "Fresh graduates are welcome.", title, years = "not_stated" }: { text?: string; title?: string; years?: number | "not_stated" } = {}) => {
    const store = open(":memory:");
    const id = add(store, text, title);
    syncVerdicts(store, p);
    score(store, id, total, years);
    agrees(store, p);
    return where(store, id).group;
  };

  test("is in the main list for a person who chose intern or entry level", () => {
    expect(listed(prefs(), 35)).toBe("main");
    expect(listed(prefs({ experience: ["entry", "mid"] }), 35)).toBe("main");
    expect(listed(prefs(), 35, { text: "A degree is needed.", years: 1 })).toBe("main");
  });

  test("stays where it was for anyone else, for a job at another level, and for a title the person does not look for", () => {
    expect(listed(prefs({ experience: ["mid"] }), 35)).toBe("lower");
    expect(listed(prefs({ experience: [] }), 35)).toBe("lower");
    expect(listed(prefs(), 35, { text: "A degree is needed." })).toBe("lower");
    expect(listed(prefs(), 35, { years: 2 })).toBe("lower");
    expect(listed(prefs(), 35, { title: "Nurse" })).toBe("lower");
  });

  test("is still set aside for a very low score", () => {
    expect(listed(prefs(), 29)).toBe("set_aside");
  });

  test("comes before a better scored job above the person's level", () => {
    const store = open(":memory:");
    const [above, graduate, good] = [add(store, "A degree is needed."), add(store, "Fresh graduates are welcome."), add(store, "A degree is needed.")];
    syncVerdicts(store, prefs());
    score(store, above, 90, 3);
    score(store, graduate, 35, 0);
    score(store, good, 70, 2);
    expect(inboxGroups(store).main.map((j) => j.id)).toEqual([good, graduate, above]);
  });
});

describe("a job with no score yet", () => {
  test("is on its own while an AI is chosen, counted by every count, and in main while none is", () => {
    const store = open(":memory:");
    const p = prefs(AI);
    const since = new Date(Date.now() - 1000).toISOString();
    const [waits, scored, unread] = [add(store, "A degree is needed."), add(store, "A degree is needed."), add(store, null)];
    recordLook(store, since);
    syncVerdicts(store, p);
    score(store, scored, 70, 0);
    const groups = inboxGroups(store);
    expect(groups.main.map((j) => j.id)).toEqual([scored]);
    expect(groups.unscored.map((j) => j.id).sort()).toEqual([waits, unread].sort());
    expect(inboxView(store).last).toMatchObject({ main: 1, unscored: 2, lower: 0, setAside: 0 });
    expect(inboxTally(store)).toMatchObject({ main: 1, unscored: 2 });
    expect(inboxCount(store)).toBe(3);
    // It is still read and scored.
    expect(textQueue(store).map((j) => j.id)).toEqual([unread]);
    expect(scoringQueue(store).map((j) => j.id)).toEqual([waits]);
    agrees(store, p);

    syncVerdicts(store, prefs());
    expect(inboxGroups(store)).toMatchObject({ unscored: [], lower: [], setAside: [] });
    expect(inboxGroups(store).main).toHaveLength(3);
    agrees(store, prefs());
  });
});

describe("a job the person put in the list themselves stays there", () => {
  const p = prefs({ ...AI, maxYearsAsked: 2, student: false });
  const SENIOR = "Requirements: 5+ years of experience.";

  test("brought back after they removed it", () => {
    const store = open(":memory:");
    const id = add(store, SENIOR);
    syncVerdicts(store, p);
    skip(store, id, ["other"]);
    setStatus(store, id, "new");
    expect(where(store, id)).toEqual({ group: "main" });
    agrees(store, p);
    // The AI's own reading still counts.
    score(store, id, 80, 5);
    expect(where(store, id)).toMatchObject({ kind: "years", asked: 5 });
  });

  test("its title kept", () => {
    const store = open(":memory:");
    const id = add(store, SENIOR);
    ownTitle(store, "Data Analyst", true);
    syncVerdicts(store, p);
    expect(where(store, id)).toEqual({ group: "main" });
    agrees(store, p);
  });

  test("saved: it keeps its place and its score", () => {
    const store = open(":memory:");
    const id = add(store, SENIOR);
    syncVerdicts(store, p);
    score(store, id, 80);
    setStatus(store, id, "saved");
    expect(getScore(store, id)!.aiScore).toBe(80);
    expect(inboxEntries(store)).toEqual([]);
  });
});
