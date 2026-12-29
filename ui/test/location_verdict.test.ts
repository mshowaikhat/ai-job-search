// The AI's location verdict against the places the person chose: a job in one of them is never set aside for its place,
// whatever the AI answered, and stored answers follow the places as they are now with no AI call.
import { describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { effectOfSave } from "../server/changes.ts";
import { getScore, inboxEntries, open, syncVerdicts, upsertJob, type JobInput, type Store } from "../server/db/index.ts";
import { parsePreferences, type Preferences } from "../server/prefs.ts";
import { scoreAfterRefresh } from "../server/run.ts";
import { scoreJobs, type BatchRunner, type Gate, type Verdict } from "../server/scoring/score.ts";
import type { Ranked, RankResult } from "../server/scoring/shared.ts";

const FILLER = " You will write SQL, build dashboards and work with analysts across the business.".repeat(6);
const gate: Gate = (text, out) => (writeFileSync(out, text), { verdict: "posting_guard: clean" });

const wants = (...places: string[]): Preferences => {
  const parsed = parsePreferences({ locations: { allowed: places } });
  if (!parsed.ok) throw new Error(parsed.errors.join("; "));
  return parsed.prefs;
};

type Sent = { candidate: Record<string, unknown>; jobs: { key: string }[] };
type Answer = { location?: Verdict; language?: Verdict; shared?: RankResult[]; ranked?: Map<string, Ranked> };
// Scores what waits, by the whole route from the preferences to the scorer, with only the AI replaced.
async function score(store: Store, prefs: Preferences, { location = "FAIL", language = "PASS", shared = [], ranked = new Map() }: Answer = {}): Promise<Sent[]> {
  const sent: Sent[] = [];
  const runner: BatchRunner = async ({ input }) => {
    const message = JSON.parse(input) as Sent;
    sent.push(message);
    return {
      answer: {
        results: message.jobs.map(({ key }) => ({
          key, status: "scored", scores: { technical: 80, experience: 80, behavioral: 80, career: 80 }, location_verdict: location, language_gate: language,
          language_note: null, deadline: null, min_years: 0, strengths: [{ en: "SQL", ar: "خبرة SQL" }], gaps: [], summary: "A data role.",
        })),
      },
      usage: { model: "fake", costUsd: 0, tokensIn: 1, tokensOut: 1 },
    };
  };
  await scoreAfterRefresh(store, { ...prefs, scoring: { runtime: "claude", model: "haiku", effort: null } }, {
    lang: "en",
    run: async (s, choice, opts) => ({
      runtime: "claude",
      report: await scoreJobs(s, { ...opts, choice: choice!, runner, gate, rubric: "R", shared: { ranked: () => ranked, write: (r) => (shared.push(...r), null) } }),
    }),
  });
  return sent;
}

let n = 0;
const add = (store: Store, job: Partial<JobInput>) =>
  upsertJob(store, { source: "test", url: `https://example.com/${++n}`, title: `Data Analyst ${n}`, company: "Example Co", location: "Riyadh, Saudi Arabia", description: `Data Analyst.${FILLER}`, ...job }).id;
async function scored(prefs: Preferences, job: Partial<JobInput> = {}, answer: Answer = {}) {
  const store = open(":memory:");
  const id = add(store, job);
  syncVerdicts(store, prefs);
  await score(store, prefs, answer);
  return { store, id };
}
const listed = (store: Store, id: string) => {
  const { group, setAside, score: s } = inboxEntries(store).find((e) => e.id === id)!;
  return { group, setAside, verdict: s!.verdicts!.location };
};
const ASIDE = { group: "set_aside", setAside: { kind: "veto", gates: ["location"], note: null }, verdict: "FAIL" };

describe("a job the AI failed for its place", () => {
  test.each([
    ["in a chosen city", wants("Jeddah", "Riyadh"), "Riyadh, Saudi Arabia", "PASS"],
    ["in a city of a chosen region", wants("Eastern Province"), "Dammam", "PASS"],
    ["written in Arabic", wants("Riyadh"), "الرياض", "PASS"],
    ["in several places in one field, one of them chosen", wants("Riyadh"), "Dubai; Riyadh", "PASS"],
    ["that names only the country around a chosen city", wants("Riyadh"), "Saudi Arabia", "FLAG"],
    ["when the person looks anywhere", wants(), "Dublin, Ireland", "FLAG"],
  ])("%s stays in the Inbox", async (_, prefs, location, verdict) => {
    const { store, id } = await scored(prefs, { location });
    expect(listed(store, id)).toEqual({ group: "main", setAside: null, verdict } as never);
  });

  test("stays set aside when it states no place, or is remote and names a country outside the places", async () => {
    const none = await scored(wants("Riyadh"), { location: null });
    expect(listed(none.store, none.id)).toEqual(ASIDE as never);
    const remote = await scored(wants("Riyadh"), { location: "United States", remote: true });
    expect(listed(remote.store, remote.id)).toEqual(ASIDE as never);
  });

  test("stays set aside for a language it fails too", async () => {
    const { store, id } = await scored(wants("Riyadh"), {}, { language: "FAIL" });
    expect(listed(store, id).setAside).toEqual({ kind: "veto", gates: ["language"], note: null });
  });
});

test("scores already stored follow the places as they change, with no AI call, and a preview counts them the same", async () => {
  const { store, id } = await scored(wants("Riyadh"));
  store.db.exec("UPDATE derived_state SET prefs_hash = 'an older version', places = NULL");
  expect(listed(store, id)).toEqual(ASIDE as never);
  expect(effectOfSave(store, wants("Riyadh"), wants("Jeddah"), [])).toMatchObject({ aside: 1, back: 0 });
  syncVerdicts(store, wants("Riyadh"));
  expect(listed(store, id).group).toBe("main");
  syncVerdicts(store, wants("Jeddah"));
  expect(listed(store, id).setAside).toEqual({ kind: "filter", filters: ["location"] });
  expect(effectOfSave(store, wants("Jeddah"), wants("Jeddah", "Riyadh"), [])).toMatchObject({ aside: 0, back: 1 });
  expect(getScore(store, id)!.verdicts!.location).toBe("FAIL");
});

test("the scorer is told the places", async () => {
  const store = open(":memory:");
  add(store, {});
  syncVerdicts(store, wants("Riyadh", "Jeddah"));
  const [message] = await score(store, wants("Riyadh", "Jeddah"));
  expect(message!.candidate).toEqual({ student: "unknown", places: ["Riyadh", "Jeddah"] });
});

test("/rank's record gets the verdict the Inbox shows, and reading it back is no new score", async () => {
  const shared: RankResult[] = [];
  const { store, id } = await scored(wants("Riyadh"), {}, { shared });
  expect(shared).toMatchObject([{ location_verdict: "PASS" }]);
  const { key, strengths, gaps } = shared[0]!;
  const entry: Ranked = { score: 80, strengths, gaps, guard: null, verdicts: { location: "PASS", language: "PASS", languageNote: null, deadline: null }, date: "2999-01-01" };
  const { runId } = getScore(store, id)!;
  add(store, {});
  syncVerdicts(store, wants("Riyadh"));
  await score(store, wants("Riyadh"), { ranked: new Map([[key, entry]]) });
  expect(getScore(store, id)!.runId).toBe(runId);
});

// The guide setup copies into profile/, and the command that scores in the terminal, read a chosen place as the app does.
test("the guide and /rank take a chosen place as no move", () => {
  const file = (path: string) => readFileSync(join(import.meta.dir, "../..", path), "utf8");
  const guide = /### 4\. Location & Logistics[^]*?(?=###)/.exec(file(".claude/skills/job-application-assistant/04-job-evaluation.md"))![0];
  expect(guide).toMatch(/In a place you chose to work in .*locations\.allowed.*: PASS/);
  expect(guide).not.toMatch(/^- Requires relocation: FAIL/m);
  expect(file(".claude/commands/rank.md")).toContain("add its `locations.allowed` as the places the user chose to work in");
});
