// Translate and Suggest rules make the same tool-free call scoring makes, for both runtimes: no tool, no skill, MCP
// server, session or CLAUDE.md of the user's, an empty working folder, and what the AI needs inline on stdin. The CLIs
// are stand-ins on PATH that record how they were started; no test calls a model.
import { afterAll, expect, test } from "bun:test";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { liveProposer } from "../server/less.ts";
import { claudeBatchRunner, type ScoringChoice } from "../server/scoring/runtimes.ts";
import { liveTranslator } from "../server/translate.ts";

const RECORD = join(import.meta.dir, "fixtures", "scoring", "record_cli.ts");
const REPO = join(import.meta.dir, "..", "..");
const bin = mkdtempSync(join(tmpdir(), "ksa-record-bin-"));
const exe = process.platform === "win32" ? ".exe" : "";
const built = Bun.spawnSync([process.execPath, "build", "--compile", RECORD, "--outfile", join(bin, `claude${exe}`)], { stdout: "ignore", stderr: "pipe", windowsHide: true });
if (built.exitCode !== 0) throw new Error(`could not build the stand-in CLI: ${built.stderr.toString()}`);
copyFileSync(join(bin, `claude${exe}`), join(bin, `opencode${exe}`));
const PATH = process.env.PATH;
process.env.PATH = `${bin}${delimiter}${PATH}`;
afterAll(() => {
  process.env.PATH = PATH;
  rmSync(bin, { recursive: true, force: true });
});

type Started = { argv: string[]; cwd: string; stdin: string; config: string | null };
function recorder(answer: object): () => Started {
  const to = join(bin, `call-${Math.random()}.json`);
  process.env.RECORD_TO = to;
  process.env.RECORD_ANSWER = JSON.stringify(answer);
  return () => JSON.parse(readFileSync(to, "utf8")) as Started;
}

const CHOICES: ScoringChoice[] = [
  { runtime: "claude", model: "sonnet", effort: "low" },
  { runtime: "opencode", model: "opencode/m", effort: null },
];

// Whatever runtime, the call allows no tool and reads nothing of the user's.
function expectToolFree(started: Started, runtime: ScoringChoice["runtime"]) {
  expect(started.cwd.toLowerCase().startsWith(REPO.toLowerCase())).toBe(false);
  if (runtime === "claude") {
    const { argv } = started;
    expect(argv[argv.indexOf("--tools") + 1]).toBe("");
    expect(argv).toEqual(expect.arrayContaining(["-p", "--safe-mode", "--strict-mcp-config", "--disable-slash-commands", "--no-session-persistence", "--json-schema", "--system-prompt"]));
    expect(argv).not.toContain("--allowedTools");
    expect(argv).not.toContain("--add-dir");
  } else {
    expect(started.argv).toContain("--pure");
    const agent = Object.values(JSON.parse(started.config!).agent)[0] as { tools: object; permission: object };
    expect(agent.tools).toEqual({ "*": false });
    expect(agent.permission).toEqual({ "*": "deny" });
  }
}

for (const choice of CHOICES) {
  test(`Translate with ${choice.runtime} allows no tools and sends the posting inline`, async () => {
    const started = recorder({ translation: "نص مترجم" });
    const posting = "We are hiring a data analyst in Riyadh.\nYou will build dashboards.";
    expect(await liveTranslator(undefined, () => true)({ text: posting, to: "ar" }, choice)).toBe("نص مترجم");
    const call = started();
    expectToolFree(call, choice.runtime);
    expect(JSON.parse(call.stdin)).toEqual({ text: posting });
  }, 20_000);

  test(`Suggest rules with ${choice.runtime} allows no tools and sends the skips inline`, async () => {
    const started = recorder({ rules: [{ phrase: "Fewer senior roles", match: { title: ["senior"] }, reasons: ["seniority"] }] });
    const input = {
      skips: [{ jobId: "a", title: "Senior Analyst", company: null, location: null, reasons: ["other" as const], note: "too senior for me" }],
      roles: ["Data Analyst"],
      existing: [],
    };
    expect(await liveProposer()(input, choice)).toEqual([{ phrase: "Fewer senior roles", match: { title: ["senior"] }, reasons: ["seniority"] }]);
    const call = started();
    expectToolFree(call, choice.runtime);
    expect(JSON.parse(call.stdin)).toEqual(input);
  }, 20_000);
}

// npm installs claude on Windows as claude.cmd, which Bun will not pass the JSON Schema or a multi-line system prompt.
// Through either shape of npm shim, the call reaches the CLI with both whole.
for (const shape of ["exe", "node"] as const) {
  test.if(process.platform === "win32")(`a call through npm's claude.cmd (${shape}) passes the schema and prompt whole`, async () => {
    const npm = mkdtempSync(join(tmpdir(), "ksa-npm-"));
    const pkg = join(npm, "node_modules", "@anthropic-ai", "claude-code");
    mkdirSync(pkg, { recursive: true });
    const target = shape === "exe" ? "claude.exe" : "cli.js";
    if (shape === "exe") copyFileSync(join(bin, "claude.exe"), join(pkg, target));
    else {
      writeFileSync(join(pkg, target), "");
      copyFileSync(join(bin, "claude.exe"), join(npm, "node.exe"));
    }
    // The two shapes npm writes: a program started directly, and node started with a script (cmd-shim).
    const where = ["node_modules", "@anthropic-ai", "claude-code", target].join("\\");
    const lines = shape === "exe"
      ? ["@ECHO off", `"%~dp0\\${where}" %*`]
      : [
        "@ECHO off", "SETLOCAL", `IF EXIST "%dp0%\\node.exe" (SET "_prog=%dp0%\\node.exe") ELSE (SET "_prog=node")`,
        `endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\${where}" %*`,
      ];
    writeFileSync(join(npm, "claude.cmd"), lines.join("\r\n") + "\r\n");
    const path = process.env.PATH;
    process.env.PATH = `${npm}${delimiter}${path}`;
    process.env.RECORD_AS = "claude";
    try {
      const started = recorder({ ok: true });
      const schema = { type: "object", properties: { ok: { type: "boolean" } } };
      const system = 'Line one.\nSay "yes" & stop.';
      const { answer } = await claudeBatchRunner()({ system, input: "{}", schema, model: "sonnet", effort: null });
      expect(answer).toEqual({ ok: true });
      const { argv } = started();
      expect(argv[argv.indexOf("--json-schema") + 1]).toBe(JSON.stringify(schema));
      expect(argv[argv.indexOf("--system-prompt") + 1]).toBe(system);
    } finally {
      process.env.PATH = path;
      delete process.env.RECORD_AS;
      rmSync(npm, { recursive: true, force: true });
    }
  }, 20_000);
}
