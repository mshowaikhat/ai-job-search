// The two AI runtimes scoring can use, and the posting integrity gate. Each
// runner starts its CLI, streams its JSON events to `onEvent`, and returns the
// final answer with what the CLI reported about model, cost and tokens.
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import type { Gate, Runner, Usage } from "./score.ts";

export const RUNTIMES = ["claude", "opencode"] as const;
export type Runtime = (typeof RUNTIMES)[number];

const REPO_ROOT = join(import.meta.dir, "..", "..", "..");
const PYTHON = process.platform === "win32" ? "python" : "python3";
const TIMEOUT_MS = 20 * 60_000;
// The OpenCode command scoring defines for its run; see opencodeRunner.
export const OPENCODE_COMMAND = "ksa-score";

// The preferred runtime when it is installed, else the first installed one.
export function pickRuntime(
  preferred: Runtime | null, installed: (r: Runtime) => boolean,
): { ok: true; runtime: Runtime } | { ok: false; error: string } {
  if (preferred) return installed(preferred) ? { ok: true, runtime: preferred } : { ok: false, error: `${preferred} is not installed` };
  const found = (["claude", "opencode"] as const).find(installed);
  return found ? { ok: true, runtime: found } : { ok: false, error: "neither claude nor opencode is installed" };
}
export const isInstalled = (r: Runtime) => Bun.which(r) !== null;

type Line = Record<string, any>;

// Reads a CLI's JSON-lines stdout. Lines that are not JSON are passed to
// onEvent and otherwise ignored.
async function run(cmd: string[], opts: { stdin?: string; env?: Record<string, string>; onEvent?: (l: string) => void }): Promise<{ lines: Line[]; code: number; stderr: string }> {
  const exe = Bun.which(cmd[0]!) ?? cmd[0]!;
  const proc = Bun.spawn([exe, ...cmd.slice(1)], {
    cwd: REPO_ROOT, stdin: opts.stdin === undefined ? "ignore" : new Blob([opts.stdin]), stdout: "pipe", stderr: "pipe",
    env: { ...process.env, ...opts.env }, timeout: TIMEOUT_MS,
  });
  const stderr = new Response(proc.stderr).text();
  const lines: Line[] = [];
  let rest = "";
  const decoder = new TextDecoder();
  const take = (raw: string) => {
    if (!raw.trim()) return;
    opts.onEvent?.(raw);
    try {
      lines.push(JSON.parse(raw));
    } catch {}
  };
  for await (const chunk of proc.stdout) {
    rest += decoder.decode(chunk, { stream: true });
    const parts = rest.split("\n");
    rest = parts.pop()!;
    parts.forEach(take);
  }
  take(rest);
  return { lines, code: await proc.exited, stderr: (await stderr).trim() };
}

const tail = (s: string) => s.split("\n").slice(-3).join(" ").slice(0, 300);

// `claude -p --output-format stream-json`: the last line is the `result`
// event, with the answer, total cost and per-model token counts.
export function parseClaude(lines: readonly Line[]): { text: string; usage: Usage } {
  const result = lines.findLast((l) => l.type === "result");
  if (!result) throw new Error("claude gave no result event");
  if (result.is_error || result.subtype !== "success") throw new Error(`claude: ${result.subtype}: ${String(result.result ?? "").slice(0, 300)}`);
  const models = Object.entries((result.modelUsage ?? {}) as Record<string, Record<string, number>>);
  const sum = (f: (m: Record<string, number>) => number) => (models.length ? models.reduce((t, [, m]) => t + f(m), 0) : null);
  return {
    text: String(result.result ?? ""),
    usage: {
      model: models.length ? models.map(([name]) => name).join(", ") : lines.find((l) => l.type === "system")?.model ?? null,
      costUsd: typeof result.total_cost_usd === "number" ? result.total_cost_usd : null,
      tokensIn: sum((m) => (m.inputTokens ?? 0) + (m.cacheReadInputTokens ?? 0) + (m.cacheCreationInputTokens ?? 0)),
      tokensOut: sum((m) => m.outputTokens ?? 0),
    },
  };
}

// The tools the scoring run needs that the workspace settings do not already
// allow. The posting-scorer agent's own tool list still bounds the subagents.
const CLAUDE_TOOLS = ["Read", "Glob", "Agent", "WebFetch", "WebSearch"];

export function claudeRunner(maxBudgetUsd = 2): Runner {
  return async ({ template, args, workDir, model, onEvent }) => {
    const { lines, code, stderr } = await run(
      [
        "claude", "-p", "--output-format", "stream-json", "--verbose", "--no-session-persistence", "--strict-mcp-config",
        "--max-budget-usd", String(maxBudgetUsd), "--add-dir", workDir, ...(model ? ["--model", model] : []),
        "--allowedTools", ...CLAUDE_TOOLS,
      ],
      { stdin: template.replaceAll("$ARGUMENTS", args), onEvent },
    );
    if (!lines.some((l) => l.type === "result")) throw new Error(`claude exited ${code}: ${tail(stderr) || "no output"}`);
    return parseClaude(lines);
  };
}

// `opencode run --format json`: one event per line, each with the session it
// came from. The answer is the last text part of the first (primary) session;
// cost and tokens add up every step, subagents' included.
export function parseOpencode(lines: readonly Line[], model: string | null): { text: string; usage: Usage } {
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
  return {
    text,
    usage: {
      model,
      costUsd: steps.length ? steps.reduce((t, p) => t + (p.cost ?? 0), 0) : null,
      tokensIn: steps.length ? tokens.reduce((t, k) => t + (k.input ?? 0) + (k.cache?.read ?? 0) + (k.cache?.write ?? 0), 0) : null,
      tokensOut: steps.length ? tokens.reduce((t, k) => t + (k.output ?? 0) + (k.reasoning ?? 0), 0) : null,
    },
  };
}

// OpenCode does not expand a slash command in a `run` message, so the prompt
// is defined as a command for this run only, through OPENCODE_CONFIG_CONTENT,
// and started with --command. The batch directory is opened to its read tool.
export function opencodeConfig(template: string, workDir: string): string {
  const dir = workDir.replaceAll("\\", "/");
  return JSON.stringify({
    command: { [OPENCODE_COMMAND]: { template, description: "Score stored jobs for the inbox" } },
    permission: { external_directory: { [`${dir}/*`]: "allow", [`${workDir}\\*`]: "allow" } },
  });
}

// OpenCode's own free model whose provider keeps no data and trains on none
// (opencode.ai/docs/zen, 2026-11-30). Scoring sends the candidate profile, so
// a free model that "collects feedback" is never the default.
export const OPENCODE_DEFAULT_MODEL = "opencode/deepseek-v4.1-flash-free";

export function opencodeRunner(): Runner {
  return async ({ template, args, workDir, model: chosen, onEvent }) => {
    const model = chosen ?? OPENCODE_DEFAULT_MODEL;
    const { lines, code, stderr } = await run(
      ["opencode", "run", "--command", OPENCODE_COMMAND, "--format", "json", "-m", model, args],
      { env: { OPENCODE_CONFIG_CONTENT: opencodeConfig(template, workDir) }, onEvent },
    );
    if (lines.length === 0) throw new Error(`opencode exited ${code}: ${tail(stderr) || "no output"}`);
    return parseOpencode(lines, model);
  };
}

export const runnerFor = (runtime: Runtime): Runner => (runtime === "claude" ? claudeRunner() : opencodeRunner());

// tools/posting_guard.py over stored posting text. Exit 1 is a body with no
// posting text; exit 2 means the gate did not run, which fails the run.
export const postingGuard: Gate = (text, out) => {
  const proc = spawnSync(PYTHON, ["tools/posting_guard.py", "--text", "--json", "--out", out], {
    cwd: REPO_ROOT, input: text, encoding: "utf8", env: { ...process.env, PYTHONIOENCODING: "utf-8" },
  });
  if (proc.status === 0) return { verdict: proc.stdout.split("\n")[0]!.trim() };
  if (proc.status === 1) return null;
  throw new Error(`posting_guard did not run: ${tail(proc.stderr || String(proc.error ?? proc.status))}`);
};
