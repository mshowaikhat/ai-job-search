// What the Preferences screen is told a change will do, and what the change then does: the two must be the same
// number. Every job here is made up, and nothing calls a model or Task Scheduler.
import { afterEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fakeDeps, fixtureWorkspace, type FixtureJob } from "../scripts/fixture_workspace.ts";
import { createApi, type JobOptions, type PreferencesView, type SettingsSaved, type SettingsView } from "../server/api.ts";
import { createApp } from "../server/app.ts";
import { countGroups, effectOf, titleTerms, type Option } from "../server/changes.ts";
import { addProposals, grouper, inboxEntries, listRules, open } from "../server/db/index.ts";
import type { Rule } from "../server/less.ts";
import { loadPreferences } from "../server/prefs.ts";
import { readGroups } from "./inbox_read.ts";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const c of cleanups.splice(0).reverse()) c();
});

const job = (title: string, company: string, location: string, more: Partial<FixtureJob> = {}): FixtureJob => ({ title, company, location, postedDaysAgo: 1, foundDaysAgo: 0, ...more });
const scored = (score: number) => ({ score: { score, reasons: [], gaps: [], summary: { en: "A role.", ar: "دور." } } });

// A data analyst who looks at internships, entry and mid levels, in Riyadh and Jeddah, on site or hybrid, full time or
// as an intern.
const PREFS = {
  roles: ["Data Analyst"], experience: ["intern", "entry", "mid"], workModes: ["onsite", "hybrid"], employmentTypes: ["full_time", "internship"],
  locations: { allowed: ["Riyadh", "Jeddah"] }, excludeTitleTerms: ["sales"],
};
const JOBS: FixtureJob[] = [
  job("Data Analyst", "Example Co", "Riyadh"),
  job("Marketing Data Analyst", "Example Co", "Riyadh"),
  job("Data Analyst, Marketing", "Sample Health", "Jeddah"),
  job("Data Analyst", "Sample Health", "جدة"),
  job("Data Analyst Intern", "Sample Retail Group", "Riyadh"),
  job("Senior Data Analyst", "Example Co", "Riyadh"),
  job("Sales Data Analyst", "Example Co", "Riyadh"),
  job("Data Analyst", "Sample Logistics", "Riyadh", { remote: true }),
  job("Data Analyst", "Sample Cement", "Dammam"),
  job("Data Analyst", "Sample Foods", "Riyadh", { employmentType: "contract" }),
  job("Graphic Designer", "Example Co", "Riyadh"),
  job("Reporting Data Analyst", "Sample Retail Group", "Riyadh", scored(38)),
  job("Data Analyst II", "Sample Retail Group", "Riyadh", scored(12)),
  job("Data Analyst", "Sample Bank", "Riyadh", { employmentType: "full_time" }),
  ...["Sample Telecom", "Sample Airlines", "Sample Insurance"].map((company) => job("Data Analyst", company, "Jeddah")),
];

function setup(inbox = JOBS, prefs: Record<string, unknown> = PREFS, followed: unknown[] = []) {
  const { ws, cleanup } = fixtureWorkspace({ ranHoursAgo: 1, inbox, prefs, followed });
  const api = createApi(ws, fakeDeps());
  cleanups.push(cleanup, () => api.close());
  const app = createApp({ api: api.routes });
  const call = async <T>(path: string, method = "GET", body?: unknown) => {
    const res = await app.request(`/api${path}`, { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, body: (res.status === 204 ? null : await res.json()) as T };
  };
  const groups = () => readGroups(async (path) => (await call(path)).body);
  const counts = async () => {
    const g = await groups();
    return { main: g.main.length, unscored: g.unscored.length, lower: g.lower.length, setAside: g.setAside.length };
  };
  const idOf = async (title: string, company?: string) => {
    const g = await groups();
    return [...g.main, ...g.lower, ...g.setAside].find((j) => j.title === title && (!company || j.company === company))!.id;
  };
  const options = async (id: string) => (await call<JobOptions>(`/preferences/job/${encodeURIComponent(id)}`)).body;
  // Makes the change the way the page does, and returns the three groups after it.
  const make = async ({ apply }: Option, jobId?: string) => {
    if ("filters" in apply) await call("/settings", "PUT", { filters: apply.filters });
    else if ("rule" in apply) await call("/rules", "POST", { match: apply.rule, jobId });
    else if ("keepTitle" in apply) await call("/titles/keep", "POST", { title: apply.keepTitle, keep: true });
    else await call(`/rules/${apply.ruleEnabled.id}`, "PATCH", { enabled: apply.ruleEnabled.enabled });
    return counts();
  };
  return { ws, call, groups, counts, idOf, options, make };
}

test("the counts a hypothetical grouping gives are the Inbox's own for the preferences and rules in effect", async () => {
  const { ws, counts } = setup();
  const now = await counts();
  expect(now).toEqual({ main: 9, unscored: 0, lower: 1, setAside: 7 });
  const store = open(ws.db, ws.repo);
  cleanups.push(() => store.db.close());
  const prefs = loadPreferences(ws.prefs);
  if (!prefs.ok) throw new Error("fixture preferences");
  const group = grouper(store);
  const under = group(prefs.prefs, listRules(store));
  expect(countGroups(under, group.view)).toEqual(now);
  const byId = (pairs: [string, string][]) => pairs.sort(([a], [b]) => (a < b ? -1 : 1));
  expect(byId([...under])).toEqual(byId(inboxEntries(store).map((e) => [e.id, e.group])));
  expect(effectOf(under, under, group.view)).toEqual({ aside: 0, back: 0, after: now });
});

test("the counts stay the Inbox's own when it lists a job the user removed and has tidied an old one out of view", async () => {
  // Found 75 days ago and off target: set aside, and by now out of the Inbox's view.
  const old = job("Graphic Designer", "Sample Bank", "Riyadh", { foundDaysAgo: 75, postedDaysAgo: 80 });
  const { call, counts, idOf, options, make } = setup([...JOBS, old]);
  const view = async () => (await call<PreferencesView>("/preferences")).body.counts;
  expect(await counts()).toEqual({ main: 9, unscored: 0, lower: 1, setAside: 7 });
  expect(await view()).toEqual(await counts());

  // "Not for me": the job heads Set aside as removed, and is counted there as the Inbox counts it.
  const removed = await idOf("Data Analyst", "Sample Bank");
  expect((await call(`/jobs/${encodeURIComponent(removed)}/status`, "POST", { status: "skipped", reasons: ["other"] })).status).toBeLessThan(300);
  expect(await counts()).toEqual({ main: 8, unscored: 0, lower: 1, setAside: 8 });
  expect(await view()).toEqual(await counts());

  // "Fewer like this" on it offers what sets jobs like it aside, each counted against the jobs still listed.
  const offered = await options(removed);
  expect(offered).toMatchObject({ offer: "aside", fixed: false, job: { setAside: { kind: "removed" } } });
  const company = offered.options.find((o) => o.what.kind === "company");
  expect(company).toBeUndefined();
  const place = offered.options.find((o) => o.what.kind === "place")!;
  expect(place.effect.aside).toBe(4);
  expect(await make(place)).toEqual(place.effect.after);

  // Bringing the old job's kind back lists both designers again: the tidied one was in no count, and now is in one.
  await call("/settings", "PUT", { filters: { places: PREFS.locations.allowed } });
  const before = await counts();
  const designer = (await options(await idOf("Graphic Designer", "Example Co"))).options[0]!;
  expect(designer.effect).toEqual({ aside: 0, back: 2, after: { ...before, main: before.main + 2, setAside: before.setAside - 1 } });
  expect(await make(designer)).toEqual(designer.effect.after);
});

test("a job in the list is offered changes drawn from it, and each does to the list exactly what it said it would", async () => {
  const first = setup();
  const marketing = await first.idOf("Marketing Data Analyst");
  const offered = await first.options(marketing);
  expect(offered.fixed).toBe(false);
  expect(offered.job).toMatchObject({ title: "Marketing Data Analyst", company: "Example Co", group: "main", setAside: null });
  // "Data" and "Analyst" are the user's own role words, so only the word that sets this job apart is offered.
  expect(offered.options.map((o) => [o.what, o.effect.aside])).toEqual([
    [{ kind: "title", term: "Marketing" }, 2],
    [{ kind: "company", name: "Example Co" }, 2],
    [{ kind: "place", place: "Riyadh" }, 5],
  ]);
  // A word and a company become rules. Riyadh is one of the user's own places, so it is taken off that list instead.
  expect(offered.options.map((o) => o.apply)).toEqual([{ rule: { title: ["Marketing"] } }, { rule: { company: ["Example Co"] } }, { filters: { places: ["Jeddah"] } }]);
  const before = await first.counts();
  for (const option of offered.options) {
    const after = await first.make(option, marketing);
    expect(after).toEqual(option.effect.after);
    expect(after.setAside - before.setAside).toBe(option.effect.aside);
    expect(option.effect.back).toBe(0);
    // Undo, as the page does it: the rule just made is deleted, or the list is put back; the jobs are where they were.
    if ("rule" in option.apply) {
      const made = (await first.call<Rule[]>("/rules")).body.find((r) => r.state === "approved")!;
      await first.call(`/rules/${made.id}`, "PATCH", { state: "rejected" });
    } else {
      await first.call("/settings", "PUT", { filters: { places: PREFS.locations.allowed } });
    }
    expect(await first.counts()).toEqual(before);
  }
});

test("an offer that would set aside most of the list, or a company the user follows, is not made", async () => {
  // Without the Jeddah companies most of the list is in Riyadh: that is where the user lives, not what this job is like.
  const mostly = setup(JOBS.filter((j) => !/Telecom|Airlines|Insurance/.test(j.company!)));
  const kinds = async (s: ReturnType<typeof setup>) => (await s.options(await s.idOf("Marketing Data Analyst"))).options.map((o) => o.what.kind);
  expect(await kinds(mostly)).toEqual(["title", "company"]);
  // Following a company asks to see its jobs, so setting them all aside is not offered; the rest still are.
  const following = setup(JOBS, PREFS, [{ name: "Example Co", careers_url: "https://jobs.example.com/careers" }]);
  expect(await kinds(following)).toEqual(["title", "place"]);
});

// One posting in three cities is one row where the filters show it and one row where they hide it. A change of places
// moves a city from one row to the other, and what the page says it will do counts the rows the Inbox then lists.
test("a change that moves one city of a job posted in several is counted as the Inbox lists it afterwards", async () => {
  const freight = ["Riyadh", "Abha", "Tabuk"].map((city) => job("Data Analyst", "Sample Freight", city));
  const { call, counts, groups, options } = setup([...JOBS, ...freight]);
  const rows = async (group: "main" | "setAside") => (await groups())[group].filter((j) => j.company === "Sample Freight").map((j) => [j.location, ...j.places].sort());
  const before = await counts();
  expect(before).toEqual({ main: 10, unscored: 0, lower: 1, setAside: 8 });
  expect([await rows("main"), await rows("setAside")]).toEqual([[["Riyadh"]], [["Abha", "Tabuk"]]]);

  // One city added: its copy joins the Riyadh row, so no row is added to the list and Set aside keeps the other.
  // Nothing new would be listed, so the set-aside row is not offered it as a way back.
  const aside = (await groups()).setAside.find((j) => j.company === "Sample Freight")!;
  expect((await options(aside.id)).options).toEqual([]);
  const places = [...PREFS.locations.allowed, aside.location!];
  expect((await call<SettingsSaved>("/settings", "PUT", { filters: { places } })).body.effect).toEqual({ aside: 0, back: 0, after: before });
  expect(await counts()).toEqual(before);
  expect((await rows("main"))[0]).toHaveLength(2);
  expect((await rows("setAside"))[0]).toHaveLength(1);

  // Riyadh and the added city taken off: the listed row leaves the list and joins the one already set aside.
  const narrower = (await call<SettingsSaved>("/settings", "PUT", { filters: { places: ["Jeddah"] } })).body.effect!;
  expect(await counts()).toEqual(narrower.after);
  expect(before.main + before.lower - narrower.aside).toBe(narrower.after.main + narrower.after.lower);
  expect([await rows("main"), await rows("setAside")]).toEqual([[], [["Abha", "Riyadh", "Tabuk"]]]);
});

test("a place is offered as a rule only when it is not one of the user's own, and never when it is their only one", async () => {
  // Anywhere: no list to take the place off, so it becomes a rule.
  const anywhere = setup(JOBS, { ...PREFS, locations: { allowed: [] } });
  const open = (await anywhere.options(await anywhere.idOf("Marketing Data Analyst"))).options.find((o) => o.what.kind === "place")!;
  expect(open.apply).toEqual({ rule: { location: ["Riyadh"] } });
  expect(await anywhere.make(open)).toEqual(open.effect.after);
  // The only place they look in: taking it off would mean anywhere, so it is not offered.
  const only = setup(JOBS, { ...PREFS, locations: { allowed: ["الرياض"] } });
  expect((await only.options(await only.idOf("Marketing Data Analyst"))).options.some((o) => o.what.kind === "place")).toBe(false);
});

test("a job that states its level, type or way of working is offered that choice, and never the last one left", async () => {
  const { idOf, options, make, call } = setup(JOBS, { ...PREFS, employmentTypes: ["full_time", "contract", "internship"] });
  // The title says "Intern": that is its level and, with no type from the source, its job type. It is offered once, as
  // the level, and never as a title word.
  const intern = (await options(await idOf("Data Analyst Intern"))).options;
  expect(intern.map((o) => [o.what, o.effect.aside])).toEqual([
    [{ kind: "company", name: "Sample Retail Group" }, 2],
    [{ kind: "stage", stage: "intern", on: false }, 1],
  ]);
  // Full time is what a job is unless it says otherwise: a job that states it is not offered "fewer full-time jobs".
  const kinds = async (title: string, company: string) => (await options(await idOf(title, company))).options.map((o) => o.what.kind);
  expect(await kinds("Data Analyst", "Sample Bank")).not.toContain("type");
  const type = (await options(await idOf("Data Analyst", "Sample Foods"))).options.find((o) => o.what.kind === "type")!;
  expect(type.what).toEqual({ kind: "type", type: "contract", on: false });
  expect(type.apply).toEqual({ filters: { employmentTypes: ["full_time", "internship"] } });
  expect(type.effect.aside).toBe(1);
  expect(await make(type)).toEqual(type.effect.after);
  expect((await call<SettingsView>("/settings")).body.filters.employmentTypes).toEqual(["full_time", "internship"]);
  // With one job type chosen, the job that states it is not offered a change that would leave none.
  const one = setup(JOBS, { ...PREFS, employmentTypes: ["contract"] });
  expect((await one.options(await one.idOf("Data Analyst", "Sample Foods"))).options.some((o) => o.what.kind === "type")).toBe(false);
});

test("the page keeps asking for the kind of change it first showed, so a change just made stays on the list with what it did", async () => {
  const { idOf, options, make, call } = setup();
  const id = await idOf("Marketing Data Analyst");
  const first = await options(id);
  expect(first.offer).toBe("aside");
  const word = first.options.find((o) => o.what.kind === "title")!;
  await make(word, id);
  // Asked afresh, the job is now a set-aside one and is offered its way back.
  expect((await options(id)).offer).toBe("back");
  // Asked the way the open page asks, the other changes are still there, counted against the list as it is now.
  const again = (await call<JobOptions>(`/preferences/job/${encodeURIComponent(id)}?offer=aside`)).body;
  expect(again.offer).toBe("aside");
  expect(again.options.map((o) => o.what.kind)).toEqual(["company", "place"]);
  expect(again.options.find((o) => o.what.kind === "company")!.effect.aside).toBe(1);
  expect((await call(`/preferences/job/${encodeURIComponent(id)}?offer=sideways`)).status).toBe(400);
  expect((await call("/preferences/job/nothing-here")).status).toBe(404);
});

test("a job that was set aside is offered the change that brings it back, with how many come back with it", async () => {
  const { idOf, options, make, counts } = setup();
  const cases: [string, Option["what"]][] = [
    ["Senior Data Analyst", { kind: "stage", stage: "senior", on: true }],
    ["Sales Data Analyst", { kind: "keepWord", term: "sales" }],
    ["Graphic Designer", { kind: "addRole", role: "Graphic Designer" }],
  ];
  for (const [title, what] of cases) {
    const { job, options: offered, fixed } = await options(await idOf(title));
    expect(job.group).toBe("set_aside");
    expect(fixed).toBe(false);
    expect(offered.map((o) => [o.what, o.effect.back, o.effect.aside])).toEqual([[what, 1, 0]]);
  }
  const groups = await setup().groups();
  const byReason = (kind: string, filter?: string) => groups.setAside.find((j) => j.setAside?.kind === kind && (!filter || (j.setAside.kind === "filter" && j.setAside.filters.includes(filter as never))))!;
  const fresh = setup();
  const remote = await fresh.options(byReason("filter", "work_mode").id);
  expect(remote.options.map((o) => [o.what, o.apply])).toEqual([[{ kind: "mode", mode: "remote", on: true }, { filters: { workModes: [] } }]]);
  const dammam = await fresh.options(byReason("filter", "location").id);
  expect(dammam.options.map((o) => [o.what, o.apply])).toEqual([[{ kind: "addPlace", place: "Dammam" }, { filters: { places: ["Riyadh", "Jeddah", "Dammam"] } }]]);
  const contract = await fresh.options(byReason("filter", "employment_type").id);
  expect(contract.options[0]!.what).toEqual({ kind: "type", type: "contract", on: true });
  // A poor score is the AI's reading of the posting: no preference brings the job back, and the page says so.
  const poor = await fresh.options(byReason("low_score").id);
  expect(poor).toMatchObject({ fixed: true, options: [] });

  const before = await counts();
  const senior = (await options(await idOf("Senior Data Analyst"))).options[0]!;
  const after = await make(senior);
  expect(after).toEqual(senior.effect.after);
  expect(before.setAside - after.setAside).toBe(senior.effect.back);
});

test("a job a rule set aside is offered that rule switched off, and switching it off brings its jobs back", async () => {
  const { idOf, options, make, call, counts } = setup();
  const before = await counts();
  const id = await idOf("Marketing Data Analyst");
  const made = await call<Rule>("/rules", "POST", { match: { title: ["Marketing"] }, jobId: id });
  expect(made.status).toBe(201);
  expect(made.body).toMatchObject({ state: "approved", enabled: true, match: { title: ["Marketing"] }, source: { jobIds: [id] } });
  expect((await counts()).setAside).toBe(before.setAside + 2);

  const offered = await options(id);
  expect(offered.job.setAside).toEqual({ kind: "rule", ruleId: made.body.id, field: "title", term: "Marketing" });
  expect(offered.options.map((o) => [o.what.kind, o.apply, o.effect.back])).toEqual([["ruleOff", { ruleEnabled: { id: made.body.id, enabled: false } }, 2]]);
  expect(await make(offered.options[0]!)).toEqual(before);

  for (const bad of [{}, { match: {} }, { match: { salary: ["low"] } }, { match: { title: [] } }]) expect((await call("/rules", "POST", bad)).status).toBe(400);
});

test("Preferences reads the three groups and every rule with the jobs it covers; a deleted rule is gone, and Undo puts it back", async () => {
  const { call, counts, idOf } = setup();
  const now = await counts();
  expect((await call<PreferencesView>("/preferences")).body).toEqual({ counts: now, rules: [] });

  const inUse = (await call<Rule>("/rules", "POST", { match: { company: ["Sample Health"] }, jobId: await idOf("Data Analyst", "Sample Health") })).body;
  const off = (await call<Rule>("/rules", "POST", { match: { location: ["Riyadh"] } })).body;
  await call(`/rules/${off.id}`, "PATCH", { enabled: false });
  const view = (await call<PreferencesView>("/preferences")).body;
  expect(view.counts).toEqual({ main: now.main - 2, unscored: 0, lower: now.lower, setAside: now.setAside + 2 });
  // The rule in use counts the jobs that come back without it; the one switched off, the jobs it would set aside.
  expect(view.rules.map((r) => [r.id, r.enabled, r.jobs])).toEqual([[off.id, false, 5], [inUse.id, true, 2]]);

  await call(`/rules/${inUse.id}`, "PATCH", { state: "rejected" });
  expect((await call<PreferencesView>("/preferences")).body).toMatchObject({ counts: now, rules: [{ id: off.id }] });
  await call(`/rules/${inUse.id}`, "PATCH", { state: "approved" });
  expect((await call<PreferencesView>("/preferences")).body.counts.setAside).toBe(now.setAside + 2);
});

test("saving a preference answers with what it did to the jobs listed now, and saving a setting that moves no job answers with none", async () => {
  const { call, counts, ws } = setup();
  const before = await counts();
  const wider = await call<SettingsSaved>("/settings", "PUT", { filters: { experience: ["intern", "entry", "mid", "senior"] } });
  expect(wider.body.effect).toEqual({ aside: 0, back: 1, after: { ...before, main: before.main + 1, setAside: before.setAside - 1 } });
  expect(await counts()).toEqual(wider.body.effect!.after);

  const narrower = await call<SettingsSaved>("/settings", "PUT", { filters: { places: ["Jeddah"] } });
  expect(narrower.body.effect!.back).toBe(0);
  expect(narrower.body.effect!.aside).toBeGreaterThan(0);
  expect(await counts()).toEqual(narrower.body.effect!.after);

  expect((await call<SettingsSaved>("/settings", "PUT", { browser: "visible" })).body.effect).toBeNull();
  const linkedin = await call<SettingsSaved>("/settings", "PUT", { linkedin: true });
  expect(linkedin.body).toMatchObject({ linkedin: true, effect: null });
  expect(JSON.parse(readFileSync(ws.prefs, "utf8")).linkedin).toEqual({ enabled: true });
  expect((await call<SettingsView>("/settings")).body.linkedin).toBe(true);
  expect((await call("/settings", "PUT", { linkedin: "yes" })).status).toBe(400);
});

test("a suggested rule that is dismissed can be put back as a suggestion", async () => {
  const { ws, call } = setup();
  const store = open(ws.db, ws.repo);
  const [rule] = addProposals(store, [{ phrase: "Fewer roles in Jeddah", match: { location: ["Jeddah"] }, reasons: ["location"], jobIds: [] }], []);
  store.db.close();
  expect((await call<PreferencesView>("/preferences")).body.rules.map((r) => [r.state, r.jobs])).toEqual([["proposed", 5]]);
  expect((await call<Rule>(`/rules/${rule!.id}`, "PATCH", { state: "rejected" })).body.state).toBe("rejected");
  expect((await call<PreferencesView>("/preferences")).body.rules).toEqual([]);
  expect((await call<Rule>(`/rules/${rule!.id}`, "PATCH", { state: "proposed" })).body.state).toBe("proposed");
  expect((await call<PreferencesView>("/preferences")).body.rules).toHaveLength(1);
});

test("\"Fewer like this\" never offers a kind of role the title gate counts as the user's own", () => {
  expect(titleTerms("Java Developer", { roles: ["AI Engineer", "Backend Engineer"], excludeTitleTerms: [] })).toEqual(["Java"]);
  expect(titleTerms("مطور برمجيات", { roles: ["مهندس برمجيات"], excludeTitleTerms: [] })).toEqual([]);
  // Outside software work the kinds stay apart: a civil engineer may set "Developer" aside.
  expect(titleTerms("Property Developer", { roles: ["Civil Engineer"], excludeTitleTerms: [] })).toEqual(["Property", "Developer"]);
});
