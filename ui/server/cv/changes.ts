// What the chat, or a hand edit, may do to one job's CV, and the check that keeps anything unproven off it. Pure.
import { countTerm } from "./ats.ts";
import {
  applyIncludes, BULLET_SECTIONS, CONTACT, hasSkill, newId, PICK_SECTIONS, SECTIONS, sectionOf, value, type BulletSection, type Cv, type Entry, type Fact, type FieldKey, type Include,
  type MissingSkill, type PickSection, type SectionKey, type SkillGroup, type Tailored, type ToggleKey,
} from "./model.ts";

export type Op =
  | { do: "summary" | "headline"; text: string }
  | { do: "bullets"; section: BulletSection; id: string; bullets: string[] }
  | { do: "skills"; groups: SkillGroup[] }
  // Shows or hides an entry, or a whole section when `id` is empty. `remember` keeps the choice for later CVs.
  | { do: "choose"; section: ToggleKey; id: string; choice: Include; remember: boolean }
  | { do: "order"; section: BulletSection | PickSection; ids: string[] }
  | { do: "sections"; order: SectionKey[] };

export type Made = { cv: Cv; result: Tailored };

export const isBullets = (v: unknown): v is BulletSection => (BULLET_SECTIONS as readonly unknown[]).includes(v);
export const isPick = (v: unknown): v is PickSection => (PICK_SECTIONS as readonly unknown[]).includes(v);
export const isSection = (v: unknown): v is SectionKey => SECTIONS.some((s) => s.key === v);

const lower = (s: string) => s.trim().toLowerCase();
const same = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

// The choice on one entry, or on a section when there is no id.
export function choose(cv: Cv, section: ToggleKey, id: string, choice: Include): Cv {
  if (!id) {
    const { [section]: _, ...rest } = cv.sectionInclude;
    return { ...cv, sectionInclude: choice === "auto" ? rest : { ...rest, [section]: choice } };
  }
  if (section === "summary" || section === "headline") return cv;
  return {
    ...cv,
    [section]: cv[section].map((e) => {
      if (e.id !== id) return e;
      const { include: _, ...rest } = e;
      return choice === "auto" ? rest : { ...rest, include: choice };
    }),
  };
}

// One change. What names something the CV does not hold changes nothing, and the same CV comes back.
export function applyOp(made: Made, op: Op): Made {
  const { cv, result } = made;
  switch (op.do) {
    case "summary":
      return op.text === result.summary ? made : { cv, result: { ...result, summary: op.text } };
    case "headline":
      return op.text === (result.headline ?? cv.contact.headline) ? made : { cv, result: { ...result, headline: op.text } };
    case "bullets": {
      if (!cv[op.section].some((e) => e.id === op.id)) return made;
      // What is shown is what is edited: an entry "Always" put back is not in the AI's own answer.
      const shown = applyIncludes(cv, result)[op.section];
      const now = shown.find((x) => x.id === op.id);
      if (now && same(now.bullets, op.bullets)) return made;
      const list = now ? shown.map((x) => (x.id === op.id ? { ...x, bullets: op.bullets } : x)) : [...shown, { id: op.id, bullets: op.bullets }];
      return { cv, result: { ...result, [op.section]: list } };
    }
    case "skills":
      return JSON.stringify(op.groups) === JSON.stringify(result.skills) ? made : { cv, result: { ...result, skills: op.groups } };
    case "choose": {
      if (op.id && (op.section === "summary" || op.section === "headline" || !cv[op.section].some((e) => e.id === op.id))) return made;
      let next = choose(cv, op.section, op.id, op.choice);
      // Asking for an entry brings its section back too.
      if (op.id && op.choice === "always" && next.sectionInclude[op.section] === "never") next = choose(next, op.section, "", "auto");
      return JSON.stringify(next) === JSON.stringify(cv) ? made : { cv: next, result };
    }
    case "order": {
      const shown = applyIncludes(cv, result);
      const at = (id: string) => (op.ids.includes(id) ? op.ids.indexOf(id) : op.ids.length);
      if (isBullets(op.section)) {
        const list = shown[op.section].toSorted((a, b) => at(a.id) - at(b.id));
        return same(list.map((x) => x.id), shown[op.section].map((x) => x.id)) ? made : { cv, result: { ...result, [op.section]: list } };
      }
      const list = shown[op.section].toSorted((a, b) => at(a) - at(b));
      return same(list, shown[op.section]) ? made : { cv, result: { ...result, [op.section]: list } };
    }
    case "sections":
      return same(op.order, result.order ?? []) ? made : { cv, result: { ...result, order: op.order } };
  }
}

// A saved fact joins the CV kept from the profile.
export function applyFact(cv: Cv, fact: Fact, id = newId()): Cv {
  switch (fact.kind) {
    case "skill": {
      if (hasSkill(cv, fact.skill)) return cv;
      const group = cv.skills.find((g) => lower(value(g, "category")) === lower(fact.category));
      if (group) return { ...cv, skills: cv.skills.map((g) => (g === group ? { ...g, list: [...g.list, fact.skill] } : g)) };
      return { ...cv, skills: [...cv.skills, { id, fields: { category: fact.category || "Skills" }, list: [fact.skill] }] };
    }
    case "bullet":
      return { ...cv, [fact.section]: cv[fact.section].map((e) => (e.id === fact.id ? { ...e, list: [...e.list, fact.text] } : e)) };
    case "entry":
      return { ...cv, [fact.section]: [...cv[fact.section], { id, fields: fact.fields, list: fact.text && sectionOf(fact.section).list ? [fact.text] : [] } satisfies Entry] };
    case "contact":
      return { ...cv, contact: { ...cv.contact, [fact.field]: fact.field === "links" ? [cv.contact.links, fact.value].filter(Boolean).join(", ") : fact.value } };
    case "field":
      return { ...cv, [fact.section]: cv[fact.section].map((e) => (e.id === fact.id ? { ...e, fields: { ...e.fields, [fact.field]: fact.value } } : e)) };
  }
}

// The same fact on this job's CV, where it shows at once.
export function showFact({ cv, result }: Made, fact: Fact, id: string): Made {
  const next = applyFact(cv, fact, id);
  const shown = applyIncludes(cv, result);
  if (fact.kind === "skill") {
    if (result.skills.some((g) => g.items.some((s) => lower(s) === lower(fact.skill)))) return { cv: next, result };
    const group = result.skills.find((g) => lower(g.category) === lower(fact.category));
    const skills = group
      ? result.skills.map((g) => (g === group ? { ...g, items: [...g.items, fact.skill] } : g))
      : [...result.skills, { category: fact.category || "Skills", items: [fact.skill] }];
    return { cv: next, result: { ...result, skills } };
  }
  if (fact.kind === "bullet") {
    const now = shown[fact.section].find((x) => x.id === fact.id);
    return applyOp({ cv: next, result }, { do: "bullets", section: fact.section, id: fact.id, bullets: [...(now?.bullets ?? []), fact.text] });
  }
  if (fact.kind === "contact" && fact.field === "headline") return { cv: next, result: { ...result, headline: fact.value } };
  if (fact.kind === "entry" && isBullets(fact.section)) return { cv: next, result: { ...result, [fact.section]: [...shown[fact.section], { id, bullets: fact.text ? [fact.text] : [] }] } };
  if (fact.kind === "entry" && isPick(fact.section)) return { cv: next, result: { ...result, [fact.section]: [...shown[fact.section], id] } };
  return { cv: next, result };
}

// ---------- Nothing unproven ----------

const wordsOf = (cv: Cv): string => [...CONTACT.map((k) => cv.contact[k]), cv.summary, ...SECTIONS.flatMap((s) => cv[s.key].flatMap((e) => [...Object.values(e.fields), ...e.list]))].join("\n");

// What the job asks for that nothing in the profile mentions.
export function gapsOf({ cv, result }: Made): MissingSkill[] {
  const words = wordsOf(cv);
  return result.skillsAnalysis.missing.filter((m) => !countTerm(words, m.skill));
}

// Every word the CV may lean on: the profile's, what is on this CV already (the person's own edits are theirs), and the
// job's own title and company, which a summary may name.
export const provenText = ({ cv, result }: Made, job: { title: string; company: string }): string =>
  [
    wordsOf(cv),
    result.summary, result.headline ?? "", ...BULLET_SECTIONS.flatMap((k) => result[k].flatMap((x) => x.bullets)), ...result.skills.flatMap((g) => [g.category, ...g.items]),
    job.title, job.company,
  ].join("\n");

// The names, acronyms, numbers and job terms in `text` that nothing the person gave backs up.
export function unproven(text: string, proven: string, terms: readonly string[] = []): string[] {
  const out = new Set<string>();
  const known = (w: string) => countTerm(proven, w) > 0;
  for (const term of terms) if (countTerm(text, term) && !known(term)) out.add(term);
  for (const sentence of text.split(/(?<=[.!?:;])\s+|\n/)) {
    const words = sentence.match(/[\p{L}\p{N}][\p{L}\p{N}+#%./&'’-]*/gu) ?? [];
    words.forEach((raw, i) => {
      const w = raw.replace(/[./&'’-]+$/, "").replace(/['’]s$/, "");
      const number = /\d/.test(w);
      const name = /^\p{Lu}/u.test(w) && (i > 0 || /\p{Lu}/u.test(w.slice(1)));
      if (!w || !(number || name || /\p{Ll}\p{Lu}/u.test(w))) return;
      if (known(w) || (!number && w.split(/[-/&]/).every((part) => !part || known(part)))) return;
      if ([...out].some((t) => countTerm(t, w))) return;
      out.add(w);
    });
  }
  return [...out];
}

export type Checked = { ops: Op[]; facts: Fact[]; left: string[] };

// The AI's changes held to what is proven. A bullet or a skill with something new in it becomes a fact to ask about;
// a summary or headline with one is left out, and the reply says which words had nothing behind them.
export function checkOps(made: Made, ops: readonly Op[], proven: string, terms: readonly string[]): Checked {
  const out: Checked = { ops: [], facts: [], left: [] };
  for (const op of ops) {
    if (op.do === "summary" || op.do === "headline") {
      const found = unproven(op.text, proven, terms);
      if (found.length) out.left.push(...found);
      else out.ops.push(op);
    } else if (op.do === "bullets") {
      const fresh = op.bullets.filter((b) => unproven(b, proven, terms).length);
      for (const text of fresh) out.facts.push({ kind: "bullet", section: op.section, id: op.id, text });
      // With something new in it the entry stays as it is until the person answers, so a question never costs a line.
      if (!fresh.length) out.ops.push(op);
    } else if (op.do === "skills") {
      const has = (s: string) => countTerm(proven, s) > 0;
      for (const g of op.groups) for (const skill of g.items) if (!has(skill)) out.facts.push({ kind: "skill", category: g.category, skill });
      const groups = op.groups.map((g) => ({ ...g, items: g.items.filter(has) })).filter((g) => g.items.length);
      if (groups.length) out.ops.push({ ...op, groups });
    } else out.ops.push(op);
  }
  out.left = [...new Set(out.left)];
  return out;
}

export const fieldOf = (section: SectionKey, field: string): FieldKey | null => ((sectionOf(section).fields as readonly string[]).includes(field) ? (field as FieldKey) : null);
