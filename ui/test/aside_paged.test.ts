// A store where most jobs are set aside: a large careers board read in full, its jobs outside the user's places, or a
// field the user does not work in. The Inbox answers with Set aside counted, its jobs come a page at a time, a search
// still finds any of them with its reason, and the answers stay fast however many there are.
import { afterAll, expect, test } from "bun:test";
import { createApi } from "../server/api.ts";
import { createApp } from "../server/app.ts";
import type { AsidePage, InboxEntry, InboxView } from "../server/db/index.ts";
import type { Followed, Status } from "../server/api.ts";
import { fakeDeps, fixtureWorkspace, type FixtureJob } from "../scripts/fixture_workspace.ts";

const ASIDE = 3000;
const LISTED = 50;
const COMPANIES = Array.from({ length: 100 }, (_, i) => ({ name: `Company ${String(i + 1).padStart(3, "0")}`, careers_url: `https://jobs.company${i + 1}.example/careers` }));
const said = (en: string) => ({ en, ar: en });
const fits = (score: number) => ({ score, reasons: [said("Matches your SQL")], gaps: [said("A gap")], summary: said("A summary") });
const POSTING = "About the role\nYou will build dashboards and reports for the business teams.\n\nWhat you need\n- SQL and Power BI\n- A bachelor's degree\n";

// Set aside in three of the app's ways: a Poor score (every hundredth a graduate programme), a title in another field, more
// years asked than the user allows.
const aside: FixtureJob[] = Array.from({ length: ASIDE }, (_, n) => {
  const base = { company: COMPANIES[n % COMPANIES.length]!.name, location: "Riyadh", postedDaysAgo: 3 + (n % 20), foundDaysAgo: 1 + (n % 14), description: POSTING };
  if (n % 3 === 0) return { ...base, title: n % 100 === 0 ? `Graduate Development Program ${n}` : `Data Analyst ${n}`, score: fits(10 + (n % 19)) };
  if (n % 3 === 1) return { ...base, title: `Registered Nurse ${n}` };
  return { ...base, title: `Lead Data Analyst ${n}`, score: { ...fits(68), years: 8 } };
});
const listed: FixtureJob[] = Array.from({ length: LISTED }, (_, n) => ({
  title: `Data Analyst ${ASIDE + n}`, company: COMPANIES[n % COMPANIES.length]!.name, location: "Riyadh", postedDaysAgo: n % 10, foundDaysAgo: 1 + (n % 5), description: POSTING, score: fits(55 + (n % 40)),
}));
const prefs = {
  roles: ["Data Analyst", "Business Intelligence Developer"], experience: ["mid", "senior"], workModes: ["onsite", "hybrid"], employmentTypes: ["full_time", "contract"],
  locations: { allowed: ["Riyadh", "Jeddah"] }, student: false, maxYearsAsked: 3,
};
const { ws, cleanup } = fixtureWorkspace({ followed: COMPANIES, ranHoursAgo: 2, prefs, inbox: [...listed, ...aside], scoring: { runtime: "claude", model: "sonnet", effort: null } });
const api = createApi(ws, fakeDeps());
const app = createApp({ api: api.routes });
afterAll(() => {
  api.close();
  cleanup();
});
const get = async <T>(path: string) => {
  const res = await app.request(`/api${path}`);
  const text = await res.text();
  return { status: res.status, bytes: text.length, body: JSON.parse(text) as T };
};

test("the Inbox answers with Set aside counted, and sends no set-aside job until it is asked for", async () => {
  const { body, bytes } = await get<InboxView>("/inbox/groups");
  expect([body.main.length, body.lower.length]).toEqual([LISTED, 0]);
  expect(body.setAside).toEqual({ count: ASIDE, programs: { graduate: 10, tamheer: 0 } });
  // The answer holds the listed rows and no more: about a kilobyte a row.
  expect(bytes).toBeLessThan(LISTED * 2_000);
});

test("Set aside comes a page at a time, and every job in it is reachable with its reason", async () => {
  const first = (await get<AsidePage>("/inbox/aside")).body;
  expect([first.total, first.jobs.length]).toEqual([ASIDE, 50]);
  const seen = new Map<string, InboxEntry>();
  for (let offset = 0; offset < ASIDE; offset += 200) {
    const page = (await get<AsidePage>(`/inbox/aside?offset=${offset}&limit=200`)).body;
    for (const job of page.jobs) seen.set(job.id, job);
  }
  expect(seen.size).toBe(ASIDE);
  expect([...seen.values()].every((j) => j.group === "set_aside" && j.setAside !== null)).toBe(true);
  expect(new Set([...seen.values()].map((j) => j.setAside!.kind))).toEqual(new Set(["low_score", "off_target", "years"]));
  expect((await get("/inbox/aside?limit=201")).status).toBe(400);
  expect((await get("/inbox/aside?only=interns")).status).toBe(400);
});

test("a search finds a set-aside job no page has loaded, and the programmes filter counts Set aside's programmes", async () => {
  const found = (await get<AsidePage>(`/inbox/aside?q=${encodeURIComponent("registered NURSE 2998")}`)).body;
  expect(found.total).toBe(1);
  expect(found.jobs[0]).toMatchObject({ title: "Registered Nurse 2998", setAside: { kind: "off_target", why: { code: "other_field" } } });
  const graduate = (await get<AsidePage>("/inbox/aside?only=graduate")).body;
  expect([graduate.total, graduate.jobs.every((j) => j.program === "graduate")]).toEqual([10, true]);
});

test("the status and the Companies screen count the listed jobs only", async () => {
  expect((await get<Status>("/status")).body.newJobs).toBe(LISTED);
  const companies = (await get<Followed[]>("/companies")).body;
  expect(companies.reduce((n, c) => n + c.inbox, 0)).toBe(LISTED);
});

// Loose on purpose: the released code took about 470 ms for the groups and 420 ms for the status on this store (warm,
// on the owner's desktop); each now takes a tenth of that.
test("with thousands of jobs set aside, the Inbox, its pages and the status still answer fast", async () => {
  const median = async (path: string) => {
    await get(path);
    const runs: number[] = [];
    for (let i = 0; i < 5; i++) {
      const at = performance.now();
      await get(path);
      runs.push(performance.now() - at);
    }
    return runs.sort((a, b) => a - b)[2]!;
  };
  for (const path of ["/inbox/groups", "/inbox/aside", "/inbox/aside?q=nurse", "/status"]) {
    const ms = await median(path);
    expect(ms < 200 ? path : `${path} took ${ms.toFixed(0)} ms`).toBe(path);
  }
});
