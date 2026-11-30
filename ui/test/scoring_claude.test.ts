import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseClaude } from "../server/scoring/runtimes.ts";
import { parseAnswer } from "../server/scoring/score.ts";

// Trimmed from a live `bun run score:check --runtime claude --model haiku --lang ar`
// run: the init event, then two result events. The first is the interim reply
// while the posting-scorer subagent ran in the background; the last is the answer.
const FIXTURE = join(import.meta.dir, "fixtures", "scoring", "claude-stream.jsonl");
const lines = readFileSync(FIXTURE, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
const JOBS = JSON.parse(readFileSync(join(import.meta.dir, "fixtures", "scoring", "jobs.json"), "utf8")) as { url: string }[];

test("the answer is claude's last result event, with model, cost and tokens across every model", () => {
  const { text, usage } = parseClaude(lines);
  expect(lines.filter((l) => l.type === "result")).toHaveLength(2);
  expect(usage).toEqual({ model: "claude-haiku-5-5, claude-sonnet-5-5", costUsd: 0.05132499, tokensIn: 265146, tokensOut: 8703 });
  const results = parseAnswer(text, JOBS.map((j) => `url:${j.url}`), "ar");
  expect(results.map((r) => r.status)).toEqual(["scored", "scored", "scored"]);
});

test("a claude run that stopped with an error is a failure", () => {
  expect(() => parseClaude([{ type: "result", subtype: "error_max_budget_usd", is_error: true }])).toThrow("error_max_budget_usd");
  expect(() => parseClaude([{ type: "system", subtype: "init", model: "x" }])).toThrow("claude gave no result event");
});
