// One failing fixture per PR-14 gate rule that ESLint, stylelint or lint_ui enforces, plus a clean run over src/.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ESLint } from "eslint";
import stylelint from "stylelint";
import { lintPython, lintPythonTree, lintSource, lintTree, type LintRule } from "../scripts/lint_ui.ts";

const UI = join(import.meta.dir, "..");

describe("eslint", () => {
  const eslint = new ESLint({ cwd: UI });
  const messages = async (code: string, file = "src/ui/Fixture.tsx") =>
    (await eslint.lintText(code, { filePath: join(UI, file) }))[0]!.messages.map((m) => m.message);

  const bad: [string, string, RegExp][] = [
    ["toLocaleString", "export const f = (n: number) => n.toLocaleString();", /src\/lib\/format\.ts/],
    ["toLocaleDateString", "export const f = (d: Date) => d.toLocaleDateString('ar-SA');", /src\/lib\/format\.ts/],
    ["bare Intl", "export const f = (n: number) => new Intl.NumberFormat('ar').format(n);", /Only src\/lib\/format\.ts/],
    ["style marginLeft", "export const A = () => <div style={{ marginLeft: 4 }} />;", /logical properties/],
    ["style left", "export const A = () => <div style={{ left: 0 }} />;", /logical properties/],
    ["style textAlign left", "export const A = () => <div style={{ textAlign: 'left' }} />;", /start\/end/],
    ["motion easeIn", "export const A = () => <M.div transition={{ ease: 'easeIn' }} />;", /ease-in/],
    ["motion inline bezier", "export const A = () => <M.div transition={{ ease: [0.4, 0, 1, 1] }} />;", /cubic-bezier/],
    ["motion literal duration", "export const A = () => <M.div transition={{ duration: 0.3 }} />;", /literal motion timing/],
    ["motion scale 0", "export const A = () => <M.div initial={{ scale: 0 }} />;", /scale from 0/],
    ["hard-coded text", "export const A = () => <p>Nothing here</p>;", /src\/messages/],
    ["button without a handler", "export const A = () => <button type=\"button\" />;", /dead buttons/],
    ["button with only a type=button", "export const A = () => <button type=\"button\" className=\"x\" />;", /dead buttons/],
    ["ui-sdk Button without a handler", "export const A = () => <Button className=\"x\" />;", /dead buttons/],
    ["form without onSubmit", "export const A = () => <form><button type=\"submit\" /></form>;", /onSubmit/],
    ["hard-coded Arabic text", "export const A = () => <p>لا شيء</p>;", /src\/messages/],
  ];
  for (const [name, code, expected] of bad) {
    test(`flags ${name}`, async () => {
      expect((await messages(code)).some((m) => expected.test(m))).toBe(true);
    });
  }

  test("a button with onClick and a submit button in a handled form pass", async () => {
    const code = "export const A = (f: () => void) => <form onSubmit={f}><button type=\"button\" onClick={f} /><button type=\"submit\" /></form>;";
    expect(await messages(code)).toEqual([]);
  });

  test("format.ts may use Intl", async () => {
    expect(await messages("export const f = (n: number) => new Intl.NumberFormat('en').format(n);", "src/lib/format.ts")).toEqual([]);
  });

  test("src/ is clean", async () => {
    const results = await eslint.lintFiles(["src"]);
    expect(results.flatMap((r) => r.messages.map((m) => `${r.filePath}:${m.line} ${m.message}`))).toEqual([]);
  });
});

describe("stylelint", () => {
  const rules = async (code: string, file = "src/styles/fixture.css") => {
    const { results } = await stylelint.lint({ code, codeFilename: join(UI, file), configFile: join(UI, "stylelint.config.js") });
    return results[0]!.warnings.map((w) => w.rule);
  };

  const bad: [string, string, string][] = [
    ["margin-left", "a { margin-left: 4px; }", "liberty/use-logical-spec"],
    ["left", "a { left: 0; }", "liberty/use-logical-spec"],
    ["text-align: right", "a { text-align: right; }", "liberty/use-logical-spec"],
    ["hex colour", "a { color: #fff; }", "color-no-hex"],
    ["oklch literal", "a { color: oklch(0.5 0.1 250); }", "function-disallowed-list"],
    ["ease-in", "a { transition: opacity var(--dur-fast) ease-in; }", "declaration-property-value-disallowed-list"],
    ["literal duration", "a { transition-duration: 200ms; }", "declaration-property-value-disallowed-list"],
    ["transition: all", "a { transition: all var(--dur-fast) var(--ease-out); }", "declaration-property-value-disallowed-list"],
    ["scale(0)", "a { transform: scale(0); }", "declaration-property-value-disallowed-list"],
    ["monospace", "a { font-family: ui-monospace, monospace; }", "declaration-property-value-disallowed-list"],
  ];
  for (const [name, code, rule] of bad) {
    test(`flags ${name}`, async () => {
      expect(await rules(code)).toContain(rule);
    });
  }

  test("tokens.css may hold colour and motion literals", async () => {
    expect(await rules(":root { --x: oklch(0.5 0.1 250); --d: 200ms; }", "src/styles/tokens.css")).toEqual([]);
  });

  test("a token-only rule passes", async () => {
    expect(await rules("a { color: var(--color-text); transition: opacity var(--dur-fast) var(--ease-out); margin-inline-start: 4px; }")).toEqual([]);
  });
});

describe("lint_ui", () => {
  const bad: [string, string, LintRule][] = [
    ["ml-", `<div className="ml-2" />`, "physical-class"],
    ["variant pr-", `<div className="md:pr-4" />`, "physical-class"],
    ["left-", `<div className="absolute left-0" />`, "physical-class"],
    ["text-left", `<div className="text-left" />`, "physical-class"],
    ["border-r", `<div className="border-r" />`, "physical-class"],
    ["rounded-tl", `<div className="rounded-tl-lg" />`, "physical-class"],
    ["hex in class", `<div className="bg-[#fff]" />`, "color-literal"],
    ["oklch in style", `<div style={{ color: "oklch(0.5 0.1 250)" }} />`, "color-literal"],
    ["palette class", `<div className="text-gray-500" />`, "palette-class"],
    ["ease-in class", `<div className="transition ease-in" />`, "motion-class"],
    ["transition-all", `<div className="transition-all" />`, "motion-class"],
    ["duration number", `<div className="duration-300" />`, "motion-class"],
    ["scale-0", `<div className="scale-0" />`, "motion-class"],
    ["font-mono", `<code className="font-mono" />`, "monospace"],
    ["kbd", `<kbd>K</kbd>`, "keycap"],
    ["unnamed date picker button", `<DatePickerTrigger className="link">{t("x")}</DatePickerTrigger>`, "english-name"],
  ];
  for (const [name, code, rule] of bad) {
    test(`flags ${name}`, () => {
      expect(lintSource("ui/Fixture.tsx", code).map((f) => f.rule)).toContain(rule);
    });
  }

  test("logical and token classes pass", () => {
    expect(lintSource("ui/Fixture.tsx", `<a className="ms-2 pe-4 start-0 border-s rounded-s-md text-start ease-out duration-(--dur-fast) bg-surface text-text-muted" />`)).toEqual([]);
  });

  test("src/ is clean", () => {
    expect(lintTree()).toEqual([]);
  });

  // The fixtures spell python as \x70ython so that this file does not trip the rule it tests.
  const commands = [
    `const PYTHON = process.platform === "win32" ? "\x70ython" : "\x70ython3";`,
    `Bun.spawnSync(["\x70ython", "-c", code], { windowsHide: true });`,
    `spawnSync('\x70ython3', args);`,
    `if (cmd[0] === "\x70ython.exe") return ok;`,
  ];
  for (const code of commands) {
    test(`flags the Python command in ${code}`, () => {
      expect(lintPython("server/fixture.ts", code).map((f) => f.rule)).toContain("python-command");
    });
  }

  test("python as a word, PYTHON from the finder, and the finder itself pass", () => {
    expect(lintPython("server/relevance.ts", `const WORDS = ["sre", "\x70ython", "java"];`)).toEqual([]);
    expect(lintPython("server/seen.ts", `Bun.spawn([PYTHON, tool], { windowsHide: true });`)).toEqual([]);
    expect(lintPython("server/python.ts", `return "\x70ython";`)).toEqual([]);
  });

  test("ui/ names no Python command outside server/python.ts", () => {
    expect(lintPythonTree()).toEqual([]);
  });
});

// WCAG 1.4.11: where a control's edge is its only cue, the edge is --edge, the token scripts/contrast.ts holds at 3:1.
// A rest-state rule that lightens a field's border again (to --line or --line-strong) brings back the faint outline.
describe("control edges", () => {
  const css = ["ui.css", "sheet.css", "inbox.css", "companies.css"].map((f) => readFileSync(join(UI, "src", "styles", f), "utf8")).join("\n");
  const rule = (selector: string) => css.match(new RegExp(`\\n\\s*${selector.replace(/\./g, "\\.")} \\{([^}]*)\\}`))?.[1] ?? "";

  for (const selector of [".input", ".select", ".choice-box", ".switch"]) {
    test(`${selector} is drawn with --edge`, () => {
      expect(rule(selector)).toMatch(/border: 1px solid var\(--edge\)/);
    });
  }

  test("no rest-state field rule lightens the edge", () => {
    const lighter = [...css.matchAll(/\n\s*([^{}\n]*\.(?:input|select)) \{([^}]*)\}/g)].filter(([, , body]) => /border(?:-color)?:[^;]*var\(--line(?:-strong)?\)/.test(body!));
    expect(lighter.map(([, selector]) => selector)).toEqual([]);
  });
});
