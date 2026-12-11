// The blocked-page ladder for followed companies whose careers site has no ATS
// reader: plain fetch, then headless agent-browser, then a visible window on a
// dedicated persistent profile. robots.txt gates the browser rungs, unless the
// user switched on a robots override for the company, and a captcha ends the
// climb with the URL handed back to the user. A check that runs in the background is not a captcha: the climb goes on
// to the visible rung for it, and ends there only when the person's settings do not allow a window they can see.
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { certError } from "../discover/failure.ts";
import { judgePage, type BlockReason, type Page } from "./detect.ts";

export type Rung = "plain" | "headless" | "visible";

// The user's allowance to read pages whose robots.txt asks tools to stay out. A followed company's own (parsed in
// companies.ts): when it was switched on, and the URL prefixes it covers (its careers_url first). The Settings switch
// covers "all" pages and has no date. Either way a captcha is still never passed.
export type RobotsOverride = { since?: string; covers: readonly string[] | "all" };

// Set on a browser rung's outcome when robots.txt disallowed the page and the override let the rung open it.
export type RobotsOverridden = { reason: string; since?: string };

type Overridable = { robotsOverridden?: RobotsOverridden };

export type Outcome =
  | ({ kind: "ok"; rung: Rung; html: string; finalUrl: string } & Overridable)
  | ({ kind: "captcha"; rung: Rung; url: string } & Overridable)
  // The page checks for a real browser in the background (Cloudflare's "Just a moment", Turnstile in explicit mode). It
  // passes in a window a person can see, with nothing for them to solve, so the climb goes on to that rung when it may.
  | ({ kind: "needs_visible"; rung: Rung; url: string } & Overridable)
  | { kind: "robots_disallowed"; url: string; reason: string }
  // robots.txt could not be loaded, so the page was not opened. Not a refusal: nothing is remembered and the next look asks.
  | { kind: "robots_unconfirmed"; url: string; reason: string }
  | ({ kind: "blocked"; rung: Rung; reason: BlockReason; status?: number } & Overridable)
  | ({ kind: "error"; rung: Rung; message: string } & Overridable);

export type Proc = { code: number; stdout: string; stderr: string };

// A followed company's read in a check (refresh.ts): `signal` stops it when its time is up, and the read says when it
// waits for one of the hidden browsers and when it holds one, so its time counts the read and not the queue.
export type ReadTime = { signal: AbortSignal; waiting(): () => void; holding(): () => void };

// `signal` ends the command or request early. `read` is set on the runner a company's read in a check runs on.
export interface Runner {
  exec(cmd: string[], timeoutMs: number, signal?: AbortSignal): Promise<Proc>;
  http(url: string, init: { headers: Record<string, string>; timeoutMs: number; signal?: AbortSignal }): Promise<Page>;
  // The agent-browser daemon the session's pid file names now, or null when there is none.
  daemonPid(session: string): number | null;
  read?: ReadTime;
}

// `unconfirmed`: the site's robots.txt could not be loaded (a server error twice, a timeout, a network failure). It is
// neither a yes nor a no, so the page is not opened this time, no refusal is recorded, and the next look asks again.
export type RobotsVerdict =
  | { kind: "allowed" }
  | { kind: "disallowed"; reason: string }
  | { kind: "unconfirmed"; reason: string }
  | { kind: "error"; message: string };

// The words a stored error or a log line carries for it. They do not start with the robots refusal's words
// (BLOCK_ERROR.robots), so nothing reads the error back as a refusal.
export const unconfirmedError = (reason: string) => `robots.txt could not be confirmed: ${reason}`;

// sessionPrefix keeps a measurement run off the agent-browser sessions of another run.
export type RungContext = {
  runner: Runner;
  profileDir?: string;
  sessionPrefix?: string;
  robots: () => Promise<RobotsVerdict>;
  robotsOverride?: RobotsOverride;
};

export type ClimbOptions = { runner: Runner; robotsOverride?: RobotsOverride; sessionPrefix?: string } & (
  | { maxRung: "plain" | "headless"; profileDir?: string }
  | { maxRung: "visible"; profileDir: string }
);

export const USER_AGENT = "Mozilla/5.0 (compatible; ksa-jobs/1.0)";
const PLAIN_TIMEOUT_MS = 20_000;
const BROWSER_TIMEOUT_MS = 60_000;
// Careers pages are mostly SPAs; this is how long a rendered page gets to fill in.
const SETTLE_MS = 4_000;
// A daemon ends itself and its browser after this long without a command, so a run killed mid-page leaves nothing
// running past it. Longer than BROWSER_TIMEOUT_MS, though a command in flight never counts as idle.
const IDLE_TIMEOUT = "2m";
const ROBOTS_SCRIPT = join(import.meta.dir, "..", "..", "..", "tools", "robots_check.py");
import { PYTHON } from "../python.ts";
const TERMINAL: ReadonlySet<Outcome["kind"]> = new Set(["ok", "captcha", "robots_disallowed", "robots_unconfirmed"]);

const READ_PAGE_JS =
  'JSON.stringify({url: location.href, status: performance.getEntriesByType("navigation")[0]?.responseStatus || null, html: document.documentElement.outerHTML})';

export function sessionName(url: string, prefix = "ladder"): string {
  return `${prefix}-${new URL(url).hostname.replace(/[^A-Za-z0-9]+/g, "-")}`;
}

// The registrable domain, near enough without a suffix list: the last two labels, or
// three under a country code with a generic second level (alahli.com.sa, x.co.uk).
function siteOf(url: string): string {
  const host = new URL(url).hostname;
  if (/^[\d.]+$|^\[/.test(host)) return host;
  const labels = host.split(".");
  const n = /^[a-z]{2}$/.test(labels.at(-1)!) && /^(com|co|net|org|gov|edu|ac)$/.test(labels.at(-2) ?? "") ? 3 : 2;
  return labels.slice(-n).join(".");
}

type AgentData = { result?: string; url?: string; lifecycle?: { launched?: boolean; relaunchedBrowser?: boolean } };

function parseAgentJson(proc: Proc): AgentData {
  let out: { success?: boolean; error?: string | null; data?: AgentData };
  try {
    out = JSON.parse(proc.stdout);
  } catch {
    throw new Error(`agent-browser exited ${proc.code}: ${(proc.stderr || proc.stdout).trim().slice(0, 200)}`);
  }
  if (!out.success) throw new Error(`agent-browser: ${out.error ?? `exit ${proc.code}`}`);
  return out.data ?? {};
}

// Ends a daemon and the browser under it, and only while the pid still names an agent-browser process, so a pid the
// system has given to another program is left alone.
const endDaemon = (pid: number) => ["taskkill", "/F", "/T", "/FI", "IMAGENAME eq agent-browser*", "/PID", String(pid)];

// One browser at a time per thing a browser cannot share. The visible rung's persistent profile is one Chrome user
// directory: a second window on it is handed to the first Chrome process, and agent-browser then finds no page of its
// own ("No active page", or a browser that restarted). A session name is one daemon, and a finished page ends it, so a
// second page of the same host read meanwhile loses its browser the same way. Pages on other hosts run side by side.
const queues = new Map<string, Promise<unknown>>();
function exclusive<T>(key: string, work: () => Promise<T>): Promise<T> {
  const run = (queues.get(key) ?? Promise.resolve()).then(work, work);
  const tail = run.catch(() => {});
  queues.set(key, tail);
  void tail.then(() => queues.get(key) === tail && queues.delete(key));
  return run;
}

// At most this many hidden browsers are open at once, whoever opens them: each holds a Chrome's memory. A check's
// browser lane reads as many companies at once (refresh.ts AT_ONCE), so a company the light lane reads that turns out to
// need the browser waits for one. A company's read stopped at its time leaves the queue, or gives its browser back once
// the page is closed.
export const BROWSERS_AT_ONCE = 3;
let browsersOpen = 0;
const browserTurns: (() => void)[] = [];
async function oneOfTheBrowsers<T>(work: () => Promise<T>, read?: ReadTime): Promise<T> {
  read?.signal.throwIfAborted();
  if (browsersOpen < BROWSERS_AT_ONCE) browsersOpen++;
  else {
    const waited = read?.waiting();
    try {
      await new Promise<void>((resolve, reject) => {
        const stop = () => {
          browserTurns.splice(browserTurns.indexOf(turn), 1);
          reject(read!.signal.reason);
        };
        const turn = () => {
          read?.signal.removeEventListener("abort", stop);
          resolve();
        };
        browserTurns.push(turn);
        read?.signal.addEventListener("abort", stop, { once: true });
      });
    } finally {
      waited?.();
    }
  }
  const held = read?.holding();
  try {
    return await work();
  } finally {
    held?.();
    const next = browserTurns.shift();
    if (next) next();
    else browsersOpen--;
  }
}

// What a browser page is read for, once it is open: `ab` runs one agent-browser command on its session.
type PageReader<T> = (ab: (...args: string[]) => Promise<AgentData>, url: string, landed: string) => Promise<T>;

// The page as the ladder reads it: its address, status and HTML after it settles.
const readPage: PageReader<Page> = async (ab, url, landed) => {
  await ab("wait", String(SETTLE_MS));
  const page = JSON.parse((await ab("eval", READ_PAGE_JS)).result ?? "null") as { url: string; status: number | null; html: string } | null;
  if (!page) throw new Error("agent-browser eval returned nothing");
  const read = URL.canParse(page.url) ? siteOf(page.url) : "";
  if (read !== siteOf(url) && read !== siteOf(landed)) throw new Error(`read a page from ${page.url}, not the site of ${url}`);
  return { status: page.status, finalUrl: page.url, html: page.html };
};

function browse<T>(url: string, ctx: RungContext, launchFlags: string[], read: PageReader<T>): Promise<T> {
  const profile = launchFlags.includes("--profile") ? launchFlags[launchFlags.indexOf("--profile") + 1] : undefined;
  const time = ctx.runner.read;
  if (profile) {
    // The one window is every company's queue, as the hidden browsers are.
    const waited = time?.waiting();
    return exclusive(`profile:${profile}`, async () => {
      waited?.();
      time?.signal.throwIfAborted();
      const held = time?.holding();
      try {
        return await browseNow(url, ctx, launchFlags, read);
      } finally {
        held?.();
      }
    });
  }
  return exclusive(`session:${sessionName(url, ctx.sessionPrefix)}`, () => oneOfTheBrowsers(() => browseNow(url, ctx, launchFlags, read), time));
}

// Every address a rendered page shows or loaded, for the careers finder's hub pass (discover/careers_check.ts): its
// anchors, shadow roots included; clickable non-anchors with an address in an href, url, link, target, action or onclick
// attribute; the addresses it loaded (fetch, XHR, script, iframe, link); and its HTML. It clicks and submits nothing.
export type Rendered = { url: string; html: string; links: [string, string][]; buttons: [string, string][]; network: string[] };
const READ_ALL_JS = `JSON.stringify((() => {
  const abs = (h) => { try { return new URL(h, location.href).href } catch { return "" } };
  const txt = (e) => (e.innerText || e.getAttribute("aria-label") || e.getAttribute("title") || "").replace(/\\s+/g, " ").trim().slice(0, 60);
  const deep = (sel) => { const out = []; const walk = (root) => { out.push(...root.querySelectorAll(sel)); for (const e of root.querySelectorAll("*")) if (e.shadowRoot) walk(e.shadowRoot) }; walk(document); return out };
  const links = deep("a[href]").map((a) => [txt(a), abs(a.getAttribute("href"))]).filter(([, h]) => /^https?:/.test(h));
  const attrUrl = (e) => { for (const a of e.attributes) { const v = a.value || ""; const m = /(https?:\\/\\/[^\\s'"<>]+|\\/[a-z0-9_\\-\\/]+[a-z0-9_\\-]*)/i.exec(a.name === "onclick" || /href|url|link|target|action/i.test(a.name) ? v : ""); if (m) return abs(m[1]) } return "" };
  const buttons = [...document.querySelectorAll("button,[role=button],[onclick],[data-href],[data-url],[data-link]")].filter((e) => e.tagName !== "A").map((e) => [txt(e), attrUrl(e)]).filter(([t, h]) => t || h);
  const frames = [...document.querySelectorAll("iframe[src]")].map((f) => abs(f.getAttribute("src")));
  const net = performance.getEntriesByType("resource").filter((r) => /fetch|xmlhttprequest|script|iframe|other|link/.test(r.initiatorType)).map((r) => r.name);
  return { url: location.href, html: document.documentElement.outerHTML, links, buttons, network: [...frames, ...net] };
})())`;
// Settles 4 s, scrolls to the bottom once so lazy sections load their data, then waits 1 s more.
const readAll: PageReader<Rendered> = async (ab) => {
  await ab("wait", "4000");
  await ab("eval", "window.scrollTo(0, document.body.scrollHeight)");
  await ab("wait", "1000");
  const page = JSON.parse((await ab("eval", READ_ALL_JS)).result ?? "null") as Rendered | null;
  if (!page) throw new Error("agent-browser eval returned nothing");
  return page;
};

// Renders a page in the hidden browser for the careers finder, its robots.txt honoured.
export async function renderAll(url: string, ctx: RungContext): Promise<Rendered> {
  const robots = await ctx.robots();
  if (robots.kind === "disallowed") throw new Error("robots.txt disallows it");
  if (robots.kind !== "allowed") throw new Error(robots.kind === "unconfirmed" ? unconfirmedError(robots.reason) : robots.message);
  return browse(url, ctx, [], readAll);
}

async function browseNow<T>(url: string, { runner, sessionPrefix }: RungContext, launchFlags: string[], read: PageReader<T>): Promise<T> {
  const session = sessionName(url, sessionPrefix);
  // Every daemon this page started. When a command cannot reach the session's daemon, agent-browser launches a new
  // daemon and browser and forgets the old pair. `close` reaches only the newest, and when it cannot connect it
  // reports closed and forgets that one too.
  const daemons = new Set<number>();
  // A read stopped at its time ends at its next command, or kills the one under way. Closing the page still runs.
  const signal = runner.read?.signal;
  const ab = async (...args: string[]) => {
    signal?.throwIfAborted();
    const proc = await runner.exec(["agent-browser", "--session", session, "--json", "--idle-timeout", IDLE_TIMEOUT, ...args], BROWSER_TIMEOUT_MS, signal);
    const pid = runner.daemonPid(session);
    if (pid !== null) daemons.add(pid);
    return parseAgentJson(proc);
  };
  // agent-browser quietly relaunches a browser that died, and a relaunch on a persistent
  // profile restores the last saved tabs, which can be the previous site's page.
  const abSameBrowser = async (...args: string[]) => {
    const data = await ab(...args);
    if (data.lifecycle?.launched || data.lifecycle?.relaunchedBrowser) throw new Error(`the browser restarted after open, during ${args[0]}`);
    return data;
  };
  try {
    const landed = (await ab(...launchFlags, "open", url)).url ?? url;
    return await read(abSameBrowser, url, landed);
  } finally {
    await runner.exec(["agent-browser", "--session", session, "close"], BROWSER_TIMEOUT_MS);
    for (const pid of daemons) await runner.exec(endDaemon(pid), BROWSER_TIMEOUT_MS);
  }
}

const RUNGS: readonly { rung: Rung; gatedByRobots: boolean; fetch: (url: string, ctx: RungContext) => Promise<Page> }[] = [
  {
    rung: "plain",
    gatedByRobots: false,
    fetch: (url, { runner }) =>
      runner.http(url, { headers: { "User-Agent": USER_AGENT, Accept: "text/html,application/xhtml+xml" }, timeoutMs: PLAIN_TIMEOUT_MS, signal: runner.read?.signal }),
  },
  { rung: "headless", gatedByRobots: true, fetch: (url, ctx) => browse(url, ctx, [], readPage) },
  {
    rung: "visible",
    gatedByRobots: true,
    fetch: (url, ctx) => {
      if (!ctx.profileDir) throw new Error("the visible rung needs a profile directory");
      return browse(url, ctx, ["--headed", "--profile", ctx.profileDir], readPage);
    },
  },
];

export const RUNG_ORDER: readonly Rung[] = RUNGS.map((r) => r.rung);

// The tool's RFC 9309 reading (--rfc9309): a robots.txt that is missing or is not a robots file allows, and a server error
// or a timeout is asked again once inside the tool. Exit 0 allows, 1 is a real Disallow, 3 is a robots.txt it could not
// confirm. The time is room for the tool's own second ask: two reads of up to 12 s each and a pause.
const ROBOTS_TIMEOUT_MS = 45_000;
export async function checkRobots(url: string, runner: Runner): Promise<RobotsVerdict> {
  const proc = await runner.exec([PYTHON, ROBOTS_SCRIPT, "--rfc9309", url], ROBOTS_TIMEOUT_MS, runner.read?.signal);
  if (proc.code === 0) return { kind: "allowed" };
  if (proc.code === 1) return { kind: "disallowed", reason: proc.stdout.trim() };
  if (proc.code === 3) return { kind: "unconfirmed", reason: proc.stdout.trim() };
  return { kind: "error", message: `robots_check exited ${proc.code}: ${(proc.stderr || proc.stdout).trim().slice(0, 200)}` };
}

// A prefix covers the URL itself and what lies under it: careers_url
// https://x.io/acme covers https://x.io/acme/jobs/1, not https://x.io/acmecorp.
function overrideCovers(override: RobotsOverride, url: string): boolean {
  if (override.covers === "all") return true;
  const href = new URL(url).href;
  return override.covers.some((raw) => {
    const prefix = new URL(raw).href;
    return href === prefix || (href.startsWith(prefix) && (prefix.endsWith("/") || /[/?#&]/.test(href[prefix.length]!)));
  });
}

// One robots.txt read per site, however many rungs ask.
export function robotsOnce(url: string, runner: Runner): () => Promise<RobotsVerdict> {
  let verdict: Promise<RobotsVerdict> | undefined;
  return () => (verdict ??= checkRobots(url, runner));
}

// Whether the person's allowance applies to this page: its robots.txt asks tools to stay out and the override covers
// it. The read then starts at the hidden browser, the rung a person's own browser stands for, not at the plain request.
export async function allowedDespiteRobots(url: string, ctx: Pick<RungContext, "robots" | "robotsOverride">): Promise<boolean> {
  const override = ctx.robotsOverride;
  return !!override && overrideCovers(override, url) && (await ctx.robots()).kind === "disallowed";
}

export async function attempt(rung: Rung, url: string, ctx: RungContext): Promise<Outcome> {
  const entry = RUNGS.find((r) => r.rung === rung)!;
  let overridden: RobotsOverridden | undefined;
  if (entry.gatedByRobots) {
    const robots = await ctx.robots();
    if (robots.kind === "disallowed") {
      const override = ctx.robotsOverride;
      if (!override || !overrideCovers(override, url)) return { kind: "robots_disallowed", url, reason: robots.reason };
      overridden = { reason: robots.reason, ...(override.since && { since: override.since }) };
    }
    if (robots.kind === "unconfirmed") return { kind: "robots_unconfirmed", url, reason: robots.reason };
    if (robots.kind === "error") return { kind: "error", rung, message: robots.message };
  }
  const outcome = await runRung(entry, url, ctx);
  return overridden ? { ...outcome, robotsOverridden: overridden } : outcome;
}

async function runRung(entry: (typeof RUNGS)[number], url: string, ctx: RungContext): Promise<Exclude<Outcome, { kind: "robots_disallowed" | "robots_unconfirmed" }>> {
  const { rung } = entry;
  let page: Page;
  try {
    page = await entry.fetch(url, ctx);
  } catch (e) {
    return { kind: "error", rung, message: certError(e) ?? (e instanceof Error ? e.message : String(e)) };
  }
  const verdict = judgePage(page);
  switch (verdict.kind) {
    case "ok":
      return { kind: "ok", rung, html: page.html, finalUrl: page.finalUrl };
    case "captcha":
      return { kind: "captcha", rung, url: page.finalUrl || url };
    // The visible window is the rung that passes a background check. A check still standing there is one a person has
    // to act on, so it ends as a captcha, never as a reason to try the same window again.
    case "needs_visible":
      return { kind: rung === "visible" ? "captcha" : "needs_visible", rung, url: page.finalUrl || url };
    case "blocked":
      return { kind: "blocked", rung, reason: verdict.reason, ...(verdict.status === undefined ? {} : { status: verdict.status }) };
    case "error":
      return { kind: "error", rung, message: verdict.message };
  }
}

export async function climb(url: string, opts: ClimbOptions): Promise<Outcome> {
  const ctx: RungContext = {
    runner: opts.runner,
    profileDir: opts.profileDir,
    sessionPrefix: opts.sessionPrefix,
    robots: robotsOnce(url, opts.runner),
    robotsOverride: opts.robotsOverride,
  };
  let last: Outcome | undefined;
  for (const rung of RUNG_ORDER.slice(0, RUNG_ORDER.indexOf(opts.maxRung) + 1)) {
    last = await attempt(rung, url, ctx);
    if (TERMINAL.has(last.kind)) return last;
  }
  return last!;
}

// npm installs agent-browser on Windows as a .cmd shim around a native .exe.
// Bun refuses to pass `"`, `%`, `&`, `|` or `<` to a .cmd (a URL query or the
// eval script holds them), so run the .exe the shim names instead.
function resolveExecutable(name: string): string {
  const found = Bun.which(name);
  if (!found || !/\.(cmd|bat)$/i.test(found)) return found ?? name;
  const target = readFileSync(found, "utf8").match(/"%~?dp0%?\\?([^"]+\.exe)"/i)?.[1];
  return target ? join(dirname(found), target) : found;
}

const executables = new Map<string, string>();
// Where agent-browser keeps each session's <session>.pid on Windows. Elsewhere daemonPid reports none, and the idle
// timeout alone ends a daemon `close` missed.
const SESSION_DIR = process.env.AGENT_BROWSER_SOCKET_DIR ?? join(homedir(), ".agent-browser");

export const systemRunner: Runner = {
  async exec([name = "", ...args], timeoutMs, signal) {
    try {
      const exe = executables.get(name) ?? resolveExecutable(name);
      executables.set(name, exe);
      const proc = Bun.spawn([exe, ...args], { stdout: "pipe", stderr: "pipe", timeout: timeoutMs, windowsHide: true, ...(signal && { signal }) });
      const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
      return { code, stdout, stderr };
    } catch (e) {
      return { code: -1, stdout: "", stderr: e instanceof Error ? e.message : String(e) };
    }
  },
  async http(url, { headers, timeoutMs, signal }) {
    const timeout = AbortSignal.timeout(timeoutMs);
    const res = await fetch(url, { headers, redirect: "follow", signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
    return { status: res.status, finalUrl: res.url, html: await res.text() };
  },
  daemonPid(session) {
    if (process.platform !== "win32") return null;
    try {
      const pid = Number(readFileSync(join(SESSION_DIR, `${session}.pid`), "utf8").trim());
      return Number.isInteger(pid) && pid > 0 ? pid : null;
    } catch {
      return null;
    }
  },
};
