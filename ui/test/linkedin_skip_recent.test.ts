// Find new jobs leaves out a LinkedIn search that ran within the last hour and has not changed (run.ts RECENT_MS);
// Look now leaves out nothing; "Read LinkedIn again" sends what the check before it left out.
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createApi, type RefreshRun } from "../server/api.ts";
import { markSearched, open } from "../server/db/index.ts";
import { companySearches, linkedinSearches, searchKey } from "../server/linkedin.ts";
import { parsePreferences, type LinkedInSettings, type Preferences } from "../server/prefs.ts";
import { planRefresh, RECENT_MS } from "../server/run.ts";
import { fakeDeps, fixtureWorkspace } from "../scripts/fixture_workspace.ts";
import type { Workspace } from "../server/workspace.ts";
import { offersReadAgain, RECENT_MS as SHOWN_MS } from "../src/shell/findStatus.ts";
import type { Status } from "../src/lib/api.ts";

const NOW = new Date("2026-12-08T12:00:00.000Z");
const MIN = 60_000;
const ago = (ms: number) => new Date(NOW.getTime() - ms).toISOString();
const LINKEDIN: LinkedInSettings = { enabled: true, followedCompanies: true, locations: ["Riyadh, Saudi Arabia"] };
const ROLES = ["Data Analyst", "Cloud Engineer"];
const ACME = { name: "Acme", aliases: [], careersUrl: "https://acme.example/careers", robotsOverride: null };
const SOLO = { name: "Solo", aliases: [], careersUrl: null, robotsOverride: null };

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const c of cleanups.splice(0).reverse()) c();
});

// A workspace that follows Acme (a careers page and LinkedIn) and Solo (LinkedIn alone), with two roles in Riyadh and
// linkedin-search installed.
function workspace(roles = ROLES): Workspace {
  const { ws, cleanup } = fixtureWorkspace({
    followed: [{ name: "Acme", careers_url: ACME.careersUrl }, { name: "Solo", linkedin_only: true }],
    prefs: { roles, linkedin: LINKEDIN },
  });
  cleanups.push(cleanup);
  const cli = join(ws.repo, ".agents", "skills", "linkedin-search", "cli", "src");
  mkdirSync(cli, { recursive: true });
  writeFileSync(join(cli, "cli.ts"), "");
  return ws;
}
const prefs = (roles = ROLES) => (parsePreferences({ roles, linkedin: LINKEDIN }) as { ok: true; prefs: Preferences }).prefs;
const roleKeys = (roles = ROLES) => linkedinSearches(prefs(roles).linkedin, roles).map(searchKey);
const companyKeys = () => [ACME, SOLO].flatMap((c) => companySearches(LINKEDIN, c).map(searchKey));

// Every search marked as run at `at`, as a check that stored its jobs then would leave them.
function ran(ws: Workspace, at: string, keys = [...roleKeys(), ...companyKeys()]) {
  const store = open(ws.db, ws.repo);
  markSearched(store, keys, at);
  store.db.close();
}
function plan(ws: Workspace, options: Parameters<typeof planRefresh>[1] = {}) {
  const p = planRefresh(ws, { now: NOW, ...options });
  p.store.db.close();
  const byName = Object.fromEntries(p.sources.map((s) => [s.name, s]));
  return { leftOut: p.leftOut, names: p.sources.map((s) => s.name), byName };
}

test("the window the bar offers Read LinkedIn again for is the hour a check leaves a search out for", () => {
  expect(SHOWN_MS).toBe(RECENT_MS);
});

test("inside the hour a full check sends no LinkedIn search: the sweep and a LinkedIn-only company are not run", () => {
  const ws = workspace();
  ran(ws, ago(30 * MIN));
  const p = plan(ws);
  expect(p.leftOut).toBe(roleKeys().length + companyKeys().length);
  expect(p.names).toEqual(["company:Acme"]);
  // Acme's careers page is still read, without its LinkedIn part.
  expect(p.byName["company:Acme"]!.linkedin).toBeUndefined();
});

test("after the hour every search is sent", () => {
  const ws = workspace();
  ran(ws, ago(RECENT_MS + MIN));
  const p = plan(ws);
  expect(p.leftOut).toBe(0);
  expect(p.names).toEqual(["company:Acme", "company:Solo", "linkedin-search"]);
  expect(p.byName["linkedin-search"]!.searches).toBe(roleKeys().length);
  expect(p.byName["company:Acme"]!.linkedin).toBeDefined();
});

test("a changed search is a new one and is sent; the others stay left out", () => {
  const ws = workspace(["Data Analyst", "Cloud Engineer", "Data Engineer"]);
  ran(ws, ago(10 * MIN));
  const p = plan(ws);
  expect(p.byName["linkedin-search"]!.searches).toBe(1);
  expect(p.leftOut).toBe(roleKeys().length + companyKeys().length);
});

test("a search LinkedIn refused keeps its older time, so the hour does not start and it is sent", () => {
  const ws = workspace();
  // The check ten minutes ago stored every search but Cloud Engineer, which LinkedIn refused.
  ran(ws, ago(10 * MIN), [...roleKeys(["Data Analyst"]), ...companyKeys()]);
  ran(ws, ago(3 * 24 * 60 * MIN), roleKeys(["Cloud Engineer"]));
  const p = plan(ws);
  expect(p.byName["linkedin-search"]!.searches).toBe(1);
  expect(p.leftOut).toBe(1 + companyKeys().length);
});

test("Look now on a company always sends its LinkedIn searches", () => {
  const ws = workspace();
  ran(ws, ago(MIN));
  expect(plan(ws, { only: "company:Acme" })).toMatchObject({ leftOut: 0, names: ["company:Acme"] });
  expect(plan(ws, { only: "company:Acme" }).byName["company:Acme"]!.linkedin).toBeDefined();
  expect(plan(ws, { only: "company:Solo" })).toMatchObject({ leftOut: 0, names: ["company:Solo"] });
  expect(plan(ws, { only: ["company:Acme", "company:Solo"] })).toMatchObject({ leftOut: 0, names: ["company:Acme", "company:Solo"] });
});

test("read again sends the searches the check before it left out, and leaves out the ones that check sent", () => {
  const ws = workspace(["Data Analyst", "Cloud Engineer", "Data Engineer"]);
  // The check at 11:50 left out what ran at 11:40 and sent Data Engineer, new then.
  ran(ws, ago(20 * MIN));
  ran(ws, ago(10 * MIN), roleKeys(["Data Engineer"]));
  const p = plan(ws, { since: new Date(ago(10 * MIN)) });
  expect(p.byName["linkedin-search"]!.searches).toBe(2);
  expect(p.byName["company:Acme"]!.linkedin).toBeDefined();
  expect(p.names).toContain("company:Solo");
  expect(p.leftOut).toBe(1);
});

test("the server: a second press inside the hour counts what it left out, and Read LinkedIn again sends it from the press before", async () => {
  const ws = workspace();
  const asked: (Date | null | undefined)[] = [];
  const base = fakeDeps();
  const api = createApi(ws, {
    ...base,
    plan: (w, only, since) => {
      asked.push(since);
      return { ...base.plan(w, only), leftOut: since === undefined ? 3 : 0 };
    },
  });
  cleanups.push(() => api.close());
  const press = async (body: object) => (await (await api.routes.request("/refresh", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })).json()) as RefreshRun;
  const done = async () => {
    for (;;) {
      const run = (await (await api.routes.request("/status")).json() as Status).refresh!;
      if (run.finished) return run;
      await Bun.sleep(10);
    }
  };
  const first = await press({});
  expect((await done()).leftOut).toBe(3);
  await press({ again: true });
  expect((await done()).leftOut).toBe(0);
  expect(asked).toEqual([undefined, new Date(first.startedAt)]);
  await press({ days: 7 });
  await done();
  expect(asked.at(-1)).toBeNull();
});

// ---- the bar ----

const status = (refresh: Partial<RefreshRun> | null, phase: "idle" | "done" | "checking" = "done"): Status =>
  ({ refresh: refresh && { id: 1, startedAt: ago(10 * MIN), leftOut: 3, sources: [], finished: { at: ago(9 * MIN), ok: true, error: null }, ...refresh }, activity: { phase } }) as unknown as Status;

test("the bar offers Read LinkedIn again after a check that left LinkedIn out, until that hour has passed", () => {
  expect(offersReadAgain(status({}), NOW)).toBe(true);
  expect(offersReadAgain(status({}, "idle"), NOW)).toBe(true);
  expect(offersReadAgain(status({ leftOut: 0 }), NOW)).toBe(false);
  expect(offersReadAgain(status({ finished: null }, "checking"), NOW)).toBe(false);
  expect(offersReadAgain(status({ startedAt: ago(RECENT_MS + MIN) }), NOW)).toBe(false);
  expect(offersReadAgain(status(null, "idle"), NOW)).toBe(false);
});
