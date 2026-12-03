// The made-up job search behind the README pictures must stay a believable one: enough jobs in every group, every stage in
// the Tracker, one company that needs attention, and nothing that could be a real person's.
import { afterAll, expect, test } from "bun:test";
import { serveFixture } from "../scripts/fixture_workspace.ts";
import { SHOWCASE, SHOWCASE_JOBS, showcaseFirstRun, showcaseManyJobs } from "../scripts/showcase_data.ts";

const servers = (["en", "ar"] as const).map((lang) => serveFixture({ ...SHOWCASE, lang }));
afterAll(() => servers.forEach((s) => s.stop()));
const get = async <T>(base: string, path: string) => (await fetch(`${base}${path}`)).json() as Promise<T>;

test("fifteen to thirty jobs, in both scripts, every reason written in both languages", () => {
  expect(SHOWCASE_JOBS.length).toBeGreaterThanOrEqual(15);
  expect(SHOWCASE_JOBS.length).toBeLessThanOrEqual(30);
  expect(SHOWCASE_JOBS.some((j) => /[؀-ۿ]/.test(j.title))).toBe(true);
  for (const j of SHOWCASE_JOBS) if (j.score) expect(j.score.reasons.every((r) => r.en && r.ar)).toBe(true);
});

test("every Inbox group has jobs, and the scores spread over every band", async () => {
  const groups = await get<{ main: { score: { score: number } | null }[]; lower: unknown[]; setAside: unknown[] }>(servers[0]!.base, "/api/inbox/groups");
  expect(groups.main.length).toBeGreaterThanOrEqual(8);
  expect(groups.lower.length).toBeGreaterThanOrEqual(2);
  expect(groups.setAside.length).toBeGreaterThanOrEqual(3);
  const scores = groups.main.map((j) => j.score?.score ?? 0);
  expect(scores.some((s) => s >= 75) && scores.some((s) => s >= 60 && s < 75) && scores.some((s) => s >= 45 && s < 60)).toBe(true);
});

test("the Tracker holds saved jobs and every stage from drafted to closed", async () => {
  const tracked = await get<{ stage: string }[]>(servers[1]!.base, "/api/tracker");
  const stages = new Set(tracked.map((t) => t.stage));
  for (const stage of ["saved", "drafted", "applied", "interview", "ended"]) expect(stages.has(stage)).toBe(true);
});

test("six followed companies, one of them needing attention", async () => {
  const companies = await get<{ health: { state: string } }[]>(servers[0]!.base, "/api/companies");
  expect(companies).toHaveLength(6);
  expect(companies.filter((c) => c.health.state === "needs_look")).toHaveLength(1);
});

test("the walkthrough's first run starts with an empty Inbox and nothing tracked, then a check finds five jobs", async () => {
  const { options, sources } = showcaseFirstRun();
  expect(options.inbox).toEqual([]);
  expect(options.tracker).toBeUndefined();
  expect(options.scorer).toBeDefined();
  const found = (await Promise.all(sources().map((s) => s.run({ days: 30 })))).flatMap((r) => (r.kind === "ok" ? r.postings : []));
  expect(found).toHaveLength(5);
});

test("the walkthrough's month in holds many applications in every stage, the first run's strongest job among them", async () => {
  const server = serveFixture({ ...showcaseManyJobs(), lang: "en" });
  try {
    const tracked = await get<{ stage: string; key: string }[]>(server.base, "/api/tracker");
    expect(tracked.length).toBeGreaterThanOrEqual(12);
    const stages = new Set(tracked.map((t) => t.stage));
    for (const stage of ["saved", "drafted", "applied", "interview", "offer", "ended"]) expect(stages.has(stage)).toBe(true);
    const groups = await get<{ main: { title: string }[]; lower: { title: string }[] }>(server.base, "/api/inbox/groups");
    expect([...groups.main, ...groups.lower].some((j) => j.title === "AI Engineer, Applied LLMs")).toBe(false);
  } finally {
    server.stop();
  }
});

test("the walkthrough's Preferences: places in the order the person ranks them, and a proposal the app itself learned from their removals", async () => {
  const server = serveFixture({ ...showcaseManyJobs(), lang: "en" });
  try {
    const settings = await get<{ filters: { places: string[] } }>(server.base, "/api/settings");
    expect(settings.filters.places).toEqual(["Dammam", "Eastern Province", "Riyadh"]);
    const view = await get<{ rules: { state: string; origin: string; match: { title?: string[] }; jobs: number; evidence: { title: string }[] }[] }>(server.base, "/api/preferences");
    const proposal = view.rules.filter((r) => r.state === "proposed");
    // The app's own proposal (learn.ts: three removals, one with a tapped reason), not one written into the fixture.
    expect(proposal).toHaveLength(1);
    expect(proposal[0]!.origin).toBe("app");
    expect(proposal[0]!.match).toEqual({ title: ["Frontend"] });
    expect(proposal[0]!.evidence).toHaveLength(3);
    expect(proposal[0]!.jobs).toBeGreaterThanOrEqual(2);
    // The removal the first run shows is the third of them, so the film's cause and effect is one story.
    expect(proposal[0]!.evidence.filter((e) => e.title.startsWith("Frontend"))).toHaveLength(3);
  } finally {
    server.stop();
  }
});

test("a graduate program and a Tamheer placement, each with a closing day within two weeks", async () => {
  const groups = await get<{ main: { program: string | null; closesOn: string | null }[]; lower: { program: string | null; closesOn: string | null }[] }>(servers[0]!.base, "/api/inbox/groups");
  const programs = [...groups.main, ...groups.lower].filter((j) => j.program);
  expect(programs.map((j) => j.program).sort()).toEqual(["graduate", "tamheer"]);
  for (const j of programs) {
    const days = (Date.parse(j.closesOn!) - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(0);
    expect(days).toBeLessThan(14);
  }
});
