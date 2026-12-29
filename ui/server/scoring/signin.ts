// Whether the AI program that scores is signed in, asked before a check so the person hears it at once and not after the
// search. It must cost nothing: no AI call, only what the program knows by itself.
//   claude    `claude auth status` prints JSON from what it has stored, with no AI call, in about a quarter of a second.
//   opencode  has nothing to ask. `opencode auth list` names stored keys, not whether they work, and some of its models
//             need none, so it is always "unknown".
// "unknown" changes nothing: the check goes on, and scoring says what it meets.
import { tmpdir } from "node:os";
import type { Runtime } from "../choices.ts";
import { cliEnv, unshim } from "./runtimes.ts";

export type SignIn = "in" | "out" | "unknown";

const LIMIT_MS = 5000;

// What the failure of a signed-out program reads as (cause.ts), in the program's own words.
export const SIGNED_OUT = "Not logged in. Run claude auth login to authenticate.";
// The same for a terminal or a log.
export const SIGNED_OUT_LINE = "scoring: Claude Code is signed out, so jobs are found but not scored until you sign in. Open Claude Code and type /login, or run claude auth login.";

// `loginExpiresAt` is when the sign-in itself ends (`claude auth status --text`: "Sign-in ends"); past it, no call works.
export function claudeStatus(out: string, now = new Date()): SignIn {
  const json = /\{[\s\S]*\}/.exec(out)?.[0];
  if (!json) return "unknown";
  try {
    const { loggedIn, loginExpiresAt } = JSON.parse(json) as { loggedIn?: unknown; loginExpiresAt?: unknown };
    if (loggedIn === false) return "out";
    if (loggedIn !== true) return "unknown";
    return typeof loginExpiresAt === "string" && Date.parse(loginExpiresAt) <= now.getTime() ? "out" : "in";
  } catch {
    return "unknown";
  }
}

// The status command's output, run as scoring runs the program: the same environment, in an empty folder.
async function askClaude(limitMs: number): Promise<string> {
  const env: Record<string, string | undefined> = { ...cliEnv(), PWD: tmpdir() };
  const exe = Bun.which("claude", { PATH: env.PATH });
  if (!exe) return "";
  const proc = Bun.spawn([...unshim(exe, env.PATH), "auth", "status"], {
    cwd: tmpdir(), env, stdin: "ignore", stdout: "pipe", stderr: "ignore", timeout: limitMs, windowsHide: true,
  });
  return new Response(proc.stdout).text();
}

// Never rejects, and answers within `limitMs`.
export async function signIn(runtime: Runtime, ask: (limitMs: number) => Promise<string> = askClaude, limitMs = LIMIT_MS): Promise<SignIn> {
  if (runtime !== "claude") return "unknown";
  let timer: Timer | undefined;
  const late = new Promise<string>((done) => {
    timer = setTimeout(done, limitMs, "");
  });
  try {
    return claudeStatus(await Promise.race([ask(limitMs), late]));
  } catch {
    return "unknown";
  } finally {
    clearTimeout(timer);
  }
}
