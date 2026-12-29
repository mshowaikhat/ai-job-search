// The title gate: how close a job's title is to the roles the user looks for, decided in code from the title, the
// user's roles, career stages and left-out words. No AI. It runs on every stored job and again whenever those
// preferences change, so a job's tier always reflects the preferences now in effect.
//
//   on_target   the title holds one of the roles ("Cloud Engineer"), or a role's field and its kind of role
//               ("Cloud Infrastructure Engineer" for "Cloud Engineer").
//   maybe       only the kind of role near the user's fields ("Java Developer"), only the field ("Cloud Support
//               Associate"), or an entry programme with no track or a track near those fields ("Graduate
//               Development Program"). A programme of a kind the user asked for is kept even for a broad track
//               ("Engineering Graduate Program") or a stage they do not look for.
//   off_target  a left-out word, a programme of a kind the user set aside, a career stage the user does not look for,
//               a field far from the roles (sales, marketing, media), or nothing of the roles at all.
//
// A verdict stored for the title (titles/judge.ts: the AI's, or the user's own "Bring back") overrides the lists'
// answer, except where a rule decided: an event, a left-out word, a programme or a stage the user set aside. The lists
// still answer at once, and alone with no AI chosen; a verdict replaces every answer they read from the roles.
import type { ExperienceLevel } from "./choices.ts";
import type { Preferences } from "./prefs.ts";
import { containsPhrase, containsTerm, normalize, tokens } from "./text.ts";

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
  | "not_a_job" // off_target: the title is an event or a list of jobs, not one job (term)
  | "left_out" // off_target: the title holds a left-out word (term)
  | "program_off" // off_target: a graduate programme (term), and the user set graduate programmes aside
  | "tamheer_off" // off_target: a Tamheer placement (term), and the user set Tamheer aside
  | "stage" // off_target: the title names a career stage (term) the user does not look for
  | "other_field" // off_target: a field far from the roles (term)
  | "student_only" // off_target: the posting asks for a current student (term), and the user said they are not one
  | "no_match" // off_target: nothing of the roles
  | "judged_keep" // maybe: the lists set it aside, and a stored verdict keeps it
  | "judged_drop"; // off_target: the lists kept it, and a stored verdict sets it aside
export type Why = { code: WhyCode; term: string | null };
export type Relevance = { tier: Tier; why: Why };

// `graduatePrograms` and `tamheer`, one per kind of programme: true keeps that kind, false sets it aside, absent
// leaves it to the rules every title meets.
export type RelevancePrefs = {
  roles: readonly string[]; experience: readonly ExperienceLevel[]; excludeTitleTerms: readonly string[]; graduatePrograms?: boolean; tamheer?: boolean;
};

// Titles that are not one job: an event to attend, or a post that announces several jobs. A recruiter posts these on
// LinkedIn beside its real postings.
const NOT_A_JOB = [
  "career expo", "careers expo", "career fair", "careers fair", "job fair", "jobs fair", "recruitment fair", "career day", "careers day",
  "career event", "recruitment event", "recruitment day", "recruitment drive", "hiring event", "hiring day", "open day", "open house",
  "walk in interview", "walk in interviews", "webinar", "معرض الوظائف", "معرض التوظيف", "ملتقى التوظيف", "يوم التوظيف", "يوم مفتوح",
];
// "WE ARE HIRING | ..." and "11 CAREER OPPORTUNITIES IN ...": a list of jobs under one title.
const ROUNDUP = /^\s*we are hiring\b|\b\d+\s+(?:career|job)\s+(?:opportunities|openings|vacancies)\b/i;

// The words that make a title an event or a list of jobs, or null when it is one job.
export function notAJob(title: string): string | null {
  const event = firstIn(title, NOT_A_JOB);
  if (event) return event;
  const roundup = ROUNDUP.exec(title.normalize("NFKC"));
  return roundup ? roundup[0].trim().toLowerCase() : null;
}

// Whether the user said they are a current student (the preference `student`, from /setup): true, false, or null when they
// have not said.
export const studentOf = (prefs: Pick<Preferences, "student">): boolean | null => prefs.student ?? null;

// Kinds of role. A role names its field with the rest of its words: "Site Reliability Engineer" is the field
// "site reliability" and the kind "engineer".
const KINDS = [
  "engineer", "developer", "programmer", "architect", "administrator", "analyst", "scientist", "consultant", "specialist",
  "technician", "designer", "tester", "sre", "مهندس", "مطور", "مبرمج", "محلل", "اخصائي", "اخصائيه", "فني", "مصمم", "مستشار",
];

// Words that name a career stage. Checked senior first, so "Associate Director" is senior.
const STAGES: readonly [ExperienceLevel, readonly string[]][] = [
  ["senior", ["senior", "sr", "lead", "principal", "staff", "head", "director", "manager", "chief", "vice president", "vp", "expert", "مدير", "رئيس", "خبير", "اول"]],
  ["intern", ["intern", "internship", "co op", "coop", "trainee", "apprentice", "apprenticeship", "tamheer", "متدرب", "تدريب", "تعاوني", "تمهير"]],
  ["entry", ["junior", "jr", "graduate", "graduates", "entry level", "fresh", "new grad", "associate", "خريج", "خريجين", "حديثي التخرج", "حديث التخرج", "مبتدئ"]],
  ["mid", ["mid level", "mid", "intermediate", "ii", "iii"]],
];

// The two kinds of programme a new graduate in Saudi Arabia looks for, which people tell apart:
//   graduate  a company's own graduate development or trainee programme, employment or leading to it (often
//             "منتهي بالتوظيف").
//   tamheer   HRDF's Tamheer: fixed-term on-the-job training with a stipend, not employment.
// Co-op training (تدريب تعاوني) is neither: it is a job type of its own (choices.ts), so it is never marked twice.
export const PROGRAM_KINDS = ["graduate", "tamheer"] as const;
export type ProgramKind = (typeof PROGRAM_KINDS)[number];
const PROGRAMS: readonly [ProgramKind, readonly string[]][] = [
  // Tamheer first: a title that names both ("Tamheer - Graduate Development Program") is a Tamheer placement, paid as
  // training and not employment.
  ["tamheer", ["tamheer", "تمهير"]],
  ["graduate", [
    "graduate program", "graduate programme", "graduate programs", "graduates program", "graduate development program",
    "graduate development programme", "development program", "development programme", "development programs", "trainee program",
    "trainee programme", "traineeship", "management trainee", "graduate trainee", "برنامج الخريجين", "برنامج تطوير الخريجين",
    "برنامج تطوير", "منتهي بالتوظيف", "early career program", "early career programme",
    // How channels and companies shorten a graduate development programme: "Elite GDP", "EY GDP".
    "gdp",
    // Last, so a title's fuller term is the one named: "Network Security Trainee" is a company's trainee scheme.
    "trainee",
  ]],
];
// A programme's staff, not its trainees: "Graduate Program Coordinator", "مدير برنامج تمهير". English names the job
// after the programme, Arabic before it; hiring work names it anywhere. Human resources is not hiring work: it is a
// field a trainee is placed in, like finance ("Human Resources - Tamheer Program").
const STAFF_AFTER = new Set(["manager", "managers", "coordinator", "officer", "director", "administrator", "advisor", "adviser", "lead", "head", "supervisor", "specialist", "partner"]);
const STAFF_BEFORE = new Set(["مدير", "منسق", "مشرف", "مسؤول", "مسئول", "اخصائي", "رئيس"]);
// Co-op training is a job type, so a co-op trainee is never also a programme.
const CO_OP = ["co op","coop", "تدريب تعاوني", "تعاوني"];
const HIRING = ["recruiter", "recruitment", "talent acquisition", "توظيف"];

// The programme a title names, its kind and the term that says so, or null: "Graduate Development Program" is one,
// "Program Manager" and "Graduate Studies Coordinator" are not.
export function programOf(title: string): { kind: ProgramKind; term: string } | null {
  // A programme's staff and leaders are not its trainees: "Senior Manager - Development Programs".
  if (firstIn(title, HIRING) || firstIn(title, CO_OP) || stageOf(title)?.stage === "senior") return null;
  const words = tokens(title);
  for (const [kind, terms] of PROGRAMS) {
    for (const term of terms) {
      const needle = tokens(term);
      const at = words.findIndex((_, i) => needle.every((t, j) => words[i + j] === t));
      if (at === -1) continue;
      if (words.slice(at + needle.length).some((w) => STAFF_AFTER.has(w)) || words.slice(0, at).some((w) => STAFF_BEFORE.has(w))) return null;
      return { kind, term };
    }
  }
  return null;
}

// The door of a company's careers site a job was read from, when it is one for an entry programme (discover/doors.ts).
// A job from such a door carries it as data, and it is read before the title's words: the title stays as the company
// wrote it. Graduate and Tamheer are kinds of programme (the Programs filter and the person's answers). Internship is
// not one: the Programs filter and its labels have no such kind, so it stays a job type (filters.ts) and a career stage.
export const DOORS = ["internship", "graduate", "tamheer"] as const;
export type DoorKind = (typeof DOORS)[number];

// The programme of a job: its door's, when the door is a graduate or Tamheer one, else the one its title names. A
// hiring, senior or co-op title is nobody's trainee, whatever door it sits behind.
export function programFor(title: string, door?: DoorKind | null): { kind: ProgramKind; term: string } | null {
  const own = programOf(title);
  if ((door !== "graduate" && door !== "tamheer") || firstIn(title, HIRING) || firstIn(title, CO_OP) || stageOf(title)?.stage === "senior") return own;
  return { kind: door, term: own?.kind === door ? own.term : door === "tamheer" ? "tamheer" : "graduate program" };
}

// The user's answer for one kind of programme.
const askedFor = (prefs: Pick<RelevancePrefs, "graduatePrograms" | "tamheer">, kind: ProgramKind) => (kind === "graduate" ? prefs.graduatePrograms : prefs.tamheer);

// What LinkedIn also searches for a user who asked for a kind of programme. Careers boards are read whole, so they need
// no words to find one.
const PROGRAM_SEARCHES: Record<ProgramKind, readonly string[]> = { graduate: ["Graduate Program", "Development Program"], tamheer: ["Tamheer"] };

// What LinkedIn also searches for a user who looks for a first job: its titles often name the level and not the role.
const LEVEL_SEARCHES: Partial<Record<ExperienceLevel, readonly string[]>> = { intern: ["Intern", "Trainee"], entry: ["Fresh Graduate"] };

// The words each LinkedIn search looks for: the roles, and the searches for each first-job level and each kind of
// programme the user asked for, when they named roles (with none, each place's newest postings are read, these among them).
export function searchRoles(prefs: Pick<RelevancePrefs, "roles" | "experience" | "graduatePrograms" | "tamheer">): string[] {
  if (prefs.roles.length === 0) return [];
  const extra = [...prefs.experience.flatMap((level) => LEVEL_SEARCHES[level] ?? []), ...PROGRAM_KINDS.flatMap((kind) => (askedFor(prefs, kind) === true ? PROGRAM_SEARCHES[kind] : []))];
  return [...prefs.roles, ...extra.filter((term) => !prefs.roles.some((role) => containsPhrase(role, term)))];
}

// Entry programmes whose title rarely names the track: kept as maybe so they are never lost. Co-op training is one,
// though it is a job type and not a kind of programme.
const PROGRAMMES = [
  ...PROGRAMS.flatMap(([, terms]) => terms), "internship", "intern", "summer internship", "co op", "coop", "trainee program", "تدريب تعاوني",
  "fresh graduate", "fresh graduates", "حديث التخرج", "حديثي التخرج",
];

// A programme track this broad says nothing of the work ("Engineering Graduate Program"): kept when the user asked for
// programmes.
const BROAD_TRACKS = new Set([
  "engineering", "technology", "technical", "business", "leadership", "leaders", "professional", "professionals", "management", "future",
  "young", "talent", "talents", "elite", "national", "saudi", "early", "career", "careers", "excellence", "هندسه", "هندسي", "تقنيه",
  "اعمال", "قياده", "قيادي", "قاده", "وطني", "سعودي", "مواهب", "مهني",
]);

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

const firstIn = (title: string, words: readonly string[]) => words.find((w) => containsPhrase(title, w)) ?? null;

const FILLER = new Set(["of", "and", "the", "for", "in", "to", "a", "an", "و"]);
const STAGE_WORDS = new Set(STAGES.flatMap(([, words]) => words.flatMap((w) => tokens(w))));

type Role = { phrase: string; field: string | null; kinds: string[] };

function parseRole(phrase: string): Role {
  const words = tokens(phrase);
  const kinds = words.filter((w) => KINDS.includes(w));
  const field = words.filter((w) => !KINDS.includes(w) && !STAGE_WORDS.has(w) && !FILLER.has(w)).join(" ");
  return { phrase, field: field || null, kinds };
}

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
  "sre", "reliability", "frontend", "fullstack", "mlops", "python", "java", "net", "sap", "erp", "oracle", "api", "programming",
  "technology", "tech", "برمجيات", "سحابه", "بيانات", "شبكات",
]);
// Kinds of role that are software work whatever the field.
const TECH_KINDS = ["developer", "programmer", "مطور", "مبرمج"];
// The kinds of role that name software work alike once the field is software.
const SOFTWARE_KINDS = ["engineer", "مهندس", ...TECH_KINDS];
// Words an entry programme's title uses beside the programme itself.
const PROGRAMME_WORDS = new Set([
  ...PROGRAMMES.flatMap((p) => tokens(p)), ...STAGE_WORDS, "training", "program", "programme", "programs", "summer", "trainee", "opportunity", "opportunities", "برنامج",
]);

// A programme role ("Graduate Development Program") names no role of its own: the programme rule covers it.
// A phrase with a person who runs or staffs it ("Program Manager", "Graduate Programs Coordinator") is a role: a job at a
// programme, not the programme. ("manager" is also a stage word, which the programme words include.)
const isProgrammeOnly = (r: Role) => {
  const words = tokens(r.phrase);
  return r.kinds.length === 0 && !words.some((w) => STAFF_AFTER.has(w) || STAFF_BEFORE.has(w)) && words.every((w) => PROGRAMME_WORDS.has(w) || FILLER.has(w));
};

const rolesOf = (phrases: readonly string[]) => phrases.map(parseRole).filter((r) => !isProgrammeOnly(r));
const fieldsOf = (roles: readonly Role[]) => [...new Set(roles.flatMap((r) => (r.field ? [r.field] : [])))];
const isTech = (fields: readonly string[]) => fields.some((f) => f.split(" ").some((w) => TECH.has(w)));

// The kinds of role the user's roles name, with every kind the gate counts as the same: in software work an engineer,
// a developer and a programmer are one kind, so a "Software Engineer" looks for "Backend Developer" and "Java
// Developer" too. Anything that offers to set a word aside must not offer one of these.
export function roleKinds(phrases: readonly string[]): string[] {
  const roles = rolesOf(phrases);
  const own = roles.flatMap((r) => r.kinds);
  return [...new Set(isTech(fieldsOf(roles)) && own.some((k) => SOFTWARE_KINDS.includes(k)) ? [...own, ...SOFTWARE_KINDS] : own)];
}

// Whether a title is "<brand> Program", with nothing after the word, or only words near the user's fields ("Tamara Builders
// Program - Data"). Not one that has staff or a role after it ("Program Manager", "Loyalty Program Analyst"), a senior or
// hiring title, or co-op training.
function namesOwnProgram(title: string, near: (title: string) => boolean): boolean {
  if (firstIn(title, HIRING) || firstIn(title, CO_OP) || stageOf(title)?.stage === "senior") return false;
  const words = tokens(title);
  const at = words.findIndex((w) => w === "program" || w === "programme");
  if (at < 1) return false;
  const after = words.slice(at + 1);
  if (after.some((w) => STAFF_AFTER.has(w) || KINDS.includes(w))) return false;
  return after.length === 0 || near(after.join(" "));
}

// The lists' answers a stored verdict may override: every one read from the roles, a role named in the title too,
// since only the AI reads its level in words the lists lack ("Leitende Pflegefachkraft"). The rule codes never read
// a verdict: what the user typed or set aside (left_out, program_off, tamheer_off), a career stage the title names
// that the user does not look for (stage), an event (not_a_job), and no_roles. On 541 labelled titles of five
// profiles no rule set aside a title labelled keep, and the AI would have kept 11 of the 17 left-out titles and 5 of
// the 69 stage ones; on the 51 role titles it set aside 4 of the 5 labelled drops and no keep.
export const JUDGED: ReadonlySet<WhyCode> = new Set(["role", "no_match", "other_field", "kind_only", "field_only", "field_and_kind", "programme"]);

export type TitleVerdict = "keep" | "drop";
// What a verdict is stored by: the title normalized, so case, Arabic letter forms and spacing make no second title.
export const titleKey = (title: string): string => normalize(title).replace(/\s+/g, " ").trim();
// The stored verdict for a title, or null when there is none.
export type VerdictOf = (title: string) => TitleVerdict | null;

// Builds the gate once per preferences; the returned function tiers one title. With `verdictOf`, a stored verdict
// overrides the lists' guess (JUDGED).
export function titleGate(prefs: RelevancePrefs, verdictOf?: VerdictOf): (title: string, door?: DoorKind | null) => Relevance {
  const listed = listGate(prefs);
  if (!verdictOf) return listed;
  return (title, door) => {
    const answer = listed(title, door);
    if (!JUDGED.has(answer.why.code)) return answer;
    const verdict = verdictOf(title);
    if (verdict === "keep" && answer.tier === "off_target") return { tier: "maybe", why: { code: "judged_keep", term: null } };
    if (verdict === "drop" && answer.tier !== "off_target") return { tier: "off_target", why: { code: "judged_drop", term: null } };
    return answer;
  };
}

// The word lists alone.
function listGate(prefs: RelevancePrefs): (title: string, door?: DoorKind | null) => Relevance {
  const roles = rolesOf(prefs.roles);
  const fields = fieldsOf(roles);
  const fieldWords = new Set(fields.flatMap((f) => f.split(" ")));
  const tech = isTech(fields);
  const kinds = roleKinds(prefs.roles);
  // A word of the title near the user's fields: one of their field words, or, for a software profile, any tech word.
  const near = (title: string) => tokens(title).some((w) => fieldWords.has(w) || (tech && TECH.has(w))) || (tech && !!firstIn(title, TECH_KINDS));
  const off = (code: WhyCode, term: string | null): Relevance => ({ tier: "off_target", why: { code, term } });
  const maybe = (code: WhyCode, term: string | null): Relevance => ({ tier: "maybe", why: { code, term } });
  return (title, door) => {
    const event = notAJob(title);
    if (event) return off("not_a_job", event);
    const left = prefs.excludeTitleTerms.find((t) => containsTerm(title, t)) ?? null;
    if (left) return off("left_out", left);
    const program = programFor(title, door);
    const answer = program && askedFor(prefs, program.kind);
    if (program && answer === false) return off(program.kind === "tamheer" ? "tamheer_off" : "program_off", program.term);
    const wanted = answer === true;
    // A job from an internship door is an intern's, whatever its title says.
    const stage = stageOf(title) ?? (door === "internship" ? { stage: "intern" as const, word: "internship" } : null);
    if (stage && !wanted && prefs.experience.length && !prefs.experience.includes(stage.stage)) return off("stage", stage.word);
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
    // A company's own name for its entry scheme ("Builders Program", "Elite Program") is no term of ours and names no
    // track. For a user who asked for graduate programmes it is kept when nothing after the word names another job.
    if (prefs.graduatePrograms === true && namesOwnProgram(title, near)) return maybe("programme", "program");
    // An entry programme is kept when it names no track ("Graduate Development Program") or a track near the user's
    // fields, or, for a user who asked for programmes, a broad one; one for another track ("Graphic Designer
    // Internship") is not.
    const programme = firstIn(title, PROGRAMMES) ?? (door ? (door === "graduate" ? "graduate program" : door) : null);
    const track = tokens(title).filter((w) => !PROGRAMME_WORDS.has(w) && !FILLER.has(w) && !/^\d+$/.test(w));
    if (programme && (track.length === 0 || near(title) || (wanted && track.every((w) => BROAD_TRACKS.has(w))))) return maybe("programme", programme);
    // The user's kind of role in another field is worth a look only near their fields ("Network Engineer", not
    // "Safety Engineer").
    if (kind && near(title)) return maybe("kind_only", kind);
    return off("no_match", null);
  };
}

// Phrases, in normalized text (text.ts), by which a posting asks for someone who is a student now. A posting that also
// welcomes graduates asks for no one in particular, so ENROLMENT_OPEN cancels the match.
const ENROLMENT = [
  /\bcurrently\s+(?:pursuing|enrolled|studying|attending|completing|registered|working\s+toward(?:s)?)\b/g,
  /\b(?:must|should|need\s+to|have\s+to)\s+be\s+(?:a\s+)?(?:currently\s+)?(?:enrolled|registered)\b/g,
  /\b(?:must|should|need\s+to|have\s+to)\s+be\s+(?:a\s+)?(?:current|full[ -]time|final[ -]year|penultimate[ -]year|returning|university|college)\s+(?:\w+\s+)?student\b/g,
  /\bcurrent\s+(?:university\s+|college\s+|undergraduate\s+|graduate\s+|masters?\s+|phd\s+)?student\b/g,
  /\benrolled\s+in\s+(?:a|an)\s+(?:accredited\s+)?(?:university|college|bachelors?|masters?|degree|undergraduate|graduate\s+program)/g,
  // Only when it speaks to the applicant: "support students enrolled in the programme" is a duty.
  /\b(?:you\s+are|you\W?\s?re|open\s+to|must\s+be|applicants\s+are)\s+(?:an?\s+)?(?:\w+\s+){0,2}students?\s+(?:who\s+(?:are|is)\s+)?enrolled\b/g,
  /\b(?:internship|co[ -]?op|cooperative\s+training)\b[^.\n]{0,40}\b(?:designed|built|intended|open)\s+(?:for|to(?:\s+(?:give|offer|help|provide))?)\s+(?:\w+\s+)?students\b/g,
  /\b(?:proof\s+of\s+enrol?lment|student\s+status|rising\s+(?:junior|senior|sophomore))\b/g,
  /\breturn(?:ing)?\s+to\s+(?:school|university|college)\b/g,
  /على مقاعد الدراسه|طالبه? (?:جامعي|حالي|منتظم|مسجل)|يدرس حاليا|(?:مسجل|مقيد|ملتحق)(?:ا)? (?:حاليا )?(?:في|ب)(?:ال)?(?:جامعه|كليه|برنامج دراسي)/gu,
];
const ENROLMENT_OPEN = /\b(?:recent|fresh|new)\s+graduates?\b|\b(?:recently|newly)\s+graduated\b|\bgraduates?\s+(?:are\s+)?(?:also\s+)?(?:welcome|eligible|can\s+apply|may\s+apply)\b|\bor\s+(?:a\s+)?graduates?\b|\band\s+graduates\b|حديثي التخرج|الخريجين/u;
// What came just before a match says it is one choice among others: "a degree, or currently pursuing one".
const ALTERNATIVE = /(?:\bor|\band\/or|,)\s+(?:are\s+|be\s+)?$/;

// The phrase by which a posting's text asks for someone currently enrolled in a degree ("currently pursuing a
// Bachelor's"), or null when it does not, or also welcomes graduates, or offers it as one choice among others.
export function requiresEnrolment(text: string | null): string | null {
  if (!text) return null;
  const hay = normalize(text);
  if (ENROLMENT_OPEN.test(hay)) return null;
  for (const re of ENROLMENT) {
    for (const m of hay.matchAll(re)) {
      if (!ALTERNATIVE.test(hay.slice(Math.max(0, m.index - 12), m.index))) return m[0].trim();
    }
  }
  return null;
}

// Builds the posting rule once per preferences. Only a user who said they are not a student has it: a posting that asks
// for a current student is then off target, whatever its title. For one who is, or has not said, it sets nothing aside.
export function studentGate(student: boolean | null): (text: string | null) => Relevance | null {
  return (text) => {
    if (student !== false) return null;
    const term = requiresEnrolment(text);
    return term ? { tier: "off_target", why: { code: "student_only", term } } : null;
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
    case "not_a_job": return `An event or a list of jobs ("${term}"), not one job`;
    case "left_out": return `Title has "${term}", which you leave out`;
    case "program_off": return `A graduate programme (${term}); you set graduate programmes aside`;
    case "tamheer_off": return `A Tamheer placement (${term}); you set Tamheer aside`;
    case "stage": return `"${term}" is not a stage you look for`;
    case "other_field": return `${term} role, not in your target roles`;
    case "student_only": return "Asks for a current student; you are not one";
    case "no_match": return "Not one of your target roles";
    case "judged_keep": return "Judged your kind of role, by your AI or by you";
    case "judged_drop": return "Your AI judged it not your kind of role";
  }
}

// True for a tier a search keeps: a board or a company search drops only what is plainly off target.
export const kept = (r: Relevance) => r.tier !== "off_target";
