// The blocked-page ladder for followed companies whose careers site has no ATS
// reader: plain fetch, then headless agent-browser, then a visible window on a
// dedicated persistent profile. robots.txt gates the browser rungs, unless the
// user switched on a robots override for the company, and a captcha ends the
// climb with the URL handed back to the user.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { judgePage, type BlockReason, type Page } from "./detect.ts";

export type Rung = "plain" | "headless" | "visible";

// A followed company's robots override: when it was switched on, and the URL
// prefixes it covers (its careers_url first). Parsed in follow.ts.
export type RobotsOverride = { since: string; covers: readonly string[] };

// Set on a browser rung's outcome when robots.txt disallowed the page and the override let the rung open it.
export type RobotsOverridden = { reason: string; since: string };

type Overridable = { robotsOverridden?: RobotsOverridden };

export type Outcome =
  | ({ kind: "ok"; rung: Rung; html: string; finalUrl: string } & Overridable)
  | ({ kind: "captcha"; rung: Rung; url: string } & Overridable)
  | { kind: "robots_disallowed"; url: string; reason: string }
  | ({ kind: "blocked"; rung: Rung; reason: BlockReason; status?: number } & Overridable)
  | ({ kind: "error"; rung: Rung; message: string } & Overridable);

export type Proc = { code: number; stdout: string; stderr: string };

export interface Runner {
  exec(cmd: string[], timeoutMs: number): Promise<Proc>;
  http(url: string, init: { headers: Record<string, string>; timeoutMs: number }): Promise<Page>;
}

export type RobotsVerdict = { kind: "allowed" } | { kind: "disallowed"; reason: string } | { kind: "error"; message: string };

// sessionPrefix keeps a measurement run off the agent-browser sessions of another run.
export type RungContext = {
  runner: Runner;
  profileDir?: string;
  sessionPrefix?: string;
  robots: () => Promise<RobotsVerdict>;
  robotsOverride?: RobotsOverride;
};

export type ClimbOptions = { runner: Runner; robotsOverride?: RobotsOverride } & (
  | { maxRung: "plain" | "headless"; profileDir?: string }
  | { maxRung: "visible"; profileDir: string }
);

export const USER_AGENT = "Mozilla/5.0 (compatible; ksa-jobs/1.0)";
const PLAIN_TIMEOUT_MS = 20_000;
const BROWSER_TIMEOUT_MS = 60_000;
// Careers pages are mostly SPAs; this is how long a rendered page gets to fill in.
const SETTLE_MS = 4_000;
const ROBOTS_SCRIPT = join(import.meta.dir, "..", "..", "..", "tools", "robots_check.py");
const PYTHON = process.platform === "win32" ? "python" : "python3";
const TERMINAL: ReadonlySet<Outcome["kind"]> = new Set(["ok", "captcha", "robots_disallowed"]);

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

async function browse(url: string, { runner, sessionPrefix }: RungContext, launchFlags: string[]): Promise<Page> {
  const session = sessionName(url, sessionPrefix);
  const ab = async (...args: string[]) =>
    parseAgentJson(await runner.exec(["agent-browser", "--session", session, "--json", ...args], BROWSER_TIMEOUT_MS));
  // agent-browser quietly relaunches a browser that died, and a relaunch on a persistent
  // profile restores the last saved tabs, which can be the previous site's page.
  const abSameBrowser = async (...args: string[]) => {
    const data = await ab(...args);
    if (data.lifecycle?.launched || data.lifecycle?.relaunchedBrowser) throw new Error(`the browser restarted after open, during ${args[0]}`);
    return data;
  };
  try {
    const landed = (await ab(...launchFlags, "open", url)).url ?? url;
    await abSameBrowser("wait", String(SETTLE_MS));
    const page = JSON.parse((await abSameBrowser("eval", READ_PAGE_JS)).result ?? "null") as { url: string; status: number | null; html: string } | null;
    if (!page) throw new Error("agent-browser eval returned nothing");
    const read = URL.canParse(page.url) ? siteOf(page.url) : "";
    if (read !== siteOf(url) && read !== siteOf(landed)) throw new Error(`read a page from ${page.url}, not the site of ${url}`);
    return { status: page.status, finalUrl: page.url, html: page.html };
  } finally {
    await runner.exec(["agent-browser", "--session", session, "close"], BROWSER_TIMEOUT_MS);
  }
}

const RUNGS: readonly { rung: Rung; gatedByRobots: boolean; fetch: (url: string, ctx: RungContext) => Promise<Page> }[] = [
  {
    rung: "plain",
    gatedByRobots: false,
    fetch: (url, { runner }) =>
      runner.http(url, { headers: { "User-Agent": USER_AGENT, Accept: "text/html,application/xhtml+xml" }, timeoutMs: PLAIN_TIMEOUT_MS }),
  },
  { rung: "headless", gatedByRobots: true, fetch: (url, ctx) => browse(url, ctx, []) },
  {
    rung: "visible",
    gatedByRobots: true,
    fetch: (url, ctx) => {
      if (!ctx.profileDir) throw new Error("the visible rung needs a profile directory");
      return browse(url, ctx, ["--headed", "--profile", ctx.profileDir]);
    },
  },
];

export const RUNG_ORDER: readonly Rung[] = RUNGS.map((r) => r.rung);

// Exit 0 allows. Exit 1 is the tool's "do not retry", which covers both an
// explicit Disallow and a robots.txt it could not read.
export async function checkRobots(url: string, runner: Runner): Promise<RobotsVerdict> {
  const proc = await runner.exec([PYTHON, ROBOTS_SCRIPT, url], 30_000);
  if (proc.code === 0) return { kind: "allowed" };
  if (proc.code === 1) return { kind: "disallowed", reason: proc.stdout.trim() };
  return { kind: "error", message: `robots_check exited ${proc.code}: ${(proc.stderr || proc.stdout).trim().slice(0, 200)}` };
}

// A prefix covers the URL itself and what lies under it: careers_url
// https://x.io/acme covers https://x.io/acme/jobs/1, not https://x.io/acmecorp.
export function overrideCovers(override: RobotsOverride, url: string): boolean {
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

export async function attempt(rung: Rung, url: string, ctx: RungContext): Promise<Outcome> {
  const entry = RUNGS.find((r) => r.rung === rung)!;
  let overridden: RobotsOverridden | undefined;
  if (entry.gatedByRobots) {
    const robots = await ctx.robots();
    if (robots.kind === "disallowed") {
      const override = ctx.robotsOverride;
      if (!override || !overrideCovers(override, url)) return { kind: "robots_disallowed", url, reason: robots.reason };
      overridden = { reason: robots.reason, since: override.since };
    }
    if (robots.kind === "error") return { kind: "error", rung, message: robots.message };
  }
  const outcome = await runRung(entry, url, ctx);
  return overridden ? { ...outcome, robotsOverridden: overridden } : outcome;
}

async function runRung(entry: (typeof RUNGS)[number], url: string, ctx: RungContext): Promise<Exclude<Outcome, { kind: "robots_disallowed" }>> {
  const { rung } = entry;
  let page: Page;
  try {
    page = await entry.fetch(url, ctx);
  } catch (e) {
    return { kind: "error", rung, message: e instanceof Error ? e.message : String(e) };
  }
  const verdict = judgePage(page);
  switch (verdict.kind) {
    case "ok":
      return { kind: "ok", rung, html: page.html, finalUrl: page.finalUrl };
    case "captcha":
      return { kind: "captcha", rung, url: page.finalUrl || url };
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

export const systemRunner: Runner = {
  async exec([name = "", ...args], timeoutMs) {
    try {
      const exe = executables.get(name) ?? resolveExecutable(name);
      executables.set(name, exe);
      const proc = Bun.spawn([exe, ...args], { stdout: "pipe", stderr: "pipe", timeout: timeoutMs });
      const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
      return { code, stdout, stderr };
    } catch (e) {
      return { code: -1, stdout: "", stderr: e instanceof Error ? e.message : String(e) };
    }
  },
  async http(url, { headers, timeoutMs }) {
    const res = await fetch(url, { headers, redirect: "follow", signal: AbortSignal.timeout(timeoutMs) });
    return { status: res.status, finalUrl: res.url, html: await res.text() };
  },
};
