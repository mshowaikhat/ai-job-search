// bun run score:check --runtime claude|opencode --model <name> [--effort <level>] [--lang en|ar] [--events <file>] [--keep]
//
// Scores the three Example Testco fixture jobs end to end with a real AI
// runtime. It runs in a throwaway copy of this checkout's HEAD whose candidate
// profile is a fixture, so no real profile is read. Prints the recorded run
// and each job, and exits 1 unless the run succeeded, every job has a score,
// band, reasons and summary, every title is stored unchanged, and no read
// tool, a subagent's included, opened a file outside the copy. --events saves
// the runtime's raw JSON events, one per line, with opencode's subagent events
// from `opencode export`. The runtime and model have no default: a check that
// pays for a run names what it pays for.
import { spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { scoringChoice } from "../server/prefs.ts";
import { readsOutside } from "../server/scoring/runtimes.ts";

const REPO_ROOT = join(import.meta.dir, "..", "..");
const FIXTURES = join(import.meta.dir, "..", "test", "fixtures", "scoring");
const SKILL = join(".claude", "skills", "job-application-assistant");

function sh(cmd: string, args: string[], cwd: string): void {
  const r = spawnSync(cmd, args, { cwd, encoding: "utf8", windowsHide: true });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(" ")}: ${r.stderr || r.error}`);
}

const { values } = parseArgs({
  options: {
    runtime: { type: "string" },
    model: { type: "string" },
    effort: { type: "string" },
    lang: { type: "string", default: "en" },
    events: { type: "string" },
    keep: { type: "boolean", default: false },
  },
});
const errors: string[] = [];
const choice = scoringChoice({ runtime: values.runtime, model: values.model, effort: values.effort }, "--", errors);
if (!choice) {
  console.error(`score:check needs --runtime and --model (there is no default):\n${errors.map((e) => `  ${e}`).join("\n")}`);
  process.exit(1);
}

// The check's root holds the copy and, beside it, scoring's batch directory
// (posting_guard refuses to write inside a repo), so every read the run may
// make is under the root.
const root = mkdtempSync(join(tmpdir(), "ksa-score-check-"));
const copy = join(root, "repo");
const tmp = join(root, "tmp");
mkdirSync(copy);
mkdirSync(tmp);
let failed = false;
try {
  sh("git", ["archive", "--format=tar", "-o", join(copy, "head.tar"), "HEAD"], REPO_ROOT);
  sh("tar", ["-xf", "head.tar"], copy);
  writeFileSync(join(copy, "CLAUDE.md"), readFileSync(join(FIXTURES, "profile", "CLAUDE.md")));
  writeFileSync(join(copy, SKILL, "01-candidate-profile.md"), readFileSync(join(FIXTURES, "profile", "01-candidate-profile.md")));
  const fill = JSON.parse(readFileSync(join(FIXTURES, "profile", "evaluation.json"), "utf8")) as Record<string, string>;
  const evaluation = join(copy, SKILL, "04-job-evaluation.md");
  writeFileSync(evaluation, Object.entries(fill).reduce((text, [k, v]) => text.replaceAll(k, v), readFileSync(evaluation, "utf8")));

  for (const k of ["TEMP", "TMP", "TMPDIR"]) process.env[k] = tmp;

  // The copy's own modules, so the runtime runs with the copy as its working directory.
  const db = await import(join(copy, "ui", "server", "db", "index.ts"));
  const { score, describeScoring: describe } = await import(join(copy, "ui", "server", "run.ts"));
  const store = db.open(join(copy, "jobs.db"), copy);
  const jobs = JSON.parse(readFileSync(join(FIXTURES, "jobs.json"), "utf8")) as { title: string }[];
  const ids: string[] = jobs.map((j) => db.upsertJob(store, j).id);

  const seen: Record<string, unknown>[] = [];
  const onEvent = (line: string) => {
    if (values.events) appendFileSync(values.events, line + "\n");
    try {
      seen.push(JSON.parse(line));
    } catch {}
  };
  const { runtime, report } = await score(store, choice, { lang: values.lang, onEvent });
  for (const line of describe(runtime, report)) console.log(line);
  const leaks = readsOutside(seen, copy, root);
  if (leaks.length) {
    failed = true;
    console.log(`the runtime read outside the check's copy, or its reads could not all be checked:\n${leaks.map((p) => `  ${p}`).join("\n")}`);
  }
  console.log(JSON.stringify(db.scoreRuns(store), null, 2));
  ids.forEach((id, i) => {
    const job = db.getJob(store, id);
    const s = db.getScore(store, id);
    const filled = s && s.reasons.length > 0 && job.summary && s.band;
    const sameTitle = job.title === jobs[i]!.title;
    if (!filled || !sameTitle) failed = true;
    console.log(JSON.stringify({ title: job.title, titleUnchanged: sameTitle, score: s?.score, band: s?.band, reasons: s?.reasons, gaps: s?.gaps, summary: job.summary, guard: s?.guard }, null, 2));
  });
  store.db.close();
  if (report.outcome !== "ok") failed = true;
} finally {
  if (values.keep) console.log(`kept ${root}`);
  else rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); // a just-exited child can hold a file on Windows
}
console.log(failed ? "score check: FAILED" : "score check: passed");
process.exit(failed ? 1 : 0);
