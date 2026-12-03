// The rules that set jobs aside: how they match, what they do to the Inbox, how they are proposed, and the API the
// Preferences screen uses. Every proposer here is a fake; no test calls a model.
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fakeDeps, fixtureJob, fixtureWorkspace } from "../scripts/fixture_workspace.ts";
import { createApi, type Status } from "../server/api.ts";
import { createApp } from "../server/app.ts";
import {
  addProposals, addRule, getFilterResult, getScore, getStatus, inboxCount, inboxGroups, listRules, open, saveScores, scoringQueue, setStatus, skip, startScoreRun,
  scoreRuns, unreviewedSkips, updateRule, upsertJob, type JobInput, type SkipReason, type Store,
} from "../server/db/index.ts";
import { checkProposals, matchedBy, matches, NUDGE_AFTER, type Proposal, type Proposer, type Rule } from "../server/less.ts";
import { proposeRules, type ProposeOutcome } from "../server/run.ts";
import { runTask } from "./task_helper.ts";
import type { ScoringChoice } from "../server/scoring/runtimes.ts";

const CHOICE: ScoringChoice = { runtime: "claude", model: "haiku", effort: null };

const job = (title: string, location = "Riyadh", company = "Example Co"): JobInput => ({
  source: "fixture", url: `https://jobs.example.com/${encodeURIComponent(title)}/${encodeURIComponent(location)}`, company, title, location,
});

// Three new jobs, each scored by the AI at `aiScore`.
function scoredStore(aiScore = 70): { store: Store; ids: string[] } {
  const store = open(":memory:");
  const ids = [job("Senior Data Manager"), job("Data Analyst"), job("Senior Data Manager", "Jeddah")].map((j) => upsertJob(store, j).id);
  const run = startScoreRun(store, { runtime: "claude", model: "fake", effort: null, lang: "en", jobs: ids.length });
  saveScores(store, run, ids.map((jobId) => ({ jobId, aiScore, reasons: ["fits"], gaps: [], summary: "A role.", lang: "en", guard: "clean" })));
  return { store, ids };
}

// A proposed rule for senior titles, from no skip.
const seniorRule = (store: Store, title = ["senior"]): Rule =>
  addProposals(store, [{ phrase: "Fewer senior roles", match: { title }, reasons: ["seniority"], jobIds: [] }], [])[0]!;

const scores = (store: Store, ids: string[]) => ids.map((id) => getScore(store, id)!.score);

test("a match needs every field it names, and any one term of each, in any letter case", () => {
  const riyadhSenior = { title: "Senior Data Manager", company: "Example Co", location: "Riyadh" };
  expect(matches({ title: ["SENIOR"] }, riyadhSenior)).toBe(true);
  expect(matches({ title: ["head of", "senior"], location: ["jeddah"] }, riyadhSenior)).toBe(false);
  expect(matches({ title: ["head of", "senior"], location: ["jeddah", "riyadh"] }, riyadhSenior)).toBe(true);
  expect(matches({ company: ["globex"] }, { ...riyadhSenior, company: null })).toBe(false);
  expect(matches({ location: ["جدة"] }, { title: "محلل بيانات", company: null, location: "جدة" })).toBe(true);
});

// The owner's hands-on test (2026-12-02) turned "Less of this" into filtering: a rule in use sets its jobs aside.
test("a rule in use sets its jobs aside with the rule as the reason, changes no score, deletes nothing, and gives them back when it is switched off", () => {
  const { store, ids } = scoredStore(70);
  expect(inboxCount(store)).toBe(3);
  const rule = seniorRule(store);
  updateRule(store, rule.id, { state: "approved" });

  expect(scores(store, ids)).toEqual([70, 70, 70]);
  expect(inboxCount(store)).toBe(1);
  const groups = inboxGroups(store);
  expect(groups.main.map((j) => j.id)).toEqual([ids[1]!]);
  expect(groups.setAside.map((j) => j.setAside)).toEqual([
    { kind: "rule", ruleId: rule.id, field: "title", term: "senior" },
    { kind: "rule", ruleId: rule.id, field: "title", term: "senior" },
  ]);
  for (const id of ids) {
    expect(getStatus(store, id)).toBe("new");
    expect(getFilterResult(store, id).failed).toEqual([]);
  }

  updateRule(store, rule.id, { enabled: false });
  expect(inboxCount(store)).toBe(3);
  updateRule(store, rule.id, { enabled: true, state: "rejected" });
  expect(inboxCount(store)).toBe(3);
});

test("a job found after the rule was made is set aside too, keeps the AI's score, and is never queued for a score", () => {
  const { store } = scoredStore(70);
  updateRule(store, seniorRule(store).id, { state: "approved" });
  const id = upsertJob(store, job("Senior Analyst")).id;
  const waiting = upsertJob(store, { ...job("Senior Engineer"), description: "x".repeat(500) }).id;
  expect(scoringQueue(store).map((j) => j.id)).not.toContain(waiting);
  saveScores(store, startScoreRun(store, { runtime: "claude", model: "fake", effort: null, lang: "en", jobs: 1 }), [
    { jobId: id, aiScore: 80, reasons: ["fits"], gaps: [], summary: "A role.", lang: "en", guard: "clean" },
  ]);
  expect(getScore(store, id)).toMatchObject({ aiScore: 80, score: 80 });
  expect(inboxCount(store)).toBe(1);
  expect(inboxGroups(store).setAside.map((j) => j.id)).toContain(id);
});

test("a rule matches whole words in any letter case, and a place in either spelling", () => {
  const international = { title: "International Sales Intern", company: "Example Co", location: "جدة" };
  expect(matches({ title: ["intern"] }, international)).toBe(true);
  expect(matches({ title: ["intern"] }, { ...international, title: "International Sales Lead" })).toBe(false);
  expect(matches({ location: ["Jeddah"] }, international)).toBe(true);
  expect(matches({ location: ["Riyadh"] }, international)).toBe(false);
  expect(matches({ company: ["example"] }, international)).toBe(true);
  expect(matchedBy({ title: ["lead", "intern"], location: ["Jeddah"] }, international)).toEqual({ field: "title", term: "intern" });
});

test("a rule the user makes from a job is in use at once, and making it again does not add a second", () => {
  const { store, ids } = scoredStore(70);
  const made = addRule(store, { location: ["Jeddah"] }, "Fewer jobs with location Jeddah", ids[2]!);
  expect(made).toMatchObject({ state: "approved", enabled: true, source: { jobIds: [ids[2]!], reasons: [] } });
  expect(inboxCount(store)).toBe(2);
  updateRule(store, made.id, { state: "rejected" });
  expect(inboxCount(store)).toBe(3);
  expect(addRule(store, { location: ["jeddah"] }, "again", null).id).toBe(made.id);
  expect(listRules(store).filter((r) => r.state !== "rejected")).toHaveLength(1);
  expect(inboxCount(store)).toBe(2);
});

const asideIds = (store: Store) => inboxGroups(store).setAside.map((j) => j.id).sort();

test("a proposed, rejected or switched-off rule changes nothing", () => {
  const { store, ids } = scoredStore(70);
  const rule = seniorRule(store);
  expect(asideIds(store)).toEqual([]);

  updateRule(store, rule.id, { enabled: true });
  expect(asideIds(store)).toEqual([]);

  updateRule(store, rule.id, { state: "rejected" });
  expect(asideIds(store)).toEqual([]);

  updateRule(store, rule.id, { state: "approved" });
  expect(asideIds(store)).toEqual([ids[0]!, ids[2]!].sort());
  updateRule(store, rule.id, { enabled: false });
  expect(asideIds(store)).toEqual([]);
  updateRule(store, rule.id, { enabled: true, state: "rejected" });
  expect(asideIds(store)).toEqual([]);
});

test("no change to any rule changes a score", () => {
  const { store, ids } = scoredStore(40);
  const a = seniorRule(store);
  const b = seniorRule(store, ["data"]);
  const steps: [Rule, Parameters<typeof updateRule>[2]][] = [
    [a, { state: "approved" }], [b, { state: "approved" }], [a, { match: { location: ["jeddah"] } }], [b, { enabled: false }],
    [a, { phrase: "Fewer roles in Jeddah" }], [b, { enabled: true }], [a, { state: "rejected" }], [b, { state: "rejected" }],
  ];
  for (const [rule, change] of steps) {
    updateRule(store, rule.id, change);
    expect(scores(store, ids)).toEqual([40, 40, 40]);
  }
});

test("editing a rule's match moves its effect to the jobs the new match covers", () => {
  const { store, ids } = scoredStore(70);
  const rule = seniorRule(store);
  updateRule(store, rule.id, { state: "approved" });
  expect(asideIds(store)).toEqual([ids[0]!, ids[2]!].sort());
  const edited = updateRule(store, rule.id, { phrase: "Fewer roles in Jeddah", match: { location: ["jeddah"] } })!;
  expect(edited).toMatchObject({ phrase: "Fewer roles in Jeddah", match: { location: ["jeddah"] }, state: "approved" });
  expect(asideIds(store)).toEqual([ids[2]!]);
  expect(updateRule(store, 999, { state: "approved" })).toBeNull();
});

// Rules used to lower a score by a strength. A file from then loses the column and gets the AI's scores back.
test("a database from when rules lowered scores opens with the AI's own scores and no strength", () => {
  const dir = mkdtempSync(join(tmpdir(), "ksa-rules-"));
  const path = join(dir, "jobs.db");
  try {
    const old = open(path);
    const { id } = upsertJob(old, job("Senior Data Manager"));
    saveScores(old, startScoreRun(old, { runtime: "claude", model: "fake", effort: null, lang: "en", jobs: 1 }), [
      { jobId: id, aiScore: 70, reasons: ["fits"], gaps: [], summary: "A role.", lang: "en", guard: "clean" },
    ]);
    old.db.exec("ALTER TABLE less_rules ADD COLUMN strength TEXT NOT NULL DEFAULT 'medium' CHECK (strength IN ('low', 'medium', 'high'))");
    old.db.exec("INSERT INTO less_rules (phrase, match, reasons, state, enabled, strength, created_at, updated_at) VALUES ('Fewer senior roles', '{\"title\":[\"senior\"]}', '[]', 'approved', 1, 'high', '2026-12-01', '2026-12-01')");
    old.db.query("UPDATE job_scores SET score = 45 WHERE job_id = ?").run(id);
    old.db.close();

    const store = open(path);
    expect(getScore(store, id)).toMatchObject({ aiScore: 70, score: 70 });
    expect(listRules(store).map((r) => [r.phrase, r.state, r.enabled, "strength" in r])).toEqual([["Fewer senior roles", "approved", true, false]]);
    expect(addRule(store, { location: ["Jeddah"] }, "Fewer jobs in Jeddah", null).state).toBe("approved");
    store.db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// Five skipped jobs: three senior roles skipped for seniority, two in Jeddah skipped for location.
function skippedStore(): { store: Store; ids: string[] } {
  const store = open(":memory:");
  const skips: [JobInput, SkipReason[]][] = [
    [job("Senior Manager"), ["seniority"]], [job("Senior Director"), ["seniority", "salary"]], [job("Head of Data"), ["seniority"]],
    [job("Analyst", "Jeddah"), ["location"]], [job("Engineer", "Jeddah"), ["location"]],
  ];
  const ids = skips.map(([j, reasons]) => {
    const { id } = upsertJob(store, j);
    skip(store, id, reasons as [SkipReason, ...SkipReason[]]);
    return id;
  });
  return { store, ids };
}

test("with no AI chosen, proposing returns not_chosen and never calls the proposer", async () => {
  const { store } = skippedStore();
  let called = false;
  const outcome = await proposeRules(store, null, async () => {
    called = true;
    return [];
  });
  expect(outcome).toEqual({ outcome: "not_chosen" });
  expect(called).toBe(false);
  expect(unreviewedSkips(store)).toHaveLength(5);
});

test("proposing turns unreviewed skips into proposed rules, with a true source line, and marks them reviewed", async () => {
  const { store, ids } = skippedStore();
  let seen: Parameters<Proposer>[0] | null = null;
  const fake: Proposer = async (input) => {
    seen = input;
    return [
      // Claims a source it does not cover, and a reason its sources do not have.
      { phrase: "Fewer senior roles", match: { title: ["senior", "head of"] }, reasons: ["seniority", "location"] },
      { phrase: "Fewer roles in Jeddah", match: { location: ["Jeddah"] }, reasons: [] },
      { phrase: "Fewer roles everywhere", match: {}, reasons: ["other"] },
      { phrase: "Fewer roles in Dammam", match: { location: ["dammam"] }, reasons: ["location"] },
      "not a rule",
    ];
  };
  const outcome = await proposeRules(store, CHOICE, fake);
  expect(seen!.skips.map((s) => s.jobId)).toEqual(ids);
  expect(seen!.skips[1]).toMatchObject({ title: "Senior Director", reasons: ["salary", "seniority"], note: null });

  expect(outcome.outcome).toBe("ok");
  const ok = outcome as Extract<ProposeOutcome, { outcome: "ok" }>;
  expect(ok.reviewed).toBe(5);
  expect(ok.dropped).toEqual([
    "proposal 2: match must name at least one term",
    "proposal 3: its match covers none of the skips",
    "proposal 4: not an object",
  ]);
  expect(ok.proposed.map((r) => [r.phrase, r.state, r.enabled, r.source.reasons, r.source.jobIds.length])).toEqual([
    ["Fewer senior roles", "proposed", true, ["seniority"], 3],
    ["Fewer roles in Jeddah", "proposed", true, ["location"], 2],
  ]);
  expect(unreviewedSkips(store)).toEqual([]);

  // The next round sees the rules already proposed, and has no skips to review.
  expect(await proposeRules(store, CHOICE, fake)).toEqual({ outcome: "nothing" });
  skip(store, upsertJob(store, job("Senior Lead")).id, ["seniority"]);
  await proposeRules(store, CHOICE, async (input) => {
    seen = input;
    return [];
  });
  expect(seen!.existing.map((e) => e.phrase).sort()).toEqual(["Fewer roles in Jeddah", "Fewer senior roles"]);
});

test("a proposal on titles that covers one of the user's roles is dropped, and the AI is told their roles", async () => {
  const store = open(":memory:");
  for (const [title, company, reasons] of [["AI Trainer", "Outlier", ["company"]], ["AI Data Annotator", "Hays", ["role_type"]], ["AI Sales Lead", "Acme", ["other"]]] as const) {
    skip(store, upsertJob(store, job(title, "Riyadh", company)).id, [...reasons] as [SkipReason, ...SkipReason[]]);
  }
  const roles = ["AI Engineer", "Backend Engineer", "مهندس ذكاء اصطناعي"];
  let seen: Parameters<Proposer>[0] | null = null;
  const outcome = await proposeRules(store, CHOICE, async (input) => {
    seen = input;
    return [
      { phrase: "Fewer AI roles", match: { title: ["AI", "الذكاء الاصطناعي"] }, reasons: ["role_type"] },
      { phrase: "Fewer engineering roles", match: { title: ["engineer"] }, reasons: ["role_type"] },
      // The title gate counts a developer as an engineer in software work.
      { phrase: "Fewer developer roles", match: { title: ["Developer"] }, reasons: ["role_type"] },
      { phrase: "Fewer trainer and annotator roles", match: { title: ["trainer", "annotator"] }, reasons: ["role_type"] },
      // Narrowed by a company, it no longer covers the roles in general.
      { phrase: "Fewer AI roles at Outlier", match: { title: ["AI"], company: ["Outlier"] }, reasons: ["company"] },
    ];
  }, roles);
  expect(seen!.roles).toEqual(roles);
  const ok = outcome as Extract<ProposeOutcome, { outcome: "ok" }>;
  expect(ok.dropped).toEqual([
    'proposal 0: its match covers "AI Engineer", a role you look for',
    'proposal 1: its match covers "AI Engineer", a role you look for',
    'proposal 2: its match covers "Developer", a role you look for',
  ]);
  expect(ok.proposed.map((r) => r.phrase)).toEqual(["Fewer trainer and annotator roles", "Fewer AI roles at Outlier"]);
});

test("a failed proposal stores nothing and leaves the skips unreviewed", async () => {
  const { store } = skippedStore();
  const outcome = await proposeRules(store, CHOICE, async () => {
    throw new Error("claude exited 1: no output");
  });
  expect(outcome).toEqual({ outcome: "error", error: "claude exited 1: no output" });
  expect(await proposeRules(store, CHOICE, async () => ({ not: "a list" }))).toEqual({ outcome: "error", error: "the proposer's answer is not a list" });
  expect(listRules(store)).toEqual([]);
  expect(unreviewedSkips(store)).toHaveLength(5);
  expect(scoreRuns(store).map((r) => [r.purpose, r.outcome, r.outcome === "error" && r.error])).toEqual([
    ["propose", "error", "failed: claude exited 1: no output"],
    ["propose", "error", "failed: the proposer's answer is not a list"],
  ]);
});

test("Suggest rules records its tokens and cost with scoring's, under its own purpose", async () => {
  const { store } = skippedStore();
  const usage = { model: "claude-haiku-4-5", costUsd: 0.0031, tokensIn: 1200, tokensOut: 300 };
  await proposeRules(store, CHOICE, async (_input, _choice, spent) => (spent?.(usage), []));
  expect(scoreRuns(store)).toMatchObject([{ purpose: "propose", outcome: "ok", jobs: 5, scored: null, model: usage.model, costUsd: 0.0031, tokensIn: 1200, tokensOut: 300 }]);
});

test("a job skipped again after it left `skipped` counts as unreviewed again", async () => {
  const { store, ids } = skippedStore();
  await proposeRules(store, CHOICE, async () => []);
  expect(unreviewedSkips(store)).toEqual([]);
  setStatus(store, ids[0]!, "new");
  skip(store, ids[0]!, ["company"]);
  expect(unreviewedSkips(store).map((s) => [s.jobId, s.reasons])).toEqual([[ids[0]!, ["company"]]]);
});

test("checkProposals keeps at most five", () => {
  const skips = [{ jobId: "a", title: "Senior", company: null, location: null, reasons: ["seniority" as const], note: null }];
  const six = Array.from({ length: 6 }, (_, i) => ({ phrase: `Rule ${i}`, match: { title: ["senior"] }, reasons: [] }));
  const { proposals, dropped } = checkProposals(six, skips);
  expect(proposals.map((p: Proposal) => p.phrase)).toEqual(["Rule 0", "Rule 1", "Rule 2", "Rule 3", "Rule 4"]);
  expect(dropped).toEqual(["proposal 5: more than 5 proposals"]);
});

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const c of cleanups.splice(0).reverse()) c();
});

function api(propose: Proposer, choice: ScoringChoice | null = CHOICE) {
  const { ws, cleanup } = fixtureWorkspace({ jobs: 2 });
  writeFileSync(ws.prefs, JSON.stringify({ scoring: choice }));
  const server = createApi(ws, { ...fakeDeps(), propose });
  cleanups.push(cleanup, () => server.close());
  const app = createApp({ api: server.routes });
  const call = async <T>(method: string, path: string, body?: unknown) => {
    const res = await app.request(`/api${path}`, {
      method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json()) as T };
  };
  return { ws, call, propose: () => runTask<ProposeOutcome>(app, { kind: "propose" }) };
}

test("status says the nudge is due from five unreviewed skips, and proposing clears it", async () => {
  const { ws, call, propose } = api(async () => [{ phrase: "Fewer roles in Jeddah", match: { location: ["jeddah"] }, reasons: ["location"] }]);
  const store = open(ws.db, ws.repo);
  for (let n = 1; n < NUDGE_AFTER; n++) skip(store, upsertJob(store, { ...fixtureJob(10 + n), location: "Jeddah" }).id, ["salary"]);
  store.db.close();
  expect((await call<Status>("GET", "/status")).body.lessOfThis).toEqual({ unreviewedSkips: 4, nudge: false, proposed: 0, unseen: 0 });

  const again = open(ws.db, ws.repo);
  skip(again, upsertJob(again, { ...fixtureJob(20), location: "Jeddah" }).id, ["salary"]);
  again.db.close();
  expect((await call<Status>("GET", "/status")).body.lessOfThis).toEqual({ unreviewedSkips: 5, nudge: true, proposed: 0, unseen: 0 });

  const proposed = await propose();
  expect(proposed.status).toBe(200);
  expect(proposed.body).toMatchObject({ outcome: "ok", reviewed: 5, dropped: [] });
  expect((await call<Status>("GET", "/status")).body.lessOfThis).toEqual({ unreviewedSkips: 0, nudge: false, proposed: 1, unseen: 1 });
});

test("the rules API lists, approves, edits, switches and rejects, and refuses bad changes", async () => {
  const { ws, call, propose } = api(async () => [], null);
  expect((await propose()).body).toEqual({ outcome: "not_chosen" });

  const store = open(ws.db, ws.repo);
  const [rule] = addProposals(store, [{ phrase: "Fewer analyst roles", match: { title: ["analyst"] }, reasons: ["role_type"], jobIds: [] }], []);
  store.db.close();
  const path = `/rules/${rule!.id}`;

  expect((await call<Rule[]>("GET", "/rules")).body.map((r) => r.phrase)).toEqual(["Fewer analyst roles"]);
  expect((await call<Rule>("PATCH", path, { state: "approved" })).body).toMatchObject({ state: "approved", enabled: true });
  expect((await call<Rule>("PATCH", path, { phrase: "  Fewer data roles ", match: { title: ["data"] } })).body).toMatchObject({ phrase: "Fewer data roles", match: { title: ["data"] } });
  expect((await call<Rule>("PATCH", path, { enabled: false })).body.enabled).toBe(false);
  expect((await call<Rule>("PATCH", path, { state: "rejected" })).body.state).toBe("rejected");

  for (const bad of [{}, { state: "gone" }, { strength: "high" }, { enabled: "yes" }, { phrase: " " }, { match: {} }, { match: { salary: ["low"] } }, { points: 10 }]) {
    const res = await call<{ code: string }>("PATCH", path, bad);
    expect([JSON.stringify(bad), res.status, res.body.code]).toEqual([JSON.stringify(bad), 400, "bad_request"]);
  }
  expect((await call<{ code: string }>("PATCH", "/rules/999", { state: "approved" })).status).toBe(404);
  expect((await call<Rule[]>("GET", "/rules")).body[0]).toMatchObject({ phrase: "Fewer data roles", state: "rejected", enabled: false });
});

test("a second propose request while one runs joins it, so the AI runs once", async () => {
  let calls = 0;
  let finish = () => {};
  const { ws, call, propose } = api(async () => {
    calls++;
    await new Promise<void>((resolve) => (finish = resolve));
    return [{ phrase: "Fewer roles in Jeddah", match: { location: ["jeddah"] }, reasons: ["location"] }];
  });
  const store = open(ws.db, ws.repo);
  skip(store, upsertJob(store, { ...fixtureJob(30), location: "Jeddah" }).id, ["location"]);
  store.db.close();
  const first = propose();
  const second = propose();
  while (calls === 0) await Bun.sleep(5);
  finish();
  const answers = await Promise.all([first, second]);
  expect(calls).toBe(1);
  expect(answers.map((a) => a.body.outcome)).toEqual(["ok", "ok"]);
  expect((await call<Rule[]>("GET", "/rules")).body).toHaveLength(1);
});
