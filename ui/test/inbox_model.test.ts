// The Inbox's rules as a person meets them: what is listed under Today, what a search finds, what a row says about
// its score, why a job was set aside, and which job opens next.
import { describe, expect, test } from "bun:test";
import type { Activity, InboxEntry, InboxGroups, InboxView, ScoringQueue, ScoringRun } from "../src/lib/api.ts";
import { inboxOrder, placeRank } from "../server/db/index.ts";
import {
  asideLabel, asideReason, closing, foundOn, holdOf, holdOrder, matches, nextAfter, pagesRemoved, pagesSeen, pagesWithout, programsOnly, readsTexts, scoreState, search, sections, viewRemoved,
  toScoreKey, unreadOf, viewSeen, viewWithout, type AsidePages,
} from "../src/inbox/model.ts";

const job = (over: Partial<InboxEntry> = {}): InboxEntry => ({
  id: "a", title: "Data Engineer", company: "Example Co", location: "Riyadh", remote: null, postedAt: "2026-11-30", firstSeen: "2026-12-02T08:00:00.000Z",
  url: "https://jobs.example.com/1", source: "ats-search", salaryText: null, salary: null, employmentType: null, summary: null, fresh: true, seen: false, score: null, labels: [],
  group: "main", tier: "on_target", why: { code: "role", term: "Data Engineer" }, setAside: null, workMode: null,
  text: { state: "ready", source: "list", at: null }, places: [], copies: [], merged: [], program: null, door: null, agency: false, closesOn: null, ...over,
});
const groups = (main: InboxEntry[], lower: InboxEntry[] = [], setAside: InboxEntry[] = []): InboxGroups => ({ main, unscored: [], lower, setAside });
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

  // The page holds the main and lower groups, Set aside counted, and the pages of Set aside it has loaded.
  const aside = (id: string, over: Partial<InboxEntry> = {}) => job({ id, title: "Registered Nurse", group: "set_aside", setAside: { kind: "low_score", score: 20 }, ...over });
  const view = (): InboxView => ({ main: [job({ id: "a" })], unscored: [], lower: [job({ id: "b" })], setAside: { count: 2, programs: { graduate: 1, tamheer: 0 } }, last: null });
  const pages = (): AsidePages => ({ pages: [{ total: 2, jobs: [aside("g", { program: "graduate" }), aside("h")] }], pageParams: [0] });
  const ids = (p: AsidePages) => p.pages.flatMap((page) => page.jobs.map((j) => j.id));

  test("a job is taken out of, or marked read in, whichever group holds it, Set aside's loaded pages and count included", () => {
    expect(viewWithout(view(), view().lower[0]!).lower).toEqual([]);
    expect(viewSeen(view(), "b", true).lower[0]!.seen).toBe(true);
    expect(viewSeen(view(), "b", true).main[0]!.seen).toBe(false);
    // Saved out of Set aside: it leaves the count, its programme's count and the pages.
    expect(viewWithout(view(), pages().pages[0]!.jobs[0]!).setAside).toEqual({ count: 1, programs: { graduate: 0, tamheer: 0 } });
    expect(pagesWithout(pages(), "g").pages[0]).toMatchObject({ total: 1, jobs: [{ id: "h" }] });
    expect(pagesWithout(pages(), "a")).toEqual(pages());
    expect(pagesSeen(pages(), "h", true).pages[0]!.jobs[1]!.seen).toBe(true);
  });

  test("a job the AI has still to read is among the unread, marked read and taken out like any other", () => {
    const waits: InboxView = { ...view(), unscored: [job({ id: "u", group: "unscored" })] };
    expect(unreadOf(waits)).toBe(2);
    expect(unreadOf(viewSeen(waits, "u", true))).toBe(1);
    expect(viewWithout(waits, waits.unscored[0]!).unscored).toEqual([]);
    expect(search({ ...waits, setAside: [] }, "engineer").unscored.map((j) => j.id)).toEqual(["u"]);
  });

  test("Not for me puts a job at the head of Set aside, counted once, and in a search's pages only when the search finds it", () => {
    const a = view().main[0]!;
    expect(viewRemoved(view(), a)).toEqual({ main: [], unscored: [], lower: view().lower, setAside: { count: 3, programs: { graduate: 1, tamheer: 0 } }, last: null });
    const all = pagesRemoved(pages(), a, { query: "", only: null, look: false }, null);
    expect([ids(all), all.pages[0]!.total]).toEqual([["a", "g", "h"], 3]);
    expect(all.pages[0]!.jobs[0]).toMatchObject({ group: "set_aside", setAside: { kind: "removed" }, seen: true });
    expect(pagesRemoved(pages(), a, { query: "nurse", only: null, look: false }, null)).toEqual(pages());
    expect(pagesRemoved(pages(), a, { query: "", only: "graduate", look: false }, null)).toEqual(pages());
    // A job the app set aside, removed by the user, moves to the head and is not counted twice.
    const g = pages().pages[0]!.jobs[0]!;
    expect(viewRemoved(view(), g).setAside.count).toBe(2);
    const moved = pagesRemoved(pages(), g, { query: "", only: null, look: false }, null);
    expect([ids(moved), moved.pages[0]!.total, moved.pages[0]!.jobs[0]!.setAside]).toEqual([["g", "h"], 2, { kind: "removed" }]);
  });
});

describe("the list's order", () => {
  const scoredAt = (id: string, score: number, over: Partial<InboxEntry> = {}) =>
    job({ id, score: { score, band: "strong", fit: "strong", reasons: [], gaps: [], ar: null, verdicts: null, held: null }, ...over });
  const ids = (list: InboxEntry[]) => list.map((j) => j.id);

  test("a better fit is never below a worse one, whatever its tier or how fresh it is", () => {
    const list = [
      scoredAt("on45", 45, { tier: "on_target", fresh: true }),
      scoredAt("maybe82", 82, { tier: "maybe", fresh: false, postedAt: "2026-10-01" }),
      job({ id: "unscored", tier: "on_target", fresh: true }),
      scoredAt("on60", 60),
    ];
    expect(ids([...list].sort(inboxOrder))).toEqual(["maybe82", "on60", "on45", "unscored"]);
  });

  test("jobs not yet scored go on target first, then the latest check's, then the most recently posted", () => {
    const list = [
      job({ id: "maybe-new", tier: "maybe", fresh: true, postedAt: "2026-12-01" }),
      job({ id: "on-old", tier: "on_target", fresh: false, postedAt: "2026-11-01" }),
      job({ id: "on-fresh-older", tier: "on_target", fresh: true, postedAt: "2026-11-20" }),
      job({ id: "on-fresh-newer", tier: "on_target", fresh: true, postedAt: "2026-11-29" }),
    ];
    expect(ids([...list].sort(inboxOrder))).toEqual(["on-fresh-newer", "on-fresh-older", "on-old", "maybe-new"]);
  });

  describe("with the places ranked", () => {
    const ranked = ["Eastern Province", "Riyadh"];
    const sort = (list: InboxEntry[], places: readonly string[] = ranked) => {
      const ranks = new Map(list.map((j) => [j.id, places.length > 1 ? placeRank(j, places) : 0]));
      return ids([...list].sort((a, b) => inboxOrder(a, b, (e) => ranks.get(e.id) ?? 0)));
    };

    test("a job in the first place goes above one in the second when both are in the same fit band", () => {
      const list = [scoredAt("riyadh90", 90, { location: "Riyadh, Saudi Arabia" }), scoredAt("dammam80", 80, { location: "Dammam, Saudi Arabia" })];
      expect(ids([...list].sort(inboxOrder))).toEqual(["riyadh90", "dammam80"]);
      expect(sort(list)).toEqual(["dammam80", "riyadh90"]);
    });

    test("a better fit band still goes above a better place, and the score orders jobs in one place", () => {
      const list = [
        scoredAt("dammam70", 70, { location: "Dammam" }),
        scoredAt("riyadh90", 90, { location: "Riyadh" }),
        scoredAt("dammam85", 85, { location: "Al Khobar" }),
      ];
      expect(sort(list)).toEqual(["dammam85", "riyadh90", "dammam70"]);
    });

    test("an agency's posting stays below a named employer's, whatever its fit band or its place", () => {
      const list = [
        scoredAt("agency-dammam95", 95, { location: "Dammam", agency: true }),
        scoredAt("bank-riyadh60", 60, { location: "Riyadh" }),
        scoredAt("bank-dammam90", 90, { location: "Dammam" }),
      ];
      expect(sort(list)).toEqual(["bank-dammam90", "bank-riyadh60", "agency-dammam95"]);
    });

    test("a region the user ranks holds its cities, and a job with another place or none comes after every ranked place", () => {
      expect(placeRank(job({ location: "Dhahran, Saudi Arabia" }), ranked)).toBe(0);
      expect(placeRank(job({ location: "Riyadh" }), ranked)).toBe(1);
      expect(placeRank(job({ location: "Jeddah" }), ranked)).toBe(2);
      expect(placeRank(job({ location: null }), ranked)).toBe(2);
      // Only the country: it could be in either place, so it ranks behind the first and is not hidden.
      expect(placeRank(job({ location: "Saudi Arabia" }), ranked)).toBe(0.5);
    });

    test("a city listed before its region ranks the rest of the region behind it, and a merged job's other places count", () => {
      const both = ["Dammam", "Eastern Province", "Riyadh"];
      expect(placeRank(job({ location: "Dammam" }), both)).toBe(0);
      expect(placeRank(job({ location: "Al Khobar" }), both)).toBe(1);
      expect(placeRank(job({ location: "Riyadh", places: ["Dammam"] }), both)).toBe(0);
    });

    test("one place, or none, leaves the order by score alone", () => {
      const list = [scoredAt("riyadh90", 90, { location: "Riyadh" }), scoredAt("dammam80", 80, { location: "Dammam" })];
      expect(sort(list, ["Dammam"])).toEqual(["riyadh90", "dammam80"]);
      expect(sort(list, [])).toEqual(["riyadh90", "dammam80"]);
    });
  });

  test("while the person reads, a score arriving moves no row", () => {
    const before = groups([scoredAt("a", 70), job({ id: "b" }), job({ id: "c" })]);
    const held = holdOf(before);
    // The server now puts c, scored 90, first.
    const after = groups([scoredAt("c", 90), scoredAt("a", 70), job({ id: "b" })]);
    expect(ids(holdOrder(after, held).main)).toEqual(["a", "b", "c"]);
    // Taken again (the list loads, or a scoring run ends), the order is the server's.
    expect(ids(holdOrder(after, holdOf(after)).main)).toEqual(["c", "a", "b"]);
  });

  test("a job new to the list lands after the job the server puts before it", () => {
    const held = holdOf(groups([job({ id: "a" }), job({ id: "b" }), job({ id: "c" })]));
    const after = groups([job({ id: "new0" }), job({ id: "b" }), job({ id: "new1" }), job({ id: "new2" }), job({ id: "a" }), job({ id: "c" })]);
    expect(ids(holdOrder(after, held).main)).toEqual(["new0", "a", "b", "new1", "new2", "c"]);
  });

  test("a removed job heads Set aside, and one brought back returns to its place", () => {
    const start = groups([job({ id: "a" }), job({ id: "b" }), job({ id: "c" })], [], [job({ id: "x", group: "set_aside" })]);
    const held = holdOf(start);
    const removed = groups([job({ id: "a" }), job({ id: "c" })], [], [job({ id: "x", group: "set_aside" }), job({ id: "b", group: "set_aside" })]);
    expect(ids(holdOrder(removed, held).setAside)).toEqual(["b", "x"]);
    expect(ids(holdOrder(groups([job({ id: "a" }), job({ id: "c" }), job({ id: "b" })]), held).main)).toEqual(["a", "b", "c"]);
  });
});

describe("a job's score state", () => {
  const scored = job({ score: { score: 62, band: "worth_a_look", fit: "good", reasons: [], gaps: [], ar: null, verdicts: null, held: null } });

  test("a scored job says its fit, and the run while it is scored again", () => {
    expect(scoreState(scored, queue(), null, false)).toEqual({ kind: "scored", fit: "good", score: 62 });
    expect(scoreState(scored, queue(), run({ a: "scoring" }), false).kind).toBe("scoring");
    expect(scoreState(scored, queue(), run({ a: "scoring" }, { at: "2026-12-02T09:00:00.000Z", outcome: "ok", scored: 1 }), false)).toEqual({ kind: "scored", fit: "good", score: 62 });
  });

  test("a job in the run under way is queued or scoring", () => {
    expect(scoreState(job(), queue(), run({ a: "queued" }), false).kind).toBe("queued");
    expect(scoreState(job(), queue(), run({ a: "scoring" }), false).kind).toBe("scoring");
  });

  test("a finished run no longer marks a job as scoring", () => {
    expect(scoreState(job(), queue(), run({ a: "scoring" }, { at: "2026-12-02T09:00:00.000Z", outcome: "ok", scored: 0 }), false).kind).toBe("none");
  });

  test("a failure keeps its reason", () => {
    expect(scoreState(job(), queue({ failed: [{ id: "a", reason: "timeout", detail: null }] }), null, false)).toEqual({ kind: "failed", reason: "timeout" });
  });

  test("a job with no posting text says whether this search or the next one reads it, and one with text offers a score", () => {
    const text = (state: InboxEntry["text"]["state"]) => job({ text: { state, source: null, at: null } });
    const read = (phase: Activity["phase"], state: InboxEntry["text"]["state"] = "waiting") => scoreState(text(state), queue(), null, readsTexts({ activity: { phase } as Activity }));
    expect([read("checking"), read("reading"), read("scoring"), read("done"), read("idle")].map((s) => s.kind === "waiting_text" && s.read)).toEqual(["now", "now", "next", "next", "next"]);
    // One a fetch could not get is not promised again.
    expect(read("checking", "blocked")).toEqual({ kind: "waiting_text", read: null });
    expect(scoreState(job(), queue(), null, false).kind).toBe("none");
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

  test("a different field names the word that put it there, and a title with none of the roles says so", () => {
    const field = job({ group: "set_aside", setAside: { kind: "off_target", why: { code: "other_field", term: "sales" } } });
    expect(asideReason(field)).toEqual({ key: "aside.otherField", vars: { term: "sales" } });
    expect(asideLabel(field)).toEqual({ key: "aside.row.otherField", vars: { term: "sales" } });
    const none = job({ group: "set_aside", setAside: { kind: "off_target", why: { code: "no_match", term: null } } });
    expect(asideReason(none)).toEqual({ key: "aside.noMatch" });
    expect(asideLabel(none)).toEqual({ key: "aside.row.noMatch" });
  });

  test("a posting for a current student has a reason of its own", () => {
    const student = job({ group: "set_aside", setAside: { kind: "off_target", why: { code: "student_only", term: "currently pursuing" } } });
    expect(asideReason(student)).toEqual({ key: "aside.student" });
    expect(asideLabel(student)).toEqual({ key: "aside.row.student" });
  });

  test("an event or a list of jobs has its own reason beside the student's and the field's", () => {
    const event = job({ group: "set_aside", setAside: { kind: "off_target", why: { code: "not_a_job", term: "career expo" } } });
    expect(asideReason(event)).toEqual({ key: "aside.notJob" });
    expect(asideLabel(event)).toEqual({ key: "aside.row.notJob" });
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
  // A channel post's apply link is often a LinkedIn or careers link: the job is still one only Telegram gave.
  expect(foundOn(job({ source: "telegram-search", url: "https://www.linkedin.com/jobs/view/3" }))).toBe("telegram");
  expect(foundOn(job({ source: "telegram-search", copies: [{ id: "y", source: "company:Example Co", url: "https://jobs.example.com/9" }] }))).toBe("company");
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

// The line over the list says what is still to score. After a Find whose scoring stopped at its per-check limit with jobs
// left, it says more are waiting to be scored, so the person knows the rest were not forgotten.
test("the jobs a Find's per-check limit left queued are said as waiting to be scored", () => {
  const done = (over: Partial<Extract<Activity, { phase: "done" }>> = {}): Activity => ({
    phase: "done", at: "2026-12-09T08:00:00.000Z", ok: true, error: null, found: 50, read: 40, scored: 24, problem: null, stopped: false,
    remaining: 27, waitingText: 0, landed: { main: 30, unscored: 0, lower: 10, setAside: 10, notListed: 0 }, ...over,
  });
  expect(toScoreKey(done())).toBe("inbox.moreWaiting");
  // Scoring off, or nothing scored: the jobs were never started on.
  expect(toScoreKey(done({ scored: 0 }))).toBe("inbox.notScored");
  // Stopped by the person, or on a problem: the line says that instead.
  expect(toScoreKey(done({ stopped: true }))).toBe("inbox.notScored");
  expect(toScoreKey(done({ ok: false, problem: "limit" }))).toBe("inbox.notScored");
  expect(toScoreKey(done({ remaining: 0 }))).toBe("inbox.notScored");
  expect(toScoreKey({ phase: "idle" })).toBe("inbox.notScored");
  expect(toScoreKey(undefined)).toBe("inbox.notScored");
});
