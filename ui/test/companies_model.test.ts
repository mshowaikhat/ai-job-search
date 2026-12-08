// The Companies screen's rules as a person meets them: what a company's row says, which way out a problem offers,
// which companies come first, where a follow under way is shown, and what the suggestions panel shows.
import { describe, expect, test } from "bun:test";
import { tagOf, type CompanySuggestion, type Followed, type RefreshRun, type Task } from "../src/lib/api.ts";
import {
  asQuery, detailOf, doorView, failureOf, followKey, type FollowChoices, inOrder, interestChange, pendingFollows, PROBLEMS, readNotes, relinkKey, rowState, searchState, sourceLine, suggestionGroups, suggestionQuery, suggestionState, summary,
} from "../src/companies/model.ts";

const AT = "2026-12-02T08:00:00.000Z";
const company = (name: string, health: Followed["health"] = { state: "working", openJobs: 3, onBoard: 9, setAside: 6, checkedAt: AT }): Followed => ({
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
const look = (sources: RefreshRun["sources"], finished: RefreshRun["finished"] = null): RefreshRun => ({ id: 1, startedAt: AT, leftOut: 0, sources, finished });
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
    expect(summary([rowState(only, none), rowState(company("B"), none)])).toEqual({ key: "companies.summary.ok" });
  });

  test("comes with the rows that read well, after the ones that need the person", () => {
    const blocked = company("C", { state: "blocked", why: "captcha", checkedAt: AT, lastReachedAt: null, error: null });
    expect(inOrder([only, blocked, company("B")]).map((c) => c.name)).toEqual(["C", "A", "B"]);
  });

  test("says where LinkedIn comes in when it is read for it", () => {
    expect(readNotes(only)).toEqual([]);
    expect(readNotes({ ...only, source: { why: "no_list", careers: true, linkedin: true, optedOut: false } })).toEqual([{ key: "companies.cover.linkedin" }]);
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

  test("only a page that was read and listed nothing still counts as read", () => {
    expect(Object.entries(PROBLEMS).filter(([, p]) => !p.unread).map(([name]) => name)).toEqual(["found_none"]);
  });
});

describe("what a row says of its last read", () => {
  const read = (over: Partial<NonNullable<Followed["read"]>> = {}): Followed => ({
    ...company("A", { state: "working", openJobs: 0, onBoard: 12, setAside: 12, checkedAt: AT }),
    read: { via: "plain", why: "first", pages: 1, claimed: null, capped: null, robots: null, places: false, ...over },
  });

  test("a read says how many jobs it listed, how many are for the person and how many were set aside", () => {
    expect(readNotes(read())).toEqual([{ key: "companies.read.counts", n: 12, vars: { kept: 0, aside: 12 } }]);
  });

  test("a held page's row counts no job as for the person: its held line's waiting count is the row's one number", () => {
    const held: Followed = { ...read(), page: { state: "held", host: "jobs.example.test", waiting: 3 } };
    expect(readNotes(held)).toEqual([]);
    expect(readNotes({ ...held, read: { ...held.read!, via: "reader" } })).toEqual([{ key: "companies.how.reader" }]);
  });

  test("a careers page that says it lists no jobs is a calm row, not a problem, and says so in one sentence", () => {
    const empty = company("A", { state: "empty", checkedAt: AT });
    expect(rowState(empty, { refresh: null, tasks: [] })).toEqual({ kind: "ok", checkedAt: AT });
    expect(readNotes(empty)).toEqual([{ key: "companies.read.empty" }]);
    expect(summary([rowState(empty, { refresh: null, tasks: [] })])).toEqual({ key: "companies.summary.ok" });
  });

  test("a company not read yet has no read to tell of; its source line says where it will be read", () => {
    expect(readNotes(company("A", { state: "unchecked" }))).toEqual([]);
    expect(sourceLine(company("A", { state: "unchecked" }))).toBe("companies.source.careers");
  });

  test("one source line per company: careers page and LinkedIn, careers page only, or LinkedIn only", () => {
    const both: Followed = { ...company("A"), source: { why: "listed", careers: true, linkedin: true, optedOut: false } };
    const optedOut: Followed = { ...company("A"), source: { why: "listed", careers: true, linkedin: false, optedOut: true } };
    const alone: Followed = { ...company("A"), careersUrl: null, source: { why: "no_list", careers: false, linkedin: true, optedOut: false } };
    const aloneOff: Followed = { ...alone, source: { why: "no_list", careers: false, linkedin: false, optedOut: false } };
    expect([company("A"), both, optedOut, alone, aloneOff].map(sourceLine)).toEqual([
      "companies.source.careers", "companies.source.both", "companies.source.careers", "companies.source.linkedin", "companies.source.linkedin",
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

  test("a read that needed a browser says why, and a plain one says nothing more", () => {
    const keys = (over: Partial<NonNullable<Followed["read"]>>) => readNotes(read(over)).map((n) => n.key);
    expect(keys({ via: "browser", why: "needs_js" })).toContain("companies.how.browser.needs_js");
    expect(keys({ via: "browser", why: "refused" })).toContain("companies.how.browser.refused");
    expect(keys({ via: "browser", why: "remembered" })).toContain("companies.how.browser.again");
    expect(keys({ via: "window", why: "refused" })).toContain("companies.how.window");
    expect(keys({ via: "reader", why: "first" })).toContain("companies.how.reader");
    // A board asked for the person's places lists far fewer than it holds, and the row says why.
    expect(keys({ via: "reader", why: "first", places: true })).toContain("companies.how.reader.places");
    expect(keys({ via: "plain", why: "remembered" })).toEqual(["companies.read.counts"]);
    // So does a careers page asked through its own place filter, however it was read.
    expect(keys({ via: "plain", why: "remembered", places: true })).toEqual(["companies.read.counts", "companies.how.list.places"]);
    expect(keys({ via: "browser", why: "needs_js", places: true })).toEqual(["companies.read.counts", "companies.how.browser.needs_js", "companies.how.list.places"]);
  });

  test("a list that may be longer than what was read says it was read in part", () => {
    expect(readNotes(read({ capped: "partial", claimed: 25 })).at(-1)).toEqual({ key: "companies.cap.claimed", n: 25 });
    expect(readNotes(read({ capped: "partial" })).at(-1)).toEqual({ key: "companies.cap.more" });
    expect(readNotes(read({ capped: "round" })).at(-1)).toEqual({ key: "companies.cap.round", n: 12 });
  });
});

describe("the list", () => {
  test("companies that need the person come first, then the ones never read, then the rest, each in the file's order", () => {
    const list = [
      company("fine 1"),
      company("new", { state: "unchecked" }),
      company("down", { state: "cant_reach", checkedAt: AT, lastReachedAt: null, error: "timed out" }),
      company("fine 2"),
      company("blocked", { state: "blocked", why: "robots", checkedAt: AT, lastReachedAt: null, error: null }),
    ];
    expect(inOrder(list).map((c) => c.name)).toEqual(["down", "blocked", "new", "fine 1", "fine 2"]);
  });

  test("the line beside the count names problems first, then companies never read, then says all is well", () => {
    const ok = { kind: "ok", checkedAt: AT } as const, problem = { kind: "problem", problem: "robots", lastReachedAt: null } as const;
    expect(summary([])).toBeNull();
    expect(summary([ok, problem, { kind: "new" }, problem])).toEqual({ key: "companies.summary.problems", n: 2 });
    expect(summary([ok, { kind: "new" }])).toEqual({ key: "companies.summary.new", n: 1 });
    expect(summary([ok, ok])).toEqual({ key: "companies.summary.ok" });
  });

  test("it does not say all is well while a company is still being read", () => {
    expect(summary([{ kind: "ok", checkedAt: AT }, { kind: "looking", what: "look" }])).toBeNull();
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
    const result: FollowChoices = { kind: "choices", query: "fintech companies", companies: [{ name: "Sample Pay", site: "samplepay.example", why: "A payments app.", followed: false }] };
    const found = follow("fintech companies", { at: AT, ok: true, result });
    expect(pendingFollows([found], { suggestions: [], dismissed: new Set() }).map((t) => t.subject)).toEqual(["fintech companies"]);
    expect(pendingFollows([found], { suggestions: [], dismissed: new Set([tagOf(found)]) })).toEqual([]);
    expect(["posting", "no_fit", "ai_failed", "busy"].map((code) => failureOf(code))).toEqual(["posting", "no_fit", "ai_failed", "stopped"]);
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
