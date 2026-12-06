// A fake-source replay of one "Find new jobs" press, timed through the real run loop (api.ts): the owner's measured check
// of 12 followed companies, LinkedIn's sweep, the posting-text step and two scoring batches, each a sleep of the
// measured length times --scale. Prints one JSON line per run and a summary; nothing reaches a site or an AI.
//
//   bun scripts/measure_check.ts [--runs 5] [--scale 0.2] [--label before]
//
// The replay (measured on the owner's other device, one press, Saudi time 22:39:59 to 22:47:11):
// - each company's own read took the time in COMPANIES; every company also searches LinkedIn by name once, through the
//   check's one pace (linkedin.ts paced), as a 2.3 s request, so that share of its time is LinkedIn's.
// - LinkedIn's sweep: 36 page requests of 2.3 s each through the same pace (352 cards in 1m24s), 352 cards stored.
// - the 17 s before scoring is replayed as the posting-text step: 9 jobs without text, 3 at a time, 5.67 s each.
// - scoring: two batches of 26 s.
// Work that is not a sleep (storing the jobs, the run loop itself) is not scaled, so a smaller --scale inflates it:
// at 0.2 the replay of the press above takes 7m18s against the 7m12s measured.
// A run counts its errors and the jobs each source stored, so a faster run that lost results shows it.
import { parseArgs } from "node:util";
import { createApi, type Status } from "../server/api.ts";
import { open, type JobInput } from "../server/db/index.ts";
import { paced, type Pace } from "../server/linkedin.ts";
import type { Source } from "../server/refresh.ts";
import { COMPANY_CAP_MS } from "../server/run.ts";
import { tallyOf } from "../server/scoring/score.ts";
import { fakeDeps, fixtureWorkspace } from "./fixture_workspace.ts";

// Name, seconds the whole read took on the owner's device, and what it gave: a number of jobs, or an error.
export const COMPANIES: readonly [string, number, number | "error"][] = [
  ["SAB", 9, 6], ["Saudi National Bank", 19, "error"], ["Al Rajhi", 8, 6], ["Riyad", 8, 6], ["Arab National Bank", 82, 0], ["Alinma", 20, 6],
  ["Bank AlJazira", 34, "error"], ["stc", 19, 6], ["Mobily", 51, 6], ["Zain", 10, 0], ["Sarj AI", 8, 6], ["Fathom", 11, 6],
];
const LINKEDIN_REQUEST_S = 2.3;
const LINKEDIN_PAGES = 36;
const LINKEDIN_CARDS = 352;
const PACE_S = 2;
const TEXT_JOBS = 9;
const TEXT_S = 17 / 3;
const BATCH_S = 26;
// The per-company limit the check applies (run.ts COMPANY_CAP_MS), scaled with the rest.
const CAP_S = COMPANY_CAP_MS / 1000;

const TEXT = "A data analyst role building SQL models and dashboards for the retail team, in Riyadh. ".repeat(8);
const job = (source: string, company: string, n: number, text = true): JobInput => ({
  source, url: `https://jobs.example.com/${encodeURIComponent(company)}/${n}`, company, title: `Data Analyst ${n}`, location: "Riyadh, Saudi Arabia",
  ...(text && { description: TEXT }),
});

function sources(scale: number): Source[] {
  const sleep = (s: number) => Bun.sleep(s * 1000 * scale);
  const pace: Pace = paced(PACE_S * 1000 * scale);
  const linkedinRequest = () => pace(() => sleep(LINKEDIN_REQUEST_S));
  const companies = COMPANIES.map(([name, seconds, gave]): Source => ({
    name: `company:${name}`,
    capMs: CAP_S * 1000 * scale,
    async run() {
      await sleep(seconds - LINKEDIN_REQUEST_S);
      await linkedinRequest();
      if (gave === "error") return { kind: "error", message: `${name}: no job list found after 8 pages` };
      return { kind: "ok", postings: Array.from({ length: gave }, (_, i) => job(`company:${name}`, name, i + 1)) };
    },
  }));
  const linkedin: Source = {
    name: "linkedin-search",
    searches: 4,
    async run(_window, onSearch) {
      for (let page = 1; page <= LINKEDIN_PAGES; page++) {
        await linkedinRequest();
        if (page % 9 === 0) onSearch?.();
      }
      const per = Math.ceil(LINKEDIN_CARDS / LINKEDIN_PAGES);
      return { kind: "ok", postings: Array.from({ length: LINKEDIN_CARDS }, (_, i) => job("linkedin-search", `LinkedIn Co ${Math.floor(i / per)}`, i + 1, i >= TEXT_JOBS)) };
    },
  };
  return [...companies, linkedin];
}

type Run = {
  label: string; wallS: number; checkS: number; textsS: number; textJobs: number; gapS: number; scoringS: number;
  errors: number; stored: Record<string, number>; timedOut: string[];
};

async function once(label: string, scale: number): Promise<Run> {
  const { ws, cleanup } = fixtureWorkspace({ followed: [], scoring: { runtime: "claude", model: "haiku", effort: null } });
  const unscaled = (ms: number) => ms / 1000 / scale;
  const api = createApi(ws, {
    ...fakeDeps(() => sources(scale)),
    texts: () => async () => (await Bun.sleep(TEXT_S * 1000 * scale), { kind: "ok", text: TEXT, via: "detail" }),
    score: async (_store, _choice, { limit }) => {
      await Bun.sleep(2 * BATCH_S * 1000 * scale);
      return { runtime: "claude", report: { outcome: "done", ...tallyOf({ scored: limit ?? 0, batches: 2 }) } };
    },
  });
  const log = console.log;
  const err = console.error;
  console.log = () => {};
  console.error = () => {};
  try {
    const app = api.routes;
    const pressed = performance.now();
    await app.request("/refresh", { method: "POST" });
    let status: Status;
    for (;;) {
      await Bun.sleep(5);
      status = (await (await app.request("/status")).json()) as Status;
      if (status.activity.phase === "done") break;
    }
    const wallS = unscaled(performance.now() - pressed);
    const at = (iso: string | null | undefined) => (iso ? new Date(iso).getTime() : NaN);
    const refresh = status.refresh!;
    const started = at(refresh.startedAt);
    const checked = at(refresh.finished?.at);
    const texts = status.texts!;
    const scoring = status.scoring.run!;
    const store = open(ws.db, ws.repo);
    const rows = store.db.query<{ source: string; n: number }, []>("SELECT source, COUNT(*) AS n FROM jobs GROUP BY source").all();
    store.db.close();
    const reports = refresh.sources.flatMap((s) => (s.state === "done" ? [s.report] : []));
    return {
      label, wallS,
      checkS: unscaled(checked - started),
      textsS: unscaled(at(texts.finished) - at(texts.startedAt)),
      textJobs: texts.jobs,
      gapS: unscaled(at(scoring.startedAt) - checked),
      scoringS: unscaled(at(scoring.finished?.at) - at(scoring.startedAt)),
      errors: reports.filter((r) => r.outcome === "error").length,
      stored: Object.fromEntries(rows.map((r) => [r.source, r.n])),
      timedOut: reports.flatMap((r) => (r.outcome === "error" && /took too long/.test(r.error) ? [r.source] : [])),
    };
  } finally {
    console.log = log;
    console.error = err;
    api.close();
    cleanup();
  }
}

const { values } = parseArgs({ options: { runs: { type: "string", default: "5" }, scale: { type: "string", default: "0.2" }, label: { type: "string", default: "run" } } });
const scale = Number(values.scale);
const runs: Run[] = [];
for (let i = 0; i < Number(values.runs); i++) {
  const run = await once(values.label, scale);
  runs.push(run);
  console.log(JSON.stringify(run));
}
const walls = runs.map((r) => r.wallS).sort((a, b) => a - b);
const median = walls[Math.floor(walls.length / 2)]!;
const m = (s: number) => `${Math.floor(s / 60)}m${String(Math.round(s % 60)).padStart(2, "0")}s`;
console.log(`${values.label}: wall median ${m(median)} (range ${m(walls[0]!)} to ${m(walls.at(-1)!)}), ${runs.length} runs at scale ${scale}`);
