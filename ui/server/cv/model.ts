// A person's CV and what tailoring does to it. Pure, so the page and the server share one set of rules: what a CV
// holds, which parts the AI is sent, how the person's Always / Never choices bind its answer, and how an answer to
// "did you forget this skill?" changes the CV and is taken back.

export const CONTACT = ["name", "headline", "email", "phone", "location", "links"] as const;
export type ContactKey = (typeof CONTACT)[number];

// Each section's one-line fields, and its list: bullets one per line, or words split by commas.
export const SECTIONS = [
  { key: "experience", fields: ["title", "company", "location", "dates"], list: "bullets", lines: true },
  { key: "projects", fields: ["name", "tech", "link", "dates"], list: "bullets", lines: true },
  { key: "leadership", fields: ["role", "organization", "location", "dates"], list: "bullets", lines: true },
  { key: "volunteering", fields: ["role", "organization", "location", "dates"], list: "bullets", lines: true },
  { key: "education", fields: ["degree", "school", "location", "dates"], list: "details", lines: true },
  { key: "skills", fields: ["category"], list: "items", lines: false },
  { key: "certifications", fields: ["name", "issuer", "date"], list: null, lines: false },
  { key: "courses", fields: ["name", "provider", "date"], list: null, lines: false },
  { key: "awards", fields: ["name", "issuer", "date", "description"], list: null, lines: false },
  { key: "publications", fields: ["title", "venue", "date", "link"], list: null, lines: false },
  { key: "languages", fields: ["name", "level"], list: null, lines: false },
  { key: "interests", fields: ["name"], list: null, lines: false },
] as const;
export type Section = (typeof SECTIONS)[number];
export type SectionKey = Section["key"];
export type FieldKey = Section["fields"][number];

// Sections whose entries the AI rewrites bullet by bullet, and sections it only picks entries from.
export const BULLET_SECTIONS = ["experience", "leadership", "projects", "volunteering", "education"] as const;
export type BulletSection = (typeof BULLET_SECTIONS)[number];
export const PICK_SECTIONS = ["certifications", "courses", "awards", "publications", "interests"] as const;
export type PickSection = (typeof PICK_SECTIONS)[number];

export const sectionOf = (key: SectionKey): Section => SECTIONS.find((s) => s.key === key)!;

// Auto is the AI's choice, and is stored as nothing.
export type Pinned = "always" | "never";
export type Include = "auto" | Pinned;
export type ToggleKey = SectionKey | "summary" | "headline";

// One entry: its fields, and its bullets, details or words in `list`.
export type Entry = { id: string; include?: Pinned; fields: Partial<Record<FieldKey, string>>; list: string[] };
export type Cv = {
  contact: Record<ContactKey, string>;
  summary: string;
  sectionInclude: Partial<Record<ToggleKey, Pinned>>;
} & Record<SectionKey, Entry[]>;

export const newId = () => Math.random().toString(36).slice(2, 10);

export const emptyCv = (): Cv => ({
  contact: { name: "", headline: "", email: "", phone: "", location: "", links: "" },
  summary: "",
  sectionInclude: {},
  ...(Object.fromEntries(SECTIONS.map((s) => [s.key, []])) as unknown as Record<SectionKey, Entry[]>),
});

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown) => (typeof v === "string" ? v : typeof v === "number" ? String(v) : "");
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.map(str).map((s) => s.trim()).filter(Boolean) : []);
const pinned = (v: unknown): Pinned | undefined => (v === "always" || v === "never" ? v : undefined);

// Any JSON as a CV: what it does not hold is empty, and what a CV does not hold is dropped. It reads both this app's
// own entries ({ fields, list }) and the flat ones TailorCV exported and the AI answers with ({ title, bullets }).
export function normalizeCv(raw: unknown): Cv {
  const cv = emptyCv();
  if (!isObj(raw)) return cv;
  const contact = isObj(raw.contact) ? raw.contact : {};
  for (const k of CONTACT) cv.contact[k] = str(contact[k]);
  cv.summary = str(raw.summary);
  const choices = isObj(raw.sectionInclude) ? raw.sectionInclude : {};
  for (const key of [...SECTIONS.map((s) => s.key), "summary", "headline"] as ToggleKey[]) {
    const choice = pinned(choices[key]);
    if (choice) cv.sectionInclude[key] = choice;
  }
  const ids = new Set<string>();
  for (const sec of SECTIONS) {
    const entries = raw[sec.key];
    if (!Array.isArray(entries)) continue;
    cv[sec.key] = entries.filter(isObj).map((e) => {
      const from = isObj(e.fields) ? e.fields : e;
      let id = str(e.id);
      while (!id || ids.has(id)) id = newId();
      ids.add(id);
      const include = pinned(e.include);
      return {
        id,
        ...(include ? { include } : {}),
        fields: Object.fromEntries(sec.fields.map((k) => [k, str(from[k])])),
        list: sec.list ? strings(isObj(e.fields) ? e.list : e[sec.list]) : [],
      };
    });
  }
  return cv;
}

// Whether the file a person picked to import is a CV at all: any JSON object with none of its parts is not.
export const looksLikeCv = (raw: unknown): boolean => isObj(raw) && (isObj(raw.contact) || SECTIONS.some((s) => Array.isArray(raw[s.key])));

export const value = (e: Entry, key: FieldKey): string => (e.fields[key] ?? "").trim();
export const hasWords = (e: Entry): boolean => Object.values(e.fields).some((v) => v?.trim()) || e.list.length > 0;
export const isEmptyCv = (cv: Cv): boolean =>
  !cv.summary.trim() && CONTACT.every((k) => !cv.contact[k].trim()) && SECTIONS.every((s) => !cv[s.key].some(hasWords));
// Tailoring needs something to tailor.
export const canTailor = (cv: Cv): boolean =>
  (["experience", "projects", "education"] as const).some((key) => cv.sectionInclude[key] !== "never" && cv[key].some((e) => hasWords(e) && e.include !== "never"));

// An entry as the AI reads it: flat, under the names a CV uses.
const flat = (sec: Section, e: Entry): Obj => ({ id: e.id, ...Object.fromEntries(sec.fields.map((k) => [k, value(e, k)])), ...(sec.list ? { [sec.list]: e.list } : {}) });

// The CV as tailoring sends it: no "Never" entry or section leaves the computer, and "Always" ones are marked.
export function cvForTailoring(cv: Cv): Obj {
  const out: Obj = { contact: cv.contact, summary: cv.sectionInclude.summary === "never" ? "" : cv.summary };
  for (const sec of SECTIONS) {
    out[sec.key] =
      cv.sectionInclude[sec.key] === "never"
        ? []
        : cv[sec.key].filter((e) => hasWords(e) && e.include !== "never").map((e) => ({ ...flat(sec, e), ...(e.include === "always" ? { mustInclude: true } : {}) }));
  }
  if (Object.keys(cv.sectionInclude).length) out.sectionChoices = cv.sectionInclude;
  return out;
}

// The whole CV, for the chat.
export const cvForChat = (cv: Cv): Obj => ({
  contact: cv.contact, summary: cv.summary, ...Object.fromEntries(SECTIONS.map((sec) => [sec.key, cv[sec.key].filter(hasWords).map((e) => flat(sec, e))])),
});

// ---------- Tailoring's answer ----------

export type TailoredItem = { id: string; bullets: string[] };
export type SkillGroup = { category: string; items: string[] };
export type MissingSkill = { skill: string; importance: "required" | "nice-to-have"; tip: string };
export type Keyword = { keyword: string; importance: "critical" | "important" };
export type Tailored = {
  summary: string;
  skills: SkillGroup[];
  skillsAnalysis: { matched: string[]; missing: MissingSkill[]; impliedButUnlisted: string[] };
  atsKeywords: Keyword[];
  notes: string[];
  // Set in the chat: the line under the name, and the sections in the person's own order.
  headline?: string;
  order?: SectionKey[];
} & Record<BulletSection, TailoredItem[]> & Record<PickSection, string[]>;

const lower = (s: string) => s.trim().toLowerCase();

// The answer held to the person's choices. It runs on every draw, so a choice changed after tailoring shows at once.
// "Never" wins over everything; "Always" puts an entry back that the AI left out, and an "Always" section shows with at
// least its first usable entry.
export function applyIncludes(cv: Cv, r: Tailored): Tailored {
  const out: Tailored = { ...r };
  const off = (key: ToggleKey) => cv.sectionInclude[key] === "never";
  const on = (key: ToggleKey) => cv.sectionInclude[key] === "always";
  const usable = (key: SectionKey) => cv[key].filter((e) => e.include !== "never" && hasWords(e));

  for (const key of BULLET_SECTIONS) {
    const ids = new Set(usable(key).map((e) => e.id));
    const list = r[key].filter((x) => ids.has(x.id));
    const whole = (e: Entry): TailoredItem => ({ id: e.id, bullets: [...e.list] });
    for (const e of usable(key)) if (e.include === "always" && !list.some((x) => x.id === e.id)) list.push(whole(e));
    const first = usable(key)[0];
    if (on(key) && !list.length && first) list.push(whole(first));
    out[key] = off(key) ? [] : list;
  }
  for (const key of PICK_SECTIONS) {
    const ids = new Set(usable(key).map((e) => e.id));
    const list = r[key].filter((id) => ids.has(id));
    for (const e of usable(key)) if (e.include === "always" && !list.includes(e.id)) list.push(e.id);
    const first = usable(key)[0];
    if (on(key) && !list.length && first) list.push(first.id);
    out[key] = off(key) ? [] : list;
  }

  // Skills are words, not entries: one that only a "Never" group holds goes, and every word of an "Always" group shows.
  const groups = r.skills.map((g) => ({ category: g.category, items: [...g.items] }));
  const kept = new Set(cv.skills.filter((g) => g.include !== "never").flatMap((g) => g.list.map(lower)));
  const dropped = new Set(cv.skills.filter((g) => g.include === "never").flatMap((g) => g.list.map(lower)).filter((s) => !kept.has(s)));
  for (const g of groups) g.items = g.items.filter((s) => !dropped.has(lower(s)));
  const category = (e: Entry) => value(e, "category") || "Skills";
  for (const e of cv.skills.filter((g) => g.include === "always")) {
    const shown = new Set(groups.flatMap((g) => g.items.map(lower)));
    const missing = e.list.filter((s) => !shown.has(lower(s)));
    if (!missing.length) continue;
    const target = groups.find((g) => lower(g.category) === lower(category(e)));
    if (target) target.items.push(...missing);
    else groups.push({ category: category(e), items: missing });
  }
  out.skills = groups.filter((g) => g.items.length);
  if (on("skills") && !out.skills.length) out.skills = usable("skills").filter((e) => e.list.length).map((e) => ({ category: category(e), items: [...e.list] }));
  if (off("skills")) out.skills = [];

  if (off("summary")) out.summary = "";
  else if (on("summary") && !out.summary.trim()) out.summary = cv.summary;
  return out;
}

// What an entry is called in a sentence: its title and where it was.
export const entryName = (key: SectionKey, e: Entry): string => sectionOf(key).fields.slice(0, key === "projects" ? 1 : 2).map((k) => value(e, k)).filter(Boolean).join(", ");

export const hasSkill = (cv: Cv, skill: string): boolean => cv.skills.some((g) => g.list.some((s) => lower(s) === lower(skill)));

// A CV read again, with the ids and the Always / Never choices its entries had before. Entries are matched by their names.
export function carryChoices(from: Cv, to: Cv): Cv {
  const out: Cv = { ...to, sectionInclude: { ...to.sectionInclude, ...from.sectionInclude } };
  const name = (key: SectionKey, e: Entry) => lower(key === "skills" ? value(e, "category") : entryName(key, e));
  for (const { key } of SECTIONS) {
    const left = [...from[key]];
    out[key] = to[key].map((e) => {
      const same = left.findIndex((o) => o.id === e.id);
      const at = same >= 0 ? same : left.findIndex((o) => name(key, o) === name(key, e));
      if (at < 0) return e;
      const [old] = left.splice(at, 1);
      return { ...e, id: old!.id, ...(old!.include ? { include: old!.include } : {}) };
    });
  }
  return out;
}

// ---------- The job, and what is kept for it ----------

export const MAX_POSTING = 30_000;

export type Research = { description: string; seniority: string; sources: { title: string; url: string }[] };
// `research` is set when `description` is what a web search wrote because the job had no posting text.
export type CvJob = {
  title: string; company: string; location: string; description: string;
  research: { seniority: string; sources: Research["sources"] } | null;
};

// Something about the person that their profile does not say yet. It joins nothing until they press Save.
export type Fact =
  | { kind: "skill"; category: string; skill: string }
  | { kind: "bullet"; section: BulletSection; id: string; text: string }
  | { kind: "entry"; section: Exclude<SectionKey, "skills">; fields: Partial<Record<FieldKey, string>>; text: string }
  | { kind: "contact"; field: ContactKey; value: string }
  | { kind: "field"; section: Exclude<SectionKey, "skills">; id: string; field: FieldKey; value: string };
// `line` is exactly what Save writes, and `under` what it goes under in the profile.
export type ProposedFact = { fact: Fact; line: string; under: string; state: "open" | "saved" | "skipped" };

// `changes` is how many changes to the CV the reply made. `left` names what it would have claimed with nothing behind
// it, so it was left out. `question` waits until the facts above it are answered.
export type ChatMessage = {
  id: string; role: "user" | "assistant"; text: string; changes?: number; undone?: boolean; left?: string[]; facts?: ProposedFact[]; question?: string;
};

// One step Undo takes back: the CV as it was, and the profile too when a saved fact changed it.
export type Past = {
  message: string | null; fact?: number; cv: Cv; result: Tailored; job: CvJob; onePage: boolean; tighter: boolean; profile?: { before: string; after: string; cv: Cv };
  // Choices kept for every CV, as they were before.
  remembered?: { section: ToggleKey; id: string; choice: Include }[];
};

// A job's CV: the profile it was made from, the AI's answer with every change since, and the chat.
export type CvRecord = {
  v: 2; key: string; at: string; job: CvJob; onePage: boolean; tighter: boolean; cv: Cv; result: Tailored;
  messages: ChatMessage[]; interviewing: boolean; history: Past[];
};
// What the page is sent: everything but the copies Undo keeps.
// `undoes` is the reply the next Undo takes back, when it was a reply that made the last change.
export type CvView = Omit<CvRecord, "history"> & { canUndo: boolean; undoes: string | null };
export const viewOf = ({ history, ...rest }: CvRecord): CvView => ({ ...rest, canUndo: history.length > 0, undoes: history.at(-1)?.fact === undefined ? (history.at(-1)?.message ?? null) : null });
