import { expect, test } from "bun:test";
import { suggest, type Candidate, type Posting } from "../server/suggest.ts";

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
