// Scores shared with upstream /rank through job_scraper/seen_jobs.json, the record tools/rank_state.py keeps. A job
// both know is the same entry: jobs.upstream_key is seen_jobs.json's key (db/job_key.ts). The app writes its results
// there through `rank_state.py apply`, the same code /rank uses, so the score, band, verdicts, strengths and gaps
// read the same in the terminal; and a job /rank already ranked is taken as scored instead of being sent to the AI.
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { VERDICTS, type Dimensions, type Verdict, type Verdicts } from "./score.ts";

const PYTHON = process.platform === "win32" ? "python" : "python3";
const RANK_STATE = join(import.meta.dir, "..", "..", "..", "tools", "rank_state.py");

// One job's result in the shape rank_state.py apply takes (rank.md Step 2).
export type RankResult = {
  key: string;
  status: "scored";
  scores: Dimensions;
  location_verdict: Verdict;
  language_gate: Verdict;
  language_note: string | null;
  deadline: string | null;
  strengths: string[];
  gaps: string[];
  guard: string;
};

// A seen_jobs.json entry /rank has ranked, as the app stores it. `date` is its rank_date, "YYYY-MM-DD" (null when the
// entry has none).
export type Ranked = { score: number; strengths: string[]; gaps: string[]; guard: string | null; verdicts: Verdicts; date: string | null };

const seenPath = (repo: string) => join(repo, "job_scraper", "seen_jobs.json");

function seen(repo: string): Record<string, Record<string, unknown>> {
  if (!existsSync(seenPath(repo))) return {};
  try {
    const doc = JSON.parse(readFileSync(seenPath(repo), "utf8").replace(/^﻿/, "")) as Record<string, unknown>;
    const map = (doc && typeof doc === "object" && "seen" in doc ? doc.seen : doc) as Record<string, Record<string, unknown>>;
    return map && typeof map === "object" ? map : {};
  } catch {
    return {};
  }
}

const strings = (v: unknown) => (Array.isArray(v) ? v.filter((s): s is string => typeof s === "string").slice(0, 3) : []);
const gate = (v: unknown): Verdict => ((VERDICTS as readonly unknown[]).includes(v) ? (v as Verdict) : "PASS");

// The entries /rank ranked, by key.
export function rankedEntries(repo: string): Map<string, Ranked> {
  const out = new Map<string, Ranked>();
  for (const [key, e] of Object.entries(seen(repo))) {
    if (e?.status !== "ranked" || !Number.isInteger(e.rank_score)) continue;
    const language = gate(e.language_gate);
    out.set(key, {
      score: Math.max(0, Math.min(100, e.rank_score as number)), strengths: strings(e.strengths), gaps: strings(e.gaps),
      guard: typeof e.guard === "string" ? e.guard : null,
      date: typeof e.rank_date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(e.rank_date) ? e.rank_date : null,
      verdicts: {
        // An entry ranked before the rename keeps its verdict under `location`; rank_state.py reads it the same way.
        location: gate(e.location_verdict ?? e.location), language,
        languageNote: language !== "PASS" && typeof e.language_note === "string" ? e.language_note : null,
        deadline: typeof e.deadline === "string" && /^\d{4}-\d{2}-\d{2}$/.test(e.deadline) ? e.deadline : null,
      },
    });
  }
  return out;
}

// Writes the results whose key seen_jobs.json has through rank_state.py apply. Returns why it could not, or null.
// Jobs only the app knows stay in the app: adding entries is /scrape's part.
export function shareWithRank(repo: string, results: readonly RankResult[]): string | null {
  const known = seen(repo);
  const mine = results.filter((r) => r.key in known);
  if (mine.length === 0) return null;
  const dir = mkdtempSync(join(tmpdir(), "ksa-rank-"));
  try {
    const file = join(dir, "results.json");
    writeFileSync(file, JSON.stringify(mine));
    const proc = spawnSync(PYTHON, [RANK_STATE, "apply", "--results", file, "--state", seenPath(repo)], {
      cwd: repo, encoding: "utf8", windowsHide: true, env: { ...process.env, PYTHONIOENCODING: "utf-8" },
    });
    return proc.status === 0 ? null : `rank_state.py apply exited ${proc.status}: ${(proc.stderr || proc.stdout || String(proc.error)).slice(0, 300)}`;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
