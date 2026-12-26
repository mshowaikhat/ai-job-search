// A posting that asks for more years of experience than the person has: its score is held down as the lists show it, the
// years lead "What is missing", and the hold follows the person's levels and limit as they are now.
import { describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { effectOfSave, jobOptions } from "../server/changes.ts";
import { inboxEntries, inboxGroups, open, syncVerdicts, upsertJob, type Store } from "../server/db/index.ts";
import { parsePreferences, type Preferences } from "../server/prefs.ts";
import { scoreAfterRefresh } from "../server/run.ts";
import { scoreJobs, type BatchRunner, type Gate } from "../server/scoring/score.ts";
import type { Ranked, RankResult } from "../server/scoring/shared.ts";

const FILLER = " You will write SQL, build dashboards and work with analysts across the business.".repeat(6);
const gate: Gate = (text, out) => (writeFileSync(out, text), { verdict: "posting_guard: clean" });

type Phrase = { en: string; ar: string };
const FILM: Phrase = { en: "Wants film editing", ar: "يطلب مونتاج الأفلام" };

// One scored job at 80 (Strong) before any hold, whose posting asks for `years` (null: it does not say).
async function scored(prefs: Preferences, years: number | null, { gaps = [FILM], text = "", shared }: { gaps?: Phrase[]; text?: string; shared?: RankResult[] } = {}) {
  const store = open(":memory:");
  const id = upsertJob(store, { source: "test", url: "https://example.com/1", title: "Data Analyst", company: "Example Co", location: "Riyadh", description: `Data Analyst. ${text}${FILLER}` }).id;
  syncVerdicts(store, prefs);
  await score(store, prefs, years, gaps, shared);
  return { store, id };
}
async function score(store: Store, prefs: Preferences, years: number | null, gaps: Phrase[], shared: RankResult[] = [], ranked = new Map<string, Ranked>()) {
  const runner: BatchRunner = async ({ input }) => ({
    answer: {
      results: (JSON.parse(input) as { jobs: { key: string }[] }).jobs.map(({ key }) => ({
        key, status: "scored", scores: { technical: 80, experience: 80, behavioral: 80, career: 80 }, location_verdict: "PASS", language_gate: "PASS", language_note: null,
        deadline: null, min_years: years, strengths: [{ en: "SQL", ar: "خبرة SQL" }], gaps, summary: "A data role.",
      })),
    },
    usage: { model: "fake", costUsd: 0, tokensIn: 1, tokensOut: 1 },
  });
  // The whole route from the preferences to the scorer, with only the AI replaced.
  await scoreAfterRefresh(store, { ...prefs, scoring: { runtime: "claude", model: "haiku", effort: null } }, {
    lang: "en",
    run: async (s, choice, opts) => ({
      runtime: "claude",
      report: await scoreJobs(s, { ...opts, choice: choice!, runner, gate, rubric: "R", shared: { ranked: () => ranked, write: (r) => (shared.push(...r), null) } }),
    }),
  });
}

const prefs = (raw: object = {}): Preferences => {
  const parsed = parsePreferences(raw);
  if (!parsed.ok) throw new Error(parsed.errors.join("; "));
  return parsed.prefs;
};
const GRADUATE = prefs({ experience: ["intern", "entry"] });
const shown = (store: Store, id: string) => inboxEntries(store).find((e) => e.id === id)!.score!;

describe("a person who chose intern and entry level", () => {
  test("sees a posting asking for 5 years as Poor, with the years first in What is missing, in both languages", async () => {
    const { store, id } = await scored(GRADUATE, 5);
    expect(shown(store, id)).toMatchObject({
      score: 29, fit: "poor", band: "weak", gaps: ["Asks for at least 5 years of experience", FILM.en],
      ar: { gaps: ["يشترط خبرة لا تقل عن 5 سنوات", FILM.ar] },
    });
  });

  test.each([[0], [2], [null]])("sees a posting asking for %p years scored as it was", async (years) => {
    const { store, id } = await scored(GRADUATE, years);
    expect(shown(store, id)).toMatchObject({ score: 80, fit: "strong", gaps: [FILM.en], ar: { gaps: [FILM.ar] } });
  });

  test("sees one asking for 3 years held below Good", async () => {
    const { store, id } = await scored(GRADUATE, 3);
    expect(shown(store, id)).toMatchObject({ score: 59, fit: "moderate", gaps: ["Asks for at least 3 years of experience", FILM.en] });
  });
});

test.each([
  ["intern alone allows none", { experience: ["intern"] }, 1, 59],
  ["mid allows 5", { experience: ["entry", "mid"] }, 5, 80],
  ["mid, a year over", { experience: ["mid"] }, 6, 59],
  ["mid, two years over", { experience: ["mid"] }, 7, 29],
  ["senior has no limit", { experience: ["entry", "senior"] }, 15, 80],
  ["no level chosen has no limit", {}, 15, 80],
  ["a limit the person set wins over a lower level", { experience: ["entry"], maxYearsAsked: 5 }, 5, 80],
  ["and over a higher one", { experience: ["senior"], maxYearsAsked: 3 }, 8, 29],
  ["no limit, chosen, wins over the levels", { experience: ["entry"], maxYearsAsked: "none" }, 8, 80],
])("%s", async (_, raw, years, expected) => {
  const wants = prefs(raw);
  const { store, id } = await scored(wants, years);
  expect(shown(store, id).score).toBe(expected);
});

test.each([
  [1, "year", "سنة واحدة"], [2, "years", "سنتين"], [10, "years", "10 سنوات"], [11, "years", "11 سنة"],
])("%p is said with the right form of the word", async (years, en, ar) => {
  const { store, id } = await scored(prefs({ experience: ["intern"] }), years);
  expect(shown(store, id).gaps[0]).toBe(`Asks for at least ${years} ${en} of experience`);
  expect(shown(store, id).ar!.gaps[0]).toBe(`يشترط خبرة لا تقل عن ${ar}`);
});

test("the scorer's own line for the same years is not said twice, and one that names a skill stays", async () => {
  const own: Phrase = { en: "Asks for 5+ years of experience; you have one", ar: "يطلب خبرة خمس سنوات ولديك سنة" };
  const skill: Phrase = { en: "Asks for 5 years of experience in SAP", ar: "يطلب خبرة خمس سنوات في SAP" };
  const { store, id } = await scored(GRADUATE, 5, { gaps: [own, skill] });
  expect(shown(store, id).gaps).toEqual(["Asks for at least 5 years of experience", skill.en]);
  expect(shown(store, id).ar!.gaps).toEqual(["يشترط خبرة لا تقل عن 5 سنوات", skill.ar]);
});

test("a posting that also asks for a current student keeps both gaps, under the lower of the two holds", async () => {
  const text = "You must be currently pursuing a Bachelor's degree.";
  const student = "Asks for a current student; your status is not known";
  const five = await scored(GRADUATE, 5, { text });
  expect(shown(five.store, five.id)).toMatchObject({ score: 29, gaps: ["Asks for at least 5 years of experience", student, FILM.en] });
  const two = await scored(GRADUATE, 2, { text });
  expect(shown(two.store, two.id)).toMatchObject({ score: 59, gaps: [student, FILM.en] });
});

describe("a job scored before", () => {
  test("follows the levels and the limit as they change, both ways, with no new score", async () => {
    const { store, id } = await scored(prefs(), 5);
    expect(shown(store, id).score).toBe(80);
    const seen = [GRADUATE, prefs({ experience: ["mid"] }), prefs({ experience: ["mid"], maxYearsAsked: 3 }), GRADUATE, prefs()].map((p) => {
      syncVerdicts(store, p);
      return [shown(store, id).score, shown(store, id).gaps.length];
    });
    expect(seen).toEqual([[29, 2], [80, 1], [29, 2], [29, 2], [80, 1]]);
  });

  test("is held in a file from before the hold, once the app reads the preferences", async () => {
    const { store, id } = await scored(GRADUATE, 5);
    store.db.exec("UPDATE derived_state SET prefs_hash = 'an older version', years_limit = NULL");
    expect(shown(store, id).score).toBe(80);
    syncVerdicts(store, GRADUATE);
    expect(shown(store, id).score).toBe(29);
  });

  test("is counted by a preview of new levels as the Inbox then groups it", async () => {
    const { store, id } = await scored(prefs(), 5);
    expect(effectOfSave(store, prefs(), GRADUATE, [])).toMatchObject({ aside: 1, back: 0 });
    syncVerdicts(store, GRADUATE);
    // It is listed under Set aside for the years, and its pane says what the score is without them.
    expect(inboxGroups(store).setAside.map((j) => [j.id, j.setAside])).toEqual([[id, { kind: "years", asked: 5, limit: 2 }]]);
    expect(shown(store, id)).toMatchObject({ score: 29, held: { score: 80, asked: 5, limit: 2 } });
    expect(effectOfSave(store, GRADUATE, prefs(), [])).toMatchObject({ aside: 0, back: 1 });
  });
});

test("Preferences offers a higher years limit for a job only the years hold down, and calls any other Poor job fixed", async () => {
  const offered = (store: Store, id: string) => jobOptions(store, GRADUATE, [], [], inboxEntries(store).find((e) => e.id === id)!);
  const held = await scored(GRADUATE, 5);
  const { fixed, options } = offered(held.store, held.id);
  expect(fixed).toBe(false);
  expect(options).toMatchObject([{ what: { kind: "maxYears", years: 5 }, apply: { filters: { maxYearsAsked: 5 } }, effect: { back: 1 } }]);

  held.store.db.exec("UPDATE job_scores SET ai_score = 20, score = 20");
  expect(offered(held.store, held.id)).toMatchObject({ fixed: true, options: [], job: { setAside: { kind: "low_score", score: 20 } } });
  expect(shown(held.store, held.id).held).toBeNull();
});

test("/rank's record gets the held score, and reading it back never fixes the hold in place", async () => {
  const shared: RankResult[] = [];
  const { store, id } = await scored(GRADUATE, 5, { shared });
  expect(shared).toHaveLength(1);
  const { scores, gaps, strengths, key } = shared[0]!;
  const total = Math.round((scores.technical * 30 + scores.experience * 25 + scores.behavioral * 15 + scores.career * 30) / 100);
  expect(total).toBe(29);
  expect(gaps[0]).toBe("Asks for at least 5 years of experience");

  // The next run reads the record, with another job waiting so that it runs at all; then the person adds a level.
  upsertJob(store, { source: "test", url: "https://example.com/2", title: "BI Analyst", company: "Example Co", location: "Riyadh", description: `BI Analyst.${FILLER}` });
  syncVerdicts(store, GRADUATE);
  const entry: Ranked = { score: total, strengths, gaps, guard: null, verdicts: { location: "PASS", language: "PASS", languageNote: null, deadline: null }, date: "2999-01-01" };
  await score(store, GRADUATE, 0, [], [], new Map([[key, entry]]));
  syncVerdicts(store, prefs({ experience: ["mid"] }));
  expect(shown(store, id)).toMatchObject({ score: 80, gaps: [FILM.en] });

  // A score /rank gave itself still replaces it.
  upsertJob(store, { source: "test", url: "https://example.com/3", title: "SQL Analyst", company: "Example Co", location: "Riyadh", description: `SQL Analyst.${FILLER}` });
  syncVerdicts(store, prefs({ experience: ["mid"] }));
  await score(store, GRADUATE, 0, [], [], new Map([[key, { ...entry, score: 41 }]]));
  expect(shown(store, id).score).toBe(41);
});
