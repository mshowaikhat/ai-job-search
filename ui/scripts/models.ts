// bun run models <claude|opencode> [--json]
//
// Lists the models the installed CLI offers for scoring, each with whether it
// is free and the effort levels it takes, so /setup can show the user a live
// list instead of a pre-chosen model. OpenCode's list comes from
// `opencode models --verbose` (free means zero cost for input and output);
// Claude Code has no model list command, so its aliases and effort levels are
// read from `claude --help`. A Claude model is never free: it bills the user's
// Claude plan or API key.
import { parseArgs } from "node:util";
import { isInstalled, RUNTIMES, type Runtime } from "../server/scoring/runtimes.ts";

export interface ModelOption {
  // What goes in the "scoring.model" preference.
  id: string;
  // What a person reads: the name the runtime gives the model, or one made from Claude Code's alias.
  name: string;
  free: boolean;
  // What goes in "scoring.effort"; empty when the model takes no effort level.
  efforts: string[];
}

// `opencode models --verbose` prints each model as a "provider/id" line followed
// by its JSON, which ends with a "}" alone on its line.
export function parseOpencodeModels(text: string): ModelOption[] {
  const models: ModelOption[] = [];
  for (const [, id, json] of text.replace(/\r\n/g, "\n").matchAll(/^(\S+\/\S+)\n(\{[\s\S]*?\n\})$/gm)) {
    const meta = JSON.parse(json!) as { name?: string; cost?: { input?: number; output?: number }; variants?: Record<string, unknown> };
    models.push({ id: id!, name: meta.name?.trim() || id!, free: meta.cost?.input === 0 && meta.cost?.output === 0, efforts: Object.keys(meta.variants ?? {}) });
  }
  return models;
}

const DOCUMENTED_ALIASES = ["haiku"];

// The aliases quoted in --model's description, and the levels in --effort's.
export function parseClaudeHelp(text: string): ModelOption[] {
  const option = (flag: string) => {
    const at = text.indexOf(`  ${flag} `);
    if (at < 0) return "";
    const rest = text.slice(at + flag.length + 2);
    const next = rest.search(/\n {2}-/);
    return (next < 0 ? rest : rest.slice(0, next)).replace(/\s+/g, " ");
  };
  // The help quotes its aliases as examples only ("e.g. 'fable', 'opus', or 'sonnet'"); "haiku" is an alias Claude
  // Code also accepts (its model-config docs list it), and the cheapest for scoring, so it is offered beside them.
  const quoted = [...option("--model").matchAll(/'([a-z][\w.-]*)'/g)].map((m) => m[1]!);
  const aliases = quoted.length ? [...new Set([...quoted, ...DOCUMENTED_ALIASES])] : [];
  const efforts = option("--effort").match(/\(([a-z, ]+)\)/)?.[1]!.split(",").map((e) => e.trim()).filter(Boolean) ?? [];
  return aliases.map((id) => ({ id, name: `Claude ${id.charAt(0).toUpperCase()}${id.slice(1)}`, free: false, efforts }));
}

// Bun.spawnSync, not node's: node refuses to start the .cmd shim npm installs opencode as on Windows.
function cli(cmd: string[]): string {
  const out = Bun.spawnSync([Bun.which(cmd[0]!) ?? cmd[0]!, ...cmd.slice(1)], { timeout: 120_000, windowsHide: true });
  if (out.exitCode !== 0) throw new Error(`${cmd.join(" ")} failed: ${(out.stderr.toString() || `exit ${out.exitCode}`).trim().slice(0, 300)}`);
  return out.stdout.toString();
}

export function listModels(runtime: Runtime): ModelOption[] {
  return runtime === "claude" ? parseClaudeHelp(cli(["claude", "--help"])) : parseOpencodeModels(cli(["opencode", "models", "--verbose"]));
}

// The same list for the UI server, without holding the server while the CLI answers. Null when the runtime is not
// installed on this computer.
export async function listModelsLive(runtime: Runtime): Promise<ModelOption[] | null> {
  if (!isInstalled(runtime)) return null;
  const cmd = runtime === "claude" ? ["claude", "--help"] : ["opencode", "models", "--verbose"];
  const proc = Bun.spawn([Bun.which(cmd[0]!) ?? cmd[0]!, ...cmd.slice(1)], { stdout: "pipe", stderr: "pipe", timeout: 120_000, windowsHide: true });
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  if (code !== 0) throw new Error(`${cmd.join(" ")} failed: ${(err || `exit ${code}`).trim().slice(0, 300)}`);
  return runtime === "claude" ? parseClaudeHelp(out) : parseOpencodeModels(out);
}

const describe =(m: ModelOption) => `${m.id}${m.free ? "  (free)" : ""}  effort: ${m.efforts.length ? m.efforts.join(", ") : "no setting"}`;

if (import.meta.main) {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { json: { type: "boolean", default: false } } });
  const runtime = positionals[0] as Runtime;
  if (positionals.length !== 1 || !RUNTIMES.includes(runtime)) {
    console.error(`usage: bun run models <${RUNTIMES.join("|")}> [--json]`);
    process.exit(1);
  }
  if (!isInstalled(runtime)) {
    console.error(`${runtime} is not installed on this computer`);
    process.exit(1);
  }
  try {
    const models = listModels(runtime);
    if (models.length === 0) throw new Error(`${runtime} listed no models`);
    console.log(values.json ? JSON.stringify(models, null, 2) : models.map(describe).join("\n"));
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
}
