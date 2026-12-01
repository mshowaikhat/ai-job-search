// The UI's server API, mounted at /api. State is read and written through the
// existing modules only (db, companies, prefs, refresh, discovery), and every
// change to the user's files reaches open pages over one server-sent event stream.
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { Hono, type Context } from "hono";
import { streamSSE } from "hono/streaming";
import { followCompany, isFollowed, loadCompanies, setCareersUrl, unfollowCompany, type ListChange } from "./companies.ts";
import {
  answerDuplicate, duplicatePairs, findPair, getJob, inboxCount, lastCheck, listRules, open, PairRefused, setCompanySource, unreviewedSkips,
  updateRule, type DuplicatePair, type DuplicateResult, type RuleChange, type Store,
} from "./db/index.ts";
import type { Method } from "./discover/ats.ts";
import { sourceName } from "./discover/company.ts";
import { nextStep, type DiscoverStart, type Discovery } from "./discover/discover.ts";
import { companyHealth, type CompanyHealth, type ReadFrom } from "./health.ts";
import { liveProposer, NUDGE_AFTER, parseMatch, parsePhrase, STRENGTHS, type Proposer, type Rule, type Strength } from "./less.ts";
import { runPowerShell } from "./powershell.ts";
import { loadPreferences, type BrowserSettings, type Preferences } from "./prefs.ts";
import { refreshSource, type RunReport } from "./refresh.ts";
import {
  discoverCompany, findSuggestions, planRefresh, proposeRules, RunError, score, scoreAfterRefresh, type Planned, type ProposeOutcome,
} from "./run.ts";
import { nextRun } from "./schedule.ts";
import { LANGS, type Lang } from "./scoring/score.ts";
import type { Suggestion } from "./suggest.ts";
import { liveTranslator, translatePosting, type TranslateOutcome, type Translator } from "./translate.ts";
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
  // "Less of this": skips the AI has not turned into proposals yet, whether the nudge to do it is due, and how many
  // proposed rules wait for the user's answer.
  lessOfThis: { unreviewedSkips: number; nudge: boolean; proposed: number };
  lastRun: { at: string; ok: boolean } | null;
  // When the installed scheduled task runs next (ISO 8601); null when it is
  // not installed.
  nextRun: string | null;
  // The running refresh, or the last one this server ran.
  refresh: RefreshRun | null;
};

export type CompanySuggestion = Omit<Suggestion, "evidence">;

// A company on the follow list, as the Companies screen lists it: how well it is being read, and from where.
export type Followed = { name: string; careersUrl: string; health: CompanyHealth; readFrom: ReadFrom };
export type FollowedCompany = { name: string; careersUrl: string; added: boolean; found: Method["kind"] };

// `code` names an error the UI words itself; `error` is the detail for logs.
export type ApiErrorCode = "bad_files" | "not_found" | "bad_request";
export type ApiErrorBody = { error: string; code: ApiErrorCode };

export interface ApiDeps {
  // `only` names the one source to run; every source when absent.
  plan(ws: Workspace, only?: string): Planned;
  discover(start: DiscoverStart, browser: BrowserSettings): Promise<Discovery>;
  suggest(ws: Workspace, prefs: Preferences): Promise<CompanySuggestion[]>;
  // The scheduled task's next run as Windows has it, or null.
  nextRun(): Promise<string | null>;
  // The AI scoring run after a refresh; a fake in tests, which must never pay for one.
  score: typeof score;
  // Proposes "Less of this" rules from skips; a fake in tests, which must never call a model.
  propose: Proposer;
  // Translates a posting for Job detail; a fake in tests, which must never call a model.
  translate: Translator;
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
  plan: (ws, only) => planRefresh(ws, { only }),
  discover: discoverCompany,
  // The user's LinkedIn keywords are the roles they look for.
  suggest: async (ws, prefs) =>
    (await findSuggestions(ws, prefs, { roles: prefs.linkedin.keywords, excludeFollowed: true })).suggestions
      .slice(0, SUGGESTIONS_SHOWN)
      .map(({ evidence: _, ...s }) => s),
  // No Task Scheduler (not Windows, or PowerShell failed) reads as not installed.
  nextRun: everyMinute(() => nextRun(runPowerShell).catch(() => null)),
  score,
  propose: liveProposer(),
  translate: liveTranslator(),
};

class Refused extends Error {
  constructor(readonly code: ApiErrorCode, message: string, readonly status: 400 | 404 | 409 | 422) {
    super(message);
  }
}

const isHttpUrl = (text: string) => URL.canParse(text) && /^https?:$/.test(new URL(text).protocol);

// A JSON request body, or null when there is none or it is not JSON.
const body = (c: Context): Promise<unknown> => c.req.json().catch(() => null);
const field = (sent: unknown, key: string): string => {
  const value = typeof sent === "object" && sent !== null ? (sent as Record<string, unknown>)[key] : undefined;
  return typeof value === "string" ? value.trim() : "";
};

const RULE_CHANGE_KEYS = ["phrase", "match", "state", "enabled", "strength"];

// A rule change from a request body, every field checked; unknown fields are refused.
function ruleChange(sent: unknown): RuleChange {
  const bad = (msg: string) => new Refused("bad_request", msg, 400);
  if (typeof sent !== "object" || sent === null || Array.isArray(sent)) throw bad(`send an object with any of ${RULE_CHANGE_KEYS.join(", ")}`);
  const v = sent as Record<string, unknown>;
  const unknown = Object.keys(v).filter((k) => !RULE_CHANGE_KEYS.includes(k));
  if (unknown.length || Object.keys(v).length === 0) throw bad(`send any of ${RULE_CHANGE_KEYS.join(", ")}`);
  const change: RuleChange = {};
  if ("phrase" in v) {
    const phrase = parsePhrase(v.phrase);
    if (phrase instanceof Error) throw bad(phrase.message);
    change.phrase = phrase;
  }
  if ("match" in v) {
    const match = parseMatch(v.match);
    if (match instanceof Error) throw bad(match.message);
    change.match = match;
  }
  if ("state" in v) {
    if (v.state !== "approved" && v.state !== "rejected") throw bad('state must be "approved" or "rejected"');
    change.state = v.state;
  }
  if ("enabled" in v) {
    if (typeof v.enabled !== "boolean") throw bad("enabled must be true or false");
    change.enabled = v.enabled;
  }
  if ("strength" in v) {
    if (!(STRENGTHS as readonly unknown[]).includes(v.strength)) throw bad(`strength must be one of ${STRENGTHS.join(", ")}`);
    change.strength = v.strength as Strength;
  }
  return change;
}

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

  const lessOfThis = (): Status["lessOfThis"] => {
    const unreviewed = unreviewedSkips(db()).length;
    return { unreviewedSkips: unreviewed, nudge: unreviewed >= NUDGE_AFTER, proposed: listRules(db()).filter((r) => r.state === "proposed").length };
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
  function startRefresh(only?: string): RefreshRun {
    if (refresh && !refresh.finished) return refresh;
    const base = { id: ++runs, startedAt: new Date().toISOString() };
    let plan: Planned;
    try {
      plan = deps.plan(ws, only);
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
      lessOfThis: lessOfThis(),
      lastRun: lastCheck(db(), refresh && !refresh.finished ? refresh.startedAt : undefined),
      nextRun: next,
      refresh,
    });
  });

  app.get("/companies", (c) =>
    c.json<Followed[]>(followed().map(({ name, careersUrl }) => ({ name, careersUrl, ...companyHealth(db(), { name }) }))),
  );

  // Body, optional: { company: "<a followed company's name>" } checks that company alone. A check already running is
  // joined, whatever it covers.
  app.post("/refresh", async (c) => {
    const company = field(await body(c), "company");
    if (company && !followed().some((f) => f.name === company)) throw new Refused("not_found", `${company} is not followed`, 422);
    return c.json<RefreshRun>(startRefresh(company ? sourceName(company) : undefined), 202);
  });

  // A company already followed is never suggested, whatever finds the suggestions.
  app.get("/suggestions", async (c) => {
    const following = followed();
    const found = await deps.suggest(ws, prefs());
    return c.json<CompanySuggestion[]>(found.filter((s) => !isFollowed(s, following)));
  });

  // Body: { query: "<company name or careers link>", name?: "<what to call a link>" }. Discovery finds how to
  // read the company, it joins the follow list, and the first refresh reads it
  // the way discovery found. A name discovery cannot place is refused, since
  // there is no careers link to follow; a link is followed either way.
  app.post("/companies", async (c) => {
    const sent = await body(c);
    const query = field(sent, "query");
    if (!query) throw new Refused("bad_request", 'send { "query": "<company name or careers link>" }', 400);
    followed();
    const start: DiscoverStart = isHttpUrl(query) ? { url: query } : { name: query };
    const found = await deps.discover(start, prefs().browser);
    const careersUrl = "url" in start ? start.url : found.method.kind === "none" ? null : found.method.url;
    if (!careersUrl) throw new Refused("not_found", nextStep(query, found), 422);
    const result = followCompany(ws.companies, { name: "name" in start ? start.name : field(sent, "name") || undefined, careersUrl });
    if (!result.ok) throw new Refused("bad_files", result.errors.join("\n"), 409);
    if (result.added) setCompanySource(db(), result.company.name, { startUrl: careersUrl, method: found.method, trail: found.trail });
    return c.json<FollowedCompany>({ name: result.company.name, careersUrl: result.company.careersUrl, added: result.added, found: found.method.kind });
  });

  const changed = (result: ListChange, name: string) => {
    if (result.ok) return result.company;
    if ("missing" in result) throw new Refused("not_found", `${name} is not followed`, 404);
    throw new Refused("bad_files", result.errors.join("\n"), 409);
  };

  // Body: { careersUrl: "<http(s) link>" }. The company is read from the new link from the next check on, the way
  // discovery finds it there.
  app.put("/companies/:name", async (c) => {
    const name = c.req.param("name");
    const careersUrl = field(await body(c), "careersUrl");
    if (!isHttpUrl(careersUrl)) throw new Refused("bad_request", 'send { "careersUrl": "<http(s) link>" }', 400);
    const found = await deps.discover({ url: careersUrl }, prefs().browser);
    const company = changed(setCareersUrl(ws.companies, name, careersUrl), name);
    setCompanySource(db(), company.name, { startUrl: careersUrl, method: found.method, trail: found.trail });
    return c.json<Followed>({ name: company.name, careersUrl, ...companyHealth(db(), company) });
  });

  // The company leaves the follow list; what was found from it stays in the jobs DB.
  app.delete("/companies/:name", (c) => {
    const name = c.req.param("name");
    changed(unfollowCompany(ws.companies, name), name);
    return c.body(null, 204);
  });

  // "Less of this" rules: proposed first, then approved, then rejected.
  app.get("/rules", (c) => c.json<Rule[]>(listRules(db())));

  // The AI the user chose for scoring proposes rules from the skips it has not reviewed yet. Answers once the AI is
  // done; `outcome` says whether anything was proposed, and `not_chosen` when no AI is chosen yet. A request while a
  // run is going joins it, so the same skips are never proposed from twice.
  let proposing: Promise<ProposeOutcome> | null = null;
  app.post("/rules/propose", async (c) => {
    proposing ??= proposeRules(db(), prefs().scoring, deps.propose).finally(() => {
      proposing = null;
    });
    return c.json<ProposeOutcome>(await proposing);
  });

  // Body: any of { phrase, match, state: "approved" | "rejected", enabled, strength: "low" | "medium" | "high" }.
  // Approve, edit, reject, switch on or off, and set the strength, in one change or several. Every stored score is
  // recomputed; a rule only ever lowers one.
  app.patch("/rules/:id", async (c) => {
    const change = ruleChange(await body(c));
    const rule = updateRule(db(), Number(c.req.param("id")), change);
    if (!rule) throw new Refused("not_found", `no rule ${c.req.param("id")}`, 404);
    return c.json<Rule>(rule);
  });

  // Body: { lang: "en" | "ar" }, the UI language. The job's posting in that language: as it is when it is already
  // in it, else translated by the AI the user chose for scoring and cached until the posting text changes. Answers
  // once the AI is done; a second request for the same job and language joins the first.
  const translating = new Map<string, Promise<TranslateOutcome>>();
  app.post("/jobs/:id/translate", async (c) => {
    const id = c.req.param("id");
    const lang = field(await body(c), "lang");
    if (!(LANGS as readonly string[]).includes(lang)) throw new Refused("bad_request", `send { "lang": ${LANGS.map((l) => `"${l}"`).join(" | ")} }`, 400);
    const job = getJob(db(), id);
    if (!job) throw new Refused("not_found", `no job ${id}`, 404);
    const key = `${id}\n${lang}`;
    let running = translating.get(key);
    if (!running) {
      running = translatePosting(db(), job, lang as Lang, prefs().scoring, deps.translate).finally(() => translating.delete(key));
      translating.set(key, running);
    }
    return c.json<TranslateOutcome>(await running);
  });

  // Likely duplicates waiting for the user's "Same job?" answer, as refresh found them.
  app.get("/duplicates", (c) => c.json<DuplicatePair[]>(duplicatePairs(db())));

  // Body: { answer: "same" | "different" }. "same" keeps the job with the most complete posting and marks the other
  // merged; "different" keeps the pair from coming back. The same answer again returns the first result; another
  // answer to an answered pair, or a pair whose job was merged elsewhere, is refused.
  app.post("/duplicates/:pair", async (c) => {
    const answer = field(await body(c), "answer");
    if (answer !== "same" && answer !== "different") throw new Refused("bad_request", 'send { "answer": "same" | "different" }', 400);
    const pair = findPair(db(), c.req.param("pair"));
    if (!pair) throw new Refused("not_found", `no pair ${c.req.param("pair")}`, 404);
    try {
      return c.json<DuplicateResult>(answerDuplicate(db(), pair, answer));
    } catch (err) {
      if (err instanceof PairRefused) throw new Refused("bad_request", err.message, 409);
      throw err;
    }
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
