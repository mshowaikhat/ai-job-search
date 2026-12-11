// The checks /setup runs for what it cannot ask about: whether Claude Code is signed in, whether LaTeX is here, and
// whether `origin` is public. Each runs against a stand-in for the program, never the network or the real CLI.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { checkOrigin, claudeSignIn, githubRepo, LATEX_PLACES, latexStatus, originLine, pypdfStatus, SIGN_IN_FIX, type Fetch, type Run } from "../scripts/setup_checks.ts";

const said = (code: number | null, out: string): Run => () => ({ code, out });

test("Claude Code signed in passes, signed out names the exact fix, and a missing CLI says to install it", () => {
  expect(claudeSignIn(said(0, '{ "loggedIn": true, "authMethod": "claude.ai" }'))).toEqual({ ok: true, message: "Claude Code is signed in." });
  const out = claudeSignIn(said(1, '{ "loggedIn": false }'));
  expect(out).toEqual({ ok: false, message: SIGN_IN_FIX });
  // The words a user met when scoring failed, and the command that fixes it.
  expect(SIGN_IN_FIX).toContain('"Not logged in"');
  expect(SIGN_IN_FIX).toContain("claude auth login");
  expect(SIGN_IN_FIX).toContain("/setup --section scoring");
  const missing = claudeSignIn(said(null, "spawnSync claude ENOENT"));
  expect(missing.ok).toBe(false);
  expect(missing.message).toContain("not installed");
  // An old CLI with no `auth` command exits 1 with usage text and no JSON.
  expect(claudeSignIn(said(1, "error: unknown command 'auth'")).ok).toBe(false);
  // A check that did not finish does not refuse the choice.
  expect(claudeSignIn(said(null, "")).ok).toBe(true);
});

test("the sign-in check never prints the account details the CLI reports", () => {
  const status = JSON.stringify({ loggedIn: true, email: "someone@example.com", orgName: "Their Org" });
  const out = claudeSignIn(said(0, status));
  expect(out.message).not.toContain("someone@example.com");
  expect(out.message).not.toContain("Their Org");
});

test("LaTeX counts as here from PATH or from a usual TinyTeX or MiKTeX folder, and a missing engine is named with what to install", () => {
  const none = latexStatus({}, () => null, () => false);
  expect(none.missing).toEqual(["lualatex", "xelatex"]);
  expect(none.message).toContain("lualatex for the CV and xelatex for the cover letter");
  expect(none.message).toContain("https://yihui.org/tinytex/");
  expect(none.message).toContain("https://miktex.org/download");
  const onPath = latexStatus({}, (n) => (n === "lualatex" ? "C:\\tex\\lualatex.exe" : null), () => false);
  expect(onPath.missing).toEqual(["xelatex"]);
  const tiny = latexStatus({ APPDATA: "C:\\Users\\me\\AppData\\Roaming" }, () => null, (p) => p.startsWith("C:\\Users\\me\\AppData\\Roaming\\TinyTeX\\bin\\windows\\"));
  expect(tiny.missing).toEqual([]);
  expect(tiny.message).toContain("can make PDFs");
});

test("setup_checks looks for LaTeX in the folders install.ps1 does", () => {
  const ps1 = readFileSync(join(import.meta.dir, "..", "..", "install.ps1"), "utf8");
  const find = /function Find-Latex[^{]*\{([\s\S]*?)\n\}/.exec(ps1)![1]!;
  const places = [...find.matchAll(/\$env:(\w+), "([^"$]+)\\\$engine\.exe"/g)].map((m) => [m[1], m[2]]);
  expect(places).toEqual(LATEX_PLACES.map(([base, rest]) => [base, rest]));
});

test("a GitHub address is read from https and ssh forms, and no other host is taken for GitHub", () => {
  for (const url of ["https://github.com/mshowaikhat/ai-job-search.git", "https://github.com/mshowaikhat/ai-job-search", "git@github.com:mshowaikhat/ai-job-search.git", "https://tok@github.com/mshowaikhat/ai-job-search.git"]) {
    expect(githubRepo(url)).toEqual({ owner: "mshowaikhat", repo: "ai-job-search" });
  }
  expect(githubRepo("https://gitlab.com/a/b.git")).toBeNull();
});

const git = (url: string | null, ls: { code: number; out: string } = { code: 128, out: "fatal: could not read Username" }): Run => (cmd) => {
  if (cmd.includes("get-url")) return url ? { code: 0, out: url } : { code: 2, out: "error: No such remote 'origin'" };
  if (cmd.includes("ls-remote")) return ls;
  throw new Error(`unexpected ${cmd.join(" ")}`);
};
const api = (status: number, body: object = {}): Fetch => async () => ({ status, json: async () => body });
const offline: Fetch = async () => {
  throw new Error("offline");
};

test("no origin says nothing, and a private one says nothing either", async () => {
  expect(originLine(await checkOrigin("x", git(null), api(200)))).toBeNull();
  expect(originLine(await checkOrigin("x", git("https://github.com/me/private"), api(404)))).toBeNull();
  expect(originLine(await checkOrigin("x", git("https://github.com/me/private"), api(200, { private: true })))).toBeNull();
});

test("a public GitHub origin gets one warning line, with no sign-in, and a fork is named as one", async () => {
  const plain = originLine(await checkOrigin("x", git("https://github.com/mshowaikhat/ai-job-search.git"), api(200, { private: false, fork: false })))!;
  expect(plain).toContain("`origin` is mshowaikhat/ai-job-search, a public repository.");
  expect(plain).toContain("anything you commit and push to `origin` is public");
  expect(plain.split("\n")).toHaveLength(1);
  const fork = originLine(await checkOrigin("x", git("git@github.com:me/ai-job-search.git"), api(200, { private: false, fork: true })))!;
  expect(fork).toContain("`origin` is me/ai-job-search, a public fork.");
});

test("with the API unreachable, git ls-remote without credentials decides: readable is public, a refusal is private", async () => {
  const seen: string[][] = [];
  const spy: Run = (cmd, opts) => {
    seen.push(cmd);
    if (cmd.includes("ls-remote")) {
      expect(opts?.env).toMatchObject({ GIT_TERMINAL_PROMPT: "0" });
      return { code: 0, out: "abc\tHEAD" };
    }
    return git("git@github.com:me/ai-job-search.git")(cmd, opts);
  };
  const open = await checkOrigin("x", spy, offline);
  expect(open).toEqual({ kind: "public", where: "me/ai-job-search", fork: null });
  // No stored credential is used, and an ssh address is read over https.
  const ls = seen.find((c) => c.includes("ls-remote"))!;
  expect(ls).toContain("credential.helper=");
  expect(ls).toContain("https://github.com/me/ai-job-search.git");
  expect((await checkOrigin("x", git("https://github.com/me/p.git", { code: 128, out: "fatal: could not read Username for 'https://github.com'" }), offline)).kind).toBe("private");
  const unknown = await checkOrigin("x", git("https://github.com/me/p.git", { code: 128, out: "fatal: unable to access: Could not resolve host" }), offline);
  expect(unknown.kind).toBe("unknown");
  expect(originLine(unknown)).toContain("treat it as public");
});

test("an origin that is not on GitHub is checked with git alone", async () => {
  const got = await checkOrigin("x", git("https://git.example.com/me/repo.git", { code: 0, out: "abc\tHEAD" }), offline);
  expect(got).toEqual({ kind: "public", where: "https://git.example.com/me/repo.git", fork: null });
});

test("pypdf missing from the app's Python names the command that adds it to that Python", () => {
  const python = "C:\\Users\\Someone\\.local\\bin\\python.exe";
  let asked: string[] = [];
  const out = pypdfStatus(python, (cmd) => ((asked = cmd), { code: 1, out: "ModuleNotFoundError: No module named 'pypdf'" }));
  expect(asked).toEqual([python, "-c", "import pypdf"]);
  expect(out.ok).toBe(false);
  expect(out.message).toContain(`run: ${python} -m pip install pypdf`);
  const spaced = "C:\\Program Files\\Python313\\python.exe";
  const quoted = process.platform === "win32" ? `& "${spaced}"` : `"${spaced}"`;
  expect(pypdfStatus(spaced, said(1, "")).message).toContain(`run: ${quoted} -m pip install pypdf`);
  expect(pypdfStatus(python, said(0, "")).ok).toBe(true);
  // No Python at all: say how to get one, never a command that runs the Store alias.
  const none = pypdfStatus(null);
  expect(none.ok).toBe(false);
  expect(none.message).toContain("install.ps1");
});
