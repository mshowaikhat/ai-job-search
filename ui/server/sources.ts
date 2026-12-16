// The job sources a refresh runs: every portal CLI installed under
// .agents/skills/*/cli, each run as `search` over the whole window, and
// linkedin-search only when the user opted in.
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { Company } from "./companies.ts";
import { PICTURE_ONLY, type JobInput } from "./db/index.ts";
import { portalKey } from "./dedup.ts";
import { plainTitle } from "./fetch/detect.ts";
import { LINKEDIN, linkedinSource, type Gate, type LeaveOut, type PageEvidence, type Pace, type Streak } from "./linkedin.ts";
import { EMPLOYMENT_TYPES, type EmploymentType, type LinkedInSettings, type TelegramSettings } from "./prefs.ts";
import type { Source, SourceResult } from "./refresh.ts";

type Obj = Record<string, unknown>;
const isObject = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const text = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);

function validUrl(raw: string | null): string | null {
  if (!raw) return null;
  try {
    return new URL(raw).protocol.startsWith("http") ? raw : null;
  } catch {
    return null;
  }
}

// The portal id is `<vendor>:<board>:<job_id>`; the board may hold anything but the two ends.
function vendorKey(url: string, r: Obj): string | null {
  const [id, vendor, jobId] = [text(r.id), text(r.vendor), text(r.job_id)];
  if (!id || !vendor || !jobId || !id.startsWith(`${vendor}:`) || !id.endsWith(`:${jobId}`)) return null;
  const board = id.slice(vendor.length + 1, -(jobId.length + 1));
  return board ? portalKey(url, vendor, board, jobId) : null;
}

function toJob(source: string, r: unknown): JobInput | null {
  if (!isObject(r)) return null;
  const raw = text(r.title);
  const title = raw && plainTitle(raw).trim();
  const url = validUrl(text(r.url));
  if (!title || !url) return null;
  const date = text(r.date);
  const type = text(r.employment_type);
  const closes = text(r.closing_date);
  return {
    source,
    url,
    title,
    company: text(r.company),
    location: text(r.location),
    remote: typeof r.remote === "boolean" ? r.remote : null,
    postedAt: date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : null,
    employmentType: SOURCE_TYPES.includes(type as EmploymentType) ? (type as EmploymentType) : null,
    // ats-search's `closing_date`: the last day to apply, when the board states one.
    closesOn: closes && /^\d{4}-\d{2}-\d{2}$/.test(closes) ? closes : null,
    vendorKey: vendorKey(url, r),
    // ats-search's `<vendor>:<board>:<job_id>`, or LinkedIn's job number: what each CLI's `detail` takes.
    portalId: text(r.id),
    // Present when the reader's list carries it and the search asked for it (--with-description).
    description: text(r.description),
    ...(text(r.companyUrl) && { companyUrl: text(r.companyUrl)! }),
    // telegram-search's mark for a post that is a picture with no words: there is no text to read, here or anywhere.
    ...(r.missing === "picture" && { missing: { state: "empty" as const, error: PICTURE_ONLY } }),
    ...(pictureOf(r.picture) && { picture: pictureOf(r.picture)! }),
    // telegram-search's row with no role: its title is only the post's kind of offer ("Internship Program").
    ...(source === TELEGRAM && r.role === null && r.missing !== "picture" && { titleFromKind: true as const }),
  };
}

// telegram-search's `picture`: an https link and a positive shape, else none.
function pictureOf(p: unknown): { url: string; width: number; height: number } | null {
  if (!isObject(p)) return null;
  const url = validUrl(text(p.url));
  const { width, height } = p;
  const whole = (n: unknown): n is number => typeof n === "number" && Number.isInteger(n) && n > 0 && n <= 10_000;
  return url?.startsWith("https://") && whole(width) && whole(height) ? { url, width, height } : null;
}


// The types a source reports and jobs.employment_type stores; internship and co-op are read from the title instead.
const SOURCE_TYPES: readonly EmploymentType[] = EMPLOYMENT_TYPES.filter((t) => ["full_time", "part_time", "contract", "freelance"].includes(t));

// Parses `search --format json` output: `{ meta: { companies: [{ company, status, error? }], signin? }, results: [...] }`.
// A result without a title or a web URL is dropped and named in a warning.
export function parseSearchOutput(source: string, stdout: string): SourceResult {
  let body: unknown;
  try {
    body = JSON.parse(stdout);
  } catch {
    return { kind: "error", message: `search printed something other than JSON: ${stdout.slice(0, 200)}` };
  }
  if (!isObject(body) || !Array.isArray(body.results)) return { kind: "error", message: "search JSON has no results list" };
  // linkedin-search's mark for a sign-in page in place of results: a refusal (linkedin.ts isRefusal), not an empty list.
  if (isObject(body.meta) && body.meta.signin === true) return { kind: "error", message: "answered with a sign-in page, not results" };
  const postings: JobInput[] = [];
  let dropped = 0;
  for (const r of body.results) {
    const job = toJob(source, r);
    if (job) postings.push(job);
    else dropped++;
  }
  const companies = isObject(body.meta) && Array.isArray(body.meta.companies) ? body.meta.companies.filter(isObject) : [];
  // telegram-search names each channel it could not read in meta.channels, in the same shape.
  const channels = isObject(body.meta) && Array.isArray(body.meta.channels) ? body.meta.channels.filter(isObject) : [];
  const warnings = [...companies.map((c) => ({ name: text(c.company) ?? "a company", c })), ...channels.map((c) => ({ name: text(c.channel) ?? "a channel", c }))]
    .filter(({ c }) => c.status !== "ok")
    .map(({ name, c }) => `${name}: ${text(c.status) ?? "unknown status"}${text(c.error) ? ` (${text(c.error)})` : ""}`);
  if (dropped) warnings.push(`${dropped} result${dropped === 1 ? "" : "s"} without a title or URL dropped`);
  // ats-search with --place says per company whether the board was asked for the places; it counts only when every
  // board read was. A board asked for the places or their country states its whole size (`board_total`) when the site
  // does: its jobs are that many, whatever the user's places hold.
  const read = companies.filter((c) => c.status === "ok");
  const inPlaces = read.length > 0 && read.every((c) => c.places === "asked");
  const askedOf = (c: (typeof read)[number]) => c.places === "asked" || c.places === "country";
  const asked = read.some(askedOf);
  const sizes = read.map((c) => (askedOf(c) ? c.board_total : c.count));
  const board = sizes.every((n) => typeof n === "number") ? sizes.reduce<number>((sum, n) => sum + (n as number), 0) : null;
  return { kind: "ok", postings, warnings, ...(inPlaces && { inPlaces: true as const }), ...(asked && { board }) };
}

// Portal CLIs print `{ "error": "...", "code": "..." }` on stderr when they fail.
function cliError(command: string, stderr: string, code: number): string {
  const last = stderr.trim().split("\n").at(-1) ?? "";
  try {
    const parsed: unknown = JSON.parse(last);
    if (isObject(parsed) && text(parsed.error)) return `${text(parsed.error)}${text(parsed.code) ? ` [${text(parsed.code)}]` : ""}`;
  } catch {}
  return `${command} exited ${code}${last ? `: ${last.slice(0, 200)}` : ""}`;
}

export const DEFAULT_TIMEOUT_S = 120;

// Hears each try a CLI sent: when it left (ms since the epoch) and, for a retry, the status the try before it answered
// (429 or 999 for a refusal, a 5xx for LinkedIn's server failing); null for a first try, or a CLI that does not say.
export type Sent = (at: number, after: number | null) => void;

// Each try a CLI sent, from the `{"sent": <ms>, "after"?: <status>}` lines a CLI told to (linkedin.ts PRINT_SENT) prints
// on stderr. Empty when it printed none.
export function sentTries(stderr: string): { at: number; after: number | null }[] {
  const tries: { at: number; after: number | null }[] = [];
  for (const line of stderr.split("\n")) {
    try {
      const parsed: unknown = JSON.parse(line);
      if (isObject(parsed) && typeof parsed.sent === "number" && Number.isFinite(parsed.sent)) {
        tries.push({ at: parsed.sent, after: typeof parsed.after === "number" ? parsed.after : null });
      }
    } catch {}
  }
  return tries;
}

// Runs `<cli> search <args> --format json` from `root`, where the CLI finds
// profile/. A CLI still running after `timeoutS` seconds is killed. `sent` hears each time the CLI says it sent its
// request (sentTries).
export async function runSearch(name: string, cli: string, args: string[], root: string, timeoutS: number, sent: Sent = () => {}): Promise<SourceResult> {
  const run = await runCli(cli, ["search", ...args, "--format", "json"], root, timeoutS, sent);
  return run.ok ? parseSearchOutput(name, run.stdout) : { kind: "error", message: run.message };
}

// Runs `<cli> <args>` from `root` as runSearch does, and gives what it printed, or why it failed.
export async function runCli(cli: string, args: string[], root: string, timeoutS: number, sent: Sent = () => {}): Promise<{ ok: true; stdout: string } | { ok: false; message: string }> {
  const proc = Bun.spawn([process.execPath, "run", cli, ...args], {
    cwd: root,
    windowsHide: true,
    stdout: "pipe",
    stderr: "pipe",
  });
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    proc.kill();
  }, timeoutS * 1000);
  const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  clearTimeout(timer);
  for (const { at, after } of sentTries(stderr)) sent(at, after);
  if (timedOut) return { ok: false, message: `timed out after ${timeoutS}s` };
  return code === 0 ? { ok: true, stdout } : { ok: false, message: cliError(args[0] ?? "the CLI", stderr, code) };
}

// `-q ""` lists every posting and `--jobage` bounds it to the window. The
// portal's own default location filter (Saudi Arabia, remote, or no location)
// stays on. The posting text comes along where the reader's list carries it.
function portalSource(name: string, cli: string, root: string, timeoutS: number): Source {
  return { name, run: ({ days }) => runSearch(name, cli, ["-q", "", "--jobage", String(days), "--with-description"], root, timeoutS) };
}

// telegram-search reads the channels the user listed, over the window; with none listed it is left out.
export const TELEGRAM = "telegram-search";
function telegramSource(cli: string, root: string, timeoutS: number, { channels }: TelegramSettings): Source {
  return { name: TELEGRAM, run: ({ days }) => runSearch(TELEGRAM, cli, ["--channels", channels.join(","), "--jobage", String(days)], root, timeoutS) };
}

export interface SourceOptions {
  linkedin: LinkedInSettings;
  // Absent: no channels.
  telegram?: TelegramSettings;
  // The roles LinkedIn searches for.
  roles?: readonly string[];
  // Every followed company: a LinkedIn card of one takes its name.
  followed: readonly Company[];
  gate?: Gate;
  timeoutS?: number;
  // LinkedIn's queue (linkedin.ts linkedinQueue).
  pace?: Pace;
  // The check's failed LinkedIn searches in a row (linkedin.ts Streak).
  streak?: Streak;
  // The LinkedIn searches this check leaves out (run.ts ranSince).
  leaveOut?: LeaveOut;
  // What the check's LinkedIn cards say of followed companies' pages (linkedin.ts PageEvidence).
  pages?: PageEvidence;
}

// One source per `.agents/skills/<name>/cli/src/cli.ts` under `root`, named
// after its skill, in name order. linkedin-search is left out unless enabled, telegram-search unless it has channels.
export function discoverSources(
  root: string,
  { linkedin, telegram = { channels: [] }, roles = [], followed, gate, timeoutS = DEFAULT_TIMEOUT_S, pace, streak, leaveOut, pages }: SourceOptions,
): Source[] {
  const skills = join(root, ".agents", "skills");
  if (!existsSync(skills)) return [];
  return readdirSync(skills, { withFileTypes: true })
    .filter((d) => d.isDirectory() && existsSync(join(skills, d.name, "cli", "src", "cli.ts")))
    .map((d) => d.name)
    .filter((name) => (name !== LINKEDIN || linkedin.enabled) && (name !== TELEGRAM || telegram.channels.length > 0))
    .sort()
    .map((name) => {
      const cli = join(skills, name, "cli", "src", "cli.ts");
      if (name === LINKEDIN) return linkedinSource(cli, root, timeoutS, { settings: linkedin, roles, followed, gate, pace, streak, leaveOut, pages });
      return name === TELEGRAM ? telegramSource(cli, root, timeoutS, telegram) : portalSource(name, cli, root, timeoutS);
    });
}
