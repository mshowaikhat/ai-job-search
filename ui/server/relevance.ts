// The title gate: how close a job's title is to the roles the user looks for, decided in code from the title, the
// user's roles, career stages and left-out words. No AI. It runs on every stored job and again whenever those
// preferences change, so a job's tier always reflects the preferences now in effect.
//
//   on_target   the title holds one of the roles ("Cloud Engineer"), or a role's field and its kind of role
//               ("Cloud Infrastructure Engineer" for "Cloud Engineer").
//   maybe       only the kind of role near the user's fields ("Java Developer"), only the field ("Cloud Support
//               Associate"), or an entry programme with no track or a track near those fields ("Graduate
//               Development Program").
//   off_target  a left-out word, a career stage the user does not look for, a field far from the roles (sales,
//               marketing, media), or nothing of the roles at all.
import type { ExperienceLevel } from "./choices.ts";
import { containsPhrase, tokens } from "./text.ts";

export const TIERS = ["on_target", "maybe", "off_target"] as const;
export type Tier = (typeof TIERS)[number];

// Why a title got its tier, as a code the page words in its own language, and the term that decided it.
export type WhyCode =
  | "role" // on_target: the title holds this role
  | "field_and_kind" // on_target: the role's field (term) and its kind of role
  | "kind_only" // maybe: the kind of role (term) without the field
  | "field_only" // maybe: the field (term) without the kind of role
  | "programme" // maybe: an entry programme (term)
  | "no_roles" // maybe: the user named no roles, so nothing is judged
  | "left_out" // off_target: the title holds a left-out word (term)
  | "stage" // off_target: the title names a career stage (term) the user does not look for
  | "other_field" // off_target: a field far from the roles (term)
  | "no_match"; // off_target: nothing of the roles
export type Why = { code: WhyCode; term: string | null };
export type Relevance = { tier: Tier; why: Why };

export type RelevancePrefs = { roles: readonly string[]; experience: readonly ExperienceLevel[]; excludeTitleTerms: readonly string[] };

// Kinds of role. A role names its field with the rest of its words: "Site Reliability Engineer" is the field
// "site reliability" and the kind "engineer".
const KINDS = [
  "engineer", "developer", "programmer", "architect", "administrator", "analyst", "scientist", "consultant", "specialist",
  "technician", "designer", "tester", "sre", "مهندس", "مطور", "مبرمج", "محلل", "اخصائي", "اخصائيه", "فني", "مصمم", "مستشار",
];

// Words that name a career stage. Checked senior first, so "Associate Director" is senior.
const STAGES: readonly [ExperienceLevel, readonly string[]][] = [
  ["senior", ["senior", "sr", "lead", "principal", "staff", "head", "director", "manager", "chief", "vice president", "vp", "expert", "مدير", "رئيس", "خبير", "اول"]],
  ["intern", ["intern", "internship", "co op", "coop", "trainee", "apprentice", "apprenticeship", "متدرب", "تدريب", "تعاوني", "تمهير"]],
  ["entry", ["junior", "jr", "graduate", "graduates", "entry level", "fresh", "new grad", "associate", "خريج", "خريجين", "حديثي التخرج", "حديث التخرج", "مبتدئ"]],
  ["mid", ["mid level", "mid", "intermediate", "ii", "iii"]],
];

// Entry programmes whose title rarely names the track: kept as maybe so they are never lost.
const PROGRAMMES = [
  "graduate program", "graduate programme", "graduate development program", "graduate development programme", "development program",
  "trainee program", "internship", "intern", "co op", "coop", "summer internship", "تدريب تعاوني", "برنامج تطوير الخريجين",
  "برنامج الخريجين", "تمهير", "منتهي بالتوظيف",
];

// Fields far from any role the user named. They only set aside a title the roles did not already claim, so a user
// whose roles include "Sales Engineer" still gets it as on_target.
const OTHER_FIELDS = [
  "sales", "marketing", "media", "communications", "public relations", "account executive", "account management", "account manager",
  "customer service", "customer success", "customer care", "call center", "contact center", "recruiter", "recruitment", "talent acquisition",
  "human resources", "hr", "accountant", "accounting", "finance", "legal", "lawyer", "compliance", "procurement", "logistics",
  "warehouse", "driver", "cashier", "nurse", "nursing", "pharmacist", "physician", "doctor", "teacher", "receptionist", "secretary",
  "mechanical", "civil", "electrical", "chemical", "petroleum", "commissioning", "construction", "structural", "maintenance", "hvac",
  "piping", "instrumentation", "semiconductor", "portfolio", "billing", "collections", "underwriter", "merchandiser", "retail",
  "مبيعات", "تسويق", "محاسب", "محاسبه", "موارد بشريه", "خدمه العملاء", "مندوب",
];

const FILLER = new Set(["of", "and", "the", "for", "in", "to", "a", "an", "و"]);
const STAGE_WORDS = new Set(STAGES.flatMap(([, words]) => words.flatMap((w) => tokens(w))));

type Role = { phrase: string; field: string | null; kinds: string[] };

function parseRole(phrase: string): Role {
  const words = tokens(phrase);
  const kinds = words.filter((w) => KINDS.includes(w));
  const field = words.filter((w) => !KINDS.includes(w) && !STAGE_WORDS.has(w) && !FILLER.has(w)).join(" ");
  return { phrase, field: field || null, kinds };
}

const firstIn = (title: string, words: readonly string[]) => words.find((w) => containsPhrase(title, w)) ?? null;

// The career stage a title names, and the word that names it; null when it names none.
export function stageOf(title: string): { stage: ExperienceLevel; word: string } | null {
  for (const [stage, words] of STAGES) {
    const word = firstIn(title, words);
    if (word) return { stage, word };
  }
  return null;
}

// Words of software and IT work. When the user's own fields are among them, a title holding one sits near their
// roles: "Network Engineer" is worth a look for a cloud engineer, "Safety Engineer" is not.
const TECH = new Set([
  "software", "data", "it", "system", "systems", "network", "cyber", "cybersecurity", "security", "cloud", "devops", "platform", "backend",
  "web", "application", "applications", "integration", "qa", "test", "automation", "ai", "digital", "computer", "database", "infrastructure",
  "sre", "python", "java", "net", "sap", "erp", "oracle", "api", "programming", "technology", "tech", "برمجيات", "سحابه", "بيانات", "شبكات",
]);
// Kinds of role that are software work whatever the field.
const TECH_KINDS = ["developer", "programmer", "مطور", "مبرمج"];
// Words an entry programme's title uses beside the programme itself.
const PROGRAMME_WORDS = new Set([
  ...PROGRAMMES.flatMap((p) => tokens(p)), ...STAGE_WORDS, "training", "program", "programme", "summer", "trainee", "برنامج",
]);

// A programme role ("Graduate Development Program") names no role of its own: the programme rule covers it.
const isProgrammeOnly = (r: Role) => r.kinds.length === 0 && tokens(r.phrase).every((w) => PROGRAMME_WORDS.has(w) || FILLER.has(w));

// Builds the gate once per preferences; the returned function tiers one title.
export function titleGate(prefs: RelevancePrefs): (title: string) => Relevance {
  const roles = prefs.roles.map(parseRole).filter((r) => !isProgrammeOnly(r));
  const kinds = [...new Set(roles.flatMap((r) => r.kinds))];
  const fields = [...new Set(roles.flatMap((r) => (r.field ? [r.field] : [])))];
  const fieldWords = new Set(fields.flatMap((f) => f.split(" ")));
  const tech = [...fieldWords].some((w) => TECH.has(w));
  // A word of the title near the user's fields: one of their field words, or, for a software profile, any tech word.
  const near = (title: string) => tokens(title).some((w) => fieldWords.has(w) || (tech && TECH.has(w))) || (tech && !!firstIn(title, TECH_KINDS));
  const off = (code: WhyCode, term: string | null): Relevance => ({ tier: "off_target", why: { code, term } });
  const maybe = (code: WhyCode, term: string | null): Relevance => ({ tier: "maybe", why: { code, term } });
  return (title) => {
    const left = firstIn(title, prefs.excludeTitleTerms);
    if (left) return off("left_out", left);
    const stage = stageOf(title);
    if (stage && prefs.experience.length && !prefs.experience.includes(stage.stage)) return off("stage", stage.word);
    if (roles.length === 0) return maybe("no_roles", null);
    const role = roles.find((r) => containsPhrase(title, r.phrase));
    if (role) return { tier: "on_target", why: { code: "role", term: role.phrase } };
    const kind = firstIn(title, kinds);
    const field = fields.find((f) => containsPhrase(title, f)) ?? null;
    // A field and a kind of role from the same list ("Cloud" and "Engineer") make a role the user named in other words.
    if (field && kind) return { tier: "on_target", why: { code: "field_and_kind", term: field } };
    const other = firstIn(title, OTHER_FIELDS);
    if (other) return off("other_field", other);
    if (field) return maybe("field_only", field);
    // An entry programme is kept when it names no track ("Graduate Development Program") or a track near the user's
    // fields; one for another track ("Graphic Designer Internship") is not.
    const programme = firstIn(title, PROGRAMMES);
    const track = tokens(title).filter((w) => !PROGRAMME_WORDS.has(w) && !FILLER.has(w) && !/^\d+$/.test(w));
    if (programme && (track.length === 0 || near(title))) return maybe("programme", programme);
    // The user's kind of role in another field is worth a look only near their fields ("Network Engineer", not
    // "Safety Engineer").
    if (kind && near(title)) return maybe("kind_only", kind);
    return off("no_match", null);
  };
}

// The words a page or log uses for a reason, in English.
export function whyText({ code, term }: Why): string {
  switch (code) {
    case "role": return `Matches your role "${term}"`;
    case "field_and_kind": return `${term} role of the kind you look for`;
    case "kind_only": return `A ${term} role, outside your fields`;
    case "field_only": return `${term} work, not a role you named`;
    case "programme": return `Entry programme (${term}); check the track`;
    case "no_roles": return "No target roles set";
    case "left_out": return `Title has "${term}", which you leave out`;
    case "stage": return `"${term}" is not a stage you look for`;
    case "other_field": return `${term} role, not in your target roles`;
    case "no_match": return "Not one of your target roles";
  }
}

// True for a tier a search keeps: a board or a company search drops only what is plainly off target.
export const kept = (r: Relevance) => r.tier !== "off_target";
