import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseClaudeHelp, parseOpencodeModels } from "../scripts/models.ts";

const fixture = (name: string) => readFileSync(join(import.meta.dir, "fixtures", "models", name), "utf8");

test("opencode models are listed with their names, their price and the effort levels they take", () => {
  expect(parseOpencodeModels(fixture("opencode-models-verbose.txt"))).toEqual([
    { id: "opencode/beam-free", name: "Beam Free", free: true, efforts: ["low", "medium", "high", "xhigh", "max"] },
    { id: "opencode/big-pickle", name: "Big Pickle", free: true, efforts: [] },
    { id: "google-vertex/claude-sonnet-5-5@default", name: "Claude Sonnet 5.5", free: false, efforts: ["low", "medium", "high", "xhigh", "max"] },
  ]);
});

test("Windows line endings do not hide any opencode model", () => {
  const crlf = fixture("opencode-models-verbose.txt").replace(/\r?\n/g, "\r\n");
  expect(parseOpencodeModels(crlf).map((m) => m.id)).toHaveLength(3);
});

test("Claude's aliases, named for people, and effort levels come from its help, and none is free", () => {
  const efforts = ["low", "medium", "high", "xhigh", "max"];
  expect(parseClaudeHelp(fixture("claude-help.txt"))).toEqual([
    { id: "fable", name: "Claude Fable", free: false, efforts },
    { id: "opus", name: "Claude Opus", free: false, efforts },
    { id: "sonnet", name: "Claude Sonnet", free: false, efforts },
    // Not quoted in the help, which gives examples only; Claude Code accepts it.
    { id: "haiku", name: "Claude Haiku", free: false, efforts },
  ]);
});

test("a help text without the options lists nothing", () => {
  expect(parseClaudeHelp("Usage: claude [options]")).toEqual([]);
});
