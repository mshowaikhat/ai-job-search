// The UI's server API, mounted at /api. State is read and written through the
// existing modules only (db, companies, prefs, refresh, discovery), and every
// change to the user's files reaches open pages over one server-sent event stream.
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { followCompany, loadCompanies } from "./companies.ts";
import { inboxCount, lastCheck, open, setCompanySource, type Store } from "./db/index.ts";
import type { Method } from "./discover/ats.ts";
import { nextStep, type DiscoverStart, type Discovery } from "./discover/discover.ts";
import { runPowerShell } from "./powershell.ts";
import { loadPreferences, type BrowserSettings, type Preferences } from "./prefs.ts";
import { refreshSource, type RunReport } from "./refresh.ts";
import { discoverCompany, findSuggestions, planRefresh, RunError, score, scoreAfterRefresh, type Planned } from "./run.ts";
import { nextRun } from "./schedule.ts";
import type { Suggestion } from "./suggest.ts";
import { watchWorkspace, type Changed } from "./watch.ts";
import type { Workspace } from "./workspace.ts";

export type SourceProgress = { source: string; state: "waiting" | "running" } | { source: string; state: "done"; report: RunReport };

// One refresh, as a snapshot: every event carries the whole run, so a page
// that connects mid-run needs nothing earlier. `ok` is false only when every
// source failed, or the refresh could not start.
export type RefreshRun = {
  id: number;
  startedAt: string;
  sources: SourceProgress[];
  finished: { at: string; ok: boolean; error: string | null } | null;
};

export type LiveEvent = { type: "changed"; what: Changed[] } | { type: "refresh"; run: RefreshRun };

export type Status = {
  followedCompanies: number;
  linkedin: boolean;
  // New jobs that passed the hard filters.
  newJobs: number;
  lastRun: { at: string; ok: boolean } | null;
  // When the installed scheduled task runs next (ISO 8601); null when it is
  // not installed.
  nextRun: string | null;
  // The running refresh, or the last one this server ran.
  refresh: RefreshRun | null;
};

export type CompanySuggestion = Omit<Suggestion, "evidence">;

export type FollowedCompany = { name: string; careersUrl: string; added: boolean; found: Method["kind"] };

// `code` names an error the UI words itself; `error` is the detail for logs.
export type ApiErrorCode = "bad_files" | "not_found" | "bad_request";
export type ApiErrorBody = { error: string; code: ApiErrorCode };

export interface ApiDeps {
  plan(ws: Workspace): Planned;
  discover(start: DiscoverStart, browser: BrowserSettings): Promise<Discovery>;
  suggest(ws: Workspace, prefs: Preferences): Promise<CompanySuggestion[]>;
  // The scheduled task's next run as Windows has it, or null.
  nextRun(): Promise<string | null>;
  // The AI scoring run after a refresh; a fake in tests, which must never pay for one.
  score: typeof score;
}

const SUGGESTIONS_SHOWN = 20;
const PING_MS = 5000;
// Asking Task Scheduler takes about a second, and the page re-reads status on
// every file change during a refresh, so one answer serves a minute.
const NEXT_RUN_TTL_MS = 60_000;

function everyMinute(read: () => Promise<string | null>): () => Promise<string | null> {
  let cached: { at: number; value: Promise<string | null> } | null = null;
  return () => {
    if (!cached || Date.now() - cached.at > NEXT_RUN_TTL_MS) cached = { at: Date.now(), value: read() };
    return cached.value;
  };
}

export const liveDeps: ApiDeps = {
  plan: (ws) => planRefresh(ws),
  discover: discoverCompany,
  // The user's LinkedIn keywords are the roles they look for.
  suggest: async (ws, prefs) =>
    (await findSuggestions(ws, prefs, { roles: prefs.linkedin.keywords, excludeFollowed: true })).suggestions
      .slice(0, SUGGESTIONS_SHOWN)
      .map(({ evidence: _, ...s }) => s),
  // No Task Scheduler (not Windows, or PowerShell failed) reads as not installed.
  nextRun: everyMinute(() => nextRun(runPowerShell).catch(() => null)),
  score,
};

class Refused extends Error {
  constructor(readonly code: ApiErrorCode, message: string, readonly status: 400 | 409 | 422) {
    super(message);
  }
}

const isHttpUrl = (text: string) => URL.canParse(text) && /^https?:$/.test(new URL(text).protocol);

export function createApi(ws: Workspace, deps: ApiDeps = liveDeps) {
  const listeners = new Set<(event: LiveEvent) => void>();
  const publish = (event: LiveEvent) => {
    for (const send of listeners) send(event);
  };
  const stopWatching = watchWorkspace(ws, (what) => publish({ type: "changed", what }));

  // One connection for the server's life. Opening runs the schema, which
  // writes the file; doing it per request would wake the watcher each time.
  let store: Store | null = null;
  const db = () => {
    if (!store) {
      mkdirSync(dirname(ws.db), { recursive: true });
      store = open(ws.db, ws.repo);
    }
    return store;
  };

  const prefs = () => {
    const p = loadPreferences(ws.prefs);
    if (!p.ok) throw new Refused("bad_files", p.errors.join("\n"), 409);
    return p.prefs;
  };
  const followed = () => {
    const c = loadCompanies(ws.companies, "followed");
    if (!c.ok) throw new Refused("bad_files", c.errors.join("\n"), 409);
    return c.companies;
  };

  let runs = 0;
  let refresh: RefreshRun | null = null;
  const update = (next: RefreshRun) => {
    refresh = next;
    publish({ type: "refresh", run: next });
  };

  // Starts a refresh, or returns the one already running.
  function startRefresh(): RefreshRun {
    if (refresh && !refresh.finished) return refresh;
    const base = { id: ++runs, startedAt: new Date().toISOString() };
    let plan: Planned;
    try {
      plan = deps.plan(ws);
    } catch (err) {
      const error = err instanceof RunError ? err.message : String(err);
      update({ ...base, sources: [], finished: { at: new Date().toISOString(), ok: false, error } });
      return refresh!;
    }
    update({ ...base, sources: plan.sources.map((s) => ({ source: s.name, state: "waiting" })), finished: null });
    const started = refresh!;
    void runAll(plan);
    return started;
  }

  async function runAll({ store: runStore, prefs: runPrefs, sources }: Planned) {
    const progress = [...refresh!.sources];
    const set = (i: number, p: SourceProgress) => {
      progress[i] = p;
      update({ ...refresh!, sources: [...progress] });
    };
    let failed = 0;
    let error: string | null = null;
    try {
      for (const [i, source] of sources.entries()) {
        set(i, { source: source.name, state: "running" });
        const report = await refreshSource(runStore, source, runPrefs);
        if (report.outcome === "error") failed++;
        set(i, { source: source.name, state: "done", report });
      }
      // Same rule as `bun run refresh`. The server has no UI language, so summaries are in English.
      if (failed < sources.length) {
        for (const line of await scoreAfterRefresh(runStore, runPrefs, { lang: "en", run: deps.score })) console.log(line);
      }
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    } finally {
      runStore.db.close();
    }
    const ok = error === null && failed < sources.length;
    update({ ...refresh!, finished: { at: new Date().toISOString(), ok, error: error ?? (ok ? null : "every source failed") } });
  }

  const app = new Hono();

  app.onError((err, c) => {
    if (err instanceof Refused) return c.json<ApiErrorBody>({ error: err.message, code: err.code }, err.status);
    throw err;
  });

  app.get("/status", async (c) => {
    const p = prefs();
    const next = await deps.nextRun();
    return c.json<Status>({
      followedCompanies: followed().length,
      linkedin: p.linkedin.enabled,
      newJobs: inboxCount(db()),
      lastRun: lastCheck(db()),
      nextRun: next,
      refresh,
    });
  });

  app.post("/refresh", (c) => c.json<RefreshRun>(startRefresh(), 202));

  app.get("/suggestions", async (c) => {
    followed();
    return c.json<CompanySuggestion[]>(await deps.suggest(ws, prefs()));
  });

  // Body: { query: "<company name or careers link>" }. Discovery finds how to
  // read the company, it joins the follow list, and the first refresh reads it
  // the way discovery found. A name discovery cannot place is refused, since
  // there is no careers link to follow; a link is followed either way.
  app.post("/companies", async (c) => {
    const body: unknown = await c.req.json().catch(() => null);
    const query = typeof body === "object" && body !== null && "query" in body && typeof body.query === "string" ? body.query.trim() : "";
    if (!query) throw new Refused("bad_request", 'send { "query": "<company name or careers link>" }', 400);
    followed();
    const start: DiscoverStart = isHttpUrl(query) ? { url: query } : { name: query };
    const found = await deps.discover(start, prefs().browser);
    const careersUrl = "url" in start ? start.url : found.method.kind === "none" ? null : found.method.url;
    if (!careersUrl) throw new Refused("not_found", nextStep(query, found), 422);
    const result = followCompany(ws.companies, { name: "name" in start ? start.name : undefined, careersUrl });
    if (!result.ok) throw new Refused("bad_files", result.errors.join("\n"), 409);
    if (result.added) setCompanySource(db(), result.company.name, { startUrl: careersUrl, method: found.method, trail: found.trail });
    return c.json<FollowedCompany>({ name: result.company.name, careersUrl: result.company.careersUrl, added: result.added, found: found.method.kind });
  });

  app.get("/events", (c) =>
    streamSSE(c, async (stream) => {
      const send = (event: LiveEvent) => void stream.writeSSE({ data: JSON.stringify(event) });
      listeners.add(send);
      stream.onAbort(() => {
        listeners.delete(send);
      });
      // A comment line keeps idle proxies and Bun's idle timeout from closing the stream.
      while (!stream.aborted) {
        await stream.sleep(PING_MS);
        if (!stream.aborted) await stream.write(": ping\n\n");
      }
      listeners.delete(send);
    }),
  );

  return {
    routes: app,
    close() {
      stopWatching();
      store?.db.close();
      store = null;
    },
  };
}
