// bun scripts/setup_checks.ts <claude|latex|origin>
//
// The checks /setup runs for things it cannot ask the user about, each printing plain words and exiting 0 unless the
// thing is broken:
//   claude   whether the `claude` CLI is signed in, so a user who picks Claude Code for scoring is not left with every
//            scoring run failing with "Not logged in" (exit 1 with the exact fix when it is not)
//   latex    whether lualatex and xelatex are here, which /apply needs for PDFs, and whether the Python the app runs
//            has pypdf, which /apply reads a CV's text with; for each one missing, what to install
//   origin   whether this folder's git `origin` is a public repository, with no sign-in needed (the GitHub API without a
//            token, then `git ls-remote` without stored credentials); prints one warning line when it is, else nothing
// setup_apply.ts runs the claude check itself when the answers choose Claude Code for scoring.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { findPython } from "../server/python.ts";

export type Run = (cmd: string[], opts?: { cwd?: string; env?: Record<string, string>; timeoutMs?: number }) => { code: number | null; out: string };

export const run: Run = (cmd, opts = {}) => {
  const bin = Bun.which(cmd[0]!) ?? cmd[0]!;
  const r = spawnSync(bin, cmd.slice(1), {
    cwd: opts.cwd, encoding: "utf8", windowsHide: true, timeout: opts.timeoutMs ?? 20_000, env: { ...process.env, ...opts.env },
    // npm installs the claude CLI on Windows as a .cmd shim, which only a shell starts.
    shell: process.platform === "win32" && /\.(cmd|bat)$/i.test(bin),
  });
  return { code: r.status, out: `${r.stdout ?? ""}${r.stderr ?? ""}`.trim() || (r.error ? r.error.message : "") };
};

// What to do when `claude` is not signed in. The words are the ones the app's own scoring failure uses ("Not logged in")
// so a user who met that error recognises the cause.
export const SIGN_IN_FIX = "Claude Code is not signed in, so scoring would fail with \"Not logged in\". Fix: open a terminal, run claude auth login (or open Claude Code and type /login), finish the sign-in in the browser, then run /setup --section scoring again. Or choose OpenCode, or decide later.";

export function claudeSignIn(runIt: Run = run): { ok: boolean; message: string } {
  const r = runIt(["claude", "auth", "status"]);
  if (/ENOENT|not found|not recognized|is not installed/i.test(r.out) && r.code !== 0) {
    return { ok: false, message: "Claude Code is not installed, so it cannot score jobs. Install it from https://claude.com/claude-code, sign in, then run /setup --section scoring again. Or choose OpenCode, or decide later." };
  }
  // The check itself did not finish (it timed out): not a reason to refuse the choice, so say what to do if scoring then fails.
  if (r.code === null) return { ok: true, message: "I could not tell whether Claude Code is signed in. If scoring later says \"Not logged in\", run claude auth login in a terminal." };
  // `claude auth status` prints a JSON object with loggedIn; an older CLI that lacks the command prints usage and exits 1.
  const json = /\{[\s\S]*\}/.exec(r.out)?.[0];
  if (json) {
    try {
      const status = JSON.parse(json) as { loggedIn?: boolean };
      if (status.loggedIn === true) return { ok: true, message: "Claude Code is signed in." };
      if (status.loggedIn === false) return { ok: false, message: SIGN_IN_FIX };
    } catch {
      // not JSON: read the text below
    }
  }
  if (r.code === 0 && !/not (logged|signed) in/i.test(r.out)) return { ok: true, message: "Claude Code is signed in." };
  return { ok: false, message: SIGN_IN_FIX };
}

// The folders install.ps1's Find-Latex looks in (a test holds the two lists to each other): pairs of the environment
// variable holding the base folder and the path below it.
export const LATEX_PLACES: readonly (readonly [string, string])[] = [
  ["APPDATA", "TinyTeX\\bin\\windows"], ["ProgramData", "TinyTeX\\bin\\windows"],
  ["LOCALAPPDATA", "Programs\\MiKTeX\\miktex\\bin\\x64"], ["ProgramFiles", "MiKTeX\\miktex\\bin\\x64"],
];
export const LATEX_ENGINES = ["lualatex", "xelatex"] as const;

export function latexStatus(env: Record<string, string | undefined> = process.env, onPath: (name: string) => string | null = (n) => Bun.which(n), exists: (p: string) => boolean = existsSync): { found: string[]; missing: string[]; message: string } {
  const has = (engine: string) => Boolean(onPath(engine)) || LATEX_PLACES.some(([base, rest]) => env[base] && exists(join(env[base]!, rest, `${engine}.exe`)));
  const found = LATEX_ENGINES.filter(has);
  const missing = LATEX_ENGINES.filter((e) => !found.includes(e));
  if (!missing.length) return { found, missing, message: "LaTeX is here (lualatex and xelatex), so /apply can make PDFs." };
  return {
    found, missing,
    message: `LaTeX is missing (${missing.join(" and ")}). /apply needs lualatex for the CV and xelatex for the cover letter to make PDFs; nothing else needs them. `
      + "To add them, install TinyTeX (https://yihui.org/tinytex/) or Basic MiKTeX (https://miktex.org/download), then run: lualatex --version. /apply also offers to install TinyTeX the first time it needs LaTeX.",
  };
}

// pypdf in the Python the app runs (server/python.ts), named in the fix, since another Python on the same PC can have it
// while this one does not.
export function pypdfStatus(python: string | null, runIt: Run = run): { ok: boolean; message: string } {
  if (!python) {
    return { ok: false, message: "No Python 3.10 or newer was found, so the app cannot run its Python tools and /apply cannot read a CV's text with pypdf. On Windows, run install.ps1 again, which installs Python and pypdf. Elsewhere, install Python from https://www.python.org/downloads/, then run: python3 -m pip install pypdf" };
  }
  if (runIt([python, "-c", "import pypdf"]).code === 0) return { ok: true, message: "pypdf is here, so /apply can read a CV's text." };
  // A path with a space needs quotes, and PowerShell runs a quoted path only after `&`.
  const command = !python.includes(" ") ? python : process.platform === "win32" ? `& "${python}"` : `"${python}"`;
  return { ok: false, message: `pypdf is missing from the Python the app runs (${python}), so /apply reads a CV's text with pdftotext, or by eye when that is missing too. To add it, run: ${command} -m pip install pypdf` };
}

// owner/repo of a GitHub remote, from an https or ssh address; null for any other host.
export function githubRepo(url: string): { owner: string; repo: string } | null {
  const m = /^(?:https?:\/\/(?:[^@/]+@)?github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i.exec(url.trim());
  return m ? { owner: m[1]!, repo: m[2]! } : null;
}

export type Origin = { kind: "none" } | { kind: "public"; where: string; fork: boolean | null } | { kind: "private"; where: string } | { kind: "unknown"; where: string };
export type Fetch = (url: string) => Promise<{ status: number; json: () => Promise<unknown> }>;

const apiFetch: Fetch = (url) => fetch(url, { headers: { "User-Agent": "job-search-setup", Accept: "application/vnd.github+json" }, signal: AbortSignal.timeout(8000) });

// Whether `origin` is public, without a sign-in: the GitHub API with no token (200 is public, 404 is private or gone), then
// `git ls-remote` with no stored credentials and no prompt (it works only on a repository anyone can read).
export async function checkOrigin(repoDir: string, runIt: Run = run, get: Fetch = apiFetch): Promise<Origin> {
  const remote = runIt(["git", "remote", "get-url", "origin"], { cwd: repoDir });
  if (remote.code !== 0 || !remote.out) return { kind: "none" };
  const url = remote.out.split("\n")[0]!.trim();
  const gh = githubRepo(url);
  const where = gh ? `${gh.owner}/${gh.repo}` : url;
  if (gh) {
    try {
      const res = await get(`https://api.github.com/repos/${gh.owner}/${gh.repo}`);
      if (res.status === 200) {
        const body = (await res.json()) as { private?: boolean; fork?: boolean };
        return body.private === true ? { kind: "private", where } : { kind: "public", where, fork: typeof body.fork === "boolean" ? body.fork : null };
      }
      if (res.status === 404) return { kind: "private", where };
    } catch {
      // offline or rate limited: try git
    }
  }
  const readable = gh ? `https://github.com/${gh.owner}/${gh.repo}.git` : url;
  if (!/^https?:\/\//i.test(readable)) return { kind: "unknown", where };
  const ls = runIt(["git", "-c", "credential.helper=", "ls-remote", "--exit-code", readable, "HEAD"], { cwd: repoDir, env: { GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never" }, timeoutMs: 20_000 });
  if (ls.code === 0) return { kind: "public", where, fork: null };
  // 128 is git's fatal error, which includes "terminal prompts disabled" and "Repository not found": it cannot be read without signing in.
  return /could not read Username|terminal prompts disabled|not found|Authentication failed|403|401/i.test(ls.out) ? { kind: "private", where } : { kind: "unknown", where };
}

// The one line /setup shows, or null when there is nothing to say.
export function originLine(o: Origin): string | null {
  const keep = "Your profile stays in the private `profile/` folder and a check stops git from committing it, but anything you commit and push to `origin` is public. Keep your commits local, or push to a private repository (SETUP.md section 8).";
  if (o.kind === "public") return `Heads up: this folder's \`origin\` is ${o.where}, a public ${o.fork ? "fork" : "repository"}. ${keep}`;
  if (o.kind === "unknown") return `Heads up: I could not tell whether this folder's \`origin\` (${o.where}) is public, so treat it as public. ${keep}`;
  return null;
}

async function main(): Promise<void> {
  const what = process.argv[2];
  const repo = resolve(import.meta.dir, "..", "..");
  if (what === "claude") {
    const r = claudeSignIn();
    console.log(r.message);
    process.exit(r.ok ? 0 : 1);
  } else if (what === "latex") {
    console.log(latexStatus().message);
    console.log(pypdfStatus(findPython()).message);
  } else if (what === "origin") {
    const line = originLine(await checkOrigin(repo));
    if (line) console.log(line);
  } else {
    console.error("usage: bun scripts/setup_checks.ts <claude|latex|origin>");
    process.exit(2);
  }
}

if (import.meta.main) await main();
