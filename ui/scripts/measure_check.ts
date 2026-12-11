// A fake-source replay of one "Find new jobs" press, timed through the real run loop (api.ts) and the real check
// (run.ts planRefresh): the followed companies are read through company.ts, the ladder and the job pages' integrity gate
// as a check reads them, against a made-up web whose every answer is a sleep of a measured length times --scale. Prints
// one JSON line per run and a summary; nothing reaches a site or an AI.
//
//   bun scripts/measure_check.ts [--companies 12|100|200] [--linkedin on|off] [--runs 5] [--scale 0.2] [--label before]
//
// --companies 12 replays the owner's press (measured on the owner's other device, one press, Saudi time 22:39:59 to
// 22:47:11), each company as the kind of read it was. Any other number draws that many companies from the owner's
// distribution, the same draw every run (--seed): 60% job-system readers, 30% sites read in the headless browser, 10%
// failing or slow. Each kind, with the share of the owner's measurements it stands for:
// - reader (Workday, Greenhouse and the like through ats-search): 8 to 11 s, 6 jobs. One in three is on Greenhouse,
//   whose boards share one host; the rest are on a host of their own (a Workday tenant).
// - headless: 20 to 82 s for the whole read, 4 jobs. The list is remembered as a headless read (company_sources
//   read_rung), so the list opens in the browser at once: 20% of the time. Each job page first asks with a plain request
//   (40%: the four go at once, and each gets the empty page a site that fills in with JavaScript serves), then opens in
//   the browser one after another (10% each, 40% in all). The split is a guess: the owner measured each company's whole
//   read, and said the plain tries that come back thin were most of it.
// - failing: a reader that answers an error after 19 to 34 s (Saudi National Bank, Bank AlJazira).
// - slow: a headless site whose read takes 82 s for no jobs (Arab National Bank), past the minute a check gives one.
// Every company is searched on LinkedIn by name once (--linkedin on, as the owner has it), through one pace of PACE_S
// (the check's pace when this was measured; linkedin.ts linkedinQueue has replaced it), as a 2.3 s request. LinkedIn's
// sweep: 36 page requests of 2.3 s through the same pace, 352 cards, 9 of them without text: the posting-text step reads
// those 9, 3 at a time, 5.67 s each. Scoring: two batches of 26 s. Before the press every company was checked 24 hours earlier; a failing one failed its last two checks.
//
// Work that is not a sleep (the integrity gate's Python, storing the jobs, the run loop) is not scaled, so a smaller
// --scale inflates it by 1/scale. A run counts its errors, the jobs stored, the companies checked, and the most browser
// pages open at once and reads on one host at once, so a faster run that lost results or broke a limit shows it.
import { parseArgs } from "node:util";
import { createApi, type Status } from "../server/api.ts";
import { finishRun, open, setCompanySource, setReadRung, startRun, type JobInput } from "../server/db/index.ts";
import type { Method } from "../server/discover/ats.ts";
import { sourceName } from "../server/discover/company.ts";
import type { Proc, Runner } from "../server/fetch/ladder.ts";
import type { Source } from "../server/refresh.ts";
import { COMPANY_CAP_MS, planRefresh, type CheckIo } from "../server/run.ts";
import { tallyOf } from "../server/scoring/score.ts";
import { PYTHON } from "../server/python.ts";
import { fakeDeps, fixtureWorkspace } from "./fixture_workspace.ts";

type Kind = "reader" | "headless" | "failing" | "slow";
// A company of the replay: its kind, the seconds its whole read took before (LinkedIn's request included), and its host.
type Fake = { name: string; kind: Kind; seconds: number; host: string; url: string };

// The owner's press: name, seconds, and the kind of read each was.
export const OWNER: readonly [string, number, Kind][] = [
  ["SAB", 9, "reader"], ["Saudi National Bank", 19, "failing"], ["Al Rajhi", 8, "reader"], ["Riyad", 8, "reader"], ["Arab National Bank", 82, "slow"],
  ["Alinma", 20, "headless"], ["Bank AlJazira", 34, "failing"], ["stc", 19, "headless"], ["Mobily", 51, "headless"], ["Zain", 10, "reader"],
  ["Sarj AI", 8, "reader"], ["Fathom", 11, "reader"],
];
const LINKEDIN_REQUEST_S = 2.3;
const LINKEDIN_PAGES = 36;
const LINKEDIN_CARDS = 352;
const PACE_S = 2;
const TEXT_JOBS = 9;
const TEXT_S = 17 / 3;
const BATCH_S = 26;
const READER_JOBS = 6;
const PAGES = 4;
const GREENHOUSE = "boards-api.greenhouse.io";

// The same draw every run: mulberry32.
function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const slugOf = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, "-");
function fake(name: string, kind: Kind, seconds: number, onGreenhouse: boolean): Fake {
  const slug = slugOf(name);
  const host = kind === "reader" || kind === "failing" ? (onGreenhouse ? GREENHOUSE : `${slug}.wd3.myworkdayjobs.com`) : `careers.${slug}.example`;
  const url = host === GREENHOUSE ? `https://${host}/${slug}` : kind === "reader" || kind === "failing" ? `https://${host}/en-US/careers` : `https://${host}/jobs`;
  return { name, kind, seconds, host, url };
}

export function companiesFor(n: number, seed: number): Fake[] {
  if (n === OWNER.length) return OWNER.map(([name, seconds, kind], i) => fake(name, kind, seconds, i % 3 === 0));
  const next = random(seed);
  const between = (lo: number, hi: number) => lo + (hi - lo) * next();
  return Array.from({ length: n }, (_, i) => {
    const roll = next();
    const name = `Company ${String(i + 1).padStart(3, "0")}`;
    if (roll < 0.6) return fake(name, "reader", between(8, 11), next() < 1 / 3);
    if (roll < 0.9) return fake(name, "headless", between(20, 82), false);
    return roll < 0.95 ? fake(name, "failing", between(19, 34), next() < 1 / 3) : fake(name, "slow", 82, false);
  });
}

const TEXT = "A data analyst role building SQL models and dashboards for the retail team, in Riyadh. ".repeat(8);
const FILLER = `<p>${"We build the future of the Kingdom with people who care. ".repeat(6)}</p>`;
const SHELL = `<html><body><div id="root"></div><script src="/app.js"></script></body></html>`;
const jobUrl = (c: Fake, n: number) => `https://${c.host}/jobs/${10_000 + n}`;
const listHtml = (c: Fake, jobs: number) =>
  `<html><body>${FILLER}${Array.from({ length: jobs }, (_, n) => `<a href="${jobUrl(c, n + 1)}">Data Analyst ${n + 1}</a>`).join("")}</body></html>`;
const postingHtml = (n: number) => `<html><body><main><h1>Data Analyst ${n}</h1><p>${TEXT}</p></main></body></html>`;
const job = (source: string, company: string, n: number, text = true): JobInput => ({
  source, url: `https://jobs.example.com/${encodeURIComponent(company)}/${n}`, company, title: `Data Analyst ${n}`, location: "Riyadh, Saudi Arabia",
  ...(text && { description: TEXT }),
});

// A page of the made-up web: what a plain request gets and after how long, and the same for the browser.
type FakePage = { plainS: number; plain: string; browserS: number; browser: string };

type Counts = { browsers: number; browsersMax: number; hosts: Map<string, number>; perHostMax: number; plainJobPages: number };

function web(companies: readonly Fake[], sleep: (s: number) => Promise<void>, counts: Counts): Runner {
  const pages = new Map<string, FakePage>();
  for (const c of companies) {
    if (c.kind !== "headless" && c.kind !== "slow") continue;
    const careers = c.seconds - LINKEDIN_REQUEST_S;
    const jobs = c.kind === "slow" ? 0 : PAGES;
    // The slow site's list holds no job: its whole time is the list's.
    pages.set(c.url, { plainS: 0.4 * careers, plain: SHELL, browserS: c.kind === "slow" ? careers : 0.2 * careers, browser: listHtml(c, jobs) });
    for (let n = 1; n <= jobs; n++) pages.set(jobUrl(c, n), { plainS: 0.4 * careers, plain: SHELL, browserS: 0.1 * careers, browser: postingHtml(n) });
  }
  const isJobPage = (url: string) => /\/jobs\/\d+$/.test(url);
  const ok = (data: object): Proc => ({ code: 0, stdout: JSON.stringify({ success: true, data, error: null }), stderr: "" });
  const current = new Map<string, string>();
  return {
    async exec(cmd) {
      if (cmd[0] === PYTHON) return { code: 0, stdout: "ALLOWED", stderr: "" };
      const session = cmd[cmd.indexOf("--session") + 1]!;
      if (cmd.includes("open")) {
        const url = cmd.at(-1)!;
        current.set(session, url);
        counts.browsersMax = Math.max(counts.browsersMax, ++counts.browsers);
        await sleep(pages.get(url)?.browserS ?? 0);
        return ok({ url });
      }
      if (cmd.includes("eval")) {
        const url = current.get(session)!;
        const page = pages.get(url);
        if (!page) return { code: 1, stdout: JSON.stringify({ success: false, error: "net::ERR_NAME_NOT_RESOLVED" }), stderr: "" };
        return ok({ result: JSON.stringify({ url, status: 200, html: page.browser }) });
      }
      if (cmd.includes("close") && current.delete(session)) counts.browsers--;
      return ok({});
    },
    async http(url) {
      const page = pages.get(url);
      if (!page) return { status: 404, finalUrl: url, html: "<html>Not found</html>" };
      if (isJobPage(url)) counts.plainJobPages++;
      await sleep(page.plainS);
      return { status: 200, finalUrl: url, html: page.plain };
    },
    daemonPid: () => null,
  };
}

function readers(companies: readonly Fake[], sleep: (s: number) => Promise<void>, counts: Counts): CheckIo["readReader"] {
  const byUrl = new Map(companies.map((c) => [c.url, c]));
  return async (method) => {
    const c = byUrl.get(method.url)!;
    const on = (counts.hosts.get(c.host) ?? 0) + 1;
    counts.hosts.set(c.host, on);
    counts.perHostMax = Math.max(counts.perHostMax, on);
    try {
      await sleep(c.seconds - LINKEDIN_REQUEST_S);
    } finally {
      counts.hosts.set(c.host, counts.hosts.get(c.host)! - 1);
    }
    if (c.kind === "failing") return { kind: "error", message: `${c.name}: no job list found after 8 pages` };
    return { kind: "ok", postings: Array.from({ length: READER_JOBS }, (_, i) => job("ats-search", c.name, i + 1)) };
  };
}

const HOUR_MS = 3_600_000;

// The store as the press finds it: each company's way of being read, and its last checks a day apart.
function seed(dbPath: string, repo: string, companies: readonly Fake[]): void {
  const store = open(dbPath, repo);
  const back = store.db.query("UPDATE source_runs SET started_at = ?, finished_at = ? WHERE id = ?");
  store.db.transaction(() => {
    for (const c of companies) {
      const method: Method = c.kind === "reader" || c.kind === "failing"
        ? { kind: "reader", vendor: c.host === GREENHOUSE ? "greenhouse" : "workday", board: c.host, url: c.url }
        : { kind: "list", url: c.url, vendor: null };
      setCompanySource(store, c.name, { startUrl: c.url, method, trail: [] });
      if (method.kind === "list") setReadRung(store, c.name, "headless");
      const took = Math.min(c.seconds * 1000, COMPANY_CAP_MS);
      for (const daysAgo of c.kind === "failing" ? [2, 1] : [1]) {
        const id = startRun(store, sourceName(c.name));
        finishRun(store, id, c.kind === "failing" ? { outcome: "error", error: "no job list found after 8 pages" } : { outcome: "ok", fetched: 4, new: 0, merged: 4, hidden: 0 });
        const started = Date.now() - daysAgo * 24 * HOUR_MS;
        back.run(new Date(started).toISOString(), new Date(started + took).toISOString(), id);
      }
    }
  })();
  store.db.close();
}

type Run = {
  label: string; companies: number; wallS: number; checkS: number; textsS: number; gapS: number; scoringS: number; checked: number;
  errors: number; timedOut: number; stored: number; browsersMax: number; perHostMax: number; plainJobPages: number;
};

async function once(label: string, scale: number, companies: readonly Fake[], linkedin: boolean): Promise<Run> {
  const followed = companies.map((c) => ({ name: c.name, careers_url: c.url }));
  const { ws, cleanup } = fixtureWorkspace({ followed, linkedin, scoring: { runtime: "claude", model: "haiku", effort: null } });
  seed(ws.db, ws.repo, companies);
  const sleep = (s: number) => Bun.sleep(Math.max(0, s) * 1000 * scale);
  const unscaled = (ms: number) => ms / 1000 / scale;
  const counts: Counts = { browsers: 0, browsersMax: 0, hosts: new Map(), perHostMax: 0, plainJobPages: 0 };
  // One request at a time, each starting PACE_S after the one before it.
  let turn = Promise.resolve();
  let last = -Infinity;
  const linkedinRequest = () => {
    const mine = turn.then(async () => {
      await Bun.sleep(Math.max(0, last + PACE_S * 1000 * scale - performance.now()));
      last = performance.now();
      await sleep(LINKEDIN_REQUEST_S);
    });
    turn = mine;
    return mine;
  };
  const sweep: Source = {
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
  const io: CheckIo = {
    readReader: readers(companies, sleep, counts),
    readLinkedIn: async () => (await linkedinRequest(), { kind: "ok", postings: [] }),
  };
  const runner = web(companies, sleep, counts);
  const api = createApi(ws, {
    ...fakeDeps(),
    plan: (w, only) => {
      const planned = planRefresh(w, { only, timeoutS: 30, runner, io });
      // The minute a check gives one company, scaled with the rest.
      const sources = planned.sources.map((s): Source => (s.capMs ? { ...s, capMs: s.capMs * scale } : s));
      return { ...planned, sources: linkedin ? [...sources, sweep] : sources };
    },
    texts: () => async () => (await sleep(TEXT_S), { kind: "ok", text: TEXT, via: "detail" }),
    score: async (_store, _choice, { limit }) => {
      await sleep(2 * BATCH_S);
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
      // A page asks for the status when the server says something changed, not in a loop: a tighter poll here takes
      // the CPU the check runs on.
      await Bun.sleep(50);
      status = (await (await app.request("/status")).json()) as Status;
      if (status.activity.phase === "done") break;
    }
    const wallS = unscaled(performance.now() - pressed);
    const at = (iso: string | null | undefined) => (iso ? new Date(iso).getTime() : NaN);
    const refresh = status.refresh!;
    const checked = at(refresh.finished?.at);
    const texts = status.texts!;
    const scoring = status.scoring.run!;
    const store = open(ws.db, ws.repo);
    const stored = store.db.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM jobs").get()!.n;
    store.db.close();
    const reports = refresh.sources.flatMap((s) => (s.state === "done" ? [s.report] : []));
    return {
      label, companies: companies.length, wallS,
      checkS: unscaled(checked - at(refresh.startedAt)),
      textsS: unscaled(at(texts.finished) - at(texts.startedAt)),
      gapS: unscaled(at(scoring.startedAt) - checked),
      scoringS: unscaled(at(scoring.finished?.at) - at(scoring.startedAt)),
      checked: refresh.sources.filter((s) => s.source.startsWith("company:")).length,
      errors: reports.filter((r) => r.outcome === "error").length,
      timedOut: reports.filter((r) => r.outcome === "error" && /took too long/.test(r.error)).length,
      stored, browsersMax: counts.browsersMax, perHostMax: counts.perHostMax, plainJobPages: counts.plainJobPages,
    };
  } finally {
    console.log = log;
    console.error = err;
    api.close();
    cleanup();
  }
}

const { values } = parseArgs({
  options: {
    runs: { type: "string", default: "5" }, scale: { type: "string", default: "0.2" }, label: { type: "string", default: "run" },
    companies: { type: "string", default: String(OWNER.length) }, linkedin: { type: "string", default: "on" }, seed: { type: "string", default: "1" },
  },
});
const scale = Number(values.scale);
const companies = companiesFor(Number(values.companies), Number(values.seed));
const runs: Run[] = [];
for (let i = 0; i < Number(values.runs); i++) {
  const run = await once(values.label, scale, companies, values.linkedin === "on");
  runs.push(run);
  console.log(JSON.stringify(run));
}
const walls = runs.map((r) => r.wallS).sort((a, b) => a - b);
const median = walls[Math.floor(walls.length / 2)]!;
const m = (s: number) => `${Math.floor(s / 60)}m${String(Math.round(s % 60)).padStart(2, "0")}s`;
console.log(`${values.label}: ${companies.length} companies, wall median ${m(median)} (range ${m(walls[0]!)} to ${m(walls.at(-1)!)}), ${runs.length} runs at scale ${scale}`);
