// What setup_apply.ts does to the profile files so an agent writes data, not prose files: it fills the placeholders that
// hold facts (name, contact, education, experience, skills, languages) from structured fields, strips the template's
// instruction comments, leaves out what the user skipped, and flags words in a draft that the CV text does not support.
//
// Every function here is pure: text in, text out. A placeholder is a token like [YOUR_EMAIL] outside backticks.
export type Education = { degree: string; years: string; institution: string; topics?: string; thesis?: string };
export type Experience = { title: string; company: string; start: string; end: string; location?: string; bullets: string[] };
export type Language = { language: string; level: string; notes?: string };

// Each field says what to write; a field left out is left as the template has it, and null or an empty list leaves the
// fact out (the line goes) instead of keeping a placeholder or guessing.
export type Facts = Partial<{
  name: string;
  firstName: string;
  lastName: string;
  email: string | null;
  phone: string | null;
  linkedin: string | null;
  github: string | null;
  headline: string | null;
  status: string;
  constraints: string | null;
  cvLanguage: string;
  workAuthorization: string;
  // Hours or start-date limits of a permit, each naming its country, or "none".
  permitLimits: string;
  languages: Language[];
  education: Education[];
  experience: Experience[];
  skills: Partial<Record<"primary" | "secondary" | "domain" | "tools" | "lacking", string[]>>;
  // A list section by its heading ("Awards", "Deal-breakers"): its items as bullets, or [] to leave the section out.
  sections: Record<string, string[]>;
  // Any other placeholder by its name without brackets (YOUR_DIRECT_EXPERIENCE_DOMAINS), or null to leave its line out.
  tokens: Record<string, string | null>;
  // What the user skipped. "behavioral" leaves out the traits, strengths, growth areas and energy lines.
  skipped: string[];
  // Words in a draft that the user confirmed are true although the CV text does not say them.
  confirmed: string[];
}>;

// The answers that fill placeholders beside the facts.
export type FromAnswers = { cvLocation?: string | null; careerGoals?: string[] };

const BEHAVIORAL = ["TRAIT_1", "TRAIT_2", "YOUR_STRENGTHS", "YOUR_GROWTH_AREAS", "YOUR_IDEAL_ENVIRONMENT", "YOUR_ENERGIZING_TASKS", "YOUR_DRAINING_TASKS"];

const joined = (list: string[] | undefined) => (list === undefined ? undefined : list.length ? list.join(", ") : null);

// Placeholder name (no brackets) to what it becomes: a string, null to leave its line out, absent to leave it alone.
export function tokenValues(f: Facts, a: FromAnswers = {}): Map<string, string | null> {
  const t = new Map<string, string | null>();
  const set = (names: string[], v: string | null | undefined) => {
    if (v !== undefined) for (const n of names) t.set(n, v === "" ? null : v);
  };
  if (f.name) {
    const words = f.name.trim().split(/\s+/);
    set(["YOUR_NAME"], f.name.trim());
    set(["FIRST_NAME"], f.firstName ?? (words.length > 1 ? words.slice(0, -1).join(" ") : words[0]));
    set(["LAST_NAME"], f.lastName ?? (words.length > 1 ? words.at(-1) : ""));
  }
  set(["YOUR_EMAIL"], f.email);
  set(["YOUR_PHONE"], f.phone);
  set(["YOUR_LINKEDIN_URL"], f.linkedin);
  set(["YOUR_GITHUB_URL"], f.github);
  set(["YOUR_LINKEDIN_HEADLINE"], f.headline);
  set(["YOUR_EMPLOYMENT_STATUS"], f.status);
  set(["YOUR_COMMUTE_CONSTRAINTS", "YOUR_COMMUTE_OR_LOCATION_CONSTRAINTS"], f.constraints);
  set(["YOUR_CV_LANGUAGE"], f.cvLanguage);
  set(["YOUR_WORK_AUTHORIZATION"], f.workAuthorization);
  // A citizen has no permit limits: when every entry says so and nothing else was given, the answer is "none".
  const citizen = f.workAuthorization !== undefined && f.workAuthorization.split(";").every((e) => /\bcitizen\b/i.test(e) && !/requires? sponsorship/i.test(e));
  set(["YOUR_PERMIT_TIMING_LIMITS"], f.permitLimits ?? (citizen ? "none" : undefined));
  const where = a.cvLocation;
  if (where !== undefined) {
    set(["YOUR_ADDRESS"], where);
    const parts = (where ?? "").split(",").map((s) => s.trim()).filter(Boolean);
    if (parts.length) set(["YOUR_CITY"], parts[0]);
    if (parts.length > 1) set(["YOUR_COUNTRY"], parts.at(-1));
  }
  const s = f.skills ?? {};
  set(["YOUR_PRIMARY_SKILLS"], joined(s.primary));
  set(["YOUR_SECONDARY_SKILLS"], joined(s.secondary));
  set(["YOUR_DOMAIN_EXPERTISE"], joined(s.domain));
  set(["YOUR_TOOLS_AND_SOFTWARE"], joined(s.tools));
  set(["SKILLS_YOU_LACK"], joined(s.lacking));
  if (a.careerGoals) [1, 2, 3].forEach((n) => set([`YOUR_CAREER_GOAL_${n}`], a.careerGoals![n - 1] ?? null));
  if (f.skipped?.includes("behavioral")) for (const n of BEHAVIORAL) t.set(n, null);
  for (const [name, v] of Object.entries(f.tokens ?? {})) t.set(name, v === "" ? null : v);
  return t;
}

// Comments the templates carry for the person filling them in ("<!-- SETUP: ... -->", "<!-- List your degrees -->"). A
// comment a tool manages stays: /add-template's ACTIVE-TEMPLATE block.
export function stripSetupComments(text: string): string {
  const keep = (c: string) => /ACTIVE-TEMPLATE/.test(c);
  return text
    .replace(/^[ \t]*<!--[\s\S]*?-->[ \t]*\r?\n/gm, (c) => (keep(c) ? c : ""))
    .replace(/[ \t]*<!--[\s\S]*?-->/g, (c) => (keep(c) ? c : ""));
}

const TOKEN = /(?<!\\[A-Za-z]+)\[([A-Z][A-Z0-9_]+)\](?![A-Za-z0-9=])/g;
const LATEX_SPECIAL: Record<string, string> = { "\\": "\\textbackslash{}", "&": "\\&", "%": "\\%", $: "\\$", "#": "\\#", _: "\\_", "{": "\\{", "}": "\\}", "~": "\\textasciitilde{}", "^": "\\textasciicircum{}" };
const latexEscape = (v: string) => v.replace(/[\\&%$#_{}~^]/g, (c) => LATEX_SPECIAL[c]!);
// Tokens whose value is text in a document, so a LaTeX file needs it escaped; links and the email are left as they are.
const PLAIN_TEXT_TOKENS = new Set(["YOUR_NAME", "FIRST_NAME", "LAST_NAME", "YOUR_ADDRESS", "YOUR_PHONE", "YOUR_CITY", "YOUR_COUNTRY"]);
export const isLatexFile = (path: string) => /\.tex$/i.test(path) || /(05-cv-templates|06-cover-letter-templates)\.md$/i.test(path);

// The text outside backtick spans is where a token is a placeholder; a span quoting one is prose about it.
function outsideCode(line: string, change: (plain: string) => string): string {
  return line.split(/(`[^`\n]*`)/).map((part, i) => (i % 2 ? part : change(part))).join("");
}

// One line with its placeholders filled. Returns null when the line goes: a list item, a table row or a `**Label:**` line
// whose fact the user left out.
function fillLine(line: string, values: Map<string, string | null>, latex: boolean): string | null {
  let gone = false;
  const filled = outsideCode(line, (plain) => {
    let out = plain;
    for (const name of new Set([...plain.matchAll(TOKEN)].map((m) => m[1]!))) {
      if (!values.has(name)) continue;
      const v = values.get(name)!;
      if (v === null) {
        const tag = `\\[${name}\\]`;
        // LaTeX links the template pairs with other links: take out the one link, and the \\ that separated it.
        out = out.replace(new RegExp(`\\\\href\\{${tag}\\}\\{\\\\nolinkurl\\{${tag}\\}\\}(\\\\\\\\)?`), "").replace(/\\\\(?=\\end\{tabular\})/, "");
        out = out.replace(new RegExp(`\\s*\\|\\s*\\\\urlstyle\\{same\\}\\\\href\\{${tag}\\}\\{\\\\nolinkurl\\{${tag}\\}\\}`), "");
        out = out.replace(new RegExp(` \\([^()]*${tag}[^()]*\\)`), "");
        if (new RegExp(tag).test(out)) {
          if (/^\s*([-*] |\d+\. |\|)/.test(out) || new RegExp(`^\\s*\\*\\*[^*]+:\\*\\*\\s*"?${tag}"?\\s*$`).test(out)) gone = true;
          else out = out.replace(new RegExp(`"?${tag}"?`, "g"), "");
        }
      } else {
        out = out.replaceAll(`[${name}]`, latex && PLAIN_TEXT_TOKENS.has(name) ? latexEscape(v) : v);
      }
    }
    return out;
  });
  if (gone) return null;
  // An \extrainfo whose links were all taken out is empty: the line goes.
  return /\\extrainfo\{\\urlstyle\{same\}\\begin\{tabular\}\[t\]\{@\{\}c@\{\}\}\\end\{tabular\}\}/.test(filled) ? null : filled;
}

const HEADING = /^(#{1,6})\s+(.*?)\s*$/;
const hasToken = (line: string) => new RegExp(TOKEN.source).test(outsideCodeText(line));
const outsideCodeText = (line: string) => line.replace(/`[^`\n]*`/g, "");

// The lines of the section under the heading named `name` (any level): [start of body, end of body).
function sectionOf(lines: string[], name: string): { head: number; from: number; to: number; level: number } | null {
  const head = lines.findIndex((l) => {
    const m = HEADING.exec(l);
    return m !== null && m[2]!.toLowerCase().replace(/[^a-z0-9& ]/g, "") === name.toLowerCase().replace(/[^a-z0-9& ]/g, "");
  });
  if (head < 0) return null;
  const level = HEADING.exec(lines[head]!)![1]!.length;
  let to = lines.length;
  for (let i = head + 1; i < lines.length; i++) {
    const m = HEADING.exec(lines[i]!);
    if (m && m[1]!.length <= level) { to = i; break; }
  }
  return { head, from: head + 1, to, level };
}

// Replaces the placeholder lines of a section with `rendered`, at the place the first of them stood. [] with `drop`
// removes the section. False when the section is not there or holds no placeholder (a filled one is left as it is).
function replaceTemplate(lines: string[], name: string, rendered: string[], onlyLines: (l: string) => boolean = hasToken): boolean {
  const sec = sectionOf(lines, name);
  if (!sec) return false;
  const at = lines.slice(sec.from, sec.to).flatMap((l, i) => (onlyLines(l) ? [sec.from + i] : []));
  if (!at.length) return false;
  const kept = lines.slice(sec.from, sec.to).filter((l, i) => !at.includes(sec.from + i));
  lines.splice(sec.from, sec.to - sec.from, ...kept.slice(0, at[0]! - sec.from), ...rendered, ...kept.slice(at[0]! - sec.from));
  return true;
}

function dropSection(lines: string[], name: string): boolean {
  const sec = sectionOf(lines, name);
  if (!sec) return false;
  lines.splice(sec.head, sec.to - sec.head);
  return true;
}

// A table row for each item, with as many cells as the template row had.
function rows(template: string, items: string[][]): string[] {
  const indent = /^\s*/.exec(template)![0];
  const cells = template.trim().split("|").slice(1, -1).length;
  return items.map((item) => `${indent}| ${Array.from({ length: cells }, (_, i) => (item[i] ?? "").replace(/\|/g, "/")).join(" | ")} |`);
}

const TABLE_ROW = (l: string) => l.trimStart().startsWith("|") && hasToken(l);

function renderEducation(lines: string[], items: Education[], bullet: boolean): void {
  const sec = sectionOf(lines, "Education");
  const row = sec && lines.slice(sec.from, sec.to).find(TABLE_ROW);
  if (row) replaceTemplate(lines, "Education", rows(row, items.map((e) => [e.degree, e.years, e.institution, e.topics ?? ""])), TABLE_ROW);
  else if (bullet) {
    replaceTemplate(lines, "Education", items.flatMap((e) => [
      `- **${e.degree}** (${e.years}) - ${e.institution}`, ...(e.thesis ? [`  - Thesis: "${e.thesis}"`] : []), ...(e.topics ? [`  - Topics: ${e.topics}`] : []),
    ]));
  }
}

function renderExperience(lines: string[], items: Experience[]): void {
  const sec = sectionOf(lines, "Professional Experience");
  if (!sec) return;
  const heading = lines.slice(sec.from, sec.to).some((l) => /^###\s+\[/.test(l));
  const blocks = items.map((j) => (heading
    ? [`### ${j.title} - ${j.company} (${j.start} - ${j.end})`, ...(j.location ? [j.location] : []), ...j.bullets.map((b) => `- ${b}`), ""]
    : [`- **${j.title}** (${j.start} - ${j.end}) - **${j.company}**${j.location ? ` (${j.location})` : ""}`, ...j.bullets.map((b) => `  - ${b}`)]));
  replaceTemplate(lines, "Professional Experience", blocks.flat());
  // The template's sub-heading and its location line carry tokens too, so they were taken with the rest.
}

function renderLanguages(lines: string[], items: Language[]): void {
  const at = lines.findIndex((l) => TABLE_ROW(l) && /\[LANGUAGE\]/.test(l) && !/\bPROFICIENCY\]/.test(l));
  if (at >= 0) lines.splice(at, 1, ...rows(lines[at]!, items.map((l) => [l.language, l.level, l.notes ?? ""])));
}

// Leaves out a ### or ## heading whose body is empty: what is left when every line under it was a fact the user skipped.
function dropEmptySections(lines: string[]): string[] {
  const out = [...lines];
  for (let i = out.length - 1; i >= 0; i--) {
    const m = HEADING.exec(out[i]!);
    if (!m || m[1]!.length < 2) continue;
    const sec = sectionOf(out, m[2]!);
    if (sec && sec.head === i && out.slice(sec.from, sec.to).every((l) => !l.trim())) out.splice(sec.head, sec.to - sec.head);
  }
  return out;
}

const EXAMPLE_CV_MARKS: readonly (readonly [string, string])[] = [
  ["[First]", "[FIRST_NAME]"], ["[Last]", "[LAST_NAME]"], ["[Your Address, City, Country]", "[YOUR_ADDRESS]"], ["[+XX XXXXXXXXXX]", "[YOUR_PHONE]"],
  ["[your.email@example.com]", "[YOUR_EMAIL]"], ["[https://linkedin.com/in/your-profile]", "[YOUR_LINKEDIN_URL]"], ["[https://github.com/your-username]", "[YOUR_GITHUB_URL]"],
];

// The profile file at `path` with what the facts say filled in. The file's own line endings are kept.
export function fillProfile(path: string, text: string, facts: Facts, answers: FromAnswers = {}): string {
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  let lines = stripSetupComments(text).split(/\r?\n/);
  // The example CV marks its contact block in its own words; they are the same facts as the other files' tokens.
  if (/main_example\.tex$/i.test(path)) lines = lines.map((l) => EXAMPLE_CV_MARKS.reduce((out, [mark, token]) => out.replaceAll(mark, token), l));
  const latex = isLatexFile(path);
  const isClaude = /(^|\/)CLAUDE\.md$/i.test(path);
  const is01 = /01-candidate-profile\.md$/i.test(path);

  if (facts.languages?.length) renderLanguages(lines, facts.languages);
  if (facts.education?.length) renderEducation(lines, facts.education, isClaude);
  if (facts.experience?.length) renderExperience(lines, facts.experience);
  const s = facts.skills;
  if (s && isClaude) {
    const bullets = ([["Primary", s.primary], ["Secondary", s.secondary], ["Domain", s.domain], ["Software", s.tools]] as const)
      .flatMap(([label, v]) => (v?.length ? [`- **${label}:** ${v.join(", ")}`] : []));
    if (bullets.length) replaceTemplate(lines, "Technical Skills", bullets);
  } else if (s && is01) {
    const bullets = (v: string[] | undefined) => (v ?? []).map((x) => `- ${x}`);
    if (s.primary?.length || s.secondary?.length) replaceTemplate(lines, "Programming & ML", bullets([...(s.primary ?? []), ...(s.secondary ?? [])]));
    if (s.domain?.length) replaceTemplate(lines, "Domain Expertise", bullets(s.domain));
    if (s.tools?.length) replaceTemplate(lines, "Software & Tools", bullets(s.tools));
  }
  for (const [name, items] of Object.entries(facts.sections ?? {})) {
    if (items.length) replaceTemplate(lines, name, items.map((x) => `- ${x}`));
    else dropSection(lines, name);
  }

  const values = tokenValues(facts, answers);
  const out: string[] = [];
  let left = Object.values(facts.sections ?? {}).some((items) => !items.length);
  for (const line of lines) {
    const filled = values.size ? fillLine(line, values, latex) : line;
    if (filled === null) left = true;
    else out.push(filled);
  }
  // A heading with nothing left under it is a fact the user left out; one the template left empty stays.
  return (left ? dropEmptySections(out) : out).join(eol);
}

// Words in the claim lines of a profile text that the sources do not say. The claim lines are the bullets and table rows
// under the headings that state facts about the user. A word is a name (Dart, Flutter), an acronym, a number or a year;
// it is supported when a source holds a word that starts the same way (so "Built" matches "building"). What this cannot
// catch is a true word put in a false sentence ("worked in English at X" when the CV only lists English as a language).
export type Unsupported = { term: string; line: number; text: string };

const CLAIM_HEADINGS = /^(education|professional experience|independent projects|technical skills|certifications|publications|awards|programming & ml|domain expertise|software & tools|profile statement)/i;
const COMMON = new Set(["the", "and", "for", "with", "from", "this", "that", "english", "arabic", "saudi", "arabia", "riyadh", "present", "current", "bachelor", "master", "university", "college", "company", "january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"]);
const IRREGULAR_VERBS = new Set(["led", "built", "ran", "wrote", "drove", "won", "made", "took", "set", "cut", "taught", "sold", "kept", "grew", "began", "spoke", "chose", "got", "found", "gave", "held", "met", "put", "read", "saw", "sent", "spent", "wrote", "developing", "building", "leading", "managing", "analysing", "analyzing", "creating", "writing", "working"]);
const fold = (s: string) => s.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

export function unsupported(text: string, sources: string[], confirmed: string[] = []): Unsupported[] {
  const source = fold(sources.join("\n"));
  const words = new Set(source.match(/[a-z0-9+#.]+|[\u0600-\u06ff]+/g) ?? []);
  const stems = new Set([...words].map((w) => w.slice(0, 4)));
  const ok = new Set(confirmed.map(fold));
  const supported = (term: string) => {
    const t = fold(term);
    if (ok.has(t) || COMMON.has(t)) return true;
    if (/\d/.test(t)) return source.includes(t.replace(/[,.]$/, "")) || words.has(t);
    return words.has(t) || stems.has(t.slice(0, 4)) || source.includes(t);
  };
  const found: Unsupported[] = [];
  let inClaims = false;
  stripSetupComments(text).split(/\r?\n/).forEach((raw, i) => {
    const h = HEADING.exec(raw);
    if (h) { inClaims = CLAIM_HEADINGS.test(h[2]!); return; }
    if (!inClaims || !raw.trim() || hasToken(raw) || /^\s*\|[\s|:-]*\|\s*$/.test(raw)) return;
    // Table header words (Degree, Period) are the template's.
    if (/^\s*\|\s*(degree|language)\b/i.test(raw)) return;
    const body = raw.replace(/^\s*(?:[-*]\s+|\d+\.\s+|>\s*)/, "").replace(/\*\*[^*]+:\*\*/g, " ").replace(/`/g, "");
    // A bullet often starts with a verb ("Built", "Led"): that is style, not a claim.
    const lead = /^\s*([A-Za-z]+)/.exec(body)?.[1] ?? "";
    const startsWithVerb = /^[A-Z][a-z]+ed$/.test(lead) || IRREGULAR_VERBS.has(lead.toLowerCase());
    for (const term of new Set(body.match(/\b\d[\d,.]*%?|\b[A-Z][A-Za-z0-9+#.]*[A-Za-z0-9+#]|\b[a-z]+[A-Z][A-Za-z0-9]*/g) ?? [])) {
      if (startsWithVerb && term === lead) continue;
      if (term.length < 3 && !/\d/.test(term)) continue;
      if (!supported(term)) found.push({ term, line: i + 1, text: raw.trim() });
    }
  });
  return found;
}
