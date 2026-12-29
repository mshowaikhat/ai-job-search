// Counts the LinkedIn requests a "Find new jobs" press sends, without LinkedIn. It runs the app's own check (api.ts run
// loop, run.ts planRefresh, refresh.ts refreshAll, linkedin.ts runLinkedInSearch and readCompanyOnLinkedIn at the real
// pace, and the posting-text step) against a workspace whose linkedin-search CLI is test/fake_linkedin_cli.ts, which
// answers from a corpus of stored cards (scripts/linkedin_corpus.ts, LINKEDIN_CORPUS). The followed companies' careers
// pages are fakes that take about as long as real ones: a job system's reader READER_S, a list page and its job pages
// the times below. Nothing reaches LinkedIn, a careers site or an AI.
//
//   bun scripts/linkedin_harness.ts [--corpus <folder>] [--scenarios first,repeat,days3,role,looknow] [--latency 2.3]
//                                   [--companies <n>] [--roles <n>] [--add-role "Data Engineer"] [--look-after 30]
//                                   [--judge <verdicts.tsv>] [--gap <s>]
//
// Scenarios, each from the store the first run leaves:
// - first:   a store with every company's careers page found and nothing checked yet.
// - repeat:  the same press 30 minutes later.
// - days3:   the same press 3 days later; every card is 3 days older.
// - role:    30 minutes later, with one more role (--add-role).
// - looknow: 30 minutes later, the first followed company's "Look now" pressed --look-after seconds into the check.
//
// For each it prints the searches the press plans, the requests by kind (role search pages, company search pages and
// company page reads for a LinkedIn id, posting texts), the starts per minute (the busiest minute and the mean), the search pages sent after the check ended (a
// company past its minute still sends its queued searches), and the wall time of the check, of its careers part (the first
// company read's start to the last one's end) and of the text step. --latency is how long one fake request takes.
// It also prints the requests the app counted itself, the careers job pages the companies opened, the shortest time
// between two LinkedIn starts, and, with --judge, what a title judge that answers from a file of verdicts (tab-separated,
// with `title` and `verdict` columns, keep or drop; a title the file lacks is kept, as the real judge's "unsure" is) was
// asked, and the widest window the added role and the other roles were searched over. The careers part is timed by the
// company runs; an app whose run ends with its careers read, LinkedIn's jobs joining it later, leaves the wait for
// LinkedIn out of it.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { createApi, type Status } from "../server/api.ts";
import { loadCompanies, type Company } from "../server/companies.ts";
import { copyStore, open, setCompanySource, setReadRung, type JobInput, type Store } from "../server/db/index.ts";
import type { Method } from "../server/discover/ats.ts";
import { SLOW_ERROR } from "../server/discover/failure.ts";
import { liveFetcher } from "../server/enrich.ts";
import type { Proc, Runner } from "../server/fetch/ladder.ts";
import { companySearches, LINKEDIN, linkedinQueue, linkedinSearches } from "../server/linkedin.ts";
import { loadPreferences, type Preferences } from "../server/prefs.ts";
import { searchRoles } from "../server/relevance.ts";
import { ladderFor, planRefresh, type CheckIo } from "../server/run.ts";
import { linkedinFor } from "../server/source_choice.ts";
import type { TitleJudge } from "../server/titles/judge.ts";
import { workspace, type Workspace } from "../server/workspace.ts";
import { PYTHON } from "../server/python.ts";
import { FAKE_SETTINGS, REQUEST_LOG, type FakeSettings, type RequestLine } from "../test/fake_linkedin_cli.ts";
import { fakeDeps } from "./fixture_workspace.ts";
import { CORPUS, corpusFiles, loadCareers, type Careers, type CareersJob } from "./linkedin_corpus.ts";

export const SCENARIOS = ["first", "repeat", "days3", "role", "looknow"] as const;
export type Scenario = (typeof SCENARIOS)[number];

// Careers pages, measured on the owner's press (scripts/measure_check.ts): a reader 8 to 11 s. A list page and a job page
// take these through a plain request and through the browser.
const READER_S = 9;
const LIST_S = { plain: 3, browser: 8 };
const JOB_PAGE_S = { plain: 1, browser: 3 };
// Once the check says it is done, its requests have ended when none is open and none has started for this long.
const QUIET_MS = 6000;
const HALF_HOUR = 30;
const DAY = 24 * 60;
const LATER: Record<Exclude<Scenario, "first">, { minutes: number; offsetDays: number }> = {
  repeat: { minutes: HALF_HOUR, offsetDays: 0 }, days3: { minutes: 3 * DAY, offsetDays: 3 }, role: { minutes: HALF_HOUR, offsetDays: 0 }, looknow: { minutes: HALF_HOUR, offsetDays: 0 },
};

export type HarnessOptions = {
  corpus: string; latencyS: number; companies?: number; roles?: number; addRole: string; lookAfterS: number; quiet?: boolean;
  // Title verdicts by title: with them the press has an AI chosen, and its title step asks a judge that answers from here.
  judge?: ReadonlyMap<string, "keep" | "drop">;
  // The time between LinkedIn's requests, in place of the app's own (linkedin.ts GAP_MS): a test that counts requests
  // sets 0 so as not to wait them out. Every time the harness reports is then this pace's, not the app's.
  gapS?: number;
};

export type Report = {
  scenario: Scenario;
  planned: { role: number; company: number };
  searches: { role: number; company: number };
  requests: { role: number; company: number; detail: number; total: number };
  // The requests the app counted itself (db linkedin_requests), all days and kinds; null where it keeps no count.
  counted: number | null;
  // The most requests started within one minute, of every kind and of searches alone, and the mean over the press.
  startsPerMinute: { busiest: number; busiestSearches: number; mean: number };
  // Search pages started after the check ended: a company read past its minute still sends what it queued.
  afterCheck: number;
  // The shortest time between two LinkedIn request starts, in seconds.
  minGapS: number | null;
  // Careers job pages opened (a page read twice, by a plain request and then the browser, counts twice).
  jobPages: number;
  checkS: number;
  careersS: number;
  textsS: number;
  companiesChecked: number;
  companiesTooLong: number;
  lookNow: string | null;
  // With --judge: the titles put to it, and of them the ones the file kept, dropped, and did not hold (kept).
  judged: { asked: number; keep: number; drop: number; unknown: number } | null;
  // The widest window, in days, the --add-role searches and the other role searches were sent with; null for none sent.
  windowDays: { added: number | null; others: number | null };
};

const FILLER = "The team builds and runs the services behind the product and owns its work in production. ".repeat(6);
const html = (body: string) => `<html><body><main><p>${FILLER}</p>${body}</main></body></html>`;
const text = (j: CareersJob) => j.description ?? `${j.title}. ${FILLER}`;
const sleep = (s: number) => Bun.sleep(s * 1000);

// The careers pages of the corpus as an offline web: each list page links its jobs, each job page holds its text.
function careersWeb(careers: readonly Careers[], opened: { jobPages: number }): Runner {
  const lists = new Map(careers.flatMap((c) => (c.kind === "list" && c.url ? [[c.url, c.jobs] as const] : [])));
  const jobs = new Map(careers.flatMap((c) => c.jobs.map((j) => [j.url, j] as const)));
  const page = (url: string): { s: typeof LIST_S; html: string } | null => {
    const list = lists.get(url);
    if (list) return { s: LIST_S, html: html(list.map((j) => `<a href="${j.url}">${j.title}</a>`).join("\n")) };
    const job = jobs.get(url);
    return job ? { s: JOB_PAGE_S, html: html(`<h1>${job.title}</h1><p>${text(job)}</p>`) } : null;
  };
  const ok = (data: object): Proc => ({ code: 0, stdout: JSON.stringify({ success: true, data, error: null }), stderr: "" });
  const current = new Map<string, string>();
  return {
    async exec(cmd) {
      if (cmd[0] === PYTHON) return { code: 0, stdout: "ALLOWED", stderr: "" };
      const session = cmd[cmd.indexOf("--session") + 1] ?? "";
      if (cmd.includes("open")) {
        const url = cmd.at(-1)!;
        current.set(session, url);
        if (jobs.has(url)) opened.jobPages++;
        await sleep(page(url)?.s.browser ?? 0);
        return ok({ url });
      }
      if (cmd.includes("eval")) {
        const url = current.get(session) ?? "";
        const found = page(url);
        if (!found) return { code: 1, stdout: JSON.stringify({ success: false, error: "net::ERR_NAME_NOT_RESOLVED" }), stderr: "" };
        return ok({ result: JSON.stringify({ url, status: 200, html: found.html }) });
      }
      if (cmd.includes("close")) current.delete(session);
      return ok({});
    },
    async http(url) {
      const found = page(url);
      if (!found) return { status: 404, finalUrl: url, html: "<html>Not found</html>" };
      if (jobs.has(url)) opened.jobPages++;
      await sleep(found.s.plain);
      return { status: 200, finalUrl: url, html: found.html };
    },
    daemonPid: () => null,
  };
}

function careersReaders(careers: readonly Careers[]): CheckIo["readReader"] {
  const byUrl = new Map(careers.flatMap((c) => (c.kind === "reader" && c.url ? [[c.url, c] as const] : [])));
  return async (method) => {
    await sleep(READER_S);
    const c = byUrl.get(method.url);
    if (!c) return { kind: "error", message: `no board at ${method.url}` };
    return { kind: "ok", postings: c.jobs.map((j): JobInput => ({ source: "ats-search", url: j.url, title: j.title, company: c.name, location: j.location, description: text(j) })) };
  };
}

// The workspace a scenario runs in: the corpus's preferences and follow list (cut to --companies and --roles), the fake
// CLI where the app looks for linkedin-search, and the store `from` left, or one with every careers page found.
function makeWorkspace(o: HarnessOptions, careers: readonly Careers[], { from, addRole = false, offsetDays = 0 }: { from?: string; addRole?: boolean; offsetDays?: number }): Workspace {
  const repo = mkdtempSync(join(tmpdir(), "ksa-linkedin-harness-"));
  const ws = workspace(repo);
  mkdirSync(join(repo, "profile"), { recursive: true });
  const files = corpusFiles(o.corpus);
  const prefs = JSON.parse(readFileSync(files.prefs, "utf8")) as { roles: string[]; scoring?: object };
  if (o.roles !== undefined) prefs.roles = prefs.roles.slice(0, o.roles);
  if (addRole) prefs.roles.push(o.addRole);
  // The title step asks only when an AI is chosen; scoring itself stays a fake that scores nothing.
  if (o.judge) prefs.scoring = { runtime: "claude", model: "harness", effort: null, auto: false };
  writeFileSync(ws.prefs, JSON.stringify(prefs, null, 2));
  const followed = JSON.parse(readFileSync(files.companies, "utf8")) as unknown[];
  writeFileSync(ws.companies, JSON.stringify(o.companies === undefined ? followed : followed.slice(0, o.companies), null, 2));
  const cli = join(repo, ".agents", "skills", LINKEDIN, "cli", "src");
  mkdirSync(cli, { recursive: true });
  const fake = resolve(import.meta.dir, "..", "test", "fake_linkedin_cli.ts").replaceAll("\\", "/");
  writeFileSync(join(cli, "cli.ts"), `import { main } from "${fake}";\nprocess.exit(await main(process.argv.slice(2)));\n`);
  const settings: FakeSettings = { corpus: resolve(o.corpus), latencyS: o.latencyS, offsetDays };
  writeFileSync(join(repo, FAKE_SETTINGS), JSON.stringify(settings));
  if (from) {
    copyStore(from, ws.db);
    return ws;
  }
  const store = open(ws.db, repo);
  for (const c of careers) {
    const method: Method = c.kind === "reader" ? { kind: "reader", vendor: c.vendor!, board: c.board!, url: c.url! } : c.kind === "list" ? { kind: "list", url: c.url!, vendor: c.vendor } : { kind: "none" };
    setCompanySource(store, c.name, { startUrl: c.startUrl, method, trail: [] });
    if (c.rung) setReadRung(store, c.name, c.rung);
  }
  store.db.close();
  return ws;
}

// The store as it would be `minutes` later: every time it holds of a check or a job moves back.
function age(dbPath: string, minutes: number): void {
  const store = open(dbPath);
  const back = (table: string, cols: string[]) =>
    store.db.exec(`UPDATE ${table} SET ${cols.map((c) => `${c} = strftime('%Y-%m-%dT%H:%M:%fZ', ${c}, '-${minutes} minutes')`).join(", ")}`);
  back("source_runs", ["started_at", "finished_at"]);
  back("held_back", ["at"]);
  back("jobs", ["first_seen", "last_seen"]);
  if (has(store, "linkedin_searches")) back("linkedin_searches", ["last_ok"]);
  store.db.close();
}

function readLog(repo: string): RequestLine[] {
  const path = join(repo, REQUEST_LOG);
  return existsSync(path) ? readFileSync(path, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as RequestLine) : [];
}

// Waits until no fake request is open and none has started for QUIET_MS.
async function drained(repo: string): Promise<void> {
  for (;;) {
    const log = readLog(repo);
    const open = log.filter((l) => l.at === "start").length - log.filter((l) => l.at === "end").length;
    const last = Math.max(0, ...log.map((l) => l.t));
    if (open === 0 && Date.now() - last > QUIET_MS) return;
    await Bun.sleep(500);
  }
}

// A title judge that answers from the file's verdicts and keeps a title the file lacks.
function fileJudge(verdicts: ReadonlyMap<string, "keep" | "drop">, tally: NonNullable<Report["judged"]>): TitleJudge {
  return async ({ titles }) => ({
    verdicts: titles.map((t) => {
      const v = verdicts.get(t);
      tally.asked++;
      tally[v ?? "unknown"]++;
      return v ?? "keep";
    }),
    usage: null,
  });
}

export function readVerdicts(path: string): Map<string, "keep" | "drop"> {
  const rows = readFileSync(path, "utf8").split(/\r?\n/).filter(Boolean).map((l) => l.split("\t"));
  const head = rows.shift() ?? [];
  const [title, verdict] = [head.indexOf("title"), head.indexOf("verdict")];
  if (title < 0 || verdict < 0) throw new Error(`${path}: needs a title and a verdict column`);
  return new Map(rows.flatMap((r) => (r[verdict] === "keep" || r[verdict] === "drop" ? [[r[title]!, r[verdict]] as const] : [])));
}

// The LinkedIn requests the app counted itself (db linkedin_requests), all days and kinds; null for a copy of the app
// that keeps no count.
const has = (store: Store, table: string): boolean =>
  store.db.query<{ n: number }, [string]>("SELECT count(*) AS n FROM sqlite_master WHERE name = ?").get(table)!.n > 0;

function counted(store: Store): number | null {
  return has(store, "linkedin_requests") ? (store.db.query<{ sent: number | null }, []>("SELECT sum(sent) AS sent FROM linkedin_requests").get()!.sent ?? 0) : null;
}

// The busiest minute: the most starts within 60 s of one another.
function busiest(times: readonly number[]): number {
  let most = 0;
  for (let a = 0, b = 0; b < times.length; b++) {
    while (times[b]! - times[a]! >= 60_000) a++;
    most = Math.max(most, b - a + 1);
  }
  return most;
}

// A company with its LinkedIn page stored is searched by its id, which the fake gives every page.
export function planned(prefs: Preferences, followed: readonly Company[]): Report["planned"] {
  const read = linkedinFor(prefs.linkedin) ? followed.filter((c) => !c.linkedinOff) : [];
  return {
    role: linkedinSearches(prefs.linkedin, searchRoles(prefs)).length,
    company: read.reduce((n, c) => n + companySearches(prefs.linkedin, c, c.linkedinUrl ? "planned" : null).length, 0),
  };
}

async function runScenario(scenario: Scenario, o: HarnessOptions, careers: readonly Careers[], ws: Workspace): Promise<Report> {
  const prefs = loadPreferences(ws.prefs);
  if (!prefs.ok) throw new Error(`cannot use the corpus preferences:\n${prefs.errors.join("\n")}`);
  const loaded = loadCompanies(ws.companies, "followed");
  if (!loaded.ok) throw new Error(loaded.errors.join("\n"));
  const before = open(ws.db, ws.repo);
  const countedBefore = counted(before);
  before.db.close();
  const opened = { jobPages: 0 };
  const runner = careersWeb(careers, opened);
  const gap = o.gapS === undefined ? undefined : o.gapS * 1000;
  const io: CheckIo = { readReader: careersReaders(careers), ...(gap !== undefined && { gap }) };
  // The posting texts wait in the same queue (the same file), at the same gap.
  const queueStore = gap === undefined ? null : open(ws.db, ws.repo);
  const texts = queueStore && gap !== undefined ? linkedinQueue(queueStore, { gap }) : null;
  const judged = o.judge ? { asked: 0, keep: 0, drop: 0, unknown: 0 } : null;
  const api = createApi(ws, {
    ...fakeDeps(),
    ...(o.judge && judged && { judgeTitles: fileJudge(o.judge, judged) }),
    plan: (w, only, since) => planRefresh(w, { only, since, runner, io }),
    texts: (w, p) => {
      const fetch = liveFetcher(w.repo, ladderFor(p.browser, runner), { linkedin: true });
      return (job, pace) => fetch(job, texts ?? pace);
    },
    score: async () => ({ runtime: null, report: { outcome: "not_chosen" } }),
  });
  const said = [console.log, console.error] as const;
  if (o.quiet !== false) console.log = console.error = () => {};
  const started = Date.now();
  let lookNow: string | null = null;
  let status: Status;
  try {
    await api.routes.request("/refresh", { method: "POST" });
    const look = scenario === "looknow" ? loaded.companies[0]!.name : null;
    for (;;) {
      await Bun.sleep(250);
      if (look && lookNow === null && Date.now() - started >= o.lookAfterS * 1000) {
        const r = await api.routes.request("/refresh", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ company: look }) });
        const run = (await r.json()) as { id: number; startedAt: string };
        lookNow = `answered ${r.status} with run ${run.id} (the running check: ${run.startedAt === status!.refresh?.startedAt})`;
      }
      status = (await (await api.routes.request("/status")).json()) as Status;
      if (status.activity.phase === "done") break;
    }
    await drained(ws.repo);
  } finally {
    [console.log, console.error] = said;
    api.close();
    queueStore?.db.close();
  }
  const at = (iso: string | null | undefined) => (iso ? Date.parse(iso) : NaN);
  const refresh = status.refresh!;
  const checkEnd = at(refresh.finished?.at);
  const store = open(ws.db, ws.repo);
  const runs = store.db
    .query<{ s: string; f: string; error: string | null; how: string | null }, [string]>(
      "SELECT started_at AS s, finished_at AS f, error, how FROM source_runs WHERE source LIKE 'company:%' AND started_at >= ?",
    )
    .all(new Date(started).toISOString());
  const countedAfter = counted(store);
  store.db.close();
  // A careers read past its minute says "took too long" on its run, or, when LinkedIn's jobs came in after it, on the
  // run's LinkedIn note.
  const tooLong = (r: (typeof runs)[number]) =>
    [r.error, r.how ? (JSON.parse(r.how) as { linkedin?: { careers: string | null } }).linkedin?.careers : null].some((e) => e?.startsWith(SLOW_ERROR));
  const roles = new Set(searchRoles(prefs.prefs));
  const starts = readLog(ws.repo).filter((l) => l.at === "start" && l.t >= started);
  const searches = starts.filter((l) => l.kind === "search");
  const isRole = (l: RequestLine) => l.companyId == null && (l.keywords == null || roles.has(l.keywords));
  const lookups = starts.filter((l) => l.kind === "company").length;
  const times = starts.map((l) => l.t).sort((a, b) => a - b);
  const gaps = times.slice(1).map((t, i) => t - times[i]!);
  const spanMin = times.length > 1 ? (times.at(-1)! - times[0]!) / 60_000 : 1;
  const count = (ls: RequestLine[]) => ({ role: ls.filter(isRole).length, company: ls.filter((l) => !isRole(l)).length });
  const pages = count(searches);
  const detail = starts.filter((l) => l.kind === "detail").length;
  const round = (n: number) => Math.round(n * 10) / 10;
  const widest = (ls: RequestLine[]) => (ls.length ? round(Math.max(...ls.map((l) => l.jobage ?? 0))) : null);
  const roleSearches = searches.filter(isRole);
  return {
    scenario,
    planned: planned(prefs.prefs, loaded.companies),
    searches: count(searches.filter((l) => l.page === 1)),
    requests: { ...pages, company: pages.company + lookups, detail, total: starts.length },
    counted: countedAfter === null ? null : countedAfter - (countedBefore ?? 0),
    startsPerMinute: { busiest: busiest(times), busiestSearches: busiest(searches.map((l) => l.t).sort((a, b) => a - b)), mean: round(starts.length / Math.max(spanMin, 1 / 60)) },
    afterCheck: searches.filter((l) => l.t > checkEnd).length,
    minGapS: gaps.length ? round(Math.min(...gaps) / 1000) : null,
    jobPages: opened.jobPages,
    checkS: round((checkEnd - at(refresh.startedAt)) / 1000),
    careersS: runs.length ? round((Math.max(...runs.map((r) => at(r.f))) - Math.min(...runs.map((r) => at(r.s)))) / 1000) : 0,
    textsS: round((at(status.texts?.finished) - at(status.texts?.startedAt)) / 1000) || 0,
    companiesChecked: runs.length,
    companiesTooLong: runs.filter(tooLong).length,
    lookNow,
    judged,
    windowDays: { added: widest(roleSearches.filter((l) => l.keywords === o.addRole)), others: widest(roleSearches.filter((l) => l.keywords !== o.addRole)) },
  };
}

// Runs the first press, then each later scenario from a copy of the store it left. Each workspace is removed after.
export async function runHarness(scenarios: readonly Scenario[], o: HarnessOptions, onReport: (r: Report) => void = () => {}): Promise<Report[]> {
  const careers = loadCareers(o.corpus);
  const reports: Report[] = [];
  const first = makeWorkspace(o, careers, {});
  const keep = mkdtempSync(join(tmpdir(), "ksa-linkedin-harness-db-"));
  try {
    const r = await runScenario("first", o, careers, first);
    if (scenarios.includes("first")) (reports.push(r), onReport(r));
    copyStore(first.db, join(keep, "jobs.db"));
    for (const scenario of scenarios) {
      if (scenario === "first") continue;
      const { minutes, offsetDays } = LATER[scenario];
      const ws = makeWorkspace(o, careers, { from: join(keep, "jobs.db"), addRole: scenario === "role", offsetDays });
      try {
        age(ws.db, minutes);
        const later = await runScenario(scenario, o, careers, ws);
        reports.push(later);
        onReport(later);
      } finally {
        rmSync(ws.repo, { recursive: true, force: true });
      }
    }
  } finally {
    rmSync(first.repo, { recursive: true, force: true });
    rmSync(keep, { recursive: true, force: true });
  }
  return reports;
}

export function table(reports: readonly Report[]): string {
  const rows = reports.map((r) =>
    `| ${r.scenario} | ${r.planned.role} / ${r.planned.company} | ${r.searches.role} / ${r.searches.company} | ${r.requests.role} | ${r.requests.company} | ${r.requests.detail} | ${r.requests.total} | ${r.counted ?? "-"} | ${r.startsPerMinute.busiest} / ${r.startsPerMinute.busiestSearches} / ${r.startsPerMinute.mean} | ${r.minGapS ?? "-"} | ${r.afterCheck} | ${r.checkS} | ${r.careersS} | ${r.textsS} | ${r.companiesTooLong} of ${r.companiesChecked} | ${r.jobPages} | ${r.windowDays.added ?? "-"} / ${r.windowDays.others ?? "-"} |`);
  return [
    "| Scenario | Planned searches role / company | Searches run | Role pages | Company pages | Texts | Requests | Counted by the app | Starts a minute: busiest, busiest of searches, mean | Shortest gap s | Search pages after the check | Check s | Careers s | Texts s | Companies past their minute | Careers job pages | Window d: added role / other roles |",
    "|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|",
    ...rows,
  ].join("\n");
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      corpus: { type: "string", default: CORPUS }, scenarios: { type: "string", default: SCENARIOS.join(",") }, latency: { type: "string", default: "2.3" },
      companies: { type: "string" }, roles: { type: "string" }, "add-role": { type: "string", default: "Data Engineer" }, "look-after": { type: "string", default: "30" },
      verbose: { type: "boolean", default: false }, judge: { type: "string" }, gap: { type: "string" },
    },
  });
  if (!values.corpus || !existsSync(values.corpus)) throw new Error("no corpus: set LINKEDIN_CORPUS or pass --corpus (scripts/linkedin_corpus.ts builds one)");
  const scenarios = values.scenarios.split(",").map((s) => s.trim()) as Scenario[];
  const bad = scenarios.filter((s) => !SCENARIOS.includes(s));
  if (bad.length) throw new Error(`unknown scenario ${bad.join(", ")}; one of ${SCENARIOS.join(", ")}`);
  const reports = await runHarness(scenarios, {
    corpus: values.corpus, latencyS: Number(values.latency), addRole: values["add-role"], lookAfterS: Number(values["look-after"]), quiet: !values.verbose,
    ...(values.companies && { companies: Number(values.companies) }), ...(values.roles && { roles: Number(values.roles) }),
    ...(values.judge && { judge: readVerdicts(values.judge) }),
    ...(values.gap && { gapS: Number(values.gap) }),
  }, (r) => console.log(JSON.stringify(r)));
  console.log(table(reports));
}
