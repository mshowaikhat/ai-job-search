// What the Inbox can tell a user about a scoring run: how far the AI got, and what kind of failure stopped it.
import { expect, test } from "bun:test";
import { scoringProblem } from "../server/run.ts";
import { postingsOpened } from "../server/scoring/runtimes.ts";

test("each failure the runtimes report maps to the kind the Inbox words with its own next step", () => {
  expect(scoringProblem("opencode did not finish within 20 min and was stopped")).toBe("timeout");
  expect(scoringProblem("opencode is not installed")).toBe("not_installed");
  expect(scoringProblem("opencode waited over 2 min to retry the model provider, which answered: Rate limit exceeded")).toBe("limit");
  expect(scoringProblem("opencode: APIError (HTTP 429): too many requests")).toBe("limit");
  expect(scoringProblem("the answer is not a JSON array: sorry")).toBe("failed");
});

test("a posting counts as opened when either runtime's read tool opens a batch file", () => {
  const opencode = JSON.stringify({ type: "tool_use", part: { tool: "read", state: { input: { filePath: "C:\\Temp\\ksa-score-ab\\3.txt" } } } });
  const claude = JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", name: "Read", input: { file_path: "/tmp/ksa-score-ab/12.txt" } }] } });
  const batch = JSON.stringify({ type: "tool_use", part: { tool: "read", state: { input: { filePath: "/tmp/ksa-score-ab/batch.json" } } } });
  expect(postingsOpened(opencode)).toEqual(["C:\\Temp\\ksa-score-ab\\3.txt"]);
  expect(postingsOpened(claude)).toEqual(["/tmp/ksa-score-ab/12.txt"]);
  expect(postingsOpened(batch)).toEqual([]);
  expect(postingsOpened("null")).toEqual([]);
  expect(postingsOpened("not json")).toEqual([]);
});
