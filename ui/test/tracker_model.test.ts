// The Tracker's rules as a person meets them: how the list is sectioned, what a row and the next step say at each
// stage, which moves a job can make, and what the empty Tracker offers.
import { describe, expect, test } from "bun:test";
import type { InboxEntry, Tracked } from "../src/lib/api.ts";
import { counted, message } from "../src/lib/i18n.tsx";
import {
  canMoveTo, companyOf, endings, historyText, keyOfJob, linkOf, mainAction, nextAfter, nextStep, picks, quietDays, reached, removable, reopenTo, rowNote, sections, sinceWord, titleOf,
  withItem, type Words,
} from "../src/tracker/model.ts";

const NOW = new Date(2026, 11, 2, 15);
const day = (offset: number) => {
  const at = new Date(2026, 11, 2 + offset, 12);
  return `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, "0")}-${String(at.getDate()).padStart(2, "0")}`;
};
const words = (lang: "en" | "ar" = "en"): Words => ({ lang, t: (key, vars) => message(lang, key, vars), count: (key, n, vars) => counted(lang, key, n, vars) });
const EN = words();

const job = (over: Partial<InboxEntry> = {}): InboxEntry => ({
  id: "a", title: "Data Analyst, Finance", company: "Example Co", location: "Riyadh", remote: null, postedAt: "2026-11-30", firstSeen: "2026-12-01T08:00:00.000Z",
  url: "https://jobs.example.com/1", source: "ats-search", salaryText: null, salary: null, employmentType: null, summary: null, fresh: true, seen: true, score: null, labels: [],
  group: "main", tier: "on_target", why: { code: "role", term: "Data Analyst" }, setAside: null, workMode: null,
  text: { state: "ready", source: "list", at: null }, places: [], copies: [], merged: [], program: null, door: null, agency: false, closesOn: null, ...over,
});
const item = (over: Partial<Tracked> = {}): Tracked => ({
  key: "row-1", company: "Example Co", role: "Data Analyst Finance", status: "applied", stage: "applied", date: day(-5), deadline: null, lastActivity: day(-5), source: null,
  followUps: 0, interviewOn: null, history: [], job: null, ...over,
});
const saved = (over: Partial<Tracked> = {}) => item({ key: "job:a", status: "saved", stage: "saved", date: day(0), lastActivity: day(0), job: job(), ...over });

describe("the list", () => {
  test("has one section per stage that holds something, in the order a job goes through them, and what ended apart", () => {
    const list = [saved(), item({ key: "row-1", stage: "interview", status: "interview" }), item({ key: "row-2" }), item({ key: "row-3", stage: "ended", status: "rejected" })];
    const parts = sections(list);
    expect(parts.open.map((s) => [s.stage, s.items.map((i) => i.key)])).toEqual([["saved", ["job:a"]], ["applied", ["row-2"]], ["interview", ["row-1"]]]);
    expect(parts.ended.map((i) => i.key)).toEqual(["row-3"]);
  });

  test("a changed item takes its place at the head of its new stage, under its new key", () => {
    const list = [saved(), item({ key: "row-1", stage: "drafted", status: "drafted" }), item({ key: "row-2" })];
    const moved = item({ key: "row-3", stage: "drafted", status: "drafted", job: job() });
    expect(withItem(list, "job:a", moved).map((i) => i.key)).toEqual(["row-3", "row-1", "row-2"]);
    expect(withItem(list, "row-2", item({ key: "row-2", stage: "ended", status: "rejected" })).map((i) => i.key)).toEqual(["job:a", "row-1", "row-2"]);
    expect(withItem(list, "row-1", null).map((i) => i.key)).toEqual(["job:a", "row-2"]);
  });

  test("after an item leaves, the one below it opens, or the one above when it was last", () => {
    expect(nextAfter(["a", "b", "c"], "b")).toBe("c");
    expect(nextAfter(["a", "b", "c"], "c")).toBe("b");
    expect(nextAfter(["a"], "a")).toBeNull();
  });

  test("an item is named as its posting names it, since the tracker file cannot hold a comma", () => {
    const row = item({ job: job() });
    expect(titleOf(row)).toBe("Data Analyst, Finance");
    expect(companyOf(row)).toBe("Example Co");
    expect(titleOf(item())).toBe("Data Analyst Finance");
  });

  test("the posting's link is the stored job's, else the row's own when it is a web address", () => {
    expect(linkOf(item({ job: job() }))).toBe("https://jobs.example.com/1");
    expect(linkOf(item({ source: "https://careers.example.org/9" }))).toBe("https://careers.example.org/9");
    expect(linkOf(item({ source: "javascript:alert(1)" }))).toBeNull();
    expect(linkOf(item())).toBeNull();
  });
});

describe("what a row says", () => {
  test("a job not yet sent says when applications close, and asks for attention in the last three days", () => {
    expect(rowNote(saved({ deadline: day(6) }), NOW, EN)).toEqual({ text: "Closes 8 Dec", strong: false });
    expect(rowNote(saved({ deadline: day(1) }), NOW, EN)).toEqual({ text: "Closes tomorrow", strong: true });
    expect(rowNote(saved({ deadline: day(-2) }), NOW, EN)).toBeNull();
    expect(rowNote(saved(), NOW, EN)).toBeNull();
  });

  test("an application says nothing while a reply can still be expected, then counts the days without one", () => {
    expect(rowNote(item({ lastActivity: day(-29) }), NOW, EN)).toBeNull();
    expect(rowNote(item({ lastActivity: day(-41) }), NOW, EN)).toEqual({ text: "No reply for 41 days", strong: true });
    expect(quietDays(item({ stage: "interview", status: "interview", lastActivity: day(-60) }), NOW)).toBeNull();
  });

  test("an interview says its day, or that none is set", () => {
    const interview = (over: Partial<Tracked>) => item({ stage: "interview", status: "interview", ...over });
    expect(rowNote(interview({}), NOW, EN)).toEqual({ text: "No day set", strong: false });
    expect(rowNote(interview({ interviewOn: day(0) }), NOW, EN)).toEqual({ text: "Interview today", strong: true });
    expect(rowNote(interview({ interviewOn: day(3) }), NOW, EN)).toEqual({ text: "Interview 5 Dec", strong: true });
    expect(rowNote(interview({ interviewOn: day(-4) }), NOW, EN)).toEqual({ text: "Interviewed 28 Nov", strong: false });
  });

  test("an ended application says how it ended, and an unknown status reads as closed", () => {
    expect(rowNote(item({ stage: "ended", status: "no_response" }), NOW, EN)?.text).toBe("No reply");
    expect(rowNote(item({ stage: "ended", status: "ghosted" }), NOW, EN)?.text).toBe("Closed");
  });

  test("the corner of the pane says when the item reached its stage, in Arabic too", () => {
    expect(sinceWord(saved(), NOW, EN)).toBe("Saved today");
    expect(sinceWord(item({ date: day(-41) }), NOW, EN)).toBe("Applied 22 Oct");
    expect(sinceWord(saved(), NOW, words("ar"))).toBe("حُفظت اليوم");
    expect(sinceWord(item({ date: null, lastActivity: null }), NOW, EN)).toBeNull();
  });
});

describe("the next step", () => {
  test("a saved job asks for the decision, and a deadline takes the title", () => {
    expect(nextStep(saved(), NOW, EN)).toEqual({ title: "Decide whether to apply", body: "Read the posting. If it is right for you, start your application.", tone: "plain" });
    expect(nextStep(saved({ deadline: day(6) }), NOW, EN).title).toBe("Applications close Tuesday 8 December");
    expect(nextStep(saved({ deadline: day(2) }), NOW, EN).tone).toBe("nudge");
  });

  test("a sent application waits, then asks for a follow-up after 30 quiet days, twice at most", () => {
    expect(nextStep(item(), NOW, EN)).toMatchObject({ title: "Waiting for a reply", tone: "plain" });
    expect(nextStep(item({ followUps: 1 }), NOW, EN).body).toBe("You followed up once.");
    const quiet = item({ lastActivity: day(-41) });
    expect(nextStep(quiet, NOW, EN)).toEqual({ title: "No reply for 41 days", body: "A short, polite follow-up is worth sending. Mark it here when you have.", tone: "nudge" });
    expect(mainAction(quiet, NOW)).toEqual({ kind: "followUp", label: "tracker.do.followedUp" });
    const twice = item({ lastActivity: day(-41), followUps: 2 });
    expect(nextStep(twice, NOW, EN).body).toBe("You have followed up twice. It may be time to close this one.");
    expect(mainAction(twice, NOW)).toMatchObject({ kind: "move", to: "interview" });
  });

  test("an interview asks for its day, names it once set, and looks back once it has passed", () => {
    const interview = (on: string | null) => item({ stage: "interview", status: "interview", interviewOn: on });
    expect(nextStep(interview(null), NOW, EN).title).toBe("When is the interview?");
    expect(nextStep(interview(day(1)), NOW, EN).title).toBe("Interview tomorrow");
    expect(nextStep(interview(day(8)), NOW, EN).title).toBe("Interview Thursday 10 December");
    expect(nextStep(interview(day(-4)), NOW, EN).title).toBe("Interviewed on 28 Nov");
  });

  test("each stage has one main action, which moves the job one step on", () => {
    const at = (stage: Tracked["stage"], status = stage as string) => mainAction(item({ stage, status }), NOW);
    expect(mainAction(saved(), NOW)).toMatchObject({ to: "drafted" });
    expect(at("drafted")).toMatchObject({ to: "applied" });
    expect(at("applied")).toMatchObject({ to: "interview" });
    expect(at("interview")).toMatchObject({ to: "offer" });
    expect(at("offer")).toMatchObject({ to: "hired" });
    expect(at("ended", "rejected")).toBeNull();
  });
});

describe("the moves a job can make", () => {
  test("what was never sent can be removed; what was sent ends with a reason instead", () => {
    expect(removable(saved())).toBe(true);
    expect(removable(item({ stage: "drafted", status: "drafted" }))).toBe(true);
    expect(removable(item())).toBe(false);
    expect(endings(saved())).toEqual([]);
    expect(endings(item())).toEqual(["rejected", "no_response", "withdrawn"]);
    expect(endings(item({ stage: "offer", status: "offer" }))).toEqual(["offer_declined", "withdrawn"]);
  });

  test("a job goes back to To review only while nothing was sent, and only when the app holds the job", () => {
    const drafted = item({ stage: "drafted", status: "drafted" });
    expect(canMoveTo({ ...drafted, job: job() }, "saved")).toBe(true);
    expect(canMoveTo(drafted, "saved")).toBe(false);
    expect(canMoveTo(item({ job: job() }), "saved")).toBe(false);
    expect(canMoveTo(item(), "applied")).toBe(false);
    expect(canMoveTo(item(), "offer")).toBe(true);
  });

  test("an ended application shows how far it got, and reopens there", () => {
    const ended = item({ stage: "ended", status: "rejected", history: [{ kind: "moved", to: "applied", date: day(-30) }, { kind: "moved", to: "interview", date: day(-20) }, { kind: "moved", to: "rejected", date: day(-3) }] });
    expect(reopenTo(ended)).toBe("interview");
    expect(reached(ended)).toBe(3);
    expect(reopenTo(item({ stage: "ended", status: "no_response" }))).toBe("applied");
    expect(reached(item({ stage: "ended", status: "hired" }))).toBe(4);
    expect(reached(saved())).toBe(0);
  });

  test("the history reads as sentences, and a note as it was written", () => {
    expect(historyText({ kind: "moved", to: "interview", date: day(-2) }, NOW, EN)).toBe("Moved to Interview");
    expect(historyText({ kind: "moved", to: "rejected", date: day(-2) }, NOW, EN)).toBe("Closed: Not selected");
    expect(historyText({ kind: "followed_up", date: day(-2) }, NOW, EN)).toBe("Followed up");
    expect(historyText({ kind: "interview", on: day(8), date: day(-2) }, NOW, EN)).toBe("Interview set for Thursday 10 December");
    expect(historyText({ kind: "note", text: "Spoke to the recruiter", date: day(-2) }, NOW, EN)).toBe("Spoke to the recruiter");
  });
});

describe("an empty Tracker", () => {
  test("offers the three best-scoring Inbox jobs, or the first three while none is scored", () => {
    const scored = (id: string, score: number | null) => ({ id, score: score === null ? null : { score } });
    expect(picks([scored("a", 60), scored("b", null), scored("c", 91), scored("d", 75), scored("e", 70)]).map((j) => j.id)).toEqual(["c", "d", "e"]);
    expect(picks([scored("a", null), scored("b", null)]).map((j) => j.id)).toEqual(["a", "b"]);
    expect(picks([])).toEqual([]);
  });
});

describe("Open Tracker after a save", () => {
  test("opens the job that was saved, not the first in the list", () => {
    const list = [saved({ key: "job:first", job: job({ id: "first" }) }), saved({ key: "job:b", job: job({ id: "b" }) })];
    expect(keyOfJob(list, "b")).toBe("job:b");
  });
  test("finds the job once it has become an application", () => {
    const list = [saved({ key: "job:first", job: job({ id: "first" }) }), item({ key: "row-3", stage: "applied", status: "applied", job: job({ id: "b" }) })];
    expect(keyOfJob(list, "b")).toBe("row-3");
  });
  test("a job the Tracker does not hold opens nothing in particular", () => {
    expect(keyOfJob([saved()], "gone")).toBeNull();
  });
});
