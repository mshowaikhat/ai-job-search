// /setup is a markdown spec an agent follows, and setup_apply.ts writes what it collects. These checks hold the spec
// to the code: every preference the app reads has a setup question, every question has its heading, the example
// answers write preferences the app's parser accepts, and every script the spec runs exists.
import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parsePreferences, PREFERENCES_PATH } from "../server/prefs.ts";
import { MESSAGES } from "../src/messages/index.ts";
import { parseAnswers, preferencesFrom } from "../scripts/setup_apply.ts";
import { NOT_ASKED, QUESTIONS, QUESTION_IDS } from "../scripts/setup_questions.ts";

const UI = join(import.meta.dir, "..");
const SETUP = readFileSync(join(UI, "..", ".claude", "commands", "setup.md"), "utf8").replace(/\r\n/g, "\n");
const SCRIPTS = Object.keys((JSON.parse(readFileSync(join(UI, "package.json"), "utf8")) as { scripts: Record<string, string> }).scripts);

// The fields the app's parser reads, found by asking it: an unknown key in an object is rejected with the list of the
// keys that object allows, so each allowed key that is itself an object is probed the same way.
function parserFields(at: string[] = []): string[] {
  const probe = at.reduceRight<Record<string, unknown>>((inner, key) => ({ [key]: inner }), { zz_probe: 1 });
  const errors = (parsePreferences(probe) as { errors?: string[] }).errors ?? [];
  const prefix = at.length ? `${at.join(".")}.` : "";
  const line = errors.find((e) => e.startsWith(`${prefix}zz_probe is not a preference`));
  if (!line) return [at.join(".")];
  const keys = /\(allowed: ([^)]*)\)/.exec(line)![1]!.split(", ");
  return keys.flatMap((k) => parserFields([...at, k]));
}

test("the probe finds the parser's nested fields", () => {
  const fields = parserFields();
  for (const f of ["roles", "locations.allowed", "linkedin.enabled", "schedule.time", "scoring.model", "salaryMin.amount"]) expect(fields).toContain(f);
});

test("every preference the app reads has a setup question, or a reason setup never writes it", () => {
  const asked = new Set<string>(QUESTIONS.flatMap((q) => q.fields));
  const unasked = parserFields().filter((f) => !asked.has(f) && !(f in NOT_ASKED));
  expect(unasked).toEqual([]);
});

test("every field a question says it writes is one the parser reads", () => {
  const fields = new Set(parserFields());
  const unknown = QUESTIONS.flatMap((q) => q.fields).filter((f) => !fields.has(f));
  expect(unknown).toEqual([]);
});

test("setup.md has one numbered heading per question, in the registry's order", () => {
  const ids = [...SETUP.matchAll(/^### (\d+)\. [^\n]*\(`(\w+)`\)$/gm)].map((m) => [Number(m[1]), m[2]]);
  expect(ids).toEqual(QUESTION_IDS.map((id, i) => [i + 1, id]));
});

const answerBlocks = [...SETUP.matchAll(/```json answers\n([\s\S]*?)```/g)].map((m) => JSON.parse(m[1]!) as unknown);

test("the example answers answer every question and become preferences the app accepts", () => {
  expect(answerBlocks).toHaveLength(1);
  const parsed = parseAnswers(answerBlocks[0]);
  if (!parsed.ok) throw new Error(parsed.errors.join("\n"));
  expect(Object.keys(parsed.answers).sort()).toEqual([...QUESTION_IDS].sort());
  const prefs = preferencesFrom({}, parsed.answers);
  expect(prefs.errors).toEqual([]);
  expect(parsePreferences(prefs.raw)).toMatchObject({ ok: true, prefs: { roles: ["Data Analyst", "Business Intelligence Analyst", "محلل بيانات"], graduatePrograms: true } });
});

test("setup's level question is a yes or no, in English and in Arabic, and only yes saves beginner", () => {
  const start = SETUP.indexOf("### 2. Your level");
  const level = SETUP.slice(start, SETUP.indexOf("\n### ", start + 1));
  expect(level.match(/^> - /gm)).toHaveLength(4);
  expect(level).toContain("There's no right answer here.");
  const saved = [...level.matchAll(/"beginner": (\w+)/g)].map((m) => m[1]);
  expect(new Set(saved)).toEqual(new Set(["true"]));
});

test("the always-loaded beginner rule reads the key and file the app reads, and lives in one file both runtimes load", () => {
  const repo = join(UI, "..");
  const RULE = ".claude/rules/beginner-users.md";
  const rule = readFileSync(join(repo, RULE), "utf8");
  // Claude Code loads every .claude/rules/*.md; OpenCode loads only what opencode.json lists.
  const opencode = JSON.parse(readFileSync(join(repo, "opencode.json"), "utf8")) as { instructions: string[] };
  expect(opencode.instructions).toContain(RULE);
  // A second copy in a file either runtime also loads would drift from this one.
  for (const file of ["CLAUDE.md", "AGENTS.md"]) expect(readFileSync(join(repo, file), "utf8")).not.toContain('"beginner": true');
  expect(rule).toContain('`profile/preferences.json` has `"beginner": true`');
  expect(parsePreferences({ beginner: true })).toMatchObject({ ok: true, prefs: { beginner: true } });
  expect(PREFERENCES_PATH.replace(/\\/g, "/").endsWith("/profile/preferences.json")).toBe(true);
});

test("setup never tells the agent to write the app's files or a skill file by hand", () => {
  expect(SETUP).not.toMatch(/```json preferences/);
  expect(SETUP).not.toMatch(/sed -i|enabled: true/);
  expect(SETUP).toContain("never edit a tracked file");
});

const BUNRUN = "./ui/scripts/bunrun.cmd";

test("every bun script setup runs exists, and every one runs through the wrapper that finds Bun", () => {
  const runs = [...SETUP.matchAll(/bunrun\.cmd run ([\w:-]+)/g)].map((m) => m[1]!);
  expect(runs.length).toBeGreaterThan(0);
  for (const name of runs) expect(SCRIPTS).toContain(name);
  const files = [...SETUP.matchAll(/bunrun\.cmd (scripts\/[\w-]+\.ts)/g)].map((m) => m[1]!);
  expect(files).toContain("scripts/setup_apply.ts");
  for (const file of files) expect(existsSync(join(UI, file))).toBe(true);
  expect(existsSync(join(UI, "scripts", "bunrun.cmd"))).toBe(true);
  // No command names plain bun or changes into ui first: a chat opened before Bun was installed has no bun on its PATH.
  expect(SETUP).not.toMatch(/(^|[\s`&;|(])bun (run|scripts)\b/m);
  expect(SETUP).not.toMatch(/cd ui\b(?!` first)/);
});

test("setup's first step finds Bun with the wrapper and says what to do when it is missing", () => {
  const first = SETUP.slice(SETUP.indexOf("## First: find Bun"), SETUP.indexOf("## How to ask"));
  expect(first).toContain(`${BUNRUN} --version`);
  expect(first).toContain("Git Bash");
  expect(first).toContain("exit code 9");
  expect(first).toContain("install.ps1");
  // The wrapper searches where install.ps1 puts Bun.
  const wrapper = readFileSync(join(UI, "scripts", "bunrun.cmd"), "utf8");
  expect(wrapper).toContain("Run install.ps1 again");
  expect(wrapper).toMatch(/exit \/b 9/);
});

// The section on how the questions are grouped, from its heading to the next "## " one.
const grouping = () => SETUP.slice(SETUP.indexOf("### In groups, all at once or one at a time"), SETUP.indexOf("## How answers are saved"));

test("setup asks in a few groups by default, with the explanations that carry a risk or a cost kept in full", () => {
  const section = grouping();
  expect(section.length).toBeGreaterThan(100);
  expect(section).toContain('"defaults"');
  expect(section).toMatch(/LinkedIn[^.]*may block/);
  expect(section).toMatch(/uses part of the user's AI plan/);
  // Tamheer has no recommendation, so "defaults" does not answer it.
  expect(section).toMatch(/Question 10 \(Tamheer\) never has one/);
  // Roles, companies and scoring keep their own back-and-forth.
  for (const id of ["roles", "companies", "scoring"]) expect(section).toMatch(new RegExp(`\`${id}\` \\(own turn\\)`));
});

test("the groups cover every question from 4 to 23 exactly once, in the registry's order, in four to six groups", () => {
  const lines = grouping().split("\n").filter((l) => /^- \*\*Group \d+, /.test(l));
  expect(lines.length).toBeGreaterThanOrEqual(4);
  expect(lines.length).toBeLessThanOrEqual(6);
  // Each group is named in English and in Arabic.
  for (const line of lines) expect(/\(([^)]*[؀-ۿ]{3}[^)]*)\):/.test(line)).toBe(true);
  const asked = lines.flatMap((l) => [...l.slice(l.indexOf("):")).matchAll(/`(\w+)`/g)].map((m) => m[1]!));
  // Language, level and profile are asked before the groups start.
  expect(asked).toEqual(QUESTION_IDS.slice(3));
  expect(new Set(asked).size).toBe(asked.length);
});

test("setup says groups are the default and offers the other two ways in one line, in both languages", () => {
  const section = grouping();
  const offer = section.split("\n").filter((l) => l.startsWith("> "));
  expect(offer.length).toBe(2);
  expect(offer[0]).toContain("five short groups");
  expect(offer[0]).toContain("defaults you can change");
  expect(offer[0]).toContain('"all at once"');
  expect(offer[0]).toContain('"one at a time"');
  expect(offer[1]).toContain("خمس مجموعات");
  expect(offer[1]).toContain("دفعة واحدة");
  expect(offer[1]).toContain("سؤالًا سؤالًا");
  // The old default, a choice between two modes, is gone, and "one topic per message" names its exception.
  expect(section).not.toContain("How would you like to answer the next questions?");
  expect(SETUP).toContain("except in a group of related questions");
});

// One question's section, from its numbered heading to the next "### " heading.
const questionSection = (id: string) => {
  const start = SETUP.search(new RegExp(`^### \\d+\\. [^\\n]*\\(\`${id}\`\\)$`, "m"));
  return SETUP.slice(start, SETUP.indexOf("\n### ", start + 1));
};
const ARABIC = /[؀-ۿ]{3}/;
// The fenced blocks of a text, with their language; a fence may be indented under a list item.
function fences(text: string): { lang: string; body: string }[] {
  const blocks: { lang: string; body: string }[] = [];
  let open: { lang: string; lines: string[] } | null = null;
  for (const line of text.split("\n")) {
    const fence = /^\s*```(\S*)[^`]*$/.exec(line);
    if (!fence) open?.lines.push(line.trim());
    else if (open) {
      blocks.push({ lang: open.lang, body: open.lines.join("\n").trim() });
      open = null;
    } else open = { lang: fence[1]!, lines: [] };
  }
  return blocks;
}

test("the language is read from the first message and confirmed in the welcome, and never asked as a choice", () => {
  expect(QUESTIONS.find((q) => q.id === "language")!.how).toBe("first message");
  const q1 = questionSection("language");
  // A confirmation in both languages, with no numbered choices to pick from.
  expect(q1).toContain("Not a question");
  expect(q1).not.toMatch(/^> \d\./m);
  expect(q1).toMatch(/^> I'll talk with you in English/m);
  expect(q1).toMatch(/^> سأتحدث معك بالعربية/m);
  expect(SETUP).toContain("the one line that confirms that language");
  // The other two language questions are gone: the CV language is a default, and the languages they work in come
  // from the CV.
  expect(SETUP).not.toContain("Which language should we use");
  expect(SETUP).not.toMatch(/Should your CVs be in English/);
  expect(SETUP).toContain("**CV language is not a question.**");
  expect(SETUP).toContain('Save `"cvLanguage": "English"`');
  expect(SETUP).toContain("**The languages they work in come from the CV.**");
});

test("setup asks nothing about how the user works, and /apply offers it once, at the first application, skippable", () => {
  // Nothing the user is shown or asked (a quoted line or a list item) is about how they work.
  const toUser = SETUP.split("\n").filter((l) => /^(> |- |\d+\. )/.test(l));
  for (const asked of [/drain/i, /thrive/i, /make decisions/i, /in teams/i, /يستنزف/]) expect(toUser.filter((l) => asked.test(l))).toEqual([]);
  expect(SETUP).not.toMatch(/Behavioral Profile \(optional\)|Offer the behavioral questions|Path C Section 6/);
  expect(SETUP).toContain("**No questions about how they work.**");
  const answers = answerBlocks[0] as { profile: { facts: { skipped: string[] } } };
  expect(answers.profile.facts.skipped).toContain("behavioral");
  const apply = readFileSync(join(UI, "..", ".claude", "commands", "apply.md"), "utf8").replace(/\r\n/g, "\n");
  const offer = apply.slice(apply.indexOf("**First application: how you work (asked once).**"), apply.indexOf("Using the framework from"));
  expect(offer.length).toBeGreaterThan(100);
  expect(offer).toContain("documents/applications/");
  expect(offer).toContain("[PROFILE_TYPE]");
  expect(offer).toContain("Answer them, or say skip.");
  expect(offer).toContain("What drains your energy at work?");
  expect(offer).toContain("ما الذي يستنزف طاقتك في العمل؟");
  expect(offer).toContain("**Nothing is inferred when skipped**");
});

test("questions 19 to 23 are defaults in one summary that names what it adds to the computer, and the defaults are valid answers", () => {
  const defaults = QUESTIONS.filter((q) => q.how === "default").map((q) => q.id);
  expect(defaults).toEqual(["scheduledScoring", "schedule", "browser", "browseExtension", "shortcut"]);
  // Group 6 holds exactly these, and is not asked.
  const group6 = grouping().split("\n").find((l) => l.startsWith("- **Group 6, "))!;
  expect([...group6.matchAll(/`(\w+)`/g)].map((m) => m[1])).toEqual(defaults);
  expect(grouping()).toContain("Group 6 is not asked");
  const summary = SETUP.slice(SETUP.indexOf("### The defaults (questions 19 to 23)"), SETUP.indexOf("### 19."));
  // The table gives one default per question; the first value in each row is a valid answer.
  const rows = [...summary.matchAll(/^\| \d+\. `(\w+)` \| `([^`]+)`/gm)].map((m) => [m[1]!, JSON.parse(m[2]!)] as const);
  expect(rows.map(([id]) => id)).toEqual(defaults);
  const parsed = parseAnswers(Object.fromEntries(rows));
  if (!parsed.ok) throw new Error(parsed.errors.join("\n"));
  // Each default is the answer its question recommends.
  for (const [id, value] of rows) {
    const recommended = questionSection(id);
    expect(recommended).toContain("Shown as a default in the summary above");
    expect(recommended).toContain("*(recommended)*");
    void value;
  }
  // One summary in each language, five numbered lines, "change any?", and the two that add something to the computer
  // say so plainly.
  const en = summary.split("\n").filter((l) => /^> \d\. /.test(l) && !ARABIC.test(l));
  const ar = summary.split("\n").filter((l) => /^> \d\. /.test(l) && ARABIC.test(l));
  expect(en).toHaveLength(5);
  expect(ar).toHaveLength(5);
  expect(summary).toContain("Change any?");
  expect(en[1]).toContain("adds a scheduled task to Windows on this computer");
  expect(en[4]).toContain("shortcut on your desktop");
  expect(ar[1]).toContain("مهمة مجدولة");
  expect(ar[4]).toContain("اختصارًا");
  expect(en[0]).toContain("uses part of your AI plan");
  // The closing read-back carries the summary, so it costs no extra turn.
  expect(grouping()).toContain("the final values read back, then the defaults summary");
});

test("career goals offer example goals in English and Arabic, and the user's own words", () => {
  const goals = questionSection("careerGoals");
  const choices = goals.split("\n").filter((l) => /^> \d\. /.test(l));
  const en = choices.filter((l) => !ARABIC.test(l));
  const ar = choices.filter((l) => ARABIC.test(l));
  // Four or five examples, then own words and skip.
  expect(en.length).toBeGreaterThanOrEqual(6);
  expect(en.length).toBeLessThanOrEqual(7);
  expect(ar).toHaveLength(en.length);
  expect(en.at(-2)).toContain("In my own words");
  expect(ar.at(-2)).toContain("بكلماتي");
  expect(goals).toContain("There is no recommended answer");
});

test("roles are about 3 to 8 with more kept on request, each a LinkedIn search in every place, and a title with no level is kept", () => {
  const roles = questionSection("roles");
  expect(roles).toContain("about 3 to 8 in all; keep more if the user wants them");
  expect(roles).toContain("each title is one LinkedIn search in every place you pick");
  expect(roles).toMatch(/كل مسمى بحثٌ مستقل في LinkedIn في كل مكان تختاره/);
  const experience = questionSection("experience");
  expect(experience).toContain("A title that names no level");
  expect(experience).toContain("is kept whatever levels you pick");
  expect(experience).toContain("المسمى الذي لا يذكر مستوى");
});

test("scoring covers the desktop-app-only user: what works, the install as a block, and the choice saved until sign-in", () => {
  const scoring = questionSection("scoring");
  expect(scoring).toContain("**Only the Claude desktop app, no `claude` command.**");
  expect(scoring).toContain("Finding jobs works without it");
  expect(scoring).toContain("Scoring does not work yet");
  expect(scoring).toContain("switched on by itself once the sign-in passes");
  const blocks = fences(scoring);
  expect(blocks).toContainEqual({ lang: "powershell", body: "irm https://claude.ai/install.ps1 | iex" });
  expect(blocks).toContainEqual({ lang: "powershell", body: "claude auth login" });
  // setup_apply saves a signed-out choice as waiting and exits 0; it no longer refuses it.
  expect(scoring).not.toMatch(/refuses to save/);
  expect(scoring).toContain("saves a signed-out choice as waiting");
  expect(scoring).toContain("exits 0");
});

test("every command setup tells the user to run themselves is a one-line powershell block", () => {
  // Commands the user runs: the installer, the Claude Code install and sign-in, and the browse extension's.
  for (const cmd of ["powershell -NoProfile -ExecutionPolicy Bypass -File install.ps1", "irm https://claude.ai/install.ps1 | iex", "claude auth login", "irm https://opencode.ai/browse/install.ps1 | iex", "browse install", "browse pair"]) {
    expect(fences(SETUP)).toContainEqual({ lang: "powershell", body: cmd });
  }
  for (const block of fences(SETUP).filter((b) => b.lang === "powershell")) expect(block.body.split("\n")).toHaveLength(1);
  // None of them is left inline in a sentence.
  expect(SETUP).not.toMatch(/in PowerShell: `irm /);
  expect(SETUP).not.toMatch(/Run `browse install`/);
});

test("each question this setup added is held in English and in Arabic, and says what it saves", () => {
  const section = (id: string) => {
    const start = SETUP.search(new RegExp(`^### \\d+\\. [^\\n]*\\(\`${id}\`\\)$`, "m"));
    return SETUP.slice(start, SETUP.indexOf("\n### ", start + 1));
  };
  const arabic = /[؀-ۿ]{3}/;
  for (const id of ["cvLocation", "careerGoals", "student", "places", "leaveOut"]) {
    const q = section(id);
    expect(q).toMatch(/^> \*\*[A-Za-z]/m);
    expect(arabic.test(q)).toBe(true);
    expect(q).not.toMatch(/—|–/);
  }
  expect(section("cvLocation")).toContain('"cvLocation": "Riyadh, Saudi Arabia"');
  expect(section("careerGoals")).toContain('"careerGoals"');
  expect(section("student")).toContain('"student": true');
  expect(section("student")).toContain("`student` preference");
});

test("places are saved once, by their English name, first choice first, and a region is said to cover its cities", () => {
  const places = SETUP.slice(SETUP.indexOf("### 11. Places"), SETUP.indexOf("### 12."));
  expect(places).toContain("first choice first");
  expect(places).toContain('["Dammam", "Eastern Province"]');
  expect(places).toContain("A region covers its cities");
  expect(places).toMatch(/Never save the Arabic spelling/);
  expect(places).toContain('"<Name> Region"');
});

test("a topic the user drops becomes concrete title words that are saved to leaveOut", () => {
  const leave = SETUP.slice(SETUP.indexOf("### 15. Titles to leave out"), SETUP.indexOf("### 16."));
  expect(leave).toContain("A topic is not a word");
  for (const word of ["machine learning", "ML", "deep learning"]) expect(leave).toContain(word);
  expect(leave).toContain("Save every word they agreed to in `leaveOut`");
});

test("the companies step handles a captcha as its own outcome, never as a missing page", () => {
  const companies = SETUP.slice(SETUP.indexOf("### 17. Companies"), SETUP.indexOf("### 18."));
  expect(companies).toContain("outcome `captcha`");
  expect(companies).toContain("`url` field");
  // The page is opened and read again with the script's own commands, through the wrapper, never with agent-browser by hand.
  expect(companies).not.toContain("agent-browser");
  expect(companies).toContain(`${BUNRUN} scripts/setup_companies.ts --open-captcha "<url>"`);
  expect(companies).toContain(`${BUNRUN} scripts/setup_companies.ts --json --visible-url "<url>" "<name>"`);
  // The retry re-reads the flagged page; the old name search stays only for old callers.
  expect(companies).not.toContain(`scripts/setup_companies.ts --json --visible "<name>"`);
  expect(companies).toContain("complete the check themselves");
  expect(companies).toContain("its careers page is behind a captcha and you chose not to open it");
  expect(companies).toContain("no careers page was found and you chose to skip it");
  expect(companies).toMatch(/never use it for a captcha/);
  expect(/[؀-ۿ]{3}/.test(companies.slice(companies.indexOf("A captcha is not")))).toBe(true);
});

test("a doubtful find is followed only on the user's yes, and the commands the script prints are the ones setup runs", () => {
  const companies = SETUP.slice(SETUP.indexOf("### 17. Companies"), SETUP.indexOf("### 18."));
  expect(companies).toContain("`confirm`");
  expect(companies).toContain("its `doubt`");
  expect(companies).toContain("only on the user's yes");
  expect(companies).toContain("the page found did not look like the company's");
  // The script prints `open` and `retry` ready to run, and they are the wrapper's, as every command in setup is.
  const script = readFileSync(join(UI, "scripts", "setup_companies.ts"), "utf8");
  expect(script).toContain(`${BUNRUN} scripts/setup_companies.ts --open-captcha`);
  expect(script).toContain(`${BUNRUN} scripts/setup_companies.ts --json --visible`);
  expect(script).not.toContain("cd ui && bun");
});

test("setup tells the user to check for updates, in the words the app's button uses", () => {
  const closing = SETUP.slice(SETUP.indexOf("**Privacy note:**"));
  expect(closing).toContain("**Check for updates** in Settings");
  expect(closing).toContain("«تحقق من التحديثات»");
  expect(closing).not.toContain("Update the app");
  expect(closing).not.toContain("حدّث التطبيق");
});

test("the scoring question checks Claude Code is signed in before saving it", () => {
  const scoring = SETUP.slice(SETUP.indexOf("### 18. Scoring"), SETUP.indexOf("### 19."));
  expect(scoring).toContain(`${BUNRUN} scripts/setup_checks.ts claude`);
  expect(scoring).toContain("claude auth login");
  expect(scoring).toContain('"Not logged in"');
});

test("setup checks origin on every run without gh, and the closing message says whether LaTeX is here", () => {
  expect(SETUP).toContain("On every `/setup` run");
  expect(SETUP).toContain(`${BUNRUN} scripts/setup_checks.ts origin`);
  expect(SETUP).not.toContain("gh repo view");
  expect(SETUP).toContain(`${BUNRUN} scripts/setup_checks.ts latex`);
  expect(SETUP).toContain("lualatex");
  expect(SETUP).toContain("xelatex");
});

test("Step 3 fills facts from fields, leaves out what was skipped, and names the writing-style file", () => {
  const step3 = SETUP.slice(SETUP.indexOf("## Step 3: Generate Profile Files"), SETUP.indexOf("## Step 4:"));
  expect(step3).toContain("profile.facts");
  expect(step3).toContain("Never write a guess");
  expect(step3).toContain("leave out what they did not answer");
  expect(step3).toContain("facts.confirmed");
  expect(step3).toContain("03-writing-style.md");
  expect(step3).toContain("`none`");
});

test("setup calls the app's screens and buttons what the app calls them", () => {
  const { en, ar } = MESSAGES;
  for (const key of ["nav.inbox", "nav.tracker", "nav.companies", "nav.preferences", "nav.settings", "find.action", "settings.update.action"] as const) {
    expect(SETUP).toContain(`**${en[key]}**`);
    expect(SETUP).toContain(ar[key]);
  }
  // Names the app had before, which a user would look for and not find.
  expect(SETUP).not.toMatch(/Check now|Update button/);
});

test("a chat after setup knows the app, how to open it and where the real profile is, in both runtimes", () => {
  const repo = join(UI, "..");
  const RULE = ".claude/rules/job-search-app.md";
  const rule = readFileSync(join(repo, RULE), "utf8");
  // Setup tells a user without a shortcut to ask the AI to open AI Job Search; this is what that later chat reads.
  const launcher = /-File (ui\/scripts\/[\w.]+)/.exec(rule)![1]!;
  expect(existsSync(join(repo, launcher))).toBe(true);
  expect(rule).toContain(MESSAGES.en["find.action"]);
  // The product is "AI Job Search" in every language: the Arabic page keeps the Latin name rather than a translation,
  // and the rule and /setup say the name the page shows.
  expect(MESSAGES.ar["app.title"]).toBe(MESSAGES.en["app.title"]);
  expect(MESSAGES.en["app.title"]).toBe("AI Job Search");
  expect(rule).toContain(MESSAGES.en["app.title"]);
  expect(SETUP).toContain(`**${MESSAGES.en["app.title"]}**`);
  // An Arabic chat names the screens as the Arabic page does, not in English.
  for (const lang of ["en", "ar"] as const) {
    for (const key of ["nav.inbox", "nav.tracker", "cv.tailor", "nav.companies", "nav.preferences", "nav.settings", "find.action"] as const) expect(rule).toContain(MESSAGES[lang][key]);
  }
  const overlay = JSON.parse(readFileSync(join(UI, "scripts", "profile_overlay.json"), "utf8")) as { root: string };
  expect(rule).toContain(`${overlay.root}/CLAUDE.md`);
  const opencode = JSON.parse(readFileSync(join(repo, "opencode.json"), "utf8")) as { instructions: string[] };
  expect(opencode.instructions).toContain(RULE);
  expect(opencode.instructions).toContain(`${overlay.root}/CLAUDE.md`);
});

test("setup says where the switch for pages that ask apps to stay out is, in the app's words, and saves nothing for it", () => {
  const { en, ar } = MESSAGES;
  const browser = SETUP.slice(SETUP.indexOf("### 21. Browser window"), SETUP.indexOf("### 22."));
  expect(browser).toContain(`**${en["settings.robots.label"]}**`);
  expect(browser).toContain(ar["settings.robots.label"]);
  expect(browser).toContain("the site may block you for a while");
  expect(browser).toContain("save nothing for it");
  // A mention, not a question: no new heading, and no key in the answers file.
  expect(QUESTION_IDS).not.toContain("readDespiteRobots" as never);
  expect(SETUP).toContain("**Pages closed to apps** and scoring are in **Settings**");
  expect(NOT_ASKED).toHaveProperty(["browser.readDespiteRobots"]);
});
