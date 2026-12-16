// The person's own profile (profile/.../01-candidate-profile.md, the file scoring and /apply read) as a CV, and the one
// way a tailored CV writes back to it: a fact they pressed Save on, as one line under its own heading.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PROFILE_FILE } from "../scoring/rubric.ts";
import type { Workspace } from "../workspace.ts";
import type { CvAsk } from "./ask.ts";
import { applyFact } from "./changes.ts";
import { cvFromText } from "./import.ts";
import { carryChoices, entryName, value, type Cv, type Entry, type Fact, type SectionKey } from "./model.ts";
import { CvChanged, loadProfileCv, saveProfileCv } from "./store.ts";

// /setup has not filled the profile in, so there is nothing to make a CV from.
export class NoProfile extends Error {}

const pathOf = (ws: Workspace) => join(ws.repo, "profile", PROFILE_FILE);
export const hashOf = (text: string) => createHash("sha256").update(text).digest("hex");
const TOKEN = /\[[A-Z][A-Z0-9_]{2,}[^\]]*\]/;

// Only the private copy counts. The file outside profile/ is the blank template.
export function readProfile(ws: Workspace): string {
  const path = pathOf(ws);
  const text = existsSync(path) ? readFileSync(path, "utf8") : "";
  if (!/^- \*\*Name:\*\*[ \t]*\S/m.test(text) || /^- \*\*Name:\*\*.*\[YOUR_NAME\]/m.test(text)) throw new NoProfile("the profile is not filled in");
  return text;
}

function writeProfile(ws: Workspace, text: string) {
  const path = pathOf(ws);
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, text);
  renameSync(tmp, path);
}

// The profile as a CV. The AI sorts it once, and again only when the profile was changed somewhere else.
export async function profileCv(ws: Workspace, ask: CvAsk): Promise<Cv> {
  const text = readProfile(ws);
  const kept = loadProfileCv(ws);
  const hash = hashOf(text);
  if (kept?.hash === hash) return kept.cv;
  const words = text
    .replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .split(/\r?\n/)
    .filter((l) => !TOKEN.test(l))
    .join("\n");
  const read = await cvFromText(ask, words);
  const cv = kept ? carryChoices(kept.cv, read) : read;
  saveProfileCv(ws, { hash, cv });
  return cv;
}

// ---------- Where a fact goes ----------

const HEADINGS: Record<SectionKey, string> = {
  experience: "Professional Experience", projects: "Independent Projects", leadership: "Leadership & Activities", volunteering: "Volunteering", education: "Education",
  skills: "Technical Skills", certifications: "Certifications", courses: "Courses & Training", awards: "Awards", publications: "Publications", languages: "Languages", interests: "Interests",
};
const CONTACT_LABEL = { name: "Name", headline: "Headline", email: "Email", phone: "Phone", location: "Location", links: "Link" } as const;

// One line of plain words: nothing that could end the line, open a comment or a heading, or add a table cell.
export const oneLine = (s: string) => s.replace(/<!--|-->/g, "").replace(/\s+/g, " ").replaceAll("|", "/").replace(/^[\s#>*-]+/, "").trim();

const levelOf = (line: string) => /^(#{1,6})\s/.exec(line)?.[1]!.length ?? 0;
const headingAt = (lines: string[], name: string) => lines.findIndex((l) => levelOf(l) > 0 && l.replace(/^#+\s*/, "").trim().toLowerCase() === name.toLowerCase());
// The line after the block a heading opens.
function endOf(lines: string[], at: number): number {
  const level = levelOf(lines[at]!);
  const next = lines.findIndex((l, i) => i > at && levelOf(l) > 0 && levelOf(l) <= level);
  return next < 0 ? lines.length : next;
}
// Just after the last line of a block that says something.
function tailOf(lines: string[], at: number, end: number): number {
  let i = end;
  while (i > at + 1 && !lines[i - 1]!.trim()) i--;
  return i;
}
// Whether a line of the profile is this entry's own.
function named(line: string, e: Entry, section: SectionKey): boolean {
  const l = line.toLowerCase();
  const first = entryName(section, e).split(", ")[0]!.toLowerCase();
  return Boolean(first) && l.includes(first) && (section !== "experience" || l.includes(value(e, "company").toLowerCase()));
}

export type Placed = { text: string; line: string; under: string };

// The profile's text with the fact in it, the line written, and what it is under; null when it has no safe place.
export function placeFact(text: string, cv: Cv, fact: Fact): Placed | null {
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const lines = text.split(/\r?\n/);
  const done = (line: string, under: string): Placed => ({ text: lines.join(eol), line: line.trim(), under });
  // Puts lines at the end of a section, which is made at the end of the file when the profile has none.
  const append = (section: SectionKey, added: string[], spaced = false): Placed => {
    const name = HEADINGS[section];
    const at = headingAt(lines, name);
    if (at < 0) {
      while (lines.length && !lines.at(-1)!.trim()) lines.pop();
      lines.push("", `## ${name}`, "", ...added, "");
    } else {
      const to = tailOf(lines, at, endOf(lines, at));
      // A list under a table needs the blank line too, or it reads as one more row.
      lines.splice(to, 0, ...(spaced || to === at + 1 || lines[to - 1]!.trimStart().startsWith("|") ? [""] : []), ...added);
    }
    return done(added.join("\n"), name);
  };

  if (fact.kind === "skill") {
    const line = `- ${oneLine(fact.skill)}`;
    const at = headingAt(lines, HEADINGS.skills);
    if (at < 0) return append("skills", [line]);
    const end = endOf(lines, at);
    const subs = lines.flatMap((l, i) => (i > at && i < end && levelOf(l) === 3 ? [{ i, name: l.replace(/^#+\s*/, "").trim() }] : []));
    const wanted = fact.category.trim().toLowerCase();
    const sub =
      subs.find((s) => s.name.toLowerCase() === wanted) ?? subs.find((s) => wanted && s.name.toLowerCase().includes(wanted)) ?? subs.find((s) => /tools/i.test(s.name)) ?? subs.at(-1);
    if (!sub) return append("skills", [line]);
    lines.splice(tailOf(lines, sub.i, endOf(lines, sub.i)), 0, line);
    return done(line, sub.name);
  }

  if (fact.kind === "contact") {
    const v = oneLine(fact.value);
    const label = fact.field === "links" ? (/linkedin\.com/i.test(v) ? "LinkedIn" : /github\.com/i.test(v) ? "GitHub" : "Link") : CONTACT_LABEL[fact.field];
    const line = `- **${label}:** ${v}`;
    const at = label === "Link" ? -1 : lines.findIndex((l) => l.startsWith(`- **${label}:**`));
    const identity = headingAt(lines, "Identity");
    if (at >= 0) lines[at] = line;
    else if (identity >= 0) {
      // Before the first heading inside Identity (work authorization, languages).
      const inner = lines.findIndex((l, i) => i > identity && levelOf(l) > 0);
      lines.splice(tailOf(lines, identity, inner < 0 ? lines.length : inner), 0, line);
    } else return null;
    return done(line, "Identity");
  }

  if (fact.kind === "entry") {
    const f = (k: keyof typeof fact.fields) => oneLine(fact.fields[k] ?? "");
    const body = oneLine(fact.text);
    if (fact.section === "experience") {
      const head = `### ${[f("title"), f("company")].filter(Boolean).join(" - ")}${f("dates") ? ` (${f("dates")})` : ""}`;
      return append("experience", [head, ...(f("location") ? [f("location")] : []), ...(body ? [`- ${body}`] : [])], true);
    }
    if (fact.section === "projects") {
      const about = [f("tech"), f("dates"), f("link")].filter(Boolean).join(", ");
      return append("projects", [`- **${f("name")}**${about ? ` (${about})` : ""}${body ? `: ${body}` : ""}`]);
    }
    if (fact.section === "languages" || fact.section === "education") {
      const row = fact.section === "languages" ? `| ${f("name")} | ${f("level")} | |` : `| ${f("degree")} | ${f("dates")} | ${f("school")} | ${body} |`;
      const at = headingAt(lines, HEADINGS[fact.section]);
      const last = at < 0 ? -1 : lines.findLastIndex((l, i) => i > at && i < endOf(lines, at) && l.trimStart().startsWith("|"));
      if (last >= 0) {
        lines.splice(last + 1, 0, row);
        return done(row, HEADINGS[fact.section]);
      }
    }
    const said = (Object.keys(fact.fields) as (keyof typeof fact.fields)[]).map(f).filter(Boolean).join(", ");
    return append(fact.section, [`- ${said}${body ? `: ${body}` : ""}`]);
  }

  const entry = cv[fact.section].find((e) => e.id === fact.id);
  if (!entry) return null;
  const at = headingAt(lines, HEADINGS[fact.section]);
  const end = at < 0 ? 0 : endOf(lines, at);
  const own = lines.findIndex((l, i) => i > at && i < end && named(l, entry, fact.section));

  if (fact.kind === "field") {
    // Only where the old words are there once, so nothing else on the line can change.
    const old = value(entry, fact.field);
    const next = oneLine(fact.value);
    const from = own < 0 ? "" : lines[own]!;
    if (!old || !next || from.split(old).length !== 2) return null;
    lines[own] = from.split(old).join(next);
    return done(lines[own]!, HEADINGS[fact.section]);
  }

  const words = oneLine(fact.text);
  if (own >= 0 && levelOf(lines[own]!) > 0) {
    const line = `- ${words}`;
    lines.splice(tailOf(lines, own, endOf(lines, own)), 0, line);
    return done(line, entryName(fact.section, entry));
  }
  if (own >= 0 && /^- /.test(lines[own]!)) {
    let to = own + 1;
    while (to < end && /^\s+\S/.test(lines[to]!)) to++;
    const line = `  - ${words}`;
    lines.splice(to, 0, line);
    return done(line, entryName(fact.section, entry));
  }
  return append(fact.section, [`- ${entryName(fact.section, entry)}: ${words}`]);
}

// Writes the fact into the profile, and into the CV kept from it, so the AI need not read the profile again. Refused when
// the profile is not the one that CV was read from.
export function saveFact(ws: Workspace, fact: Fact, id: string): { before: string; after: string; cv: Cv } {
  const before = readProfile(ws);
  const kept = loadProfileCv(ws);
  if (!kept || kept.hash !== hashOf(before)) throw new CvChanged("the profile was changed somewhere else");
  const placed = placeFact(before, kept.cv, fact);
  if (!placed) throw new CvChanged("the fact has no place in the profile any more");
  writeProfile(ws, placed.text);
  const after = hashOf(placed.text);
  saveProfileCv(ws, { hash: after, cv: applyFact(kept.cv, fact, id) });
  return { before, after, cv: kept.cv };
}

// Takes a saved fact back, unless the profile was changed since.
export function restoreProfile(ws: Workspace, { before, after, cv }: { before: string; after: string; cv: Cv }) {
  if (hashOf(readProfile(ws)) !== after) throw new CvChanged("the profile was changed since");
  writeProfile(ws, before);
  saveProfileCv(ws, { hash: hashOf(before), cv });
}
