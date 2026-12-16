// Telegram channels as a job source: the channel list in preferences.json, the telegram-search portal as a refresh
// source, and one stored job when a channel post and another source give the same posting.
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inboxDetailOf, open, PICTURE_ONLY, textQueue } from "../server/db/index.ts";
import { enrichTexts, fromDetail, liveFetcher } from "../server/enrich.ts";
import type { Runner } from "../server/fetch/ladder.ts";
import { parsePreferences, type Preferences } from "../server/prefs.ts";
import { refreshSource, type Source, type SourceResult } from "../server/refresh.ts";
import { applyChange, parseChange } from "../server/settings.ts";
import { discoverSources, parseSearchOutput, TELEGRAM } from "../server/sources.ts";

const prefs = (raw: unknown): Preferences => {
  const p = parsePreferences(raw);
  if (!p.ok) throw new Error(p.errors.join("; "));
  return p.prefs;
};
const NO_FILTERS = prefs({});
const LINKEDIN_OFF = NO_FILTERS.linkedin;

// What telegram-search prints for a channel (made-up channel and posts).
const CHANNEL_OUTPUT = {
  meta: {
    count: 3, page: 1,
    channels: [
      { channel: "SampleGradJobs", status: "ok", pages: 1, messages: 9, results: 3 },
      { channel: "SampleGroupChat", status: "error", error: "SampleGroupChat has no public preview page (it may be a group or private)", pages: 0, messages: 0, results: 0 },
    ],
  },
  results: [
    { id: null, title: "Accounting - Internship Program", company: "Acme Trading", location: null, date: "2026-12-13", url: "https://www.linkedin.com/jobs/view/1111111111/", post: "https://t.me/SampleGradJobs/2006", missing: null },
    { id: null, title: "Marketing - Internship Program", company: "Acme Trading", location: null, date: "2026-12-10", url: "https://job-boards.greenhouse.io/acmetrading/jobs/5551234", post: "https://t.me/SampleGradJobs/2001", missing: null },
    { id: null, title: "Sample Graduate Jobs, 2026-12-12", company: null, location: null, date: "2026-12-12", url: "https://t.me/SampleGradJobs/2004", post: "https://t.me/SampleGradJobs/2004", missing: "picture" },
  ],
};

// The same LinkedIn job as linkedin-search prints it: another host, a slug and tracking in the link.
const LINKEDIN_OUTPUT = {
  meta: { count: 1, page: 1 },
  results: [
    {
      id: "1111111111", title: "Accounting Intern", company: "Acme Trading", companyUrl: "https://sa.linkedin.com/company/acme-trading", location: "Riyadh, Saudi Arabia",
      date: "2026-12-12", url: "https://sa.linkedin.com/jobs/view/accounting-intern-at-acme-trading-1111111111?position=1&pageNum=0&trk=public_jobs",
    },
  ],
};

test("preferences keep a list of channel usernames, without the @, each once; anything else is refused", () => {
  expect(NO_FILTERS.telegram).toEqual({ channels: [] });
  expect(prefs({ telegram: { channels: ["@SampleGradJobs", "samplegradjobs", "Sample_Coop_2"] } }).telegram.channels).toEqual(["SampleGradJobs", "Sample_Coop_2"]);
  for (const bad of [{ channels: ["t.me/x y"] }, { channels: "SampleGradJobs" }, { channel: ["SampleGradJobs"] }, ["SampleGradJobs"]]) {
    expect(parsePreferences({ telegram: bad }).ok).toBe(false);
  }
});

test("Settings changes the channel list and keeps the rest of the file", () => {
  const dir = mkdtempSync(join(tmpdir(), "ksa-telegram-"));
  try {
    const path = join(dir, "preferences.json");
    writeFileSync(path, JSON.stringify({ roles: ["Accountant"], telegram: { channels: ["SampleGradJobs"] } }));
    const saved = applyChange(path, parseChange({ telegram: ["SampleGradJobs", "@SampleCoopJobs"] }));
    expect(saved.telegram.channels).toEqual(["SampleGradJobs", "SampleCoopJobs"]);
    expect(saved.roles).toEqual(["Accountant"]);
    expect(applyChange(path, parseChange({ telegram: [] })).telegram.channels).toEqual([]);
    expect(() => parseChange({ telegram: ["not a channel"] })).toThrow();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

function withPortal(run: (root: string) => Promise<void>) {
  const root = mkdtempSync(join(tmpdir(), "ksa-telegram-root-"));
  const cli = join(root, ".agents", "skills", TELEGRAM, "cli", "src");
  mkdirSync(cli, { recursive: true });
  // A stand-in CLI that answers with one row titled by the arguments it was given.
  writeFileSync(join(cli, "cli.ts"), `console.log(JSON.stringify({ meta: { channels: [] }, results: [{ id: null, title: process.argv.slice(2).join(" "), url: "https://t.me/SampleGradJobs/1" }] }));\n`);
  return run(root).finally(() => rmSync(root, { recursive: true, force: true }));
}

test("telegram-search runs only with channels, over the check's window", async () => {
  await withPortal(async (root) => {
    expect(discoverSources(root, { linkedin: LINKEDIN_OFF, followed: [] }).map((s) => s.name)).toEqual([]);
    expect(discoverSources(root, { linkedin: LINKEDIN_OFF, telegram: { channels: [] }, followed: [] }).map((s) => s.name)).toEqual([]);
    const [source] = discoverSources(root, { linkedin: LINKEDIN_OFF, telegram: { channels: ["SampleGradJobs", "SampleCoopJobs"] }, followed: [] });
    expect(source!.name).toBe(TELEGRAM);
    const result = await source!.run({ days: 3 } as Parameters<Source["run"]>[0]);
    if (result.kind !== "ok") throw new Error(result.message);
    expect(result.postings[0]!.title).toBe("search --channels SampleGradJobs,SampleCoopJobs --jobage 3 --format json");
  });
});

test("a channel row is a job with its apply link, no detail id and no text; a picture post says why it has none", () => {
  const result = parseSearchOutput(TELEGRAM, JSON.stringify(CHANNEL_OUTPUT));
  if (result.kind !== "ok") throw new Error(result.message);
  expect(result.postings.map((p) => [p.url, p.portalId, p.description, p.vendorKey])).toEqual([
    ["https://www.linkedin.com/jobs/view/1111111111/", null, null, null],
    ["https://job-boards.greenhouse.io/acmetrading/jobs/5551234", null, null, null],
    ["https://t.me/SampleGradJobs/2004", null, null, null],
  ]);
  expect(result.postings[0]).toMatchObject({ title: "Accounting - Internship Program", company: "Acme Trading", postedAt: "2026-12-13" });
  expect(result.postings[2]!.missing).toEqual({ state: "empty", error: PICTURE_ONLY });
  expect(result.postings[0]!.missing).toBeUndefined();
  expect(result.warnings).toEqual(["SampleGroupChat: error (SampleGroupChat has no public preview page (it may be a group or private))"]);
});

const fixed = (name: string, stdout: unknown): Source => ({ name, run: async () => parseSearchOutput(name, JSON.stringify(stdout)) as SourceResult });

test("the same LinkedIn job from linkedin-search and from a channel post is stored once, in either order", async () => {
  for (const order of [["linkedin-search", TELEGRAM], [TELEGRAM, "linkedin-search"]]) {
    const store = open(":memory:");
    for (const name of order) await refreshSource(store, fixed(name, name === TELEGRAM ? CHANNEL_OUTPUT : LINKEDIN_OUTPUT), NO_FILTERS);
    const linkedin = store.db.query<{ id: string; source: string }, []>("SELECT id, source FROM jobs WHERE id LIKE 'linkedin:%'").all();
    expect(linkedin).toEqual([{ id: "linkedin:1111111111", source: order[0]! }]);
    // The channel's other two rows are jobs of their own.
    expect(store.db.query<{ n: number }, []>("SELECT count(*) AS n FROM jobs").get()!.n).toBe(3);
    store.db.close();
  }
});

test("a channel job is read from its apply page, never through ats-search's detail", async () => {
  const calls: string[][] = [];
  const cli = async (skill: string, args: string[]) => (calls.push([skill, ...args]), { code: 1, stdout: "", stderr: "" });
  const text = `Marketing intern at Acme Trading. ${"You will plan and run campaigns with the team. ".repeat(20)}`;
  const runner: Runner = {
    exec: () => Promise.reject(new Error("no exec")),
    http: async (url: string) => ({ status: 200, finalUrl: url, html: `<html><body><main><h1>Marketing Intern</h1><p>${text}</p></main></body></html>` }),
    daemonPid: () => null,
  };
  const fetched = await liveFetcher("/repo", { maxRung: "plain", runner }, { linkedin: true, run: cli })({
    id: "greenhouse:5551234", source: TELEGRAM, url: "https://job-boards.greenhouse.io/acmetrading/jobs/5551234", portalId: null, title: "Marketing - Internship Program",
  });
  expect(calls).toEqual([]);
  expect(fetched).toMatchObject({ kind: "ok", via: "page" });
});

test("a channel job titled only by its kind of offer takes the posting's own title once; no other title changes", async () => {
  const store = open(":memory:");
  const channel = {
    meta: { channels: [] },
    results: [
      { id: null, title: "Internship Program", role: null, company: "Acme Trading", url: "https://acme.example/jobs/1", post: "https://t.me/SampleGradJobs/3001", missing: null },
      { id: null, title: "Marketing - Internship Program", role: "Marketing", company: "Acme Trading", url: "https://acme.example/jobs/2", post: "https://t.me/SampleGradJobs/3002", missing: null },
    ],
  };
  const company = { meta: { companies: [] }, results: [{ title: "Sales Lead", company: "Acme Trading", url: "https://acme.example/jobs/3" }] };
  await refreshSource(store, fixed(TELEGRAM, channel), NO_FILTERS);
  await refreshSource(store, fixed("company:Acme Trading", company), NO_FILTERS);
  const text = `About the role. ${"You will learn how the team plans its work and help run it. ".repeat(20)}`;
  const titles = () => Object.fromEntries(store.db.query<{ url: string; title: string }, []>("SELECT url, title FROM jobs ORDER BY url").all().map((r) => [r.url.slice(-1), r.title]));
  await enrichTexts(store, async () => ({ kind: "ok", text, via: "page", title: "Graduate Analyst Intern" }), { prefs: NO_FILTERS });
  expect(titles()).toEqual({ "1": "Graduate Analyst Intern", "2": "Marketing - Internship Program", "3": "Sales Lead" });
  // Once: the next posting read and the next refresh leave it.
  store.db.query("UPDATE jobs SET description = NULL").run();
  await enrichTexts(store, async () => ({ kind: "ok", text, via: "page", title: "Something Else" }));
  await refreshSource(store, fixed(TELEGRAM, channel), NO_FILTERS);
  expect(titles()["1"]).toBe("Graduate Analyst Intern");
  store.db.close();
});

test("the page's own JobPosting title and LinkedIn's title card reach the enrich step", async () => {
  const text = `Graduate analyst at Acme Trading. ${"You will plan and run reports with the team. ".repeat(20)}`;
  const ld = JSON.stringify({ "@context": "https://schema.org", "@type": "JobPosting", title: "Graduate Analyst &amp; Intern", description: "x" });
  const page = (head: string) => `<html><head>${head}<title>Careers | Acme</title></head><body><main><h1>Careers</h1><p>${text}</p></main></body></html>`;
  const read = (html: string) => {
    const runner: Runner = { exec: () => Promise.reject(new Error("no exec")), http: async (url: string) => ({ status: 200, finalUrl: url, html }), daemonPid: () => null };
    return liveFetcher("/repo", { maxRung: "plain", runner }, { linkedin: true, run: async () => ({ code: 1, stdout: "", stderr: "" }) })({
      id: "acme", source: TELEGRAM, url: "https://acme.example/jobs/1", portalId: null, title: "Internship Program",
    });
  };
  expect(await read(page(`<script type="application/ld+json">${ld}</script>`))).toMatchObject({ kind: "ok", title: "Graduate Analyst & Intern" });
  // The page's <title> and headings name the site, not the job: no title is taken from them.
  expect((await read(page(""))) as { title?: unknown }).toMatchObject({ kind: "ok", title: null });
  const detail = JSON.stringify({ title: "Graduate Analyst", company: "Acme Trading", description: text });
  expect(await fromDetail(detail)).toMatchObject({ kind: "ok", title: "Graduate Analyst" });
});

test("with LinkedIn off, a channel job whose apply link is on LinkedIn makes no request, and waits for LinkedIn to be on", async () => {
  const calls: string[] = [];
  const cli = async (skill: string) => (calls.push(skill), { code: 1, stdout: "", stderr: "" });
  const runner: Runner = {
    exec: () => Promise.reject(new Error("no exec")),
    http: async (url: string) => (calls.push(url), { status: 200, finalUrl: url, html: "<p>x</p>" }),
    daemonPid: () => null,
  };
  const store = open(":memory:");
  await refreshSource(store, fixed(TELEGRAM, CHANNEL_OUTPUT), NO_FILTERS);
  const before = store.db.query<{ title: string; location: string | null; company_id: number | null }, []>("SELECT title, location, company_id FROM jobs WHERE id = 'linkedin:1111111111'").get();
  const report = await enrichTexts(store, liveFetcher("/repo", { maxRung: "plain", runner }, { linkedin: false, run: cli }));
  expect(calls.filter((c) => c === "linkedin-search" || /linkedin\.com/.test(c))).toEqual([]);
  expect(report.missing.blocked).toBeGreaterThanOrEqual(1);
  // The job keeps what the post said, and is asked for again on the next run.
  expect(store.db.query("SELECT title, location, company_id FROM jobs WHERE id = 'linkedin:1111111111'").get()).toEqual(before);
  expect(textQueue(store).some((j) => j.id === "linkedin:1111111111")).toBe(true);
  // The posting pane says why: LinkedIn is off, not a site that refused the app.
  expect(inboxDetailOf(store, "linkedin:1111111111")).toMatchObject({ linkedinOff: true, pictureOnly: false });
  const other = store.db.query<{ id: string }, []>("SELECT id FROM jobs WHERE url LIKE '%greenhouse%'").get()!.id;
  expect(inboxDetailOf(store, other)).toMatchObject({ linkedinOff: false });
  store.db.close();
});
