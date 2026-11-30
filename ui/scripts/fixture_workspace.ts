// A made-up user in a temp folder, for tests, shots.ts, impeccable.ts and
// live_check.ts: the real profile is never read or written. Its sources and
// discovery are fakes, so nothing reaches the network.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApi, type ApiDeps } from "../server/api.ts";
import { createApp } from "../server/app.ts";
import { finishRun, open, startRun, upsertJob, type JobInput } from "../server/db/index.ts";
import type { Discovery } from "../server/discover/discover.ts";
import { loadPreferences } from "../server/prefs.ts";
import type { Source } from "../server/refresh.ts";
import { workspace, type Workspace } from "../server/workspace.ts";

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
};

export function fixtureWorkspace({ jobs = 0, ranHoursAgo, followed = [FIXTURE_COMPANY] }: FixtureOptions = {}): { ws: Workspace; cleanup(): void } {
  const repo = mkdtempSync(join(tmpdir(), "ksa-fixture-"));
  const ws = workspace(repo);
  mkdirSync(join(repo, "profile"), { recursive: true });
  writeFileSync(ws.companies, JSON.stringify(followed, null, 2) + "\n");
  writeFileSync(ws.prefs, JSON.stringify({ schedule: { cadence: "weekdays", time: "18:00", notify: true } }, null, 2) + "\n");
  const store = open(ws.db, repo);
  for (let n = 1; n <= jobs; n++) upsertJob(store, fixtureJob(n));
  if (ranHoursAgo !== undefined) {
    const id = startRun(store, "company:Example Co");
    finishRun(store, id, { outcome: "ok", fetched: jobs, new: jobs, merged: 0, hidden: 0 });
    const at = new Date(Date.now() - ranHoursAgo * 3_600_000).toISOString();
    store.db.query("UPDATE source_runs SET started_at = ?, finished_at = ? WHERE id = ?").run(at, at, id);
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
  const api = createApi(fixture.ws, fakeDeps(sources));
  const server = Bun.serve({ port: 0, fetch: createApp({ api: api.routes }).fetch });
  return {
    ws: fixture.ws,
    base: server.url.origin,
    stop() {
      server.stop(true);
      api.close();
      fixture.cleanup();
    },
  };
}

export function fakeDeps(sources: (ws: Workspace) => Source[] = () => []): ApiDeps {
  return {
    plan(ws) {
      const prefs = loadPreferences(ws.prefs);
      if (!prefs.ok) throw new Error(prefs.errors.join("\n"));
      return { store: open(ws.db, ws.repo), prefs: prefs.prefs, sources: sources(ws) };
    },
    discover: fakeDiscover,
    suggest: async () => [{ name: "Sample Bank", careersUrl: "https://careers.example.org", open: 4, matches: 2, checkedAt: new Date().toISOString() }],
    // An installed task that runs in five hours.
    nextRun: async () => new Date(Date.now() + 5 * 3_600_000).toISOString(),
    // Never a paid runtime: every waiting job is reported unscored.
    score: async () => ({ runtime: null, report: { outcome: "error", error: "no scoring in fixtures" } }),
  };
}
