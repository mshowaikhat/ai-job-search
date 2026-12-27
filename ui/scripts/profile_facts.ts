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
  // A list section by its heading ("Awards", "Deal-breakers"): its items as bullets, or [] to leave the section out while it is unfilled.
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

const headingKey = (s: string) => s.toLowerCase().replace(/[^a-z0-9& ]/g, "").trim();

// The lines of the section under the heading named `name` (any level): [start of body, end of body).
function sectionOf(lines: string[], name: string): { head: number; from: number; to: number; level: number } | null {
  const head = lines.findIndex((l) => {
    const m = HEADING.exec(l);
    return m !== null && headingKey(m[2]!) === headingKey(name);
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

// A LaTeX `\section{...}` block named `name`, or one whose title ends with it ("Honors and Awards" for "Awards"), with
// the `%` banner above it: [start, end). The banner and blank lines before the next section belong to that section.
const LATEX_SECTION = /^\s*\\section\*?\{([^}]*)\}/;
const isLatexComment = (l: string) => /^\s*%/.test(l);
function latexSectionOf(lines: string[], name: string): { start: number; from: number; to: number } | null {
  const key = headingKey(name);
  const head = lines.findIndex((l) => {
    const m = LATEX_SECTION.exec(l);
    return m !== null && (headingKey(m[1]!) === key || headingKey(m[1]!).endsWith(` ${key}`));
  });
  if (head < 0) return null;
  let to = lines.findIndex((l, i) => i > head && (LATEX_SECTION.test(l) || /^\s*\\end\{document\}/.test(l)));
  if (to < 0) to = lines.length;
  while (to > head + 1 && (!lines[to - 1]!.trim() || isLatexComment(lines[to - 1]!))) to--;
  let start = head;
  for (let i = head - 1; i >= 0 && (!lines[i]!.trim() || isLatexComment(lines[i]!)); i--) if (isLatexComment(lines[i]!)) start = i;
  // One blank line is left between the sections on either side.
  if (start > 0 && !lines[start - 1]!.trim() && to < lines.length && !lines[to]!.trim()) start--;
  return { start, from: head + 1, to };
}

// The section named `name` in a profile file: its heading's block in Markdown, its \section block in LaTeX.
function blockOf(lines: string[], name: string, latex: boolean): { start: number; from: number; to: number } | null {
  if (latex) return latexSectionOf(lines, name);
  const sec = sectionOf(lines, name);
  return sec && { start: sec.head, from: sec.from, to: sec.to };
}

// The template's own example text in a LaTeX file ("[Author(s)]", "[Year]"), not an option such as [11pt] or [mobile].
const LATEX_PLACEHOLDER = /(?<![\\A-Za-z])\[[A-Z][^\]\n]*\]/;
const OPTIONAL_SECTIONS = ["Independent Projects", "Certifications", "Publications", "Awards", "References"];

// Whether a section holds nothing of the user's: every list item in it is still the template's placeholder, or, with no
// list, it is empty.
function isUnfilled(body: string[], latex: boolean): boolean {
  const isItem = latex ? (l: string) => /^\s*\\item\b/.test(l) : (l: string) => /^\s*([-*] |\d+\. |\|)/.test(l) && !/^\s*\|[\s|:-]*\|\s*$/.test(l);
  const placeholder = latex ? (l: string) => LATEX_PLACEHOLDER.test(l) || hasToken(l) : hasToken;
  const items = body.filter(isItem);
  return items.length ? items.every(placeholder) : body.every((l) => !l.trim());
}

// Leaves out an optional section (projects, certifications, publications, awards, references) whose every list item
// is still the template's placeholder: the user gave none, and setup is past the point where a draft could add them.
function dropUnfilled(lines: string[], latex: boolean): void {
  for (const name of OPTIONAL_SECTIONS) {
    const sec = blockOf(lines, name, latex);
    if (!sec) continue;
    const body = lines.slice(sec.from, sec.to);
    if (body.some((l) => l.trim()) && isUnfilled(body, latex)) lines.splice(sec.start, sec.to - sec.start);
  }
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
  const at = lines.findIndex((l) => TABLE_ROW(l) && /\[LANGUAGE\]/.test(l));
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

// The profile file at `path` with what the facts say filled in. The file's own line endings are kept. `final` says no
// draft will come after this one (it is the draft, or setup is finishing): an optional section the user gave nothing
// for is then left out instead of keeping its placeholders.
export function fillProfile(path: string, text: string, facts: Facts, answers: FromAnswers = {}, { final = false } = {}): string {
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  let lines = stripSetupComments(text).split(/\r?\n/);
  // The example CV marks its contact block in its own words; they are the same facts as the other files' tokens.
  if (/main_example\.tex$/i.test(path)) lines = lines.map((l) => EXAMPLE_CV_MARKS.reduce((out, [mark, token]) => out.replaceAll(mark, token), l));
  const latex = isLatexFile(path);
  // A LaTeX document's sections are \section blocks. The CV and cover letter guides are Markdown about LaTeX: their
  // headings are the guide's, never the user's lists.
  const document = /\.tex$/i.test(path);
  const guide = latex && !document;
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
    if (s.primary?.length || s.secondary?.length) {
      // Copies made before the heading was "Core Skills" still say "Programming & ML", which fits few people.
      const old = sectionOf(lines, "Programming & ML");
      if (!sectionOf(lines, "Core Skills") && old && lines.slice(old.from, old.to).some(hasToken)) lines[old.head] = `${"#".repeat(old.level)} Core Skills`;
      replaceTemplate(lines, "Core Skills", bullets([...(s.primary ?? []), ...(s.secondary ?? [])]));
    }
    if (s.domain?.length) replaceTemplate(lines, "Domain Expertise", bullets(s.domain));
    if (s.tools?.length) replaceTemplate(lines, "Software & Tools", bullets(s.tools));
  }
  for (const [name, items] of Object.entries(guide ? {} : facts.sections ?? {})) {
    // A LaTeX section with items keeps its block for /apply to write; one with none goes whole.
    // One the user has filled stays: "none" in the facts says what the CV held, not what was added since.
    if (items.length) {
      if (!document) replaceTemplate(lines, name, items.map((x) => `- ${x}`));
      continue;
    }
    const sec = blockOf(lines, name, document);
    if (sec && isUnfilled(lines.slice(sec.from, sec.to), document)) lines.splice(sec.start, sec.to - sec.start);
  }

  const values = tokenValues(facts, answers);
  const out: string[] = [];
  let left = Object.values(facts.sections ?? {}).some((items) => !items.length);
  for (const line of lines) {
    const filled = values.size ? fillLine(line, values, latex) : line;
    if (filled === null) left = true;
    else out.push(filled);
  }
  if (final && !guide) dropUnfilled(out, document);
  // A heading with nothing left under it is a fact the user left out; one the template left empty stays.
  return (left ? dropEmptySections(out) : out).join(eol);
}

// Words in the claim lines of a profile text that the sources do not say. The claim lines are the bullets and table rows
// under the headings that state facts about the user. A word is a name (Dart, Flutter), an acronym, a number or a year;
// it is supported when a source holds a word that starts the same way (so "Built" matches "building"). What this cannot
// catch is a true word put in a false sentence ("worked in English at X" when the CV only lists English as a language).
export type Unsupported = { term: string; line: number; text: string };

const CLAIM_HEADINGS = /^(education|professional experience|independent projects|technical skills|certifications|publications|awards|core skills|programming & ml|domain expertise|software & tools|profile statement)/i;
const COMMON = new Set(["the", "and", "for", "with", "from", "this", "that", "english", "arabic", "saudi", "arabia", "riyadh", "present", "current", "bachelor", "master", "university", "college", "company", "january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"]);
const IRREGULAR_VERBS = new Set(["led", "built", "ran", "wrote", "drove", "won", "made", "took", "set", "cut", "taught", "sold", "kept", "grew", "began", "spoke", "chose", "got", "found", "gave", "held", "met", "put", "read", "saw", "sent", "spent", "wrote", "developing", "building", "leading", "managing", "analysing", "analyzing", "creating", "writing", "working"]);
const fold = (s: string) => s.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

// `template` is the file as shipped: a line that reads exactly as it does there is the template's own words (a guide's
// advice, an example), not a claim the setup wrote.
export function unsupported(text: string, sources: string[], confirmed: string[] = [], template = ""): Unsupported[] {
  const shipped = new Set(stripSetupComments(template).split(/\r?\n/).map((l) => l.trim()).filter(Boolean));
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
    if (!inClaims || !raw.trim() || shipped.has(raw.trim()) || hasToken(raw) || /^\s*\|[\s|:-]*\|\s*$/.test(raw)) return;
    // Table header words (Degree, Period) are the template's.
    if (/^\s*\|\s*(degree|language)\b/i.test(raw)) return;
    // A field label that leads the line ("Thesis:", "Key topics:") names the field, it is not a claim.
    const body = raw.replace(/^\s*(?:[-*]\s+|\d+\.\s+|>\s*)/, "").replace(/^[A-Z][a-z]+(?: [a-z]+)?:\s/, " ").replace(/\*\*[^*]+:\*\*/g, " ").replace(/`/g, "");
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
