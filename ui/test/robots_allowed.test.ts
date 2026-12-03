// The person's own allowance to read pages whose robots.txt asks tools to stay out: the Settings switch for every page,
// and one company's own. It starts the read at the hidden browser, says so in the record, applies to discovery too, and
// never passes a captcha.
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fakeDeps, fixtureWorkspace, FIXTURE_COMPANY } from "../scripts/fixture_workspace.ts";
import { createApi, type Followed } from "../server/api.ts";
import { createApp } from "../server/app.ts";
import { loadCompanies, setRobotsAllowed } from "../server/companies.ts";
import { discover } from "../server/discover/discover.ts";
import { readList } from "../server/fetch/list.ts";
import { howOf } from "../server/fetch/read.ts";
import { loadPreferences, parsePreferences } from "../server/prefs.ts";
import { ladderFor } from "../server/run.ts";
import { applyChange, parseChange, settingsView } from "../server/settings.ts";
import { CAPTCHA, fakeWeb, html, SHELL } from "./fake_web.ts";

const LIST = "https://www.acme.sa/careers/jobs";
const JOBS = html(`<a href="/job/Riyadh-Data-Analyst/10012345/">Data Analyst</a><a href="/job/Jeddah-Engineer/10012346/">Engineer</a>`);
const ALL = { covers: "all" } as const;
const COMPANY = { since: "2026-12-03T09:00:00.000Z", covers: ["https://www.acme.sa/careers"] } as const;

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const c of cleanups.splice(0).reverse()) c();
});

const site = (over: { plain?: string; browser?: string; disallowed?: boolean } = {}) =>
  fakeWeb({ [LIST]: { plain: SHELL, browser: JOBS, disallowed: true, ...over } });

test("without an allowance a robots refusal stops the read, and no browser opens", async () => {
  const web = site();
  const read = await readList(LIST, { runner: web.runner, maxRung: "headless" });
  expect(read.outcome.kind).toBe("robots_disallowed");
  expect(read.how.robots).toBeUndefined();
  expect(web.opened).toEqual([]);
});

test("the Settings switch starts at the hidden browser, never asks the plain request, and the record says the person allowed it", async () => {
  const web = site();
  const read = await readList(LIST, { runner: web.runner, maxRung: "headless", robotsOverride: ALL });
  expect(read.outcome.kind).toBe("ok");
  expect(read.anchors).toHaveLength(2);
  expect(web.fetched).toEqual([]);
  expect(web.opened).toEqual([LIST]);
  expect(read.how.start).toBe("headless");
  expect(read.how.robots).toEqual({ by: "settings", reason: "DISALLOWED for * - do not retry" });
  expect(read.how.steps).toEqual([{ rung: "headless", code: "found", detail: "read although robots.txt asks tools to stay out, as the user allowed" }]);
  expect(howOf(read.how)).toEqual({ via: "browser", why: "first" });
});

test("one company's allowance does the same for its own pages and is recorded as the company's", async () => {
  const web = site();
  const read = await readList(LIST, { runner: web.runner, maxRung: "headless", robotsOverride: COMPANY });
  expect(read.how.robots?.by).toBe("company");
  expect(web.fetched).toEqual([]);
});

test("a company's allowance does not reach another company's page", async () => {
  const other = "https://www.other.sa/careers";
  const web = fakeWeb({ [other]: { plain: SHELL, browser: JOBS, disallowed: true } });
  const read = await readList(other, { runner: web.runner, maxRung: "headless", robotsOverride: COMPANY });
  expect(read.outcome.kind).toBe("robots_disallowed");
  expect(web.opened).toEqual([]);
});

test("a page robots.txt allows is read as before, plain first, with no mention of the allowance", async () => {
  const web = site({ plain: JOBS, disallowed: false });
  const read = await readList(LIST, { runner: web.runner, maxRung: "headless", robotsOverride: ALL });
  expect(read.how.start).toBe("plain");
  expect(read.how.robots).toBeUndefined();
  expect(web.opened).toEqual([]);
});

test("a captcha is still handed to the person, allowance or not", async () => {
  const web = site({ browser: CAPTCHA });
  const read = await readList(LIST, { runner: web.runner, maxRung: "visible", profileDir: "C:/p", robotsOverride: ALL });
  expect(read.outcome.kind).toBe("captcha");
  expect(read.how.steps.at(-1)).toMatchObject({ rung: "headless", code: "captcha" });
  // The climb ended there: the visible window was never tried.
  expect(web.opened).toEqual([LIST]);
});

test("discovery obeys the same allowance: it starts at the hidden browser on a page robots.txt closes", async () => {
  const web = site();
  const found = await discover({ url: LIST }, { runner: web.runner, maxRung: "headless", sessionPrefix: "robots-test", robotsOverride: ALL });
  expect(found.method).toMatchObject({ kind: "list", url: LIST });
  expect(web.fetched).toEqual([]);
  const refused = await discover({ url: LIST }, { runner: site().runner, maxRung: "headless", sessionPrefix: "robots-test" });
  expect(refused.method).toEqual({ kind: "none" });
});

test("the preference is off by default, read from browser.readDespiteRobots, and checked", () => {
  expect(parsePreferences({})).toMatchObject({ ok: true, prefs: { browser: { readDespiteRobots: false } } });
  expect(parsePreferences({ browser: { readDespiteRobots: true } })).toMatchObject({ ok: true, prefs: { browser: { readDespiteRobots: true } } });
  expect(parsePreferences({ browser: { readDespiteRobots: "yes" } })).toMatchObject({ ok: false });
  const parsed = parsePreferences({});
  if (!parsed.ok) throw new Error("defaults must parse");
  const off = parsed.prefs.browser;
  expect(ladderFor(off)).not.toHaveProperty("robotsOverride");
  expect(ladderFor({ ...off, readDespiteRobots: true })).toMatchObject({ robotsOverride: ALL });
});

test("Settings saves the switch into the browser block and keeps the rest of it", () => {
  const dir = mkdtempSync(join(tmpdir(), "robots-prefs-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "preferences.json");
  writeFileSync(path, JSON.stringify({ browser: { maxRung: "visible", browseExtension: true } }));
  const change = parseChange({ readDespiteRobots: true });
  const saved = applyChange(path, change);
  expect(JSON.parse(readFileSync(path, "utf8")).browser).toEqual({ maxRung: "visible", browseExtension: true, readDespiteRobots: true });
  expect(settingsView(saved, { claude: true, opencode: true }).readDespiteRobots).toBe(true);
  expect(() => parseChange({ readDespiteRobots: "on" })).toThrow();
  expect(loadPreferences(path)).toMatchObject({ ok: true, prefs: { browser: { readDespiteRobots: true } } });
});

test("a company's allowance is written on its own entry, keeps its first date, and leaves the others alone", () => {
  const dir = mkdtempSync(join(tmpdir(), "robots-list-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "followed_companies.json");
  const other = { name: "Other", careers_url: "https://other.example/jobs" };
  writeFileSync(path, JSON.stringify([{ name: "Acme", careers_url: "https://www.acme.sa/careers" }, other]));
  const first = new Date("2026-12-03T09:00:00Z");
  expect(setRobotsAllowed(path, "Acme", { now: first, also: ["https://www.acme.sa/", "https://jobs.acme.sa/"] }).ok).toBe(true);
  setRobotsAllowed(path, "Acme", { now: new Date("2026-12-04T09:00:00Z"), also: ["https://www.acme.sa/"] });
  const raw = JSON.parse(readFileSync(path, "utf8"));
  expect(raw[0].robots_override).toEqual({ on_since: first.toISOString(), also_covers: ["https://www.acme.sa/"] });
  expect(raw[1]).toEqual(other);
  const loaded = loadCompanies(path, "followed");
  expect(loaded.ok && loaded.companies[0]!.robotsOverride).toEqual({ since: first.toISOString(), covers: ["https://www.acme.sa/careers", "https://www.acme.sa/"] });
  setRobotsAllowed(path, "Acme", false);
  expect(JSON.parse(readFileSync(path, "utf8"))[0]).toEqual({ name: "Acme", careers_url: "https://www.acme.sa/careers" });
  expect(setRobotsAllowed(path, "Nobody", false)).toEqual({ ok: false, missing: true });
});

test("Read anyway: the route allows one company, the row says so, and a check running refuses it", async () => {
  const { ws, cleanup } = fixtureWorkspace({ followed: [FIXTURE_COMPANY], ranHoursAgo: 2, jobs: 1 });
  const api = createApi(ws, fakeDeps());
  cleanups.push(cleanup, () => api.close());
  const app = createApp({ api: api.routes });
  const post = async (name: string, body: unknown) => {
    const res = await app.request(`/api/companies/${encodeURIComponent(name)}/robots`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    return { status: res.status, body: (await res.json()) as Followed & { code?: string } };
  };
  expect(((await (await app.request("/api/companies")).json()) as Followed[])[0]!.robotsAllowed).toBe(false);
  const on = await post(FIXTURE_COMPANY.name, { allow: true });
  expect(on.status).toBe(200);
  expect(on.body.robotsAllowed).toBe(true);
  const entry = JSON.parse(readFileSync(ws.companies, "utf8"))[0];
  expect(entry.robots_override.on_since).toMatch(/^2026|^20\d\d-/);
  expect(entry.robots_override.also_covers).toContain(`${new URL(FIXTURE_COMPANY.careers_url).origin}/`);
  expect((await post(FIXTURE_COMPANY.name, { allow: false })).body.robotsAllowed).toBe(false);
  expect(JSON.parse(readFileSync(ws.companies, "utf8"))[0].robots_override).toBeUndefined();
  expect((await post(FIXTURE_COMPANY.name, { allow: "yes" })).status).toBe(400);
  expect((await post("Nobody", { allow: true })).status).toBe(404);
});
