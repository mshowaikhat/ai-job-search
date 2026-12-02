// The Inbox's rules as a person meets them: what is listed under Today, what a search finds, what a row says about
// its score, why a job was set aside, and which job opens next.
import { describe, expect, test } from "bun:test";
import type { InboxEntry, InboxGroups, ScoringQueue, ScoringRun } from "../src/lib/api.ts";
import { asideLabel, asideReason, closing, foundOn, matches, nextAfter, programsOnly, scoreState, search, sections, without, withSeen } from "../src/inbox/model.ts";

const job = (over: Partial<InboxEntry> = {}): InboxEntry => ({
  id: "a", title: "Data Engineer", company: "Example Co", location: "Riyadh", remote: null, postedAt: "2026-11-30", firstSeen: "2026-12-02T08:00:00.000Z",
  url: "https://jobs.example.com/1", salaryText: null, salary: null, employmentType: null, summary: null, fresh: true, seen: false, score: null, labels: [],
  group: "main", tier: "on_target", why: { code: "role", term: "Data Engineer" }, setAside: null, workMode: null,
  text: { state: "ready", source: "list", at: null }, places: [], copies: [], merged: [], program: null, closesOn: null, ...over,
});
const groups = (main: InboxEntry[], lower: InboxEntry[] = [], setAside: InboxEntry[] = []): InboxGroups => ({ main, lower, setAside });
const queue = (over: Partial<ScoringQueue> = {}): ScoringQueue => ({ queued: [], waitingText: [], failed: [], auto: { on: false, perCheck: 24 }, run: null, ...over });
const run = (states: ScoringRun["states"], finished: ScoringRun["finished"] = null): ScoringRun => ({
  id: 1, startedAt: "2026-12-02T08:00:00.000Z", jobs: 1, read: 0, scored: 0, failed: 0, states, remaining: 0, stopping: false, finished,
});

describe("the list", () => {
  test("jobs found today come first, under Today, and the rest under Earlier, each in the server's order", () => {
    const now = new Date(2026, 11, 2, 15);
    const today = (h: number) => new Date(2026, 11, 2, h).toISOString();
    const main = [job({ id: "a", firstSeen: today(9) }), job({ id: "b", firstSeen: new Date(2026, 11, 1, 23).toISOString() }), job({ id: "c", firstSeen: today(0) })];
    const parts = sections(main, now);
    expect(parts.today.map((j) => j.id)).toEqual(["a", "c"]);
    expect(parts.earlier.map((j) => j.id)).toEqual(["b"]);
  });

  test("a search finds every word in the title or the company, whatever the case or the Arabic letter form", () => {
    expect(matches(job(), "engineer example")).toBe(true);
    expect(matches(job(), "ENGINEER")).toBe(true);
    expect(matches(job(), "designer")).toBe(false);
    expect(matches(job({ title: "مهندس بيانات", company: "شركة الأمثلة" }), "الامثله")).toBe(true);
    expect(matches(job(), "   ")).toBe(true);
  });

  test("a search narrows all three groups and an empty one changes nothing", () => {
    const g = groups([job({ id: "a" })], [job({ id: "b", title: "Network Engineer" })], [job({ id: "c", title: "Sales Lead" })]);
    expect(search(g, "")).toBe(g);
    const found = search(g, "engineer");
    expect([found.main.length, found.lower.length, found.setAside.length]).toEqual([1, 1, 0]);
  });

  test("after a job leaves, the one under it opens, or the one above when it was last", () => {
    expect(nextAfter(["a", "b", "c"], "b")).toBe("c");
    expect(nextAfter(["a", "b", "c"], "c")).toBe("b");
    expect(nextAfter(["a"], "a")).toBeNull();
  });

  test("a job is taken out of, or marked read in, whichever group holds it", () => {
    const g = groups([job({ id: "a" })], [job({ id: "b" })]);
    expect(without(g, "b").lower).toEqual([]);
    expect(withSeen(g, "b", true).lower[0]!.seen).toBe(true);
    expect(withSeen(g, "b", true).main[0]!.seen).toBe(false);
  });
});

describe("a job's score state", () => {
  const scored = job({ score: { score: 62, band: "worth_a_look", fit: "good", reasons: [], gaps: [], ar: null, verdicts: null } });

  test("a scored job says its fit, whatever else is going on", () => {
    expect(scoreState(scored, queue(), run({ a: "scoring" }))).toEqual({ kind: "scored", fit: "good", score: 62 });
  });

  test("a job in the run under way is queued or scoring", () => {
    expect(scoreState(job(), queue(), run({ a: "queued" })).kind).toBe("queued");
    expect(scoreState(job(), queue(), run({ a: "scoring" })).kind).toBe("scoring");
  });

  test("a finished run no longer marks a job as scoring", () => {
    expect(scoreState(job(), queue(), run({ a: "scoring" }, { at: "2026-12-02T09:00:00.000Z", outcome: "ok", scored: 0 })).kind).toBe("none");
  });

  test("a failure keeps its reason", () => {
    expect(scoreState(job(), queue({ failed: [{ id: "a", reason: "timeout", detail: null }] }), null)).toEqual({ kind: "failed", reason: "timeout" });
  });

  test("a job with no posting text waits for it, and one with text offers a score", () => {
    expect(scoreState(job({ text: { state: "waiting", source: null, at: null } }), queue(), null).kind).toBe("waiting_text");
    expect(scoreState(job(), queue(), null).kind).toBe("none");
  });
});

describe("why a job was set aside", () => {
  test("a hard filter names the choice it failed, and the row says the job's own word where it has one", () => {
    const remote = job({ group: "set_aside", workMode: "remote", setAside: { kind: "filter", filters: ["work_mode"] } });
    expect(asideReason(remote)).toEqual({ key: "aside.filter.work_mode" });
    expect(asideLabel(remote)).toEqual({ key: "work.remote" });
    expect(asideLabel(job({ group: "set_aside", setAside: { kind: "filter", filters: ["work_mode"] } }))).toEqual({ key: "aside.row.work_mode" });
  });

  test("a left-out word and a level are quoted", () => {
    const senior = job({ group: "set_aside", setAside: { kind: "off_target", why: { code: "stage", term: "Senior" } } });
    expect(asideReason(senior)).toEqual({ key: "aside.stage", vars: { term: "Senior" } });
    const left = job({ group: "set_aside", setAside: { kind: "off_target", why: { code: "left_out", term: "sales" } } });
    expect(asideLabel(left)).toEqual({ key: "aside.row.leftOut", vars: { term: "sales" } });
  });

  test("a job in the list has no reason", () => {
    expect(asideReason(job())).toBeNull();
    expect(asideLabel(job())).toBeNull();
  });
});

test("where a job was found comes from its link and its merged copies", () => {
  expect(foundOn(job({ url: "https://sa.linkedin.com/jobs/view/1" }))).toBe("linkedin");
  expect(foundOn(job())).toBe("company");
  expect(foundOn(job({ copies: [{ id: "x", source: "linkedin-search", url: "https://www.linkedin.com/jobs/view/2" }] }))).toBe("both");
});

test("the programmes filter shows one kind, or both, in every group", () => {
  const all = groups([job({ id: "g", program: "graduate" }), job({ id: "x" })], [job({ id: "t", program: "tamheer" })], [job({ id: "g2", program: "graduate" })]);
  const ids = (g: InboxGroups) => [...g.main, ...g.lower, ...g.setAside].map((j) => j.id);
  expect(ids(programsOnly(all, "graduate"))).toEqual(["g", "g2"]);
  expect(ids(programsOnly(all, "tamheer"))).toEqual(["t"]);
  expect(ids(programsOnly(all, "programs"))).toEqual(["g", "t", "g2"]);
});

test("a row names a closing date two weeks off or nearer, says when it has passed, and leaves out one further off", () => {
  const now = new Date(2026, 11, 2, 15);
  expect(closing(job({ closesOn: "2026-12-08" }), now)).toEqual({ kind: "open", days: 6 });
  expect(closing(job({ closesOn: "2026-12-02" }), now)).toEqual({ kind: "open", days: 0 });
  expect(closing(job({ closesOn: "2026-12-01" }), now)).toEqual({ kind: "closed" });
  expect(closing(job({ closesOn: "2026-12-30" }), now)).toBeNull();
  expect(closing(job(), now)).toBeNull();
});
