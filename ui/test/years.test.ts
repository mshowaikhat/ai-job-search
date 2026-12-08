// The years of experience a posting asks for: the AI reads them while it scores, a limit the user sets sets aside a
// scored job that asks for more, a posting that does not say is kept, and a job can be scored again to read them.
import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { effectOfSave, jobOptions } from "../server/changes.ts";
import { getScore, inboxEntries, open, scoredWithoutYears, syncVerdicts, upsertJob, type Store } from "../server/db/index.ts";
import { parsePreferences, type Preferences } from "../server/prefs.ts";
import { scoreJobs, type BatchRunner, type Gate } from "../server/scoring/score.ts";

const cleanups: (() => void)[] = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
});

const FILLER = " You will write SQL, build dashboards and work with analysts across the business.".repeat(6);
const gate: Gate = (text, out) => {
  writeFileSync(out, text);
  return { verdict: "posting_guard: clean" };
};

const answer = (key: string, extra: object) => ({
  key, status: "scored", scores: { technical: 80, experience: 70, behavioral: 60, career: 90 }, location_verdict: "PASS", language_gate: "PASS",
  language_note: null, deadline: null, strengths: [{ en: "SQL", ar: "SQL" }], gaps: [], summary: "A data role that fits.", ...extra,
});

// Answers each job with the years its title names: "3 years" is 3, "Not stated" is null, "Unread" leaves the field out.
const byTitle = (score = 70): BatchRunner => async ({ input }) => {
  const batch = JSON.parse(input) as { jobs: { key: string; title: string }[] };
  const results = batch.jobs.map((j) => {
    const n = /(\d+) years/.exec(j.title);
    const years = n ? { min_years: Number(n[1]) } : j.title.startsWith("Not stated") ? { min_years: null } : j.title.startsWith("Bad") ? { min_years: "five" } : {};
    return answer(j.key, { ...years, scores: { technical: score, experience: score, behavioral: score, career: score } });
  });
  return { answer: { results }, usage: { model: "fake", costUsd: 0, tokensIn: 1, tokensOut: 1 } };
};

const run = (store: Store, runner: BatchRunner, ids?: string[]) =>
  scoreJobs(store, { choice: { runtime: "claude", model: "haiku", effort: "low" }, runner, gate, lang: "en", rubric: "RUBRIC", ids });

let n = 0;
const add = (store: Store, title: string) =>
  upsertJob(store, { source: "test", url: `https://example.com/${++n}`, title, company: "Example Co", location: "Riyadh", description: `${title}.${FILLER}` }).id;

const prefs = (raw: object = {}): Preferences => {
  const parsed = parsePreferences(raw);
  if (!parsed.ok) throw new Error(parsed.errors.join("; "));
  return parsed.prefs;
};

const entry = (store: Store, id: string) => inboxEntries(store).find((e) => e.id === id)!;

describe("the AI's answer for years", () => {
  test("a number, not stated, or left unread when missing or wrong, and the score is kept either way", async () => {
    const store = open(":memory:");
    const [three, none, unread, bad] = ["Analyst 3 years", "Not stated analyst", "Unread analyst", "Bad analyst"].map((t) => add(store, t));
    const report = await run(store, byTitle());
    expect(report).toMatchObject({ outcome: "done", scored: 4, failed: [] });
    expect(getScore(store, three!)!.years).toBe(3);
    expect(getScore(store, none!)!.years).toBe("not_stated");
    expect(getScore(store, unread!)!.years).toBeNull();
    expect(getScore(store, bad!)!.years).toBeNull();
    expect(scoredWithoutYears(store).sort()).toEqual([unread!, bad!].sort());
  });
});

describe("the most years a posting may ask for", () => {
  test("above the limit is set aside with its reason, at the limit stays, not stated stays, and no limit keeps all", async () => {
    const store = open(":memory:");
    const [two, three, four, none] = ["Analyst 2 years", "Analyst 3 years", "Analyst 4 years", "Not stated analyst"].map((t) => add(store, t));
    await run(store, byTitle(80));
    syncVerdicts(store, prefs());
    for (const id of [two, three, four, none]) expect(entry(store, id!).setAside).toBeNull();

    syncVerdicts(store, prefs({ maxYearsAsked: 3 }));
    expect(entry(store, four!)).toMatchObject({ group: "set_aside", setAside: { kind: "years", asked: 4, limit: 3 } });
    for (const id of [two, three, none]) expect(entry(store, id!).setAside).toBeNull();

    // 0 keeps only the jobs that ask for none, and still keeps the one that does not say.
    syncVerdicts(store, prefs({ maxYearsAsked: 0 }));
    expect([two, three, four, none].map((id) => entry(store, id!).setAside?.kind ?? null)).toEqual(["years", "years", "years", null]);
  });

  test("the preview counts what a limit would set aside, and the job offers the limit that brings it back", async () => {
    const store = open(":memory:");
    const [, five] = ["Analyst 1 years", "Analyst 5 years", "Not stated analyst"].map((t) => add(store, t));
    await run(store, byTitle(80));
    const open3 = prefs({ maxYearsAsked: 3 });
    syncVerdicts(store, prefs());
    expect(effectOfSave(store, prefs(), open3, []).aside).toBe(1);

    syncVerdicts(store, open3);
    const options = jobOptions(store, open3, [], [], entry(store, five!));
    expect(options.offer).toBe("back");
    expect(options.options).toMatchObject([{ what: { kind: "maxYears", years: 5 }, apply: { filters: { maxYearsAsked: 5 } }, effect: { back: 1 } }]);
  });

  test("the file holds a whole number from 0 to 60, or nothing", () => {
    expect(prefs({ maxYearsAsked: 0 }).maxYearsAsked).toBe(0);
    expect(prefs({}).maxYearsAsked).toBeUndefined();
    for (const bad of [-1, 2.5, 61, "3"]) expect(parsePreferences({ maxYearsAsked: bad })).toMatchObject({ ok: false });
  });
});

describe("scoring a job again", () => {
  test("a job asked for by id is scored again once, and its new answer replaces the old", async () => {
    const store = open(":memory:");
    const id = add(store, "Unread analyst");
    await run(store, byTitle(50));
    const first = getScore(store, id)!;
    expect(first.years).toBeNull();

    // The second run answers with a different score and with years.
    const again: BatchRunner = async ({ input }) => {
      const batch = JSON.parse(input) as { jobs: { key: string }[] };
      return { answer: { results: batch.jobs.map((j) => answer(j.key, { min_years: 2, scores: { technical: 90, experience: 90, behavioral: 90, career: 90 } })) }, usage: { model: "fake", costUsd: 0, tokensIn: 1, tokensOut: 1 } };
    };
    const report = await run(store, again, [id]);
    expect(report).toMatchObject({ outcome: "done", batches: 1, scored: 1 });
    expect(getScore(store, id)).toMatchObject({ aiScore: 90, years: 2 });
    expect(scoredWithoutYears(store)).toEqual([]);

    // With no ids, a scored job is not scored again.
    const idle = await run(store, again);
    expect(idle).toMatchObject({ batches: 0, scored: 0 });
  });
});

// The owner's file stores CREATE TABLE "score_runs" quoted, from a table an earlier copy renamed into place.
test.each([["as made", "score_runs"], ["renamed into place", "score_runs_old"]])("a file scored before years keeps its scores (%s)", async (_, made) => {
  const dir = mkdtempSync(join(tmpdir(), "ksa-years-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "jobs.db");
  const first = open(path);
  const id = add(first, "Not stated analyst");
  await run(first, byTitle(80));
  first.db.close();

  // Put job_scores back in its shape from before years, and score_runs under the quoted name.
  const old = new Database(path);
  const sql = old.query<{ sql: string }, []>("SELECT sql FROM sqlite_master WHERE name = 'job_scores'").get()!.sql;
  const before = sql.replace(/,\s*years_asked[\s\S]*\)$/, "\n)").replace("CREATE TABLE job_scores", "CREATE TABLE job_scores_before");
  old.exec("PRAGMA foreign_keys = OFF");
  old.exec(before);
  const cols = old.query<{ name: string }, []>("PRAGMA table_info(job_scores_before)").all().map((c) => c.name).join(", ");
  old.exec(`INSERT INTO job_scores_before (${cols}) SELECT ${cols} FROM job_scores; DROP TABLE job_scores; ALTER TABLE job_scores_before RENAME TO job_scores`);
  if (made !== "score_runs") old.exec(`ALTER TABLE score_runs RENAME TO ${made}; ALTER TABLE ${made} RENAME TO score_runs`);
  const runs = old.query<{ sql: string }, []>("SELECT sql FROM sqlite_master WHERE name = 'score_runs'").get()!.sql;
  expect(runs.startsWith('CREATE TABLE "score_runs"')).toBe(made !== "score_runs");
  expect(old.query("SELECT 1 FROM pragma_table_info('job_scores') WHERE name = 'years_read'").get()).toBeNull();
  old.close();

  const store = open(path);
  cleanups.push(() => store.db.close());
  expect(getScore(store, id)).toMatchObject({ aiScore: 80, years: null });
  expect(scoredWithoutYears(store)).toEqual([id]);
  expect(store.db.query("PRAGMA foreign_key_check").all()).toEqual([]);
  await run(store, byTitle(80), [id]);
  expect(getScore(store, id)!.years).toBe("not_stated");
});
