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
  // What Suggest companies returns; three made-up companies when absent.
  suggestions?: { name: string; careersUrl: string | null; open: number; matches: number }[];
  // A server that never answers /api (the UI's loading state) or answers it with a failure (its error state).
  api?: "hang" | "fail";
};

export function fixtureWorkspace({ jobs = 0, ranHoursAgo, followed = [FIXTURE_COMPANY] }: FixtureOptions = {}): { ws: Workspace; cleanup(): void } {
  const repo = mkdtempSync(join(tmpdir(), "ksa-fixture-"));
  const ws = workspace(repo);
  mkdirSync(join(repo, "profile"), { recursive: true });
  writeFileSync(ws.companies, JSON.stringify(followed, null, 2) + "\n");
  writeFileSync(ws.prefs, JSON.stringify({ schedule: { days: ["sun", "mon", "tue", "wed", "thu"], at: "18:00" } }, null, 2) + "\n");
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
    plan(ws) {
      const prefs = loadPreferences(ws.prefs);
      if (!prefs.ok) throw new Error(prefs.errors.join("\n"));
      return { store: open(ws.db, ws.repo), prefs: prefs.prefs, sources: sources(ws) };
    },
    discover: fakeDiscover,
    suggest: async () => suggestions.map((s) => ({ ...s, checkedAt: new Date().toISOString() })),
  };
}
