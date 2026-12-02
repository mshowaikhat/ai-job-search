// The app and upstream's terminal commands keep one record: jobs the app finds reach job_scraper/seen_jobs.json
// through upstream's own writer, and a score /rank writes there reaches the app.
import { expect, test } from "bun:test";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { evaluateJobs, getJob, getScore, open, saveScores, startScoreRun, upsertJob, type JobInput } from "../server/db/index.ts";
import { parsePreferences } from "../server/prefs.ts";
import { takeRanked } from "../server/scoring/score.ts";
import { rankedEntries } from "../server/scoring/shared.ts";
import { scrapeEntries, shareFound } from "../server/seen.ts";

const TOOLS = join(import.meta.dir, "..", "..", "tools");
const posting = (title: string, n: number): JobInput => ({
  source: "linkedin-search", url: `https://www.linkedin.com/jobs/view/${4000000 + n}`, company: "Example Co", title, location: "Riyadh, Saudi Arabia",
});

function repoWithTools(): string {
  const repo = mkdtempSync(join(tmpdir(), "ksa-seen-"));
  mkdirSync(join(repo, "tools"));
  for (const f of ["scrape_state.py", "rank_state.py", "job_key.py"]) copyFileSync(join(TOOLS, f), join(repo, "tools", f));
  return repo;
}

test("jobs a check found are added to seen_jobs.json once, relevant ones new and set-aside ones skipped", async () => {
  const repo = repoWithTools();
  try {
    const store = open(":memory:");
    const ids = [posting("Cloud Engineer", 1), posting("Sales Executive", 2)].map((p) => upsertJob(store, p).id);
    const prefs = parsePreferences({ roles: ["Cloud Engineer"] });
    if (!prefs.ok) throw new Error(prefs.errors.join());
    evaluateJobs(store, prefs.prefs, ids);
    const entries = scrapeEntries(store);
    expect(entries.map((e) => [e.title, e.status, e.fit, e.portal])).toEqual([
      ["Cloud Engineer", "new", "high", "linkedin-search"],
      ["Sales Executive", "skipped", "low", "linkedin-search"],
    ]);
    expect(await shareFound(repo, entries)).toEqual({ added: 2 });
    const seen = JSON.parse(readFileSync(join(repo, "job_scraper", "seen_jobs.json"), "utf8")).seen;
    expect(Object.keys(seen).sort()).toEqual(ids.map((id) => getJob(store, id)!.upstreamKey).sort());
    // The next check sends the same jobs: nothing is added twice.
    expect(await shareFound(repo, scrapeEntries(store))).toEqual({ added: 0 });
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
}, 20_000);

test("a repo without upstream's tools has nothing to keep in step", async () => {
  const repo = mkdtempSync(join(tmpdir(), "ksa-seen-"));
  try {
    expect(await shareFound(repo, [])).toMatchObject({ error: expect.stringContaining("scrape_state.py") });
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("a job /rank scored again in the terminal takes the newer score; an older or repeated entry changes nothing", () => {
  const repo = mkdtempSync(join(tmpdir(), "ksa-seen-"));
  try {
    const store = open(":memory:", repo);
    const job = getJob(store, upsertJob(store, posting("Cloud Engineer", 3)).id)!;
    const run = startScoreRun(store, { runtime: "claude", model: "haiku", effort: null, lang: "en", jobs: 1 });
    const verdicts = { location: "PASS", language: "PASS", languageNote: null, deadline: null } as const;
    saveScores(store, run, [{ jobId: job.id, aiScore: 50, reasons: ["Cloud"], gaps: ["Go"], summary: null, lang: "en", guard: "clean", verdicts }]);
    const today = new Date().toISOString().slice(0, 10);
    const write = (entry: object) => {
      mkdirSync(join(repo, "job_scraper"), { recursive: true });
      writeFileSync(join(repo, "job_scraper", "seen_jobs.json"), JSON.stringify({ seen: { [job.upstreamKey]: { status: "ranked", ...entry } } }));
    };
    const base = { rank_score: 50, strengths: ["Cloud"], gaps: ["Go"], location_verdict: "PASS", language_gate: "PASS", rank_date: today };
    // The app's own score, as rank_state.py wrote it back: nothing to take.
    write(base);
    expect(takeRanked(store, rankedEntries(repo), null)).toEqual([]);
    // Scored by /rank before the app scored it: the app's newer score stands.
    write({ ...base, rank_score: 80, rank_date: "2020-01-01" });
    expect(takeRanked(store, rankedEntries(repo), null)).toEqual([]);
    // Scored again by /rank today, with another result: the app takes it.
    write({ ...base, rank_score: 81, strengths: ["Kubernetes"] });
    expect(takeRanked(store, rankedEntries(repo), null)).toEqual([job.id]);
    expect(getScore(store, job.id)).toMatchObject({ aiScore: 81, reasons: ["Kubernetes"] });
    expect(takeRanked(store, rankedEntries(repo), null)).toEqual([]);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});
