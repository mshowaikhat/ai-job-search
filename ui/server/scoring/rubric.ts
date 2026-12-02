// The scoring rubric: rules.md, the candidate profile, and the parts of the evaluation framework /rank's rubric is
// made from. Code builds it from the user's own copies, with no AI, and it is the system prompt of every scoring call:
// the same bytes until the profile changes, so the calls share a cacheable prefix. It is kept, for reading, at
// profile/.cache/rubric.md, and that file is written only when the text changes.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const SKILL = join(".claude", "skills", "job-application-assistant");
export const PROFILE_FILE = join(SKILL, "01-candidate-profile.md");
export const FRAMEWORK_FILE = join(SKILL, "04-job-evaluation.md");
const RULES = readFileSync(join(import.meta.dir, "rules.md"), "utf8").trim();

// The framework's sections a triage score needs. The eligibility gate asks the user questions, and the salary
// benchmark, output format, company research and calling advice belong to /apply, so they stay out, as in /rank.
const KEEP = /^(Language Gate|Scoring Dimensions|Weighting|Thresholds)\b/;
const DROP = /Salary Benchmark/;

// The user's copy of a tracked profile file: profile/<path> once the overlay made one, else the tracked file.
const userCopy = (repo: string, path: string) => (existsSync(join(repo, "profile", path)) ? join(repo, "profile", path) : join(repo, path));

const plain = (md: string) => md.replace(/^---\n[\s\S]*?\n---\n/, "").replace(/<!--[\s\S]*?-->/g, "").replace(/\n{3,}/g, "\n\n").trim();

// The `## ` sections whose title KEEP matches, less any `### ` part DROP matches.
export function frameworkSections(md: string): string {
  const sections = plain(md.replace(/\r\n/g, "\n")).split(/\n(?=## )/);
  return sections
    .filter((s) => s.startsWith("## ") && KEEP.test(s.slice(3)))
    .map((s) => s.split(/\n(?=### )/).filter((part) => !(part.startsWith("### ") && DROP.test(part.split("\n")[0]!))).join("\n").trim())
    .join("\n\n");
}

export type Rubric = { text: string; hash: string; path: string };

export function buildRubric(repo: string): Rubric {
  const read = (path: string) => readFileSync(userCopy(repo, path), "utf8").replace(/\r\n/g, "\n");
  const text = [RULES, "# Candidate profile", plain(read(PROFILE_FILE)), "# Evaluation framework", frameworkSections(read(FRAMEWORK_FILE))].join("\n\n") + "\n";
  const path = join(repo, "profile", ".cache", "rubric.md");
  if (!existsSync(path) || readFileSync(path, "utf8") !== text) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  }
  return { text, hash: createHash("sha256").update(text).digest("hex").slice(0, 16), path };
}
