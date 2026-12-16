// When a posting has closed. A closing date the source states, once it has passed, closes the posting. A read that
// fails closes nothing: only a 404 or 410, or a board that no longer lists the job, says a posting has gone. A refusal,
// a rate limit, a timeout or a challenge page is a read that could not check, and a rate limit is tried once more.
import { expect, test } from "bun:test";
import {
  evaluateJobs, grouper, inboxEntries, inboxGroups, open, skip, textMissing, textQueue, upsertJob, type JobInput, type Store,
} from "../server/db/index.ts";
import { enrichTexts, liveFetcher, type TextTarget } from "../server/enrich.ts";
import type { Runner } from "../server/fetch/ladder.ts";
import { pageClosesOn } from "../server/fetch/posting_page.ts";
import { parsePreferences, type Preferences } from "../server/prefs.ts";
import { parseSearchOutput } from "../server/sources.ts";

const PREFS = ((p) => {
  if (!p.ok) throw new Error(p.errors.join("; "));
  return p.prefs;
})(parsePreferences({ roles: ["Cloud Engineer"], locations: { allowed: ["Riyadh"] } })) as Preferences;

const day = (offsetDays: number) => {
  const at = new Date(Date.now() + offsetDays * 86_400_000);
  return new Date(at.getTime() - at.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
};
let n = 0;
const job = (over: Partial<JobInput> = {}): JobInput => ({
  source: "ats-search", url: `https://boards.example.com/jobs/${++n}`, company: "Acme", title: "Cloud Engineer", location: "Riyadh, Saudi Arabia",
  portalId: `greenhouse:acme:${n}`, ...over,
});
const stored = (store: Store, input: JobInput) => {
  const { id } = upsertJob(store, input);
  evaluateJobs(store, PREFS, [id]);
  return inboxEntries(store).find((e) => e.id === id)!;
};

// Part 1: a stated closing date.

test("ats-search's closing_date reaches the job as the day it closes", () => {
  const out = { results: [{ id: "oracle:h/CX_1:7", title: "T", url: "https://h/job/7", vendor: "oracle", job_id: "7", closing_date: "2026-12-20" }] };
  const result = parseSearchOutput("ats-search", JSON.stringify(out));
  if (result.kind !== "ok") throw new Error(result.message);
  expect(result.postings[0]!.closesOn).toBe("2026-12-20");
  const none = parseSearchOutput("ats-search", JSON.stringify({ results: [{ ...out.results[0], closing_date: "soon" }] }));
  if (none.kind !== "ok") throw new Error(none.message);
  expect(none.postings[0]!.closesOn).toBeNull();
});

test("a posting whose stated closing date has passed is closed: its text is not fetched and it says why", () => {
  const store = open(":memory:");
  const past = stored(store, job({ closesOn: day(-2) }));
  expect(past.closesOn).toBe(day(-2));
  expect(past.text.state).toBe("closed");
  expect(textQueue(store).map((j) => j.id)).not.toContain(past.id);
});

test("a future closing date changes nothing", () => {
  const store = open(":memory:");
  const later = stored(store, job({ closesOn: day(10) }));
  expect(later.closesOn).toBe(day(10));
  expect(later.text.state).toBe("waiting");
  expect(textQueue(store).map((j) => j.id)).toContain(later.id);
  // The last day itself is still open.
  const today = stored(store, job({ closesOn: day(0) }));
  expect(today.text.state).toBe("waiting");
});

test("the date the source states wins over one read from the text, and a later reading can move it", () => {
  const store = open(":memory:");
  const text = `Build the cloud. Apply by 2026-01-15. ${"You will own the platform. ".repeat(20)}`;
  const input = job({ closesOn: day(5), description: text, postedAt: "2026-01-01" });
  const first = stored(store, input);
  expect(first.closesOn).toBe(day(5));
  // The board extends the posting.
  upsertJob(store, { ...input, closesOn: day(20) });
  evaluateJobs(store, PREFS, [first.id]);
  expect(inboxEntries(store).find((e) => e.id === first.id)!.closesOn).toBe(day(20));
  // A reading that states no date keeps the one stored.
  upsertJob(store, { ...input, closesOn: null });
  evaluateJobs(store, PREFS, [first.id]);
  expect(inboxEntries(store).find((e) => e.id === first.id)!.closesOn).toBe(day(20));
});

test("a closed posting leaves Set aside, as a posting taken down does", () => {
  const store = open(":memory:");
  const closed = stored(store, job({ title: "Sales Executive", closesOn: day(-1) }));
  const open_ = stored(store, job({ title: "Sales Manager", closesOn: day(30) }));
  const removed = stored(store, job({ closesOn: day(-1) }));
  skip(store, removed.id, ["other"]);
  const aside = inboxGroups(store).setAside.map((e) => e.id);
  expect(aside).toContain(open_.id);
  expect(aside).not.toContain(closed.id);
  expect(aside).not.toContain(removed.id);
  const view = grouper(store).view;
  expect(view.tidied.has(closed.id)).toBe(true);
  expect(view.tidied.has(open_.id)).toBe(false);
  expect(view.removed).toBe(0);
});

test("a job page's JSON-LD validThrough is its closing date", () => {
  const ld = (posting: object) => `<script type="application/ld+json">${JSON.stringify({ "@context": "https://schema.org", "@type": "JobPosting", ...posting })}</script>`;
  expect(pageClosesOn(ld({ validThrough: "2026-12-31T23:59:59+03:00" }))).toBe("2026-12-31");
  expect(pageClosesOn(ld({ title: "T" }))).toBeNull();
  expect(pageClosesOn(ld({ validThrough: "next month" }))).toBeNull();
  expect(pageClosesOn("<p>No data</p>")).toBeNull();
});

const target = (over: Partial<TextTarget> = {}): TextTarget => ({
  id: "j", source: "ats-search", url: "https://boards.example.com/jobs/1", portalId: "greenhouse:acme:1", title: "Cloud Engineer", ...over,
});
const NO_PAGES = {
  maxRung: "plain" as const,
  runner: { exec: () => Promise.reject(new Error("no exec")), http: () => Promise.reject(new Error("the page ladder was used")), daemonPid: () => null } satisfies Runner,
};
const cli = (code: number, stdout: string, stderr = "") => async () => ({ code, stdout, stderr });
const TEXT = `Build and run the cloud platform for the whole company. ${"You will own the platform end to end. ".repeat(20)}`;

test("an ats-search detail's closing_date is kept with the job, and a passed one closes it", async () => {
  const fetched = await liveFetcher("/repo", NO_PAGES, { linkedin: true, run: cli(0, JSON.stringify({ title: "Cloud Engineer", description: TEXT, closing_date: "2026-12-31" })) })(target());
  if (fetched.kind !== "ok") throw new Error(`${fetched.kind}: ${fetched.error}`);
  expect(fetched.facts?.closesOn).toBe("2026-12-31");

  const store = open(":memory:");
  const { id } = upsertJob(store, job());
  await enrichTexts(store, liveFetcher("/repo", NO_PAGES, { linkedin: true, run: cli(0, JSON.stringify({ title: "Cloud Engineer", description: TEXT, closing_date: day(-3) })) }), { prefs: PREFS });
  expect(inboxEntries(store).find((e) => e.id === id)!.closesOn).toBe(day(-3));
});

test("a job page's validThrough is kept with the job", async () => {
  const page = `<html><body><main><h1>Cloud Engineer</h1><p>${TEXT}</p></main>` +
    `<script type="application/ld+json">{"@type":"JobPosting","title":"Cloud Engineer","validThrough":"2026-12-31"}</script></body></html>`;
  const ladder = { maxRung: "plain" as const, runner: { ...NO_PAGES.runner, http: async (url: string) => ({ status: 200, finalUrl: url, html: page }) } };
  const fetched = await liveFetcher("/repo", ladder, { linkedin: true, run: cli(1, "") })(target({ portalId: null, source: "company:Acme" }));
  if (fetched.kind !== "ok") throw new Error(`${fetched.kind}: ${fetched.error}`);
  expect(fetched.facts?.closesOn).toBe("2026-12-31");
});

// Part 2: a read that fails is not a closed posting.

const failure = (message: string, code: string) => JSON.stringify({ error: message, code });

test("only a detail's NOT_FOUND closes a posting; a refusal, a rate limit, a timeout or a killed read does not", async () => {
  const outcome = async (code: number, stderr: string) => (await liveFetcher("/repo", NO_PAGES, { linkedin: true, run: cli(code, "", stderr) })(target())).kind;
  expect(await outcome(1, failure("no posting greenhouse:acme:1; it may have closed", "NOT_FOUND"))).toBe("gone");
  expect(await outcome(1, failure("Request failed: 403 Forbidden", "DETAIL_FAILED"))).toBe("blocked");
  expect(await outcome(1, failure("Request failed: 401 Unauthorized", "DETAIL_FAILED"))).not.toBe("gone");
  expect(await outcome(1, failure("Request failed: 429 Too Many Requests", "DETAIL_FAILED"))).toBe("blocked");
  expect(await outcome(1, failure("The operation timed out.", "DETAIL_FAILED"))).toBe("failed");
  expect(await outcome(1, failure("careers.example.com redirected job 1, which its board still lists", "DETAIL_FAILED"))).toBe("failed");
  expect(await outcome(143, "")).toBe("failed");
});

test("a job page that fails to read never closes the posting, whatever the status, but the plain fetch's own 404 or 410", async () => {
  const read = async (status: number, html = "<p>x</p>", finalUrl?: string) => {
    const ladder = { maxRung: "plain" as const, runner: { ...NO_PAGES.runner, http: async (url: string) => ({ status, finalUrl: finalUrl ?? url, html }) } };
    return (await liveFetcher("/repo", ladder, { linkedin: true, run: cli(1, "") })(target({ portalId: null, source: "company:Acme" }))).kind;
  };
  for (const status of [401, 403, 429, 503]) expect(await read(status)).toBe("blocked");
  // A 404 or 410 from the plain fetch is the posting taken down (plan F, 2026-12-08); any other error is a failed read.
  for (const status of [404, 410]) expect(await read(status)).toBe("gone");
  expect(await read(500)).toBe("failed");
  // A challenge page, with a 403 or a 200.
  const challenge = "<html><head><title>Just a moment...</title></head><body><script>window._cf_chl_opt={}</script></body></html>";
  expect(await read(403, challenge)).toBe("blocked");
  expect(await read(200, challenge)).toBe("blocked");
  // A redirect to the careers home page is a page like any other: it is read, never taken as closed.
  expect(await read(200, "<p>Careers</p>", "https://boards.example.com/")).not.toBe("gone");
  const timeout = { maxRung: "plain" as const, runner: { ...NO_PAGES.runner, http: () => Promise.reject(new Error("The operation timed out.")) } };
  expect((await liveFetcher("/repo", timeout, { linkedin: true, run: cli(1, "") })(target({ portalId: null, source: "company:Acme" }))).kind).toBe("failed");
});

test("a rate-limited read is tried once more on a later run, then left; a refusal is not tried again", () => {
  const store = open(":memory:");
  const limited = upsertJob(store, job()).id;
  const refused = upsertJob(store, job()).id;
  evaluateJobs(store, PREFS);
  textMissing(store, limited, "blocked", '{"error":"Request failed: 429 Too Many Requests","code":"DETAIL_FAILED"}');
  textMissing(store, refused, "blocked", '{"error":"Request failed: 403 Forbidden","code":"DETAIL_FAILED"}');
  let queued = textQueue(store).map((j) => j.id);
  expect(queued).toContain(limited);
  expect(queued).not.toContain(refused);
  // A page read the ladder found rate limited says it the ladder's way.
  textMissing(store, limited, "blocked", "plain: status 429");
  queued = textQueue(store).map((j) => j.id);
  expect(queued).not.toContain(limited);
  // Neither one is closed.
  const states = Object.fromEntries(inboxEntries(store).map((e) => [e.id, e.text.state]));
  expect(states).toEqual({ [limited]: "blocked", [refused]: "blocked" });
});

test("a careers page's job read through its own page carries the closing date the page states", async () => {
  const { fillPostings } = await import("../server/fetch/fill.ts");
  const listed = job({ source: "company:Acme", portalId: null });
  const { postings } = await fillPostings([listed], {
    worth: () => true, known: () => false,
    read: async () => ({ text: TEXT, location: null, locationFrom: null, postedAt: null, closesOn: "2026-12-31" }),
  });
  expect(postings[0]!.closesOn).toBe("2026-12-31");
});
