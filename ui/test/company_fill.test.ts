import { expect, test } from "bun:test";
import { getCompanySource, getJob, open, sourceRuns, type JobInput, type Store } from "../server/db/index.ts";
import type { Method } from "../server/discover/ats.ts";
import { followedSource, type CompanyDeps } from "../server/discover/company.ts";
import type { PostingFill } from "../server/fetch/fill.ts";
import type { Outcome } from "../server/fetch/ladder.ts";
import { companyHealth } from "../server/health.ts";
import { parsePreferences, type Preferences } from "../server/prefs.ts";
import { refreshSource, type SourceResult } from "../server/refresh.ts";
import { html, listRead, SHELL } from "./fake_web.ts";

const NO_FILTERS = (parsePreferences({}) as { ok: true; prefs: Preferences }).prefs;
const ACME = { name: "Acme", careersUrl: "https://www.acme.sa/careers", robotsOverride: null };
const LIST: Method = { kind: "list", url: "https://jobs.acme.sa/search/", vendor: null };
const ANALYST = "https://jobs.acme.sa/job/Analyst/2001/";
const ENGINEER = "https://jobs.acme.sa/job/Engineer/2002/";
const PAGE = html(`<a href="/job/Analyst/2001/">Data Analyst</a><a href="/job/Engineer/2002/">Cook</a>`);
const NO_JOBS = html('<div id="root"></div>');
const listed = (page: string): Outcome => ({ kind: "ok", rung: "plain", html: page, finalUrl: LIST.url });

const FILLED: PostingFill = { text: "Build the reports.", location: "Riyadh", locationFrom: "structured", postedAt: "2026-11-20" };
const TEXT_LONG = "Build the reports. ".repeat(20);

// A careers page that lists `page`, job pages that answer from `jobs`, and a LinkedIn that answers from `linkedin`.
function setup(page: Outcome, { jobs = {}, linkedin }: { jobs?: Record<string, PostingFill | null>; linkedin?: SourceResult } = {}) {
  const opened: string[] = [];
  const asked: string[] = [];
  const d: CompanyDeps = {
    discover: async () => ({ method: LIST, trail: [{ url: ACME.careersUrl, depth: 0, result: "ok", jobLinks: 2 }] }),
    readReader: async () => ({ kind: "error", message: "no reader" }),
    readList: async () => listRead(page),
    worth: (title) => /analyst/i.test(title),
    readPosting: async (url) => {
      opened.push(url);
      return jobs[url] ?? null;
    },
    ...(linkedin && {
      readLinkedIn: async (name: string) => {
        asked.push(name);
        return linkedin;
      },
    }),
  };
  return { d, opened, asked };
}

const howOf = (store: Store) => sourceRuns(store, "company:Acme").findLast((r) => r.outcome !== null)?.how;

const card = (n: number): JobInput => ({ source: "linkedin-search", url: `https://sa.linkedin.com/jobs/view/${n}`, title: "Data Analyst", company: "Acme" });

test("a job the title gate keeps gets its own page read: its text, place and date are stored, and the others are left", async () => {
  const store = open(":memory:");
  const { d, opened } = setup(listed(PAGE), { jobs: { [ANALYST]: { ...FILLED, text: TEXT_LONG } } });
  const report = await refreshSource(store, followedSource(store, ACME, d), NO_FILTERS);

  expect(opened).toEqual([ANALYST]);
  expect(report).toMatchObject({ outcome: "ok", fetched: 2, new: 2, how: { filled: { tried: 1, text: 1, place: 1, skipped: 0 } } });
  const stored = (url: string) => sourceRuns(store, "company:Acme") && [...store.db.query<{ id: string }, [string]>("SELECT id FROM jobs WHERE url = ?").all(url)].map((r) => getJob(store, r.id)!)[0];
  expect(stored(ANALYST)).toMatchObject({ description: TEXT_LONG.trim(), descriptionSource: "page", location: "Riyadh", postedAt: "2026-11-20" });
  expect(stored(ENGINEER)).toMatchObject({ description: null, location: null, postedAt: null });
});

test("a page that cannot be read leaves the job as its list gave it, and a job already stored with its text is not read again", async () => {
  const store = open(":memory:");
  const first = setup(listed(PAGE), { jobs: { [ANALYST]: null } });
  await refreshSource(store, followedSource(store, ACME, first.d), NO_FILTERS);
  expect(first.opened).toEqual([ANALYST]);

  const second = setup(listed(PAGE), { jobs: { [ANALYST]: { ...FILLED, text: TEXT_LONG } } });
  await refreshSource(store, followedSource(store, ACME, second.d), NO_FILTERS);
  expect(second.opened).toEqual([ANALYST]);

  const third = setup(listed(PAGE), { jobs: { [ANALYST]: { ...FILLED, text: TEXT_LONG } } });
  await refreshSource(store, followedSource(store, ACME, third.d), NO_FILTERS);
  expect(third.opened).toEqual([]);
});

// The rule that picks the source, case by case (source_choice.test.ts holds the table): what the careers page did, and
// whether LinkedIn was read.

test("a careers page that lists jobs is the only source: LinkedIn is not read beside it", async () => {
  const store = open(":memory:");
  const { d, asked } = setup(listed(PAGE), { linkedin: { kind: "ok", postings: [card(1)] } });
  const report = await refreshSource(store, followedSource(store, ACME, d), NO_FILTERS);
  expect(asked).toEqual([]);
  expect(report).toMatchObject({ outcome: "ok", fetched: 2 });
  expect(howOf(store)?.linkedin).toBeUndefined();
});

test("a careers page that loads and lists nothing brings LinkedIn in, and the run says so", async () => {
  const store = open(":memory:");
  const { d, asked } = setup(listed(NO_JOBS), { linkedin: { kind: "ok", postings: [card(1), card(2)] } });
  const report = await refreshSource(store, followedSource(store, ACME, d), NO_FILTERS);

  expect(asked).toEqual(["Acme"]);
  // The page still counts as having listed nothing; the LinkedIn jobs are stored beside that count.
  expect(report).toMatchObject({ outcome: "ok", fetched: 0, new: 2, needsAttention: true, how: { linkedin: { why: "empty", careers: null, found: 2, error: null } } });
  expect(getJob(store, "linkedin:1")).toMatchObject({ company: "Acme", source: "linkedin-search" });
  expect(companyHealth(store, ACME)).toMatchObject({ state: "needs_look", reason: "found_none", error: null });
});

test("a careers page that did not answer brings LinkedIn in, and keeps what the page said", async () => {
  const store = open(":memory:");
  const { d, asked } = setup({ kind: "error", rung: "plain", message: "HTTP 500" }, { linkedin: { kind: "ok", postings: [card(1)] } });
  const report = await refreshSource(store, followedSource(store, ACME, d), NO_FILTERS);

  expect(asked).toEqual(["Acme"]);
  expect(report).toMatchObject({ outcome: "ok", fetched: 0, new: 1, how: { linkedin: { why: "failed", careers: "HTTP 500", found: 1 } } });
  // The page's failure is still what the company shows, with its error, so the person can fix the link.
  expect(companyHealth(store, ACME)).toMatchObject({ state: "cant_reach", error: "HTTP 500" });
});

test("a link with no list of jobs brings LinkedIn in", async () => {
  const store = open(":memory:");
  const { d, asked } = setup(listed(PAGE), { linkedin: { kind: "ok", postings: [card(1)] } });
  d.discover = async () => ({ method: { kind: "none" }, trail: [{ url: ACME.careersUrl, depth: 0, result: "ok", jobLinks: 0 }] });
  const report = await refreshSource(store, followedSource(store, ACME, d), NO_FILTERS);

  expect(asked).toEqual(["Acme"]);
  expect(getCompanySource(store, "Acme")?.method.kind).toBe("none");
  expect(report).toMatchObject({ outcome: "ok", how: { linkedin: { why: "no_list", found: 1 } } });
});

test("with LinkedIn off, a page that lists nothing is the only source and stays a page that needs a look", async () => {
  const store = open(":memory:");
  const { d } = setup(listed(NO_JOBS));
  const report = await refreshSource(store, followedSource(store, ACME, d), NO_FILTERS);
  expect(report).toMatchObject({ outcome: "ok", fetched: 0 });
  expect(howOf(store)?.linkedin).toBeUndefined();
  expect(companyHealth(store, ACME)).toMatchObject({ state: "needs_look", reason: "found_none" });
});

test("when LinkedIn gives nothing either, the page's own result stands and says what LinkedIn said", async () => {
  const store = open(":memory:");
  const { d } = setup({ kind: "error", rung: "plain", message: "HTTP 500" }, { linkedin: { kind: "error", message: "429 Too Many Requests" } });
  const report = await refreshSource(store, followedSource(store, ACME, d), NO_FILTERS);
  expect(report).toMatchObject({ outcome: "error", error: "HTTP 500", how: { linkedin: { why: "failed", careers: "HTTP 500", found: 0, error: "429 Too Many Requests" } } });

  const empty = open(":memory:");
  const quiet = setup(listed(NO_JOBS), { linkedin: { kind: "error", message: "429 Too Many Requests" } });
  await refreshSource(empty, followedSource(empty, ACME, quiet.d), NO_FILTERS);
  expect(companyHealth(empty, ACME)).toMatchObject({ state: "needs_look", reason: "found_none", error: "429 Too Many Requests" });
});

test("an empty shell page is a page that did not answer, not one that listed nothing", async () => {
  const store = open(":memory:");
  const { d, asked } = setup({ kind: "blocked", rung: "plain", reason: "thin" }, { linkedin: { kind: "ok", postings: [card(1)] } });
  d.readList = async () => listRead({ kind: "blocked", rung: "plain", reason: "thin" });
  await refreshSource(store, followedSource(store, ACME, d), NO_FILTERS);
  expect(asked).toEqual(["Acme"]);
  expect(SHELL).toContain("root");
});
