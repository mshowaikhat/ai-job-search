// Which jobs reach the main list for a person who looks for a first job: the years and the student wording read from a
// posting's text before any AI reads it, graduate jobs lifted out of Lower, and unscored jobs on their own while an AI is
// chosen. Every count that names a group says the same.
import { describe, expect, test } from "bun:test";
import { effectOfSave, preferencesView } from "../server/changes.ts";
import {
  getScore, inboxCount, inboxEntries, inboxGroups, inboxTally, inboxView, open, ownTitle, recordLook, saveScores, saveText, scoringQueue, setStatus, skip, startScoreRun,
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
  test("set it aside past the limit the person typed, and it comes back when they raise it", () => {
    const store = open(":memory:");
    const id = add(store, "Requirements: 3+ years of experience.");
    syncVerdicts(store, prefs({ maxYearsAsked: 2 }));
    expect(where(store, id)).toEqual({ group: "set_aside", kind: "years", asked: 3, limit: 2 });
    agrees(store, prefs({ maxYearsAsked: 2 }));
    expect(effectOfSave(store, prefs({ maxYearsAsked: 2 }), prefs({ maxYearsAsked: 3 }), [])).toMatchObject({ back: 1 });
    syncVerdicts(store, prefs({ maxYearsAsked: 3 }));
    expect(where(store, id)).toEqual({ group: "main" });
  });

  test.each([[3, "main"], [4, "set_aside"]])("a limit from the levels works as it does on a score: %p years is %p", (years, group) => {
    const store = open(":memory:");
    const id = add(store, `Requirements: ${years}+ years of experience.`);
    syncVerdicts(store, prefs());
    expect(where(store, id).group).toBe(group as "main");
    agrees(store, prefs());
  });

  test("are read when the text arrives later, and the job no longer waits for the AI until the limit lets it in", () => {
    const store = open(":memory:");
    const id = add(store, null);
    syncVerdicts(store, prefs({ maxYearsAsked: 2 }));
    expect(where(store, id)).toEqual({ group: "main" });
    saveText(store, id, `Requirements: 5+ years of experience.${FILLER}`, "detail");
    expect(where(store, id)).toMatchObject({ kind: "years", asked: 5 });
    expect(scoringQueue(store)).toEqual([]);
    syncVerdicts(store, prefs({ maxYearsAsked: 5 }));
    expect(scoringQueue(store).map((j) => j.id)).toEqual([id]);
  });

  test.each([[1, "main"], ["not_stated", "main"], [6, "set_aside"]] as const)("give way to the AI's once it has read them: %p", (read, group) => {
    const store = open(":memory:");
    const id = add(store, "Requirements: 5+ years of experience.");
    syncVerdicts(store, prefs({ maxYearsAsked: 2 }));
    score(store, id, 80, read);
    expect(where(store, id).group).toBe(group);
    agrees(store, prefs({ maxYearsAsked: 2 }));
  });

  test("stand for a score whose AI was never asked for them", () => {
    const store = open(":memory:");
    const id = add(store, "Requirements: 5+ years of experience.");
    syncVerdicts(store, prefs({ maxYearsAsked: 2 }));
    score(store, id, 80);
    expect(where(store, id)).toMatchObject({ kind: "years", asked: 5, limit: 2 });
  });

  test("do not hide a title that is off target for another reason than its own", () => {
    const store = open(":memory:");
    const id = add(store, "Requirements: 5+ years of experience.", "Nurse");
    syncVerdicts(store, prefs({ maxYearsAsked: 2 }));
    expect(where(store, id)).toMatchObject({ kind: "off_target" });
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
