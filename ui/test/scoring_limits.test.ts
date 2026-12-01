import { afterAll, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { claudeBatchRunner, claudeRunner, opencodeBatchRunner, opencodeRunner } from "../server/scoring/runtimes.ts";
import { Stop, type Runner } from "../server/scoring/score.ts";

// Each runtime's CLI is replaced on PATH by a shim, as npm installs opencode
// on Windows (opencode.cmd starts opencode.exe), around a CLI that starts a
// grandchild and never finishes.
const HANG = join(import.meta.dir, "fixtures", "scoring", "hang_cli.ts");
const bin = mkdtempSync(join(tmpdir(), "ksa-hang-bin-"));
for (const name of ["claude", "opencode"]) {
  if (process.platform === "win32") writeFileSync(join(bin, `${name}.cmd`), `@"${process.execPath}" "${HANG}" %*\r\n`);
  else {
    writeFileSync(join(bin, name), `#!/bin/sh\n"${process.execPath}" "${HANG}" "$@"\n`);
    chmodSync(join(bin, name), 0o755);
  }
}
const PATH = process.env.PATH;
process.env.PATH = `${bin}${delimiter}${PATH}`;
afterAll(() => {
  process.env.PATH = PATH;
  rmSync(bin, { recursive: true, force: true });
});

// The opencode 1.19.6 log line (`--print-logs`) of the live run that stalled:
// the provider refused the step, and opencode went quiet to wait out the
// provider's retry-after before trying again.
const PROVIDER_ERROR = 'timestamp=2026-11-30T21:10:44.696Z level=ERROR run=cb207521 message="stream error" providerID=opencode modelID=deepseek-v4.1-flash-free session.id=ses_dd1b456a4ffeKTpuh13XqrsHZS small=false agent=build mode=primary error.error="AI_APICallError: Free usage limit reached. Free models work in OpenCode (https://opencode.ai); subscribe to OpenCode Go to keep going: https://opencode.ai/go"';

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

async function hang(runner: Runner, log?: string): Promise<{ error: string; ms: number; left: number[] }> {
  const pids = join(bin, `pids-${Math.random()}.json`);
  process.env.HANG_PIDS = pids;
  if (log) process.env.HANG_LOG = log;
  else delete process.env.HANG_LOG;
  const started = performance.now();
  const error = await runner({ template: "$ARGUMENTS", args: "batch.json", workDir: bin, model: "m", effort: null }).then(
    () => "finished",
    (err: Error) => err.message,
  );
  const ms = performance.now() - started;
  const left = (JSON.parse(readFileSync(pids, "utf8")) as number[]).filter(alive);
  return { error, ms, left };
}

for (const [name, runner] of [["claude", claudeRunner], ["opencode", opencodeRunner]] as const) {
  test(`a ${name} run that outlives its time limit is stopped with every process it started`, async () => {
    const { error, ms, left } = await hang(runner({ timeoutMs: 3000, retryWaitMs: 60_000 }));
    expect(error).toBe(`${name} did not finish within 3 s and was stopped`);
    expect(ms).toBeLessThan(10_000);
    expect(left).toEqual([]);
  }, 20_000);
}

// Other log lines of the same runs: a failed title request, which no session
// waits on, and the step's retry starting.
const TITLE_ERROR = 'timestamp=2026-11-30T22:57:54.020Z level=ERROR run=9d544dc1 message="stream error" providerID=fake modelID=m session.id=ses_dd15243fbffe7uGwWTdh82dbCw small=true agent=title mode=primary error.error="AI_RetryError: Failed after 3 attempts. Last error: Free usage limit reached."';
const RETRY = "timestamp=2026-11-30T21:10:46.000Z level=INFO run=cb207521 message=stream providerID=opencode modelID=deepseek-v4.1-flash-free session.id=ses_dd1b456a4ffeKTpuh13XqrsHZS small=false agent=build mode=primary";

test("an opencode run that does not retry a refused request in time fails with the provider's answer, long before its time limit", async () => {
  const { error, ms, left } = await hang(opencodeRunner({ timeoutMs: 60_000, retryWaitMs: 1500 }), `${PROVIDER_ERROR}\n${TITLE_ERROR}`);
  expect(error).toBe(
    "opencode waited over 1.5 s to retry the model provider, which answered: AI_APICallError: Free usage limit reached. Free models work in OpenCode (https://opencode.ai); subscribe to OpenCode Go to keep going: https://opencode.ai/go",
  );
  expect(ms).toBeLessThan(10_000);
  expect(left).toEqual([]);
}, 20_000);

// The scoring batch runners stop the same way, and say which kind of stop it was.
for (const [name, batch] of [["claude", claudeBatchRunner], ["opencode", opencodeBatchRunner]] as const) {
  test(`a ${name} scoring batch that outlives its time limit stops as a timeout, with every process it started`, async () => {
    const pids = join(bin, `pids-${Math.random()}.json`);
    process.env.HANG_PIDS = pids;
    delete process.env.HANG_LOG;
    const stop = await batch({ timeoutMs: 3000, retryWaitMs: 60_000 })({ system: "R", input: "{}", schema: {}, model: "m", effort: null }).then(
      () => null,
      (err: Stop) => err,
    );
    expect(stop).toBeInstanceOf(Stop);
    expect(stop).toMatchObject({ problem: "timeout", message: `${name} did not finish within 3 s and was stopped` });
    expect((JSON.parse(readFileSync(pids, "utf8")) as number[]).filter(alive)).toEqual([]);
  }, 20_000);
}

test("an opencode scoring batch whose provider refused it and never retried stops as the user's limit", async () => {
  process.env.HANG_PIDS = join(bin, `pids-${Math.random()}.json`);
  process.env.HANG_LOG = PROVIDER_ERROR;
  const stop = await opencodeBatchRunner({ timeoutMs: 60_000, retryWaitMs: 1500 })({ system: "R", input: "{}", schema: {}, model: "m", effort: null }).catch((e: Stop) => e);
  expect(stop).toMatchObject({ problem: "limit" });
}, 20_000);

test("a refused request that opencode retries in time is left to run", async () => {
  const { error } = await hang(opencodeRunner({ timeoutMs: 4000, retryWaitMs: 1500 }), `${PROVIDER_ERROR}\n${RETRY}`);
  expect(error).toBe("opencode did not finish within 4 s and was stopped");
}, 20_000);
