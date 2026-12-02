// Checks the Tailwind classes and literals in src/ that stylelint cannot see because they live in TSX.
// `bun scripts/lint_ui.ts` exits 1 and lists every finding.
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

export type LintRule = "physical-class" | "color-literal" | "palette-class" | "motion-class" | "monospace" | "keycap" | "english-name";
export type Finding = { file: string; line: number; rule: LintRule; text: string };

const SRC = join(import.meta.dir, "..", "src");
// The token stylesheets, where literal colours live, and the icon paths generated from Phosphor's files.
const TOKEN_FILES = ["styles/tokens.css", "styles/art.css"];
const GENERATED = "icon-paths.ts";
// Start of a class token: line start, whitespace, a quote or backtick, or the end of a variant (`md:`, `!`).
const B = "(?<=^|[\\s\"'`:!])";
const E = "(?=$|[\\s\"'`])";

const CHECKS: readonly { rule: LintRule; re: RegExp; why: string }[] = [
  {
    rule: "physical-class",
    re: new RegExp(
      `${B}-?(?:(?:scroll-)?[mp][lr]|left|right)-[^\\s"'\`]+${E}|${B}(?:border-[lr]|rounded-[lr]|rounded-[tb][lr])(?:-[^\\s"'\`]+)?${E}|${B}(?:text|float|clear)-(?:left|right)${E}`,
      "g",
    ),
    why: "use logical classes (ms-, me-, ps-, pe-, start-, end-, border-s, rounded-s, text-start)",
  },
  { rule: "color-literal", re: /#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?|hwb|oklch|oklab|lab|lch|color-mix)\(/g, why: "use a role token" },
  {
    rule: "palette-class",
    re: new RegExp(
      `${B}(?:bg|text|border|ring|outline|fill|stroke|from|via|to|shadow|accent|caret|decoration|divide|placeholder)-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose|white|black)(?:-\\d+)?(?:/\\d+)?${E}`,
      "g",
    ),
    why: "use a role token class (bg-card, text-muted)",
  },
  {
    rule: "motion-class",
    re: new RegExp(`${B}(?:ease-in|ease-linear|transition-all|scale-0|(?:duration|delay)-\\d+|animate-(?!none)[\\w-]+)${E}`, "g"),
    why: "use the DESIGN motion tokens: ease-out, duration-(--dur-*), no transition-all, no scale-0",
  },
  { rule: "monospace", re: new RegExp(`${B}font-mono${E}|\\bmonospace\\b`, "g"), why: "no monospace in the UI" },
  { rule: "keycap", re: /<kbd\b/g, why: "no advertised shortcuts" },
  // ui-sdk names a date picker's button and calendar in English ("Choose date") unless told otherwise, and a screen
  // reader says that name on an Arabic page instead of the button's own text.
  { rule: "english-name", re: /<DatePicker(?:Trigger|Content)\b(?![^>]*aria-label)/g, why: "give it an aria-label in the page's language" },
];

export function lintSource(file: string, text: string): Finding[] {
  const findings: Finding[] = [];
  const lines = text.split("\n");
  for (const { rule, re } of CHECKS) {
    if (rule === "color-literal" && TOKEN_FILES.some((f) => file.replaceAll("\\", "/").endsWith(f))) continue;
    lines.forEach((line, i) => {
      for (const m of line.matchAll(re)) findings.push({ file, line: i + 1, rule, text: m[0] });
    });
  }
  return findings;
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((d) =>
    d.isDirectory() ? sourceFiles(join(dir, d.name)) : /\.(tsx?|css)$/.test(d.name) && !d.name.endsWith(".d.ts") && d.name !== GENERATED ? [join(dir, d.name)] : [],
  );
}

export function lintTree(dir = SRC): Finding[] {
  return sourceFiles(dir).flatMap((f) => lintSource(relative(dir, f), readFileSync(f, "utf8")));
}

if (import.meta.main) {
  const findings = lintTree();
  for (const f of findings) {
    console.log(`src/${f.file.replaceAll("\\", "/")}:${f.line}  ${f.rule}  ${f.text}  (${CHECKS.find((c) => c.rule === f.rule)!.why})`);
  }
  console.log(`lint_ui: ${findings.length} findings`);
  process.exit(findings.length ? 1 : 0);
}
