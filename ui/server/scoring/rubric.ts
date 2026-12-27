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

// A placeholder of the profile templates: [DOMAIN_1], [LEVEL, e.g. "C2"]. A link's text is not one.
const PLACEHOLDER = /\[([A-Z][A-Z0-9_]+)(?:,[^\]\n]*)?\](?!\()/g;
const placeholderNames = (text: string) => [...text.matchAll(PLACEHOLDER)].map((m) => m[1]!);

// `md` without what the person never filled in, so the AI does not read "[DOMAIN_1]" as a fact about them. Only names
// that `template` holds count: brackets the person wrote stay. A line with nothing else to say goes, and so does a
// heading, a "**Label:**" or a table header left with nothing under it.
export function withoutPlaceholders(md: string, template: string): string {
  const names = new Set(placeholderNames(template));
  const kept = md.split("\n").flatMap((line) => {
    if (!placeholderNames(line).some((n) => names.has(n))) return [line];
    const rest = line.replace(PLACEHOLDER, (whole, name: string) => (names.has(name) ? "" : whole)).replace(/ ?\(\s*\)/g, "").trimEnd();
    // What is left past the list mark, the label ("- **Security**:") and the template's own "[optional]".
    const says = rest.replace(/^\s*(?:[-*]|\d+\.)\s+/, "").replace(/^(?:\*\*)?[^:*]+(?:\*\*)?:(?:\*\*)?/, "").replace(/\[[a-z]+\]/g, "");
    return /[\p{L}\p{N}]/u.test(says) ? [rest] : [];
  });
  const level = (l: string) => /^(#{1,6}) /.exec(l)?.[1]!.length ?? 0;
  for (let i = kept.length - 1; i >= 0; i--) {
    const line = kept[i]!;
    const next = kept.slice(i + 1).find((l) => l.trim());
    const nextLevel = next === undefined ? 1 : level(next);
    const emptyHeading = level(line) > 1 && (next === undefined || (nextLevel > 0 && nextLevel <= level(line)));
    const emptyLabel = /^\*\*[^*]+:\*\*\s*$/.test(line) && !kept[i + 1]?.trim();
    const emptyTable = line.startsWith("|") && /^\|[\s|:-]+\|\s*$/.test(kept[i + 1] ?? "") && !kept[i + 2]?.startsWith("|");
    if (emptyHeading || emptyLabel) kept.splice(i, 1);
    else if (emptyTable) kept.splice(i, 2);
  }
  return kept.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

export type Rubric = { text: string; hash: string; path: string };

export function buildRubric(repo: string): Rubric {
  const lf = (path: string) => readFileSync(path, "utf8").replace(/\r\n/g, "\n");
  const read = (path: string) => {
    const template = join(repo, path);
    return withoutPlaceholders(plain(lf(userCopy(repo, path))), existsSync(template) ? lf(template) : "");
  };
  const text = [RULES, "# Candidate profile", read(PROFILE_FILE), "# Evaluation framework", frameworkSections(read(FRAMEWORK_FILE))].join("\n\n") + "\n";
  const path = join(repo, "profile", ".cache", "rubric.md");
  if (!existsSync(path) || readFileSync(path, "utf8") !== text) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  }
  return { text, hash: createHash("sha256").update(text).digest("hex").slice(0, 16), path };
}
