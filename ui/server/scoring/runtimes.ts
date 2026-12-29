// The two AI runtimes the app calls, and the posting integrity gate. Every AI call (scoring, translation, suggested
// rules) is one tool-free call: a system prompt, a JSON message on stdin and the answer's JSON Schema, in an empty
// folder with none of the user's tools, skills, MCP servers or CLAUDE.md. The runner returns the answer with what the
// CLI reported about model, cost and tokens.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Stop, type BatchCall, type BatchRunner, type Gate, type ScoringProblem, type Usage } from "./score.ts";

import { RUNTIMES, type Runtime } from "../choices.ts";
export { RUNTIMES, type Runtime };

const REPO_ROOT = join(import.meta.dir, "..", "..", "..");
import { PYTHON } from "../python.ts";
import { causeOf } from "./cause.ts";

// The AI the user chose for scoring. Effort is the runtime's own level
// (claude --effort, opencode --variant); null leaves the runtime's default.
export interface ScoringChoice {
  runtime: Runtime;
  model: string;
  effort: string | null;
  // Scoring after each check, on unless false, and how many jobs it scores at most (score.ts autoScoring): absent or
  // null is no limit. perCheckSet says the person gave the number (choices.ts chosenPerCheck).
  auto?: boolean;
  perCheck?: number | null;
  perCheckSet?: boolean;
}

export const isInstalled = (r: Runtime) => Bun.which(r) !== null;

type Line = Record<string, any>;

// A CLI's environment. `opencode run` tells the model PWD as its working
// directory, not its real cwd, so an inherited PWD (the shell's folder) would
// point the prompt's relative paths at another checkout's profile.
export const cliEnv = (extra: Record<string, string> = {}): Record<string, string | undefined> => ({
  ...process.env, ...extra, PWD: REPO_ROOT,
});

// How long a call may take, and how long opencode may stay silent
// after the model provider refused a request. Without a retry-after from the
// provider, opencode retries within 37 s; a longer wait is the provider's
// retry-after, which for a used-up free quota is hours.
interface Limits {
  timeoutMs: number;
  retryWaitMs: number;
}

const duration = (ms: number) => (ms >= 60_000 ? `${ms / 60_000} min` : `${ms / 1000} s`);

// Ends a CLI and every process it started. On Windows the CLI is often an npm
// .cmd shim, and ending the shim alone leaves the real CLI running and the
// output pipe open.
function endTree(pid: number) {
  if (process.platform === "win32") spawnSync("taskkill", ["/T", "/F", "/PID", String(pid)], { windowsHide: true });
  else {
    try {
      process.kill(-pid, "SIGKILL");
    } catch {}
  }
}

// npm installs a CLI on Windows as a .cmd shim, and Bun refuses to pass a .cmd an argument that holds a quote, a line
// break or &, as the JSON Schema and the system prompt do. So the shim's own target starts instead: the program it
// runs, or node with the script it names. A .cmd of any other shape starts as it is.
export function unshim(exe: string, PATH?: string): string[] {
  if (!/\.cmd$/i.test(exe)) return [exe];
  const target = [...readFileSync(exe, "utf8").matchAll(/"%(?:~dp0|dp0%)\\?([^"%]+)"\s+%\*/g)].at(-1)?.[1];
  if (!target) return [exe];
  const dir = dirname(exe);
  const script = join(dir, target);
  if (/\.exe$/i.test(script)) return [script];
  const node = join(dir, "node.exe");
  return [existsSync(node) ? node : (Bun.which("node", { PATH }) ?? "node"), script];
}

async function eachLine(stream: ReadableStream<Uint8Array>, take: (line: string) => void): Promise<void> {
  let rest = "";
  const decoder = new TextDecoder();
  for await (const chunk of stream) {
    rest += decoder.decode(chunk, { stream: true });
    const parts = rest.split("\n");
    rest = parts.pop()!;
    parts.forEach(take);
  }
  take(rest);
}

// What a CLI's log line says about one session's model requests: the
// provider refused one (`refused` is its error), or one started (null).
type ProviderLog = { session: string; refused: string | null };

// Reads a CLI's JSON-lines stdout. Lines that are not JSON are ignored. The run and every process it started are
// ended, and the run fails, when it outlives limits.timeoutMs, or when a
// session whose request the provider refused (per `providerLog` over stderr)
// starts no new request within limits.retryWaitMs.
async function run(cmd: string[], opts: {
  limits: Limits; stdin?: string; env?: Record<string, string>; cwd?: string; providerLog?: (l: string) => ProviderLog | null;
}): Promise<{ lines: Line[]; code: number; stderr: string[] }> {
  const cwd = opts.cwd ?? REPO_ROOT;
  const env: Record<string, string | undefined> = { ...cliEnv(opts.env), PWD: cwd };
  // Bun.which reads the PATH Bun started with unless told otherwise; the CLI
  // is looked up on the PATH it runs with.
  const exe = Bun.which(cmd[0]!, { PATH: env.PATH }) ?? cmd[0]!;
  const proc = Bun.spawn([...unshim(exe, env.PATH), ...cmd.slice(1)], {
    cwd, stdin: opts.stdin === undefined ? "ignore" : new Blob([opts.stdin]), stdout: "pipe", stderr: "pipe",
    env, windowsHide: true, detached: process.platform !== "win32", // its own process group, so endTree reaches its children
  });
  const { timeoutMs, retryWaitMs } = opts.limits;
  const started = Date.now();
  const waiting = new Map<string, { error: string; since: number }>(); // refused sessions that have not retried yet
  let stopped: string | null = null;
  const watchdog = setInterval(() => {
    const now = Date.now();
    const stuck = [...waiting.values()].find((w) => now - w.since > retryWaitMs);
    if (now - started > timeoutMs) stopped = `did not finish within ${duration(timeoutMs)} and was stopped`;
    else if (stuck) stopped = `waited over ${duration(retryWaitMs)} to retry the model provider, which answered: ${stuck.error}`;
    if (stopped) {
      clearInterval(watchdog);
      endTree(proc.pid);
    }
  }, 250);

  const lines: Line[] = [];
  const stderr: string[] = [];
  const errors = eachLine(proc.stderr, (raw) => {
    if (!raw.trim()) return;
    const log = opts.providerLog?.(raw);
    if (log?.refused) waiting.set(log.session, { error: log.refused, since: Date.now() });
    else if (log) waiting.delete(log.session);
    stderr.push(raw.trim());
    if (stderr.length > 50) stderr.shift();
  });
  await eachLine(proc.stdout, (raw) => {
    if (!raw.trim()) return;
    try {
      lines.push(JSON.parse(raw));
    } catch {}
  });
  await errors;
  const code = await proc.exited;
  clearInterval(watchdog);
  if (stopped) throw new Error(`${cmd[0]} ${stopped}`);
  return { lines, code, stderr };
}

const tail = (s: string) => s.split("\n").slice(-3).join(" ").slice(0, 300);

// What claude's `result` event says about model, cost and tokens.
function claudeUsage(result: Line, lines: readonly Line[]): Usage {
  const models = Object.entries((result.modelUsage ?? {}) as Record<string, Record<string, number>>);
  const sum = (f: (m: Record<string, number>) => number) => (models.length ? models.reduce((t, [, m]) => t + f(m), 0) : null);
  return {
    model: models.length ? models.map(([name]) => name).join(", ") : lines.find((l) => l.type === "system")?.model ?? null,
    costUsd: typeof result.total_cost_usd === "number" ? result.total_cost_usd : null,
    tokensIn: sum((m) => (m.inputTokens ?? 0) + (m.cacheReadInputTokens ?? 0) + (m.cacheCreationInputTokens ?? 0)),
    tokensOut: sum((m) => m.outputTokens ?? 0),
  };
}

// What a failed CLI call's message means for the user: their plan's or the provider's usage limit, a call that ran out
// of time, a CLI that is not there, or anything else. An app-set budget is never a limit of the user's plan.
export function scoringProblem(error: string): Exclude<ScoringProblem, "parse"> {
  if (/did not finish within/.test(error)) return "timeout";
  if (/is not installed|ENOENT/.test(error)) return "not_installed";
  if (/to retry the model provider|\b429\b|rate.?limit|quota|usage limit|limit reached|hit your [\w ]*limit|out of (?:extra )?usage|free usage|insufficient|credit balance/i.test(error)) return "limit";
  return "failed";
}

// How long one call may take. A call with no tools is one model turn.
const BATCH_LIMITS: Limits = { timeoutMs: 5 * 60_000, retryWaitMs: 2 * 60_000 };

// One call to claude: no tools, no skills, hooks, CLAUDE.md, MCP or plugins of the user's (--safe-mode keeps the plan
// login, which --bare does not), `system` as the whole system prompt, the answer checked against `schema`. No
// --max-budget-usd: what is sent bounds what a call costs.
export const claudeBatchArgs = ({ system, schema, model, effort }: Omit<BatchCall, "input">): string[] => [
  "claude", "-p", "--safe-mode", "--strict-mcp-config", "--tools", "", "--disable-slash-commands", "--no-session-persistence",
  "--output-format", "json", "--json-schema", JSON.stringify(schema), "--system-prompt", system,
  "--model", model, ...(effort ? ["--effort", effort] : []),
];

// The API's answers that refuse a request for what it holds (malformed, or too long), as against the ones that say the
// login, the model or the service is the trouble.
const REFUSED_REQUEST = new Set([400, 413]);

// claude's one `result` line: the structured output when --json-schema gave one, else the answer's text.
export function parseClaudeBatch(lines: readonly Line[]): { answer: unknown; usage: Usage } {
  const result = lines.findLast((l) => l.type === "result");
  if (!result) throw new Stop("failed", "claude gave no result");
  if (result.is_error || result.subtype !== "success") {
    // An API error arrives as a "success" result marked is_error; the word says nothing about it.
    const why = [result.subtype === "success" ? null : result.subtype, result.api_error_status, result.result].filter((v) => v != null && v !== "").join(": ");
    const problem = scoringProblem(why);
    throw new Stop(problem, `claude: ${why.slice(0, 300)}`, problem === "failed" ? REFUSED_REQUEST.has(result.api_error_status) && causeOf(why) !== "signed_out" : undefined);
  }
  return { answer: result.structured_output ?? result.result ?? null, usage: claudeUsage(result, lines) };
}

// A failed CLI as a Stop with its kind.
const stopped = (err: unknown) => (err instanceof Stop ? err : new Stop(scoringProblem(String((err as Error)?.message ?? err)), String((err as Error)?.message ?? err)));

export function claudeBatchRunner(limits = BATCH_LIMITS): BatchRunner {
  return async (call) => {
    try {
      // An empty working folder, so nothing of the repo's reaches the call.
      const { lines, code, stderr } = await run(claudeBatchArgs(call), { limits, stdin: call.input, cwd: tmpdir() });
      if (!lines.some((l) => l.type === "result")) throw new Error(`claude exited ${code}: ${tail(stderr.join("\n")) || "no output"}`);
      return parseClaudeBatch(lines);
    } catch (err) {
      throw stopped(err);
    }
  };
}

// The agent opencode answers with, defined for its run only: the system prompt and the answer's schema as its prompt, and
// every tool off (opencode resolves `"*": false` to each built-in tool off, and the last permission rule denies all).
export const OPENCODE_AGENT = "ksa-score";
export function opencodeBatchConfig(system: string, schema: object): string {
  return JSON.stringify({
    agent: {
      [OPENCODE_AGENT]: {
        mode: "primary", description: "One call for the job inbox, with no tools", prompt: `${system}\n\nThe answer's JSON Schema:\n${JSON.stringify(schema)}\n`,
        tools: { "*": false }, permission: { "*": "deny" },
      },
    },
  });
}
// The JSON message goes in on stdin; the message on the command line only points at it.
export const opencodeBatchArgs = (model: string, effort: string | null): string[] => [
  "opencode", "run", "--pure", "--agent", OPENCODE_AGENT, "--format", "json", "--print-logs", "-m", model, ...(effort ? ["--variant", effort] : []),
  "Answer the JSON that follows.",
];

export function opencodeBatchRunner(limits = BATCH_LIMITS): BatchRunner {
  return async ({ system, input, schema, model, effort }) => {
    try {
      const { lines, code, stderr } = await run(opencodeBatchArgs(model, effort), {
        limits, stdin: input, cwd: tmpdir(), env: { OPENCODE_CONFIG_CONTENT: opencodeBatchConfig(system, schema) }, providerLog: opencodeLog,
      });
      const lastError = stderr.findLast((l) => /\blevel=ERROR\b/.test(l));
      if (lines.length === 0) throw new Error(`opencode exited ${code}: ${lastError?.slice(0, 300) ?? (tail(stderr.join("\n")) || "no output")}`);
      const { text, usage } = parseOpencode(lines, model);
      return { answer: text, usage };
    } catch (err) {
      throw stopped(err);
    }
  };
}

export const batchRunnerFor = (runtime: Runtime): BatchRunner => (runtime === "claude" ? claudeBatchRunner() : opencodeBatchRunner());

// `opencode run --format json`: one event per line, each with the session it came from. The answer is the last text
// part of the primary session; cost and tokens add up every step, and are unknown (null) when no step reported them.
export function parseOpencode(lines: readonly Line[], model: string): { text: string; usage: Usage } {
  const error = lines.find((l) => l.type === "error");
  if (error) {
    const data = error.error?.data ?? {};
    const status = data.statusCode ? ` (HTTP ${data.statusCode})` : "";
    throw new Error(`opencode: ${error.error?.name ?? "error"}${status}: ${String(data.message ?? "").slice(0, 300)}`);
  }
  const primary = lines[0]?.sessionID;
  const text = lines.findLast((l) => l.type === "text" && l.sessionID === primary)?.part?.text;
  if (typeof text !== "string") throw new Error("opencode gave no answer");
  const steps = lines.filter((l) => l.type === "step_finish").map((l) => l.part ?? {});
  const tokens = steps.map((p) => p.tokens ?? {});
  const known = steps.length > 0;
  return {
    text,
    usage: {
      model,
      costUsd: known ? steps.reduce((t, p) => t + (p.cost ?? 0), 0) : null,
      tokensIn: known ? tokens.reduce((t, k) => t + (k.input ?? 0) + (k.cache?.read ?? 0) + (k.cache?.write ?? 0), 0) : null,
      tokensOut: known ? tokens.reduce((t, k) => t + (k.output ?? 0) + (k.reasoning ?? 0), 0) : null,
    },
  };
}

// opencode's log lines for a model request that started (message=stream) or
// that the provider refused (message="stream error"). Title requests
// (small=true) are left out: no session waits on them.
const REQUEST = /\bmessage=(?:stream|"stream error")\s.*\bsession\.id=(\S+)\s.*\bsmall=false\b/;
const REFUSAL = /\bmessage="stream error"\s.*\berror\.error="((?:[^"\\]|\\.)*)"/;
const opencodeLog = (line: string): ProviderLog | null => {
  const session = REQUEST.exec(line)?.[1];
  if (!session) return null;
  const refusal = REFUSAL.exec(line);
  return { session, refused: refusal ? refusal[1]!.replaceAll('\\"', '"') || "no message" : null };
};

// tools/posting_guard.py over stored posting text. Exit 1 is a body with no
// posting text; exit 2 means the gate did not run, which fails the run.
export const postingGuard: Gate = (text, out) => {
  const proc = spawnSync(PYTHON, ["tools/posting_guard.py", "--text", "--json", "--out", out], {
    cwd: REPO_ROOT, input: text, encoding: "utf8", windowsHide: true, env: { ...process.env, PYTHONIOENCODING: "utf-8" },
  });
  if (proc.status === 0) return { verdict: proc.stdout.split("\n")[0]!.trim() };
  if (proc.status === 1) return null;
  throw new Error(`posting_guard did not run: ${tail(proc.stderr || String(proc.error ?? proc.status))}`);
};
