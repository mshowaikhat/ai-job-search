// The enrich step: fetches the posting text of every Inbox job whose source listed none, after a check has stored
// what it found. It never holds a check up: it runs after the check finished, a few jobs at a time, and stops taking
// new jobs at its deadline. It is resumable: every outcome is stored per job (db textQueue, saveText, textMissing), so
// the next run takes up the jobs still waiting and never asks for a closed posting again.
//
// Each job is fetched the way its source can: a portal CLI's `detail` (ats-search by its `<vendor>:<board>:<job_id>`,
// linkedin-search by its job number), else the posting's page through the blocked-page ladder. The text then passes
// upstream's integrity gate (tools/posting_guard.py), which removes hidden content; what is stored is its cleaned text.
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { evaluateJobs, LINKEDIN_OFF, mergeCopies, MIN_POSTING_CHARS, saveFacts, saveText, saveTitle, textMissing, textQueue, type Facts, type Job, type Store } from "./db/index.ts";
import { needsVisibleError } from "./discover/failure.ts";
import type { NoPosting, PostingFill } from "./fetch/fill.ts";
import { unconfirmedError, type ClimbOptions, type Outcome, type Rung } from "./fetch/ladder.ts";
import { mainContent } from "./fetch/main_content.ts";
import { closedNotice, notAPosting, pageClosesOn, postingFacts, postingTitle } from "./fetch/posting_page.ts";
import { readPage } from "./fetch/read.ts";
import { LINKEDIN, PRINT_SENT, isLinkedInPosting, isRefusal, linkedinQueue, type Pace } from "./linkedin.ts";
import { sentTries, type Sent } from "./sources.ts";
import type { EmploymentType } from "./choices.ts";
import type { Preferences } from "./prefs.ts";
import { agoDay } from "./text.ts";

export type TextTarget = Pick<Job, "id" | "source" | "url" | "portalId" | "title">;
export type Missing = "gone" | "blocked" | "failed" | "empty";
// `facts` are what the posting states of the job itself, kept where the job has none (db saveFacts). `title` is the
// posting's own title, which replaces only a title made from a Telegram post's kind of offer (db saveTitle).
export type TextFetch = { kind: "ok"; text: string; via: "detail" | "page"; facts?: Facts; title?: string | null } | { kind: Missing; error: string | null };
// `pace` is LinkedIn's queue for this store (linkedin.ts linkedinQueue): a LinkedIn posting's text waits its turn there.
export type Fetcher = (job: TextTarget, pace?: Pace) => Promise<TextFetch>;
export type EnrichReport = { tried: number; fetched: number; missing: Record<Missing, number>; left: number };

export const ENRICH_CONCURRENCY = 3;

// Fetches the waiting jobs' texts, `concurrency` at a time, until none wait or `deadline` (ms since the epoch)
// passes. `onDone` hears each job's outcome as it lands. With `prefs`, the jobs a posting gave facts or a stated work
// mode are judged again once the step ends, so a type or a mode the page states reaches the filters. A LinkedIn
// posting's text waits its turn in `pace`, LinkedIn's queue for this store unless a test gives another.
export async function enrichTexts(
  store: Store,
  fetch: Fetcher,
  { concurrency = ENRICH_CONCURRENCY, deadline = Infinity, onDone = () => {}, prefs, pace = linkedinQueue(store) }: {
    concurrency?: number; deadline?: number; onDone?: (job: TextTarget, outcome: TextFetch) => void; prefs?: Preferences; pace?: Pace;
  } = {},
): Promise<EnrichReport> {
  const queue = textQueue(store);
  const report: EnrichReport = { tried: 0, fetched: 0, missing: { gone: 0, blocked: 0, failed: 0, empty: 0 }, left: 0 };
  let next = 0;
  const stored: string[] = [];
  const worker = async () => {
    while (next < queue.length && Date.now() < deadline) {
      const job = queue[next++]!;
      report.tried++;
      let outcome: TextFetch;
      try {
        outcome = await fetch(job, pace);
      } catch (err) {
        outcome = { kind: "failed", error: err instanceof Error ? err.message : String(err) };
      }
      // A page that held less than a posting is not one to score from.
      if (outcome.kind === "ok" && outcome.text.trim().length < MIN_POSTING_CHARS) outcome = { kind: "empty", error: "too short to be a posting" };
      if (outcome.kind === "ok") {
        saveText(store, job.id, outcome.text, outcome.via);
        if (outcome.facts) saveFacts(store, job.id, outcome.facts);
        if (outcome.title) saveTitle(store, job.id, outcome.title);
        stored.push(job.id);
        report.fetched++;
      } else {
        textMissing(store, job.id, outcome.kind, outcome.error);
        report.missing[outcome.kind]++;
      }
      onDone(job, outcome);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, queue.length)) }, worker));
  if (prefs && stored.length) {
    evaluateJobs(store, prefs, stored);
    mergeCopies(store);
  }
  report.left = queue.length - next;
  return report;
}

const REPO_ROOT = join(import.meta.dir, "..", "..");
import { PYTHON } from "./python.ts";
const ATS_ID = /^[a-z]+:[^:]+:[^:]+$/;

// The integrity gate's cleaned text, or null when the input holds no posting text. Throws when the gate cannot run. The
// gate runs beside the rest of the server, never in its way: companies read side by side each open job pages, and a
// gate that held the server while Python started would hold all of them.
export async function guard(input: string, as: "text" | "html"): Promise<string | null> {
  const dir = mkdtempSync(join(tmpdir(), "ksa-guard-"));
  try {
    const out = join(dir, "posting.txt");
    let status: number;
    let stderr: string;
    try {
      const proc = Bun.spawn([PYTHON, "tools/posting_guard.py", `--${as}`, "--out", out], {
        cwd: REPO_ROOT, stdin: new TextEncoder().encode(input), stdout: "ignore", stderr: "pipe", windowsHide: true, env: { ...process.env, PYTHONIOENCODING: "utf-8" },
      });
      [stderr, status] = await Promise.all([new Response(proc.stderr).text(), proc.exited]);
    } catch (err) {
      throw new Error(`posting_guard did not run: ${err instanceof Error ? err.message : String(err)}`);
    }
    if (status === 1) return null;
    if (status !== 0 || !existsSync(out)) throw new Error(`posting_guard did not run: ${(stderr || String(status)).slice(-300)}`);
    const text = readFileSync(out, "utf8").trim();
    return text || null;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

type Cli = (skill: string, args: string[]) => Promise<{ code: number; stdout: string; stderr: string }>;

// Runs a portal CLI from `root`, where it finds profile/.
export function cliRunner(root: string, timeoutS = 60): Cli {
  return async (skill, args) => {
    const cli = join(root, ".agents", "skills", skill, "cli", "src", "cli.ts");
    const proc = Bun.spawn([process.execPath, "run", cli, ...args], { cwd: root, windowsHide: true, stdout: "pipe", stderr: "pipe" });
    const timer = setTimeout(() => proc.kill(), timeoutS * 1000);
    const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
    clearTimeout(timer);
    return { code, stdout, stderr };
  };
}

// A CLI failure as an outcome: a closed posting is gone, a refusal or rate limit is blocked. Only NOT_FOUND is a closed
// posting (ats-search prints it for a 404 or a job its board no longer lists); anything else, a timeout or a killed
// read included, says nothing of whether the posting is open.
function cliFailure(stderr: string, code: number): TextFetch {
  const last = stderr.trim().split("\n").at(-1) ?? "";
  if (/NOT_FOUND/.test(last)) return { kind: "gone", error: last.slice(0, 300) };
  if (isRefusal(last)) return { kind: "blocked", error: last.slice(0, 300) };
  return { kind: "failed", error: last.slice(0, 300) || `detail exited ${code}` };
}

// What a portal CLI's `detail` prints for a posting (db/index.ts holds what the app keeps of it): linkedin-search's
// fields, and ats-search's `closing_date`.
type Detail = {
  description?: unknown; title?: unknown; company?: unknown; location?: unknown; employmentType?: unknown; seniority?: unknown;
  workMode?: unknown; posted?: unknown; applicants?: unknown; closing_date?: unknown;
};
const line = (v: unknown, max = 120): string | null => {
  const t = typeof v === "string" ? v.replace(/\s+/g, " ").trim() : "";
  return t ? t.slice(0, max) : null;
};
// The kinds of employment a page states that jobs.employment_type holds; "Internship" is read from the text's own
// "Job type" line (filters.ts), and the rest ("Volunteer", "Other") state no kind of job the filters know.
const STORED_TYPES: Record<string, EmploymentType> = { "full-time": "full_time", "part-time": "part_time", contract: "contract", temporary: "contract" };
const MODE_WORDS: Record<string, string> = { onsite: "On-site", hybrid: "Hybrid", remote: "Remote" };

// A LinkedIn posting's stored text: the job's own facts as short lines, then the description. Nothing else of the page
// is kept: its sign-in text, buttons, prompts and the other jobs it lists are not the posting.
export function linkedinText(d: Detail, description: string): string {
  const where = [line(d.company), line(d.location)].filter(Boolean).join(" in ");
  const facts = [
    line(d.title), where || null,
    ...[["Posted", d.posted], ["Applicants", d.applicants], ["Job type", d.employmentType], ["Seniority", d.seniority], ["Work mode", d.workMode]]
      .flatMap(([label, value]) => (line(value) ? [`${label}: ${line(value)}`] : [])),
  ].filter((l): l is string => l !== null);
  return `${facts.join("\n")}\n\n${description}`;
}

// What linkedin-search's detail makes of a page with no posting's top card on it: LinkedIn's sign-in page, which it
// answers with 200 in place of a posting it will not show.
const NO_TOP_CARD = "(untitled)";

export async function fromDetail(stdout: string, now = new Date()): Promise<TextFetch> {
  const body = JSON.parse(stdout) as Detail;
  const raw = typeof body.description === "string" ? body.description.trim() : "";
  if (body.title === NO_TOP_CARD && !body.company && !raw) return { kind: "blocked", error: "LinkedIn answered with a page that holds no posting (its sign-in page)" };
  if (!raw) return { kind: "empty", error: "the posting lists no description" };
  const text = await guard(raw, "text");
  if (!text) return { kind: "empty", error: "posting_guard found no posting text" };
  // A description too short to be a posting is not made one by the facts above it.
  if (text.length < MIN_POSTING_CHARS) return { kind: "empty", error: "too short to be a posting" };
  const closed = closedNotice(text);
  if (closed) return { kind: "gone", error: `the posting says it has closed: "${closed}"` };
  const mode = line(body.workMode);
  const type = line(body.employmentType)?.toLowerCase();
  const closes = line(body.closing_date);
  return {
    kind: "ok", via: "detail", text: linkedinText({ ...body, workMode: mode ? (MODE_WORDS[mode] ?? null) : null }, text), title: body.title === NO_TOP_CARD ? null : line(body.title, 200),
    facts: {
      location: line(body.location), employmentType: type ? (STORED_TYPES[type] ?? null) : null, postedAt: agoDay(line(body.posted), now),
      ...(closes && /^\d{4}-\d{2}-\d{2}$/.test(closes) && { closesOn: closes }),
    },
  };
}

// The live fetcher: a portal CLI's detail where the job has one, else the page through the ladder. `linkedin` is the
// user's LinkedIn switch: off, no LinkedIn page is opened for any job, whichever source listed it.
export function liveFetcher(root: string, ladder: ClimbOptions, { linkedin, run = cliRunner(root) }: { linkedin: boolean; run?: Cli }): Fetcher {
  const detail = async (skill: string, args: string[], sent: Sent = () => {}): Promise<TextFetch> => {
    const { code, stdout, stderr } = await run(skill, ["detail", ...args, "--format", "json"]);
    for (const { at, after } of sentTries(stderr)) sent(at, after);
    return code === 0 ? await fromDetail(stdout) : cliFailure(stderr, code);
  };
  return async (job, pace) => {
    // A LinkedIn posting is read through linkedin-search whichever source listed it (a company's LinkedIn list does
    // too): the page itself is mostly the site's own chrome, in the language of the visitor's country. It waits its
    // turn in LinkedIn's queue, and the CLI retries a 429 on its own.
    if (job.source === LINKEDIN || isLinkedInPosting(job.url)) {
      // A Telegram post's LinkedIn link, with LinkedIn off: the job keeps what the post said.
      if (!linkedin) return { kind: "blocked", error: LINKEDIN_OFF };
      const read = (sent: Sent) => detail(LINKEDIN, [job.url, PRINT_SENT], sent);
      return pace ? pace({ kind: "detail", what: job.url }, read, (o) => o.kind === "blocked") : read(() => {});
    }
    if (job.portalId && ATS_ID.test(job.portalId)) return detail("ats-search", [job.portalId]);
    const page = await readJobPage(job.url, ladder);
    if ("missing" in page) return { kind: page.missing, error: page.error };
    if (!page.text) return { kind: "empty", error: "posting_guard found no posting text" };
    const { location, postedAt, closesOn } = page;
    return { kind: "ok", text: page.text, via: "page", facts: { location, postedAt, closesOn }, title: page.title ?? null };
  };
}

// The plain fetch's own answer that a page is not there (plan F): the posting was taken down, whatever a browser would
// show after it, so no browser is opened for it.
const TAKEN_DOWN = (out: Outcome) => out.kind === "error" && out.rung === "plain" && /^HTTP 4(?:04|10)$/.test(out.message);

// A job's own page through the ladder, from `start` (the rung that read its company's list; null: the cheapest) and down
// to the cheaper rungs when that fails: its text after the integrity gate, and the place, date and closing day it
// states. A page that holds no open posting is `gone`: the plain fetch's 404 or 410, a notice that the posting has
// closed, or a page that is not a posting at all (a category or a list the job's link led to). One the site would not
// let the app read is `blocked`, and any other failure `failed`.
export async function readJobPage(url: string, ladder: ClimbOptions, start: Rung | null = null): Promise<PostingFill | NoPosting> {
  const { outcome: page } = await readPage(url, { ...ladder, start, worth: () => true, settles: TAKEN_DOWN });
  switch (page.kind) {
    case "ok": {
      const closed = closedNotice(page.html);
      if (closed) return { missing: "gone", error: `the page says it has closed: "${closed}"` };
      const list = notAPosting(page.html, page.finalUrl);
      if (list) return { missing: "gone", error: `not a posting: ${list}` };
      const text = await guard(mainContent(page.html), "html");
      return { text, ...postingFacts(page.html, text), closesOn: pageClosesOn(page.html), title: postingTitle(page.html) };
    }
    case "blocked":
      return { missing: "blocked", error: `${page.rung}: ${page.reason}${page.status ? ` ${String(page.status)}` : ""}` };
    case "captcha":
      return { missing: "blocked", error: `captcha at ${page.url}` };
    case "needs_visible":
      return { missing: "blocked", error: needsVisibleError(page.url) };
    case "robots_disallowed":
      return { missing: "blocked", error: `robots.txt disallows ${page.url}` };
    // Not blocked for good: the page could not be opened this time, and the next look asks again.
    case "robots_unconfirmed":
      return { missing: "failed", error: unconfirmedError(page.reason) };
    case "error":
      return { missing: TAKEN_DOWN(page) ? "gone" : "failed", error: page.message };
  }
}
