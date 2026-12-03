// bun scripts/score_spike.ts [--root <repo>] [--db] [--runtime claude|opencode] [--model <name>] [--effort <level>] [--lang en|ar] [--run]
//
// One scoring batch of 8 jobs, as the app sends it, against a profile. Without --run it spends nothing: it prints the
// command line, the rubric's size and where it was written, the batch's input JSON, and a token estimate from the
// real byte sizes. With --run it makes the one real call and prints the CLI's reported tokens and cost, the parsed
// result per job, and the raw answer. Nothing is saved to any jobs DB.
//
// --root is a repo whose profile is used (profile/<path> when the overlay made one, else the tracked file); without
// it, a throwaway repo with the scoring tests' fixture candidate. --db takes the batch from the head of that repo's
// queue (profile/jobs.db); without it, the 8 postings in test/fixtures/scoring/postings.json.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { open, scoringQueue, type JobInput } from "../server/db/index.ts";
import { FRAMEWORK_FILE, PROFILE_FILE, buildRubric } from "../server/scoring/rubric.ts";
import {
  batchRunnerFor, claudeBatchArgs, isInstalled, opencodeBatchArgs, opencodeBatchConfig, postingGuard, RUNTIMES, type Runtime,
} from "../server/scoring/runtimes.ts";
import { ANSWER_SCHEMA, BATCH_SIZE, LANGS, MAX_TEXT, overall, fitOf, parseBatch, type Lang } from "../server/scoring/score.ts";

const REPO_ROOT = join(import.meta.dir, "..", "..");
const FIXTURES = join(import.meta.dir, "..", "test", "fixtures", "scoring");

const { values } = parseArgs({
  options: {
    root: { type: "string" },
    db: { type: "boolean", default: false },
    runtime: { type: "string", default: "claude" },
    model: { type: "string", default: "haiku" },
    effort: { type: "string" },
    lang: { type: "string", default: "en" },
    run: { type: "boolean", default: false },
  },
});
const runtime = values.runtime as Runtime;
const lang = values.lang as Lang;
if (!RUNTIMES.includes(runtime)) throw new Error(`--runtime must be ${RUNTIMES.join(" or ")}`);
if (!LANGS.includes(lang)) throw new Error(`--lang must be ${LANGS.join(" or ")}`);
if (values.db && !values.root) throw new Error("--db reads the queue of the repo --root names");

// The fixture candidate in a throwaway repo: the tracked framework with its placeholders filled, and the fixture profile.
function fixtureRoot(): string {
  const root = mkdtempSync(join(tmpdir(), "ksa-spike-"));
  const fill = JSON.parse(readFileSync(join(FIXTURES, "profile", "evaluation.json"), "utf8")) as Record<string, string>;
  const framework = Object.entries(fill).reduce((text, [k, v]) => text.replaceAll(k, v), readFileSync(join(REPO_ROOT, FRAMEWORK_FILE), "utf8"));
  for (const [path, text] of [[FRAMEWORK_FILE, framework], [PROFILE_FILE, readFileSync(join(FIXTURES, "profile", "01-candidate-profile.md"), "utf8")]] as const) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

// Inferred, not measured: about 4 characters a token for Latin text and 2 for Arabic.
const tokens = (s: string) => Math.ceil(s.replace(/[؀-ۿ]/g, "").length / 4 + (s.match(/[؀-ۿ]/g)?.length ?? 0) / 2);
const kb = (s: string) => `${(Buffer.byteLength(s) / 1024).toFixed(1)} KB`;

const root = values.root ?? fixtureRoot();
try {
  const rubric = buildRubric(root);
  type Posting = { title: string; company: string | null; location: string | null; description: string };
  const postings: Posting[] = values.db
    ? (() => {
        const store = open(join(root, "profile", "jobs.db"), root);
        const queued = scoringQueue(store).slice(0, BATCH_SIZE).map((j) => ({ ...j, description: j.description! }));
        store.db.close();
        return queued;
      })()
    : (JSON.parse(readFileSync(join(FIXTURES, "postings.json"), "utf8")) as (JobInput & { description: string })[]).slice(0, BATCH_SIZE)
        .map((p) => ({ title: p.title, company: p.company, location: p.location ?? null, description: p.description }));
  if (postings.length === 0) throw new Error("no queued job with posting text in that repo");

  const work = mkdtempSync(join(tmpdir(), "ksa-spike-gate-"));
  const jobs = postings.flatMap((p, i) => {
    const out = join(work, `${i + 1}.txt`);
    const gated = postingGuard(p.description, out);
    return gated ? [{ key: String(i + 1), title: p.title, company: p.company, location: p.location, text: readFileSync(out, "utf8").replace(/\r\n/g, "\n").slice(0, MAX_TEXT), guard: gated.verdict }] : [];
  });
  rmSync(work, { recursive: true, force: true });
  const input = JSON.stringify({ lang, jobs: jobs.map(({ guard: _, ...j }) => j) });
  const call = { system: rubric.text, input, schema: ANSWER_SCHEMA, model: values.model!, effort: values.effort ?? null };

  const shown = (args: string[]) => args.map((a) => (a === rubric.text ? `<rubric: ${kb(rubric.text)} from ${rubric.path}>` : a === "" ? '""' : /[\s"{]/.test(a) ? `'${a}'` : a)).join(" ");
  console.log("== command line (the batch JSON goes in on stdin)");
  if (runtime === "claude") console.log(shown(claudeBatchArgs(call)));
  else {
    console.log(`OPENCODE_CONFIG_CONTENT=<agent ksa-score: rubric + schema, every tool off; ${kb(opencodeBatchConfig(rubric.text, ANSWER_SCHEMA))}>`);
    console.log(shown(opencodeBatchArgs(call.model, call.effort)));
  }
  console.log(`\n== rubric ${rubric.hash}: ${kb(rubric.text)}, written to ${rubric.path}`);
  console.log(`\n== input JSON (${jobs.length} jobs, ${kb(input)})`);
  console.log(JSON.stringify(JSON.parse(input), null, 2));

  // A typical result item, to size the answer.
  const sample = JSON.stringify({
    key: "1", status: "scored", scores: { technical: 78, experience: 70, behavioral: 65, career: 80 }, location_verdict: "PASS", language_gate: "PASS",
    language_note: null, deadline: null,
    strengths: [
      { en: "Asks for the SQL and dashboards you use daily", ar: "يطلب SQL ولوحات المعلومات التي تستخدمها يوميًا" },
      { en: "Retail analytics matches your current role", ar: "تحليلات التجزئة تطابق دورك الحالي" },
      { en: "Python automation you already do", ar: "أتمتة Python التي تقوم بها بالفعل" },
    ],
    gaps: [
      { en: "Wants mentoring of juniors; you have not led", ar: "يريد توجيه المبتدئين؛ لم تقُد فريقًا" },
      { en: "Causal analysis depth beyond your A/B work", ar: "عمق في التحليل السببي يتجاوز عملك في اختبارات A/B" },
    ],
    summary: "A senior analyst role building SQL models and Power BI dashboards for a retail chain. It matches your daily work closely and adds mentoring, which would stretch you.",
  });
  const system = tokens(rubric.text) + tokens(JSON.stringify(ANSWER_SCHEMA));
  const perJobIn = Math.round(tokens(input) / jobs.length);
  const perJobOut = tokens(sample);
  console.log("\n== token estimate (inferred from byte sizes, not measured)");
  console.log(`system prompt (rubric + schema): ~${system} tokens per call, the same bytes every call`);
  console.log(`input: ~${perJobIn} tokens per job (this batch's postings; the cap is ${MAX_TEXT} characters, ~${Math.ceil(MAX_TEXT / 4)} tokens)`);
  console.log(`output: ~${perJobOut} tokens per job`);
  console.log(`per job, prefix uncached: ~${Math.round(system / jobs.length) + perJobIn + perJobOut}; prefix cached: ~${perJobIn + perJobOut} new plus ~${Math.round(system / jobs.length)} cache reads`);

  if (!values.run) {
    console.log("\nNo call made. Add --run to spend one real batch.");
  } else {
    if (!isInstalled(runtime)) throw new Error(`${runtime} is not installed`);
    const started = performance.now();
    const { answer, usage } = await batchRunnerFor(runtime)(call);
    console.log(`\n== the call took ${((performance.now() - started) / 1000).toFixed(1)} s`);
    console.log(JSON.stringify(usage, null, 2));
    const items = parseBatch(answer, jobs.map((j) => j.key), lang);
    for (const j of jobs) {
      const it = items.get(j.key);
      const line = !it ? "missing" : it.status === "scored" ? `${overall(it.scores)} (${fitOf(overall(it.scores))}) loc ${it.verdicts.location} lang ${it.verdicts.language}` : it.status;
      console.log(`${j.key}. ${j.title}: ${line}`);
    }
    console.log("\n== raw answer");
    console.log(typeof answer === "string" ? answer : JSON.stringify(answer, null, 2));
  }
} finally {
  if (!values.root) rmSync(root, { recursive: true, force: true });
}
