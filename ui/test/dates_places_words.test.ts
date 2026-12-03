// Four small reads a posting's words need: the date a page's "Posted 3 years ago" names, a place written in the way a
// reader writes it (no comma before the country), a programme manager that is a job and not a programme, and a leave-out
// word like "AI" that a title spells "A.I.".
import { describe, expect, test } from "bun:test";
import { applyFilters, type FilterJob } from "../server/filters.ts";
import { postingFacts } from "../server/fetch/posting_page.ts";
import { parsePreferences, type Preferences } from "../server/prefs.ts";
import { titleGate } from "../server/relevance.ts";
import { agoDay, containsTerm, normalizeLocation, postedDay } from "../server/text.ts";

const NOW = new Date(2026, 11, 3, 10, 0);

describe("how long ago a page says it was posted", () => {
  test.each([
    ["Posted 3 years ago", "2023-12-03"],
    ["3 years ago", "2023-12-03"],
    ["a year ago", "2025-12-03"],
    ["1 yr ago", "2025-12-03"],
    ["about 2 yrs. ago", "2024-12-03"],
    ["Posted over 5 years ago", "2021-12-03"],
    ["1 month ago", "2026-11-03"],
    ["3 months ago", "2026-09-03"],
    ["3mo ago", "2026-09-03"],
    ["a month ago", "2026-11-03"],
    ["last month", "2026-11-03"],
    ["last year", "2025-12-03"],
    ["14 months ago", "2025-10-03"],
    ["3 weeks ago", "2026-11-12"],
    ["Reposted 2 weeks ago", "2026-11-19"],
    ["2d ago", "2026-12-01"],
    ["5 hours ago", "2026-12-03"],
    ["just now", "2026-12-03"],
    ["قبل 3 سنوات", "2023-12-03"],
    ["قبل ٣ أشهر", "2026-09-03"],
    ["منذ شهر", "2026-11-03"],
    ["منذ سنتين", "2024-12-03"],
    ["منذ يومين", "2026-12-01"],
    ["قبل أسبوعين", "2026-11-19"],
  ])("%s is %s", (words, day) => {
    expect(agoDay(words, NOW)).toBe(day);
  });

  test("a month back from the end of a longer month lands in the month it names", () => {
    expect(agoDay("1 month ago", new Date(2026, 2, 31))).toBe("2026-02-28");
    expect(agoDay("1 year ago", new Date(2028, 1, 29))).toBe("2027-02-28");
  });

  test("words that name no time give none", () => {
    expect(agoDay("recently", NOW)).toBeNull();
    expect(agoDay("Posted by Acme", NOW)).toBeNull();
    expect(agoDay(null, NOW)).toBeNull();
  });
});

describe("the day a page's date words name", () => {
  test.each([
    ["2026-11-20", "2026-11-20"],
    ["20 Nov 2026", "2026-11-20"],
    ["20th November 2026", "2026-11-20"],
    ["Nov 20, 2026", "2026-11-20"],
    ["November 2026", "2026-11-01"],
    ["Sept 5, 2026", "2026-09-05"],
    ["3 years ago", "2023-12-03"],
  ])("%s is %s", (words, day) => {
    expect(postedDay(words, NOW)).toBe(day);
  });

  test("not a day: a date that does not exist, one after today, or words with none", () => {
    expect(postedDay("31 Feb 2026", NOW)).toBeNull();
    expect(postedDay("2027-01-01", NOW)).toBeNull();
    expect(postedDay("soon", NOW)).toBeNull();
  });
});

describe("the date on a company's own job page", () => {
  const page = (body: string) => `<html><body>${body}</body></html>`;
  test.each([
    ["<p>Posted 3 years ago</p>", "2023-12-03"],
    ["<div><span>Posted:</span> 3 months ago</div>", "2026-09-03"],
    ["<p>Posted: 3 months ago</p>", "2026-09-03"],
    ["<p>Date posted: 20 Nov 2026</p>", "2026-11-20"],
    ["<p>Reposted 2 weeks ago</p>", "2026-11-19"],
    ["<p>Posted on 2026-10-02</p>", "2026-10-02"],
    ["<p>تاريخ النشر: قبل 3 سنوات</p>", "2023-12-03"],
    ["<p>Posted on: soon</p>", null],
    ["<p>Our team posted a video 3 years ago on the homepage</p>", null],
  ])("%s", (body, day) => {
    expect(postingFacts(page(body), null, NOW).postedAt).toBe(day);
  });
});

describe("a place a reader writes with no comma before the country", () => {
  test.each([
    ["Riyadh, Riyadh, Saudi Arabia", "Riyadh, Saudi Arabia"],
    ["Riyadh Saudi Arabia", "Riyadh, Saudi Arabia"],
    ["Riyadh Saudi Arabia, Dubai United Arab Emirates", "Riyadh, Saudi Arabia, Dubai, United Arab Emirates"],
    ["Riyadh Riyadh Saudi Arabia", "Riyadh, Saudi Arabia"],
    ["Jeddah, Makkah Region Saudi Arabia", "Jeddah, Saudi Arabia"],
    ["Dammam Eastern Province Saudi Arabia", "Dammam, Saudi Arabia"],
    ["الرياض السعودية", "الرياض، السعودية"],
    ["Doha Qatar", "Doha, Qatar"],
    // Unchanged: already one way, a country alone, a name that only ends like a country, and no place at all.
    ["Riyadh, Saudi Arabia", "Riyadh, Saudi Arabia"],
    ["Saudi Arabia", "Saudi Arabia"],
    ["Remote", "Remote"],
    ["Berlin, Berlin, Germany", "Berlin, Germany"],
  ])("%s reads %s", (raw, clean) => {
    expect(normalizeLocation(raw)?.replace("، ", ", ")).toBe(clean.replace("، ", ", "));
  });
});

const prefs = (raw: object): Preferences => {
  const parsed = parsePreferences(raw);
  if (!parsed.ok) throw new Error(parsed.errors.join("; "));
  return parsed.prefs;
};

describe("a role that names a programme manager is a role", () => {
  const gate = (roles: string[]) => titleGate({ roles, experience: [], excludeTitleTerms: [] });

  test("\"Program Manager\" finds program managers and is not read as a programme", () => {
    const g = gate(["Program Manager"]);
    expect(g("Program Manager")).toMatchObject({ tier: "on_target", why: { code: "role" } });
    expect(g("Senior Program Manager - Digital")).toMatchObject({ tier: "on_target" });
    expect(g("Data Analyst").tier).toBe("off_target");
  });

  test("a role that is only a programme still names no role of its own", () => {
    expect(gate(["Graduate Development Program"])("Data Analyst").why.code).toBe("no_roles");
  });
});

describe("a short leave-out word is caught in its dotted and spaced spellings", () => {
  test.each([
    ["Backend Developer (A.I.)", true],
    ["Backend Developer A I", true],
    ["Backend Developer - AI", true],
    ["AI Engineer", true],
    ["a.i. Engineer", true],
    ["Backend Developer", false],
    ["Chair Developer", false],
    ["Aide Developer", false],
    ["Data Analyst, A and I Group", false],
  ])("%s with \"AI\" left out: %s", (title, caught) => {
    expect(containsTerm(title, "AI")).toBe(caught);
    const job: FilterJob = { title, location: "Riyadh, Saudi Arabia", salaryMin: null, salaryMax: null, salaryCurrency: null };
    expect(applyFilters(job, prefs({ excludeTitleTerms: ["AI"] })).failed).toEqual(caught ? ["title_terms"] : []);
    expect(titleGate({ roles: ["Backend Developer"], experience: [], excludeTitleTerms: ["AI"] })(title).tier === "off_target" || !caught).toBe(true);
  });

  test("a longer word or a phrase is not spelled out: only short words get the dotted spelling", () => {
    expect(containsTerm("Sales Executive", "S.E.")).toBe(false);
    expect(containsTerm("Developer (A.I.D.E.)", "aide")).toBe(false);
  });

  test("the gate names the word it left out", () => {
    expect(titleGate({ roles: ["Backend Developer"], experience: [], excludeTitleTerms: ["AI"] })("Backend Developer (A.I.)")).toEqual({
      tier: "off_target", why: { code: "left_out", term: "AI" },
    });
  });
});
