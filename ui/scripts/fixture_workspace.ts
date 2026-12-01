// A made-up user in a temp folder, for tests, shots.ts, impeccable.ts and
// live_check.ts: the real profile is never read or written. Its sources and
// discovery are fakes, so nothing reaches the network.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApi, type ApiDeps } from "../server/api.ts";
import { createApp } from "../server/app.ts";
import { finishRun, open, setCompanySource, startRun, upsertJob, type JobInput, type Store } from "../server/db/index.ts";
import type { Method } from "../server/discover/ats.ts";
import { sourceName } from "../server/discover/company.ts";
import type { Discovery } from "../server/discover/discover.ts";
import { loadPreferences } from "../server/prefs.ts";
import type { Source } from "../server/refresh.ts";
import { workspace, type Workspace } from "../server/workspace.ts";
import { csvSafe, TRACKER_HEADER } from "./tracker_write.ts";

export const FIXTURE_COMPANY = { name: "Example Co", careers_url: "https://jobs.example.com/careers" };

export const fixtureJob = (n: number): JobInput => ({
  source: "company:Example Co",
  url: `https://jobs.example.com/careers/${n}`,
  company: "Example Co",
  title: `Data Analyst ${n}`,
  location: "Riyadh, Saudi Arabia",
});

export type FixtureOptions = {
  // Jobs stored as new.
  jobs?: number;
  // Hours since the last finished run; none when absent.
  ranHoursAgo?: number;
  followed?: unknown[];
  // What Suggest companies returns; three made-up companies when absent.
  suggestions?: { name: string; careersUrl: string | null; open: number; matches: number }[];
  // A server that never answers /api (the UI's loading state) or answers it with a failure (its error state).
  api?: "hang" | "fail";
  // Each named company's reads, oldest first, a day apart, the last one `ranHoursAgo` (default 1) hours ago: a number
  // is a read that listed that many jobs, "error" one that failed. Given, it replaces the one Example Co run.
  history?: Record<string, (number | "error")[]>;
  // How discovery found each named company, as the Companies screen names its source.
  found?: Record<string, Method>;
  // Rows of job_search_tracker.csv, dated relative to today so a 30-day-quiet row stays quiet; none when absent.
  tracker?: FixtureApplication[];
};

// One tracker row. `daysAgo` is its date column; `noteDaysAgo` adds a dated note that many days back; `deadlineIn` sets
// its deadline that many days ahead (negative for a passed one).
export type FixtureApplication = { company: string; role: string; status: string; daysAgo: number; noteDaysAgo?: number; deadlineIn?: number };

const isoDaysFrom = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);

export function trackerCsv(rows: FixtureApplication[]): string {
  const lines = rows.map((r) => {
    const values: Record<string, string> = {
      date: isoDaysFrom(-r.daysAgo),
      company: r.company,
      role: r.role,
      status: r.status,
      notes: r.noteDaysAgo === undefined ? "" : `${isoDaysFrom(-r.noteDaysAgo)} recruiter replied`,
      deadline: r.deadlineIn === undefined ? "" : isoDaysFrom(r.deadlineIn),
    };
    return TRACKER_HEADER.map((h) => csvSafe(values[h] ?? "")).join(",");
  });
  return [TRACKER_HEADER.join(","), ...lines].join("\n") + "\n";
}

const HOUR_MS = 3_600_000;

function backdate(store: Store, id: number, hoursAgo: number) {
  const at = new Date(Date.now() - hoursAgo * HOUR_MS).toISOString();
  store.db.query("UPDATE source_runs SET started_at = ?, finished_at = ? WHERE id = ?").run(at, at, id);
}

export function fixtureWorkspace({ jobs = 0, ranHoursAgo, followed = [FIXTURE_COMPANY], history, found = {}, tracker }: FixtureOptions = {}): { ws: Workspace; cleanup(): void } {
  const repo = mkdtempSync(join(tmpdir(), "ksa-fixture-"));
  const ws = workspace(repo);
  mkdirSync(join(repo, "profile"), { recursive: true });
  if (tracker) writeFileSync(join(repo, "job_search_tracker.csv"), trackerCsv(tracker));
  writeFileSync(ws.companies, JSON.stringify(followed, null, 2) + "\n");
  writeFileSync(ws.prefs, JSON.stringify({ schedule: { cadence: "weekdays", time: "18:00", notify: true } }, null, 2) + "\n");
  const store = open(ws.db, repo);
  for (let n = 1; n <= jobs; n++) upsertJob(store, fixtureJob(n));
  if (history) {
    for (const [company, reads] of Object.entries(history)) {
      reads.forEach((read, i) => {
        const id = startRun(store, sourceName(company));
        finishRun(store, id, read === "error" ? { outcome: "error", error: "timed out after 120s" } : { outcome: "ok", fetched: read, new: 0, merged: read, hidden: 0 });
        backdate(store, id, (ranHoursAgo ?? 1) + (reads.length - 1 - i) * 24);
      });
    }
  } else if (ranHoursAgo !== undefined) {
    const id = startRun(store, "company:Example Co");
    finishRun(store, id, { outcome: "ok", fetched: jobs, new: jobs, merged: 0, hidden: 0 });
    backdate(store, id, ranHoursAgo);
  }
  for (const [company, method] of Object.entries(found)) {
    const url = (followed as { name?: string; careers_url: string }[]).find((c) => c.name === company)!.careers_url;
    setCompanySource(store, company, { startUrl: url, method, trail: [] });
  }
  store.db.close();
  return { ws, cleanup: () => rmSync(repo, { recursive: true, force: true }) };
}

const slug = (name: string) => name.toLowerCase().replace(/\s+/g, "-");

// Discovery that finds a Greenhouse board for any name and a job list at any link.
export const fakeDiscover: ApiDeps["discover"] = async (start): Promise<Discovery> =>
  "url" in start
    ? { method: { kind: "list", url: start.url, vendor: null }, trail: [{ url: start.url, depth: 0, result: "ok", jobLinks: 3 }] }
    : {
        method: { kind: "reader", vendor: "greenhouse", board: slug(start.name), url: `https://job-boards.greenhouse.io/${slug(start.name)}` },
        trail: [{ url: `${start.name} careers`, depth: 0, result: "search", note: "1 results" }],
      };

// The built UI and the API over a fixture workspace, on a free port.
export function serveFixture(options: FixtureOptions = {}, sources?: (ws: Workspace) => Source[]) {
  const fixture = fixtureWorkspace(options);
  const api = createApi(fixture.ws, fakeDeps(sources, options.suggestions));
  const app = createApp({ api: api.routes });
  const hung = new Set<() => void>();
  const fetch = (req: Request) => {
    if (!options.api || !new URL(req.url).pathname.startsWith("/api/")) return app.fetch(req);
    if (options.api === "fail") return new Response("unavailable", { status: 503 });
    return new Promise<Response>((resolve) => hung.add(() => resolve(new Response(null, { status: 503 }))));
  };
  const server = Bun.serve({ port: 0, idleTimeout: 0, fetch });
  return {
    ws: fixture.ws,
    base: server.url.origin,
    stop() {
      for (const end of hung) end();
      server.stop(true);
      api.close();
      fixture.cleanup();
    },
  };
}

export const FIXTURE_SUGGESTIONS = [
  { name: "Sample Bank", careersUrl: "https://careers.example.org", open: 4, matches: 2 },
  { name: "مثال القابضة", careersUrl: "https://jobs.example.net", open: 12, matches: 5 },
  { name: "Example Logistics", careersUrl: null, open: 3, matches: 1 },
];

export function fakeDeps(sources: (ws: Workspace) => Source[] = () => [], suggestions = FIXTURE_SUGGESTIONS): ApiDeps {
  return {
    plan(ws, only) {
      const prefs = loadPreferences(ws.prefs);
      if (!prefs.ok) throw new Error(prefs.errors.join("\n"));
      return { store: open(ws.db, ws.repo), prefs: prefs.prefs, sources: sources(ws).filter((s) => !only || s.name === only) };
    },
    discover: fakeDiscover,
    suggest: async () => suggestions.map((s) => ({ ...s, checkedAt: new Date().toISOString() })),
    // An installed task that runs in five hours.
    nextRun: async () => new Date(Date.now() + 5 * 3_600_000).toISOString(),
    // Never a paid runtime: every waiting job is reported unscored.
    score: async () => ({ runtime: null, report: { outcome: "error", error: "no scoring in fixtures" } }),
  };
}
