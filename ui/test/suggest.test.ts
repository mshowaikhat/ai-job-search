import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Company } from "../server/companies.ts";
import { companyJobs, open, upsertJob } from "../server/db/index.ts";
import { certainKey } from "../server/dedup.ts";
import { parseSearchOutput } from "../server/sources.ts";
import { employerKind, seenCandidates, suggest, worthSuggesting, type Candidate, type Posting, type SeenPosting } from "../server/suggest.ts";

const NOW = new Date("2026-11-30T09:00:00Z");
const daysAgo = (n: number) => new Date(NOW.getTime() - n * 86_400_000).toISOString().slice(0, 10);
const OPTS = { targetRoles: ["data analyst", "product manager"], remoteAllowed: false, now: NOW };

function posting(over: Partial<Posting> = {}): Posting {
  return { title: "Software Engineer", location: "Riyadh, Saudi Arabia", remote: null, postedAt: daysAgo(1), firstSeen: NOW.toISOString(), ...over };
}

function company(name: string, postings: Posting[], checkedAt = NOW.toISOString()): Candidate {
  return { name, aliases: [], careersUrl: `https://boards.example/${name}`, postings, checkedAt };
}

const names = (candidates: Candidate[], opts = OPTS) => suggest(candidates, opts).map((s) => s.name);

test("a posting exactly 60 days old qualifies a company and one 61 days old does not", () => {
  const candidates = [company("Sixty", [posting({ postedAt: daysAgo(60) })]), company("SixtyOne", [posting({ postedAt: daysAgo(61) })])];
  expect(names(candidates)).toEqual(["Sixty"]);
});

test("an undated posting is aged from when it was first seen", () => {
  const candidates = [
    company("Recent", [posting({ postedAt: null, firstSeen: `${daysAgo(10)}T08:00:00Z` })]),
    company("Stale", [posting({ postedAt: null, firstSeen: `${daysAgo(61)} 08:00:00` })]),
  ];
  expect(names(candidates)).toEqual(["Recent"]);
});

test("remote postings count only when the user allows remote", () => {
  const candidates = [company("Anywhere", [posting({ location: "Remote" }), posting({ location: "عن بعد" })])];
  expect(names(candidates)).toEqual([]);
  expect(suggest(candidates, { ...OPTS, remoteAllowed: true })).toMatchObject([{ name: "Anywhere", open: 2 }]);
});

test("a posting the source flags remote counts only when the user allows remote", () => {
  const candidates = [company("Amman", [posting({ location: "Amman, Jordan", remote: true })])];
  expect(names(candidates)).toEqual([]);
  expect(names(candidates, { ...OPTS, remoteAllowed: true })).toEqual(["Amman"]);
});

test("only postings in Saudi Arabia count, named by city or by country", () => {
  const candidates = [
    company("Abroad", [posting({ location: "Dubai, United Arab Emirates" }), posting({ location: null })]),
    company("Home", [
      posting({ location: "Saudi Arabia" }),
      posting({ location: "KSA" }),
      posting({ location: "الرياض" }),
      posting({ location: "King Abdullah Economic City, 02" }),
      posting({ location: "Cairo, Egypt" }),
    ]),
  ];
  expect(suggest(candidates, { ...OPTS, remoteAllowed: true })).toMatchObject([{ name: "Home", open: 4 }]);
});

test("titles match a target role as a whole phrase, in Arabic and English", () => {
  const candidates = [
    company("stc", [
      posting({ title: "محلل البيانات" }),
      posting({ title: "Senior Data Analyst" }),
      posting({ title: "Data Engineer" }),
      posting({ title: "Account Manager" }),
    ]),
  ];
  expect(suggest(candidates, { ...OPTS, targetRoles: ["محلل بيانات", "data analyst", "product manager"] })).toMatchObject([
    { name: "stc", open: 4, matches: 2 },
  ]);
});

test("ineligible postings never count as matches", () => {
  const candidates = [company("Tamara", [posting({ title: "Data Analyst", location: "Dubai" }), posting()])];
  expect(suggest(candidates, OPTS)).toMatchObject([{ open: 1, matches: 0 }]);
});

test("sorted by matches, then open postings, then name", () => {
  const analyst = posting({ title: "Data Analyst" });
  const other = posting();
  const candidates = [
    company("Busy", [other, other, other]),
    company("Beta", [analyst, other]),
    company("Alpha", [analyst, other]),
    company("Top", [analyst, analyst]),
    company("Wide", [analyst, other, other]),
  ];
  expect(names(candidates)).toEqual(["Top", "Wide", "Alpha", "Beta", "Busy"]);
});

test("evidence says when the board was checked, alongside the structured fields", () => {
  const p = [posting({ title: "Product Manager" }), posting()];
  const at = (days: number) => `${daysAgo(days)}T06:00:00Z`;
  const [today, yesterday, older] = [0, 1, 5].map((d) => suggest([company("stc", p, at(d))], OPTS)[0]!);
  expect(today).toEqual({
    name: "stc", careersUrl: "https://boards.example/stc", open: 2, matches: 1, checkedAt: at(0),
    evidence: "stc: 2 open, 1 match, checked today",
  });
  expect(yesterday!.evidence).toBe("stc: 2 open, 1 match, checked yesterday");
  expect(older!.evidence).toBe("stc: 2 open, 1 match, checked 5 days ago");
});

// Companies seen in job results rather than read off their own board.
const TABBY: Company = { name: "Tabby", aliases: ["تابي"], careersUrl: "https://tabby.pinpointhq.com/", robotsOverride: null };
const seenPosting = (company: string, key: string, over: Partial<SeenPosting> = {}): SeenPosting =>
  ({ ...posting(), key, company, seenAt: NOW.toISOString(), ...over });

test("companies in LinkedIn's Saudi results become candidates; one with no known board keeps a null careers URL", () => {
  // Real linkedin-search output for Riyadh, captured 2026-11-30.
  const raw = readFileSync(join(import.meta.dir, "fixtures", "linkedin", "search-riyadh.json"), "utf8");
  const result = parseSearchOutput("linkedin-search", raw);
  if (result.kind !== "ok") throw new Error(result.message);
  const seen = result.postings.map((p) => ({
    key: certainKey(p), company: p.company!, title: p.title, location: p.location ?? null, remote: null,
    postedAt: p.postedAt ?? null, firstSeen: NOW.toISOString(), seenAt: NOW.toISOString(),
  }));
  const qiddiya: Company = { name: "Qiddiya", aliases: ["القدية"], careersUrl: "https://qiddiya.example/careers", robotsOverride: null };
  const candidates = seenCandidates(seen, [qiddiya], []);
  expect(candidates.find((c) => c.name === "Qiddiya")).toMatchObject({ careersUrl: "https://qiddiya.example/careers", postings: [{}] });
  expect(candidates.find((c) => c.name === "Canonical")).toMatchObject({ careersUrl: null, postings: [{}, {}] });
  const suggestions = suggest(candidates, { ...OPTS, now: new Date("2026-11-30T12:00:00Z") });
  expect(suggestions.find((s) => s.name === "Canonical")).toEqual({
    name: "Canonical", careersUrl: null, open: 2, matches: 0, checkedAt: NOW.toISOString(), evidence: "Canonical: 2 open, 0 match, checked today",
  });
  expect(suggestions.filter((s) => s.careersUrl !== null).map((s) => s.name)).toEqual(["Qiddiya"]);
});

test("LinkedIn's hidden-employer placeholders are never suggested", () => {
  const seen = ["Confidential", "Confidential Government", "Confidentiel", "Confidental", "Confidence Labs"].map((c, i) => seenPosting(c, `linkedin:${i}`));
  expect(seenCandidates(seen, [], []).map((c) => c.name)).toEqual(["Confidence Labs"]);
});

test("a seen company follows the 60-day rule like a board company", () => {
  const candidates = seenCandidates(
    [seenPosting("Fresh Co", "linkedin:1", { postedAt: daysAgo(60) }), seenPosting("Stale Co", "linkedin:2", { postedAt: daysAgo(61) })],
    [],
    [],
  );
  expect(names(candidates)).toEqual(["Fresh Co"]);
});

test("a seen company matching a known one takes its name and board, through aliases and LinkedIn's two-name form", () => {
  const candidates = seenCandidates([seenPosting("Tabby | تابي", "linkedin:1"), seenPosting("تابي", "linkedin:2")], [TABBY], []);
  expect(candidates).toEqual([
    { name: "Tabby", aliases: ["تابي"], careersUrl: TABBY.careersUrl, postings: [expect.any(Object), expect.any(Object)], checkedAt: NOW.toISOString() },
  ]);
});

test("a company whose board was read is judged by its board alone, so a LinkedIn copy never counts twice", () => {
  const board: Candidate = { ...TABBY, postings: [posting()], checkedAt: NOW.toISOString() };
  expect(seenCandidates([seenPosting("Tabby | تابي", "linkedin:1")], [TABBY], [board])).toEqual([]);
});

test("one posting seen by the jobs DB and by LinkedIn counts once, checked when last seen", () => {
  const candidates = seenCandidates(
    [
      seenPosting("Mystery Co", "linkedin:7", { seenAt: "2026-11-20T08:00:00.000Z" }),
      seenPosting("Mystery Co", "linkedin:7"),
      seenPosting("mystery co", "linkedin:8"),
    ],
    [],
    [],
  );
  expect(candidates).toMatchObject([{ name: "Mystery Co", careersUrl: null, checkedAt: NOW.toISOString() }]);
  expect(candidates[0]!.postings).toHaveLength(2);
});

test("companies already in the jobs DB, from any source, are candidates", () => {
  const store = open(":memory:");
  upsertJob(store, {
    source: "linkedin-search", url: "https://sa.linkedin.com/jobs/view/data-analyst-at-mystery-4400000001", company: "Mystery Co",
    title: "Data Analyst", location: "Riyadh, Saudi Arabia", postedAt: daysAgo(3),
  });
  upsertJob(store, { source: "ats-search", url: "https://tabby.pinpointhq.com/postings/abc", company: "Tabby", title: "Product Manager", location: "Riyadh", remote: false });
  upsertJob(store, { source: "ats-search", url: "https://boards.example/x/1", company: null, title: "Nameless", location: "Riyadh" });
  const seen = companyJobs(store);
  expect(seen.map((p) => [p.company, p.key])).toEqual([["Mystery Co", "linkedin:4400000001"], ["Tabby", "pinpoint:tabby/abc"]]);
  const suggestions = suggest(seenCandidates(seen, [TABBY], []), { ...OPTS, now: new Date() });
  expect(suggestions.map((s) => [s.name, s.careersUrl, s.matches])).toEqual([["Mystery Co", null, 1], ["Tabby", TABBY.careersUrl, 1]]);
});

test("placeholder employers are never suggested, in English or Arabic, misspelt or not", () => {
  for (const name of ["Confidential", "Company Confidential", "Confidencial", "Stealth Startup", "Stealth Mode AI", "Steath Startup", "Undisclosed", "شركة سرية", "جهة غير معلنة", "شركة ناشئة سرية"]) {
    expect([name, employerKind(name)]).toEqual([name, "placeholder"]);
  }
});

test("staffing and recruitment firms are told by a phrase only they use, or by a well-known firm's name", () => {
  const agencies = [
    "Gulf Recruitment Services", "Elite Staffing", "Saudi Manpower Solutions", "LeadingEdge HR Solutions", "Maharah Human Resources", "Top Headhunters",
    "Hays", "Huxley", "Michael Page", "Robert Walters", "Müller's Solutions", "Cooper Fitch", "مكتب الخليج للاستقدام", "شركة النخبة للتوظيف",
    "شركة حلول الموارد البشرية", "الشركة السعودية للموارد البشرية",
  ];
  for (const name of agencies) expect([name, employerKind(name)]).toEqual([name, "agency"]);
});

test("a word agencies share with real employers keeps the company, ranked last; other names are employers", () => {
  for (const name of ["Talent Garden", "Recruit Holdings", "Human Resources Development Fund", "وزارة الموارد البشرية والتنمية الاجتماعية", "منصة مواهب"]) {
    expect([name, employerKind(name)]).toEqual([name, "maybe_agency"]);
  }
  for (const name of ["Talentera", "TalentLMS", "Confidence Labs", "stc", "Boston Consulting Group (BCG)", "Hayseed Labs", "Pagefield"]) {
    expect([name, employerKind(name)]).toEqual([name, "employer"]);
  }
});

test("suggestions leave out what the person left out, placeholders and agencies, and put a doubtful agency last", () => {
  const list = ["Talent Garden", "Stealth Startup", "Sample Pay", "Hays", "مثال القابضة", "Example Logistics"].map((name) => ({ name }));
  expect(worthSuggesting(list, ["example logistics"]).map((s) => s.name)).toEqual(["Sample Pay", "مثال القابضة", "Talent Garden"]);
});
