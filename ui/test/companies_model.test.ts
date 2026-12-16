// The Companies screen's rules as a person meets them: what a company's row says, which way out a problem offers,
// which companies come first, where a follow under way is shown, and what the suggestions panel shows.
import { describe, expect, test } from "bun:test";
import { busyError, linkedinNotSentError, slowError } from "../server/discover/failure.ts";
import { companies as ar } from "../src/messages/ar/companies.ts";
import { companies as en } from "../src/messages/en/companies.ts";
import { tagOf, type CompanySuggestion, type Followed, type RefreshRun, type Task } from "../src/lib/api.ts";
import {
  AGENT_CAN_READ, asQuery, aToZ, byLetter, detailOf, doorView, doubtSaid, endOf, failureOf, followKey, type FollowChoices, interestChange, letterOf, lineOf, type Line, needsAttention, pendingFollows, PROBLEMS,
  readNotes, relinkKey, rowState, searchState, sourceLine, suggestionGroups, suggestionQuery, suggestionState, summary,
} from "../src/companies/model.ts";
import type { Doubt } from "../server/discover/careers_check.ts";

const AT = "2026-12-02T08:00:00.000Z";
const company = (name: string, health: Followed["health"] = { state: "working", openJobs: 3, onBoard: 9, board: 9, inPlaces: null, setAside: 6, checkedAt: AT }): Followed => ({
  name, careersUrl: `https://jobs.example.com/${name}`, health, inbox: 0, source: { why: "listed", careers: true, linkedin: false, optedOut: false }, read: null, page: null,
  robotsAllowed: false, interest: [], linkedinUrl: null, linkedin: null, held: null,
});
const suggestion = (name: string, over: Partial<CompanySuggestion> = {}): CompanySuggestion => ({ name, careersUrl: null, open: 4, matches: 2, checkedAt: AT, ...over });
const followed = { kind: "followed", name: "Example Co", careersUrl: "https://jobs.example.com", added: true, found: "reader", page: null } as const;
let nextId = 1;
const follow = (query: string, finished: Extract<Task, { kind: "follow" }>["finished"] = null): Task => ({
  id: nextId++, kind: "follow", key: followKey(query), subject: query, startedAt: AT, finished,
});
const failedWith = (code: string | null) => ({ at: AT, ok: false, error: "it stopped", code }) as const;
const look = (sources: RefreshRun["sources"], finished: RefreshRun["finished"] = null): RefreshRun => ({ id: 1, startedAt: AT, leftOut: 0, held: [], sources, finished });
const none = { refresh: null, tasks: [] };

describe("a register-interest task", () => {
  const task = (over: Partial<Followed["interest"][number]>): Followed["interest"][number] => ({ url: "https://www.acme.sa/careers/cv", how: "form", label: "Careers", program: "jobs", state: "todo", ...over });

  test("says what kind of door it is and where it leads, so tasks under one name are told apart", () => {
    expect(doorView(task({}))).toEqual({ kind: "form", where: "acme.sa" });
    expect(doorView(task({ how: "mailbox", url: "mailto:careers@tabby.ai", label: "careers@tabby.ai" }))).toEqual({ kind: "email", where: "careers@tabby.ai" });
    expect(doorView(task({ url: "https://jobs.example-wallet.sa/join", label: "Join our Talent Network" }))).toEqual({ kind: "talent", where: "jobs.example-wallet.sa" });
    expect(doorView(task({ url: "https://acme.sa/ar/talent-community" }))).toMatchObject({ kind: "talent" });
    expect(doorView(task({ program: "graduate", label: "Graduate programme" }))).toMatchObject({ kind: "graduate" });
  });

  test("sends what puts it in its new state: done or skipped from to do, and back to do by taking back that same mark", () => {
    expect(interestChange(task({}), "done")).toEqual({ done: true });
    expect(interestChange(task({}), "skipped")).toEqual({ skipped: true });
    expect(interestChange(task({ state: "done" }), "todo")).toEqual({ done: false });
    expect(interestChange(task({ state: "skipped" }), "todo")).toEqual({ skipped: false });
  });
});

describe("a company that only takes a profile", () => {
  const only = company("A", { state: "interest" });

  test("is a calm row, not a problem, and the summary stays 'all read well'", () => {
    expect(rowState(only, none)).toEqual({ kind: "interest" });
    const lines = [only, company("B")].map((c) => lineOf(c, rowState(c, none), false));
    expect(summary(lines)).toEqual({ key: "companies.summary.ok" });
  });

  test("tells only of a LinkedIn that did not answer for it", () => {
    expect(readNotes(only)).toEqual([]);
    expect(readNotes({ ...only, source: { why: "no_list", careers: true, linkedin: true, optedOut: false } })).toEqual([]);
    expect(readNotes({ ...only, source: { why: "no_list", careers: true, linkedin: true, optedOut: false }, linkedin: { found: 0, error: "429" } })).toEqual([{ key: "companies.read.linkedinFailed" }]);
  });
});

describe("a company's row", () => {
  test("says when it was last read, that it was never read, or what is wrong with its careers page", () => {
    expect(rowState(company("A"), none)).toEqual({ kind: "ok", checkedAt: AT });
    expect(rowState(company("A", { state: "unchecked" }), none)).toEqual({ kind: "new" });
    expect(rowState(company("A", { state: "blocked", why: "captcha", checkedAt: AT, lastReachedAt: null, error: null }), none)).toEqual({ kind: "problem", problem: "captcha", lastReachedAt: null });
    expect(rowState(company("A", { state: "needs_look", reason: "no_jobs_page", checkedAt: null, error: null }), none)).toMatchObject({ problem: "no_page" });
    expect(rowState(company("A", { state: "needs_look", reason: "found_none", checkedAt: AT, error: null }), none)).toMatchObject({ problem: "found_none" });
    expect(rowState(company("A", { state: "cant_reach", checkedAt: AT, lastReachedAt: AT, error: "timed out" }), none)).toEqual({ kind: "problem", problem: "no_answer", lastReachedAt: AT });
  });

  test("reads as being looked at while a look has not finished with it, and only then", () => {
    const broken = company("A", { state: "cant_reach", checkedAt: AT, lastReachedAt: null, error: "timed out" });
    const searches = { done: 0, of: 1 };
    const report = { source: "company:A", ok: true, found: 2, added: 0, error: null } as unknown as Extract<RefreshRun["sources"][number], { state: "done" }>["report"];
    expect(rowState(broken, { refresh: look([{ source: "company:A", searches, state: "waiting" }]), tasks: [] }).kind).toBe("looking");
    expect(rowState(broken, { refresh: look([{ source: "company:A", searches, state: "running" }]), tasks: [] }).kind).toBe("looking");
    expect(rowState(broken, { refresh: look([{ source: "company:A", searches, state: "done", report }]), tasks: [] }).kind).toBe("problem");
    expect(rowState(broken, { refresh: look([{ source: "company:B", searches, state: "running" }]), tasks: [] }).kind).toBe("problem");
    expect(rowState(broken, { refresh: look([{ source: "company:A", searches, state: "running" }], { at: AT, ok: true, error: null }), tasks: [] }).kind).toBe("problem");
  });

  test("reads as taking its new link while that is under way", () => {
    const relink: Task = { id: 9, kind: "relink", key: relinkKey("A"), subject: "A", startedAt: AT, finished: null };
    expect(rowState(company("A"), { refresh: null, tasks: [relink] })).toEqual({ kind: "looking", what: "relink" });
    expect(rowState(company("B"), { refresh: null, tasks: [relink] }).kind).toBe("ok");
    expect(rowState(company("A"), { refresh: null, tasks: [{ ...relink, finished: failedWith(null) }] }).kind).toBe("ok");
  });

  test("a page that keeps the app out offers to read it anyway first, then another link and the page itself, never a retry that cannot work", () => {
    expect(PROBLEMS.robots.fixes).toEqual(["allow", "relink", "open"]);
    expect(PROBLEMS.captcha.fixes).toEqual(["relink", "open"]);
    expect(PROBLEMS.no_answer.fixes[0]).toBe("retry");
    expect(PROBLEMS.no_page.fixes).toEqual(["relink"]);
  });

  test("a page that turns the app's browser away or never answers it is one the person's AI agent can read; robots.txt stays the person's choice", () => {
    expect([...AGENT_CAN_READ].sort()).toEqual(["captcha", "no_answer", "refused"]);
  });

  test("only a page that was read and listed nothing, or one the next check reads, is not said to give no jobs", () => {
    expect(Object.entries(PROBLEMS).filter(([, p]) => !p.unread).map(([name]) => name)).toEqual(["found_none", "slow", "busy"]);
  });

  test("a read that ran out of time beside others blames the app being busy, never the page, and asks only for a retry", () => {
    const busy = company("A", { state: "cant_reach", checkedAt: AT, lastReachedAt: AT, error: busyError(60_000) });
    expect(rowState(busy, none)).toEqual({ kind: "problem", problem: "busy", lastReachedAt: AT });
    expect(detailOf(busy)).toBeNull();
    expect(PROBLEMS.busy.fixes).toEqual(["retry"]);
  });

  test("a read that ran out of time alone says the page took too long, and offers a new link after a retry", () => {
    const slow = company("A", { state: "cant_reach", checkedAt: AT, lastReachedAt: AT, error: slowError(60_000) });
    expect(rowState(slow, none)).toEqual({ kind: "problem", problem: "slow", lastReachedAt: AT });
    expect(detailOf(slow)).toBeNull();
    expect(PROBLEMS.slow.fixes).toEqual(["retry", "relink"]);
    expect(needsAttention(lineOf(slow, rowState(slow, none), false))).toBe(true);
  });

  test("the busy and the slow row read differently, in both languages", () => {
    for (const lang of [en, ar]) {
      expect(lang["companies.problem.slow"]).not.toBe(lang["companies.problem.busy"]);
    }
    expect(en["companies.problem.slow"]).toContain("took too long");
    expect(en["companies.problem.busy"]).toContain("busy");
  });
});

describe("what a row says of its last read", () => {
  const read = (over: Partial<NonNullable<Followed["read"]>> = {}): Followed => ({
    ...company("A", { state: "working", openJobs: 0, onBoard: 12, board: 12, inPlaces: null, setAside: 12, checkedAt: AT }),
    read: { via: "plain", why: "first", pages: 1, claimed: null, capped: null, robots: null, places: false, ...over },
  });

  test("a read says how many jobs it listed, how many are for the person and how many were set aside", () => {
    expect(readNotes(read())).toEqual([{ key: "companies.read.counts", n: 12, vars: { kept: 0, aside: 12 } }]);
  });

  test("a held page's row counts no job as for the person", () => {
    const held: Followed = { ...read(), page: { state: "held", host: "jobs.example.test", waiting: 3, doubt: null } };
    expect(readNotes(held)).toEqual([]);
    expect(readNotes({ ...held, read: { ...held.read!, via: "reader" } })).toEqual([]);
  });

  test("a careers page that says it lists no jobs is a calm row, not a problem, and says so in one sentence", () => {
    const empty = company("A", { state: "empty", checkedAt: AT });
    const state = rowState(empty, { refresh: null, tasks: [] });
    expect(state).toEqual({ kind: "ok", checkedAt: AT });
    expect(readNotes(empty)).toEqual([{ key: "companies.read.empty" }]);
    expect(summary([lineOf(empty, state, false)])).toEqual({ key: "companies.summary.ok" });
  });

  test("a company not read yet has no read to tell of; its source line says where it will be read", () => {
    expect(readNotes(company("A", { state: "unchecked" }))).toEqual([]);
    expect(sourceLine(company("A", { state: "unchecked" }))).toBe("companies.source.careers");
  });

  test("a source line only when it is not the usual careers page and LinkedIn: careers page only, or LinkedIn only", () => {
    const both: Followed = { ...company("A"), source: { why: "listed", careers: true, linkedin: true, optedOut: false } };
    const optedOut: Followed = { ...company("A"), source: { why: "listed", careers: true, linkedin: false, optedOut: true } };
    const alone: Followed = { ...company("A"), careersUrl: null, source: { why: "no_list", careers: false, linkedin: true, optedOut: false } };
    const aloneOff: Followed = { ...alone, source: { why: "no_list", careers: false, linkedin: false, optedOut: false } };
    expect([company("A"), both, optedOut, alone, aloneOff].map(sourceLine)).toEqual([
      "companies.source.careers", null, "companies.source.careers", "companies.source.linkedin", "companies.source.linkedin",
    ]);
  });

  test("a LinkedIn that did not answer is said on the row of a company read on its careers page, and only while LinkedIn is read for it", () => {
    const failed: Followed = {
      ...company("A"), source: { why: "listed", careers: true, linkedin: true, optedOut: false }, linkedin: { found: 0, error: "429 Too Many Requests" },
    };
    expect(readNotes(failed).map((n) => n.key)).toEqual(["companies.read.counts", "companies.read.linkedinFailed"]);
    expect(readNotes({ ...failed, source: { why: "listed", careers: true, linkedin: false, optedOut: false } }).map((n) => n.key)).toEqual(["companies.read.counts"]);
    expect(readNotes({ ...failed, linkedin: { found: 4, error: null } }).map((n) => n.key)).toEqual(["companies.read.counts"]);
  });

  test("a LinkedIn search the check did not send says it was not sent, not that LinkedIn did not answer", () => {
    const skipped = `"A" in Riyadh, Saudi Arabia: ${linkedinNotSentError(3)}`;
    const both: Followed = { ...company("A"), source: { why: "listed", careers: true, linkedin: true, optedOut: false }, linkedin: { found: 0, error: skipped } };
    expect(readNotes(both).map((n) => n.key)).toEqual(["companies.read.counts", "companies.read.linkedinNotSent"]);
    const alone: Followed = {
      ...company("A", { state: "cant_reach", checkedAt: AT, lastReachedAt: null, error: skipped }), careersUrl: null,
      source: { why: "no_list", careers: false, linkedin: true, optedOut: false },
    };
    expect(rowState(alone, none)).toEqual({ kind: "problem", problem: "not_sent", lastReachedAt: null });
    expect(detailOf(alone)).toBeNull();
    for (const words of [en, ar]) expect([words["companies.read.linkedinNotSent"], words["companies.problem.not_sent"]].every(Boolean)).toBe(true);
  });

  test("a company with a problem says it in its own words, not here", () => {
    expect(readNotes(company("A", { state: "cant_reach", checkedAt: AT, lastReachedAt: null, error: "HTTP 500" }))).toEqual([]);
    const failed = (error: string) => company("A", { state: "cant_reach", checkedAt: AT, lastReachedAt: null, error });
    expect(detailOf(failed("HTTP 500"))).toEqual({ kind: "http", status: 500 });
    // The engine's own words are never shown as what the page said: a known failure is said by the row, an unknown one as detail.
    expect(detailOf(failed("no job list found for Acme after 1 page; run /add-ats for Acme"))).toBeNull();
    expect(detailOf(failed("fetch failed"))).toEqual({ kind: "raw", text: "fetch failed" });
    expect(detailOf(company("A"))).toBeNull();
  });

  test("a company read although its robots file asks apps to stay out says so, and whose allowance it was", () => {
    const keys = (over: Partial<NonNullable<Followed["read"]>>) => readNotes(read(over)).map((n) => n.key);
    expect(keys({ via: "browser", why: "first", robots: "company" })).toContain("companies.robots.read.company");
    expect(keys({ via: "browser", why: "first", robots: "settings" })).toContain("companies.robots.read.settings");
    expect(keys({ via: "browser", why: "first" })).not.toContain("companies.robots.read.company");
  });

  test("how a page was read is told only when it changes what the person sees: a window they can see, or their places only", () => {
    const keys = (over: Partial<NonNullable<Followed["read"]>>) => readNotes(read(over)).map((n) => n.key);
    // A hidden browser or a job system decides nothing for the person, so it is not told.
    expect(keys({ via: "browser", why: "needs_js" })).toEqual(["companies.read.counts"]);
    expect(keys({ via: "reader", why: "first" })).toEqual(["companies.read.counts"]);
    expect(keys({ via: "window", why: "refused" })).toContain("companies.how.window");
    // A board asked for the person's places lists far fewer than it holds, and the row says why.
    expect(keys({ via: "reader", why: "first", places: true })).toContain("companies.how.reader.places");
    expect(keys({ via: "plain", why: "remembered" })).toEqual(["companies.read.counts"]);
    // So does a careers page asked through its own place filter, however it was read.
    expect(keys({ via: "plain", why: "remembered", places: true })).toEqual(["companies.read.counts", "companies.how.list.places"]);
    expect(keys({ via: "browser", why: "needs_js", places: true })).toEqual(["companies.read.counts", "companies.how.list.places"]);
  });

  test("a list that may be longer than what was read says it was read in part", () => {
    expect(readNotes(read({ capped: "partial", claimed: 25 })).at(-1)).toEqual({ key: "companies.cap.claimed", n: 25 });
    expect(readNotes(read({ capped: "partial" })).at(-1)).toEqual({ key: "companies.cap.more" });
    expect(readNotes(read({ capped: "round" })).at(-1)).toEqual({ key: "companies.cap.round", n: 12 });
  });
});

describe("the list, A to Z", () => {
  const names = (list: string[], lang: "en" | "ar") => aToZ(list.map((n) => company(n)), lang).map((c) => c.name);

  test("Latin names sort by letter whatever their case or accents, and a number inside a name sorts as a number", () => {
    expect(names(["beta", "Alpha", "Éclair", "delta", "Charlie"], "en")).toEqual(["Alpha", "beta", "Charlie", "delta", "Éclair"]);
    expect(names(["Site 10", "Site 9", "Site 1"], "en")).toEqual(["Site 1", "Site 9", "Site 10"]);
  });

  test("Arabic names sort in the alphabet's order, with the hamza forms of alif under alif", () => {
    expect(names(["مثال", "بنك", "إعمار", "أمانة", "آفاق", "ابتكار"], "ar")).toEqual(["آفاق", "ابتكار", "إعمار", "أمانة", "بنك", "مثال"]);
    expect(["إعمار", "أمانة", "آفاق", "ٱلمثال"].map(letterOf)).toEqual(["ا", "ا", "ا", "ا"]);
  });

  test("the page's own script comes first: Arabic then Latin in Arabic, Latin then Arabic in English, and digits last under #", () => {
    const mixed = ["Sample Health", "مثال للتقنية", "2B Labs", "Example Co", "بنك المثال", "7 Seas"];
    expect(names(mixed, "en")).toEqual(["Example Co", "Sample Health", "بنك المثال", "مثال للتقنية", "2B Labs", "7 Seas"]);
    expect(names(mixed, "ar")).toEqual(["بنك المثال", "مثال للتقنية", "Example Co", "Sample Health", "2B Labs", "7 Seas"]);
    expect(letterOf("2B Labs")).toBe("#");
  });

  test("rows cut into groups where the first letter changes, one group per letter", () => {
    const rows = aToZ(["Beta", "Alpha", "Apex", "بنك", "أمانة", "ابتكار", "3D Co"].map((n) => company(n)), "en").map((c) => ({ company: c }));
    expect(byLetter(rows).map((g) => [g.letter, g.script, g.rows.length])).toEqual([["A", "latn", 2], ["B", "latn", 1], ["ا", "arab", 2], ["ب", "arab", 1], ["#", "other", 1]]);
  });
});

// Every state a row has shipped with, as its two lines say it: line two's one thing, and what sits at line one's end.
describe("a row in two lines", () => {
  const blocked = (why: "robots" | "captcha" | "needs_visible" | "refused") => company("A", { state: "blocked", why, checkedAt: AT, lastReachedAt: null, error: null });
  const row = (c: Followed, { refresh = null, tasks = [], relinkFailed = false }: { refresh?: RefreshRun | null; tasks?: Task[]; relinkFailed?: boolean } = {}) => {
    const state = rowState(c, { refresh, tasks });
    return { line: lineOf(c, state, relinkFailed), end: endOf(c, state) };
  };
  const searches = { done: 0, of: 1 };

  test("read well: when it was last looked at, then its jobs in the Inbox, or that there is nothing for the person", () => {
    expect(row(company("A"))).toEqual({ line: { kind: "ok", checkedAt: AT, held: null }, end: { kind: "nothing" } });
    expect(row({ ...company("A"), inbox: 4 })).toEqual({ line: { kind: "ok", checkedAt: AT, held: null }, end: { kind: "jobs", n: 4 } });
    expect(row(company("A", { state: "empty", checkedAt: AT })).line).toMatchObject({ kind: "ok" });
    expect(row({ ...company("A"), held: "failing" }).line).toEqual({ kind: "ok", checkedAt: AT, held: "failing" });
  });

  test("never looked at: says so, with Look now at the end", () => {
    expect(row(company("A", { state: "unchecked" }))).toEqual({ line: { kind: "new", held: null }, end: { kind: "look" } });
  });

  test("left out of the last check: the line carries why, read or not before", () => {
    expect(row({ ...company("A", { state: "unchecked" }), held: "later" })).toEqual({ line: { kind: "new", held: "later" }, end: { kind: "look" } });
    expect(row({ ...company("A"), held: "later" }).line).toEqual({ kind: "ok", checkedAt: AT, held: "later" });
  });

  test("a company that only takes a profile: a calm line and nothing at the end", () => {
    expect(row(company("A", { state: "interest" }))).toEqual({ line: { kind: "interest" }, end: { kind: "none" } });
  });

  test("a problem: its words and its first way out, and the jobs it already has stay at the end", () => {
    expect(row(blocked("captcha")).line).toEqual({ kind: "problem", problem: "captcha", fix: "relink", lastReachedAt: null });
    expect(row(blocked("robots")).line).toMatchObject({ fix: "allow" });
    // Once reading it anyway is allowed, the next way out is another link.
    expect(row({ ...blocked("robots"), robotsAllowed: true }).line).toMatchObject({ fix: "relink" });
    expect(row(blocked("needs_visible")).line).toMatchObject({ fix: "settings" });
    expect(row(company("A", { state: "cant_reach", checkedAt: AT, lastReachedAt: AT, error: "timed out" })).line).toEqual({ kind: "problem", problem: "no_answer", fix: "retry", lastReachedAt: AT });
    expect(row(company("A", { state: "needs_look", reason: "linkedin_off", checkedAt: null, error: null })).line).toMatchObject({ problem: "linkedin_off", fix: "settings" });
    expect(row({ ...blocked("refused"), inbox: 2 }).end).toEqual({ kind: "jobs", n: 2 });
    expect(row(blocked("refused")).end).toEqual({ kind: "none" });
  });

  test("being read: says so, keeps its jobs at the end, and loses Look now while it reads", () => {
    const fresh = company("A", { state: "unchecked" });
    const refresh = look([{ source: "company:A", searches, state: "running" }]);
    expect(row(fresh, { refresh })).toEqual({ line: { kind: "looking", what: "look" }, end: { kind: "none" } });
    expect(row({ ...company("A"), inbox: 3 }, { refresh }).end).toEqual({ kind: "jobs", n: 3 });
    const relink: Task = { id: 9, kind: "relink", key: relinkKey("A"), subject: "A", startedAt: AT, finished: null };
    expect(row(blocked("captcha"), { tasks: [relink] }).line).toEqual({ kind: "looking", what: "relink" });
  });

  test("a new link that could not be read wins over the problem it was meant to fix", () => {
    expect(row(blocked("captcha"), { relinkFailed: true }).line).toEqual({ kind: "relinkFailed" });
  });

  test("a held page: not sure it is the company's, with nothing at the end; a problem still wins line two", () => {
    const held: Followed = { ...company("A"), page: { state: "held", host: "jobs.example.test", waiting: 3, doubt: { kind: "untied", site: "example.sa" } } };
    expect(row(held)).toEqual({ line: { kind: "held", host: "jobs.example.test", doubt: { kind: "untied", site: "example.sa" } }, end: { kind: "none" } });
    expect(row({ ...held, health: blocked("captcha").health }).line).toMatchObject({ kind: "problem" });
  });

  test("a page from another site the app was not sure of says where it is from", () => {
    expect(row({ ...company("A"), page: { state: "unsure", host: "careers.example.test", waiting: 0, doubt: null } }).line).toEqual({ kind: "from", host: "careers.example.test", doubt: null });
  });

  test("a page the person already read that the check doubts says what it doubts, with its jobs still counted", () => {
    const doubted: Followed = { ...company("A"), inbox: 4, page: { state: "unsure", host: "jobs.example.test", waiting: 0, doubt: { kind: "board" } } };
    expect(row(doubted)).toEqual({ line: { kind: "from", host: "jobs.example.test", doubt: { kind: "board" } }, end: { kind: "jobs", n: 4 } });
  });

  test("a held page says which site it doubts and why: the company's own site, the job site's owner, or the kind of page it is", () => {
    expect(doubtSaid({ kind: "untied", site: "example.sa" })).toEqual({ key: "companies.page.doubt.untied", why: "companies.page.why.untied", vars: { site: "example.sa" } });
    expect(doubtSaid({ kind: "untied", site: null }).key).toBe("companies.page.doubt.noSite");
    expect(doubtSaid({ kind: "linkedin", site: "example.sa" })).toMatchObject({ key: "companies.page.doubt.linkedin", vars: { site: "example.sa" } });
    expect(doubtSaid({ kind: "owner", owner: "Other Holding", lang: "en" })).toMatchObject({ key: "companies.page.doubt.owner", vars: { owner: "Other Holding" } });
    expect(doubtSaid({ kind: "owner", owner: null, lang: "tr" }).key).toBe("companies.page.doubt.language");
    expect(["signin", "board", "programme"].map((kind) => doubtSaid({ kind } as Doubt).key)).toEqual(["companies.page.doubt.signin", "companies.page.doubt.board", "companies.page.doubt.programme"]);
    // A verdict from before doubts were kept says what it always said.
    expect(doubtSaid(null)).toEqual({ key: "companies.page.held", why: null, vars: {} });
  });

  test("only a problem, a held page or a failed new link asks for the person", () => {
    const kinds: Line[] = [
      { kind: "problem", problem: "robots", fix: "allow", lastReachedAt: null }, { kind: "held", host: "x", doubt: null }, { kind: "relinkFailed" },
      { kind: "from", host: "x", doubt: null }, { kind: "new", held: null }, { kind: "interest" }, { kind: "ok", checkedAt: AT, held: null }, { kind: "looking", what: "look" },
    ];
    expect(kinds.map(needsAttention)).toEqual([true, true, true, false, false, false, false, false]);
    expect(needsAttention({ kind: "problem", problem: "busy", fix: "retry", lastReachedAt: null })).toBe(false);
  });
});

describe("the line beside the count", () => {
  const ok: Line = { kind: "ok", checkedAt: AT, held: null };
  const problem: Line = { kind: "problem", problem: "robots", fix: "allow", lastReachedAt: null };

  test("names those that need the person first, as the filter, then companies never read, then says all is well", () => {
    expect(summary([])).toBeNull();
    expect(summary([ok, problem, { kind: "new", held: null }, { kind: "held", host: "x", doubt: null }])).toEqual({ key: "companies.summary.problems", n: 2, attention: true });
    expect(summary([ok, { kind: "new", held: null }])).toEqual({ key: "companies.summary.new", n: 1 });
    expect(summary([ok, ok])).toEqual({ key: "companies.summary.ok" });
  });

  test("companies the next check reads are counted as waiting, never as not looked at or as all well", () => {
    const busy: Line = { kind: "problem", problem: "busy", fix: "retry", lastReachedAt: null };
    expect(summary([ok, { kind: "new", held: "later" }, { ...ok, held: "later" }, busy])).toEqual({ key: "companies.summary.later", n: 3 });
    expect(summary([ok, busy, problem])).toEqual({ key: "companies.summary.problems", n: 1, attention: true });
    expect(summary([ok, { ...ok, held: "failing" }])).toEqual({ key: "companies.summary.ok" });
  });

  test("it does not say all is well while a company is still being read", () => {
    expect(summary([ok, { kind: "looking", what: "look" }])).toBeNull();
  });
});

describe("following", () => {
  test("what is typed is a link with or without its https://, or else a name", () => {
    expect(asQuery("  Example Co ")).toEqual({ query: "Example Co", link: false });
    expect(asQuery("https://jobs.example.com/careers")).toEqual({ query: "https://jobs.example.com/careers", link: true });
    expect(asQuery("jobs.example.com/careers")).toEqual({ query: "https://jobs.example.com/careers", link: true });
    expect(asQuery("example.sa")).toEqual({ query: "https://example.sa", link: true });
    expect(asQuery("Dr. Example Clinics")).toEqual({ query: "Dr. Example Clinics", link: false });
    expect(asQuery("مثال للتقنية")).toEqual({ query: "مثال للتقنية", link: false });
  });

  test("a typed follow is a row of its own while it runs and after it fails, until it is dismissed", () => {
    const running = follow("Gulf Example Foods"), failed = follow("Other Co", failedWith("not_found")), done = follow("Example Co", { at: AT, ok: true, result: followed });
    const shown = (dismissed: string[] = []) => pendingFollows([running, failed, done], { suggestions: [], dismissed: new Set(dismissed) }).map((t) => t.subject);
    expect(shown()).toEqual(["Other Co", "Gulf Example Foods"]);
    expect(shown([tagOf(failed)])).toEqual(["Gulf Example Foods"]);
  });

  test("a description's companies stay as a row to pick from until dismissed, and its failures are worded", () => {
    const result: FollowChoices = { kind: "choices", query: "fintech companies", companies: [{ name: "Sample Pay", why: "A payments app.", source: { url: "https://fintech-association.example/members", title: "Members" } }] };
    const found = follow("fintech companies", { at: AT, ok: true, result });
    expect(pendingFollows([found], { suggestions: [], dismissed: new Set() }).map((t) => t.subject)).toEqual(["fintech companies"]);
    expect(pendingFollows([found], { suggestions: [], dismissed: new Set([tagOf(found)]) })).toEqual([]);
    expect(["posting", "no_fit", "ai_failed", "describe_refused", "page_unread", "busy"].map((code) => failureOf(code))).toEqual(["posting", "no_fit", "ai_failed", "describe_refused", "page_unread", "stopped"]);
  });

  test("a follow started from a suggestion shows on that suggestion, not as a row of its own", () => {
    const byName = suggestion("Sample Bank"), byLink = suggestion("Sample Pay", { careersUrl: "https://jobs.example.com/pay" });
    const tasks = [follow(suggestionQuery(byName)), follow(suggestionQuery(byLink), failedWith("not_found"))];
    expect(pendingFollows(tasks, { suggestions: [byName, byLink], dismissed: new Set() })).toEqual([]);
    expect(suggestionState(byName, tasks, new Set())).toEqual({ kind: "following" });
    expect(suggestionState(byLink, tasks, new Set())).toMatchObject({ kind: "failed", failure: "not_found" });
    expect(suggestionState(byLink, tasks, new Set([tagOf(tasks[1]!)]))).toEqual({ kind: "idle" });
    expect(suggestionState(suggestion("Untouched"), tasks, new Set())).toEqual({ kind: "idle" });
  });

  test("a suggestion followed and then unfollowed can be followed again", () => {
    const again = suggestion("Sample Bank");
    const done = follow(suggestionQuery(again), { at: AT, ok: true, result: followed });
    expect(suggestionState(again, [done], new Set())).toEqual({ kind: "idle" });
  });

  test("a second press on the same company joins the first, whatever the case", () => {
    expect(followKey("Example CO")).toBe(followKey("example co"));
  });
});

describe("suggestions", () => {
  test("companies with jobs in the person's roles are listed apart from the rest", () => {
    const parts = suggestionGroups([suggestion("A", { matches: 3 }), suggestion("B", { matches: 0 }), suggestion("C", { matches: 1 })]);
    expect(parts.matching.map((s) => s.name)).toEqual(["A", "C"]);
    expect(parts.others.map((s) => s.name)).toEqual(["B"]);
  });

  test("the search is idle, under way, or failed with what the app reported, until the failure is dismissed", () => {
    const search = (finished: Extract<Task, { kind: "suggest" }>["finished"]): Task => ({ id: 3, kind: "suggest", key: "suggest", startedAt: AT, finished });
    expect(searchState([], new Set())).toEqual({ kind: "idle" });
    expect(searchState([search(null)], new Set())).toEqual({ kind: "working", startedAt: AT });
    expect(searchState([search({ at: AT, ok: true, result: { foundAt: AT, suggestions: [], skipped: [] } })], new Set())).toEqual({ kind: "idle" });
    const failed = search(failedWith("bad_files"));
    expect(searchState([failed], new Set())).toMatchObject({ kind: "failed", failure: "files", error: "it stopped" });
    expect(searchState([search(failedWith(null))], new Set())).toMatchObject({ kind: "failed", failure: "stopped" });
    expect(searchState([failed], new Set([tagOf(failed)]))).toEqual({ kind: "idle" });
  });
});
