import { afterAll, beforeAll, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { opencodeRunner, readsOutside } from "../server/scoring/runtimes.ts";

// opencode is replaced on PATH by a stand-in that replays a recorded run whose
// primary session started a posting-scorer subagent. `opencode run --format
// json` writes no event of a subagent's session, so the subagent's reads and
// steps reach scoring only through `opencode export`. The recorded child read
// two batch files and, moved there for this test, the checkout's profile.
const FIXTURES = join(import.meta.dir, "fixtures", "scoring");
const bin = mkdtempSync(join(tmpdir(), "ksa-fake-opencode-"));
const PATH = process.env.PATH;
beforeAll(() => {
  const fake = join(FIXTURES, "fake_opencode.ts");
  if (process.platform === "win32") writeFileSync(join(bin, "opencode.cmd"), `@"${process.execPath}" "${fake}" %*\r\n`);
  else {
    writeFileSync(join(bin, "opencode"), `#!/bin/sh\n"${process.execPath}" "${fake}" "$@"\n`);
    chmodSync(join(bin, "opencode"), 0o755);
  }
  process.env.PATH = `${bin}${delimiter}${PATH}`;
  process.env.FAKE_OPENCODE_RUN = join(FIXTURES, "opencode-subagent-run.jsonl");
});
afterAll(() => {
  process.env.PATH = PATH;
  rmSync(bin, { recursive: true, force: true });
});

async function score(exports: string) {
  process.env.FAKE_OPENCODE_EXPORTS = exports;
  const events: Record<string, unknown>[] = [];
  const { text, usage } = await opencodeRunner()({
    template: "$ARGUMENTS", args: "batch.json", workDir: bin, model: "m", effort: null, onEvent: (l) => events.push(JSON.parse(l)),
  });
  return { text, usage, leaks: readsOutside(events, "C:\\ROOT\\repo", "C:\\ROOT") };
}

test("an opencode subagent's reads are checked and its tokens counted", async () => {
  expect(await score(FIXTURES)).toEqual({
    text: "```json\n[]\n```",
    usage: { model: "m", costUsd: 0, tokensIn: 77169 + 6633, tokensOut: 339 + 221 },
    leaks: ["C:\\CHECKOUT\\.claude\\skills\\job-application-assistant\\01-candidate-profile.md"],
  });
}, 20_000);

test("an opencode subagent whose session cannot be read fails the read check and leaves usage unknown", async () => {
  expect(await score(bin)).toEqual({
    text: "```json\n[]\n```",
    usage: { model: "m", costUsd: null, tokensIn: null, tokensOut: null },
    leaks: ["subagent session ses_child: opencode did not give its reads, so they could not be checked"],
  });
}, 20_000);
