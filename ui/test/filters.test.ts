import { describe, expect, test } from "bun:test";
import { applyFilters, type FilterJob } from "../server/filters.ts";
import { parsePreferences, type Preferences } from "../server/prefs.ts";
import { getJob, open, upsertJob } from "../server/db/index.ts";

function prefs(raw: object): Preferences {
  const parsed = parsePreferences(raw);
  if (!parsed.ok) throw new Error(parsed.errors.join("; "));
  return parsed.prefs;
}

const job = (over: Partial<FilterJob> = {}): FilterJob => ({
  title: "Data Analyst",
  location: "Riyadh, Saudi Arabia",
  salaryMin: null,
  salaryMax: null,
  salaryCurrency: null,
  ...over,
});

describe("salary", () => {
  const monthly15k = prefs({ salaryMin: { amount: 15000, currency: "SAR", period: "month" } });

  test("stated and below the minimum fails", () => {
    expect(applyFilters(job({ salaryMin: 9000, salaryMax: 12000, salaryCurrency: "SAR", salaryPeriod: "month" }), monthly15k))
      .toEqual({ passed: false, failed: ["salary"], labels: [] });
  });

  test("stated and above the minimum passes", () => {
    expect(applyFilters(job({ salaryMin: 16000, salaryCurrency: "SAR", salaryPeriod: "month" }), monthly15k))
      .toEqual({ passed: true, failed: [], labels: [] });
  });

  test("a range whose top reaches the minimum passes", () => {
    expect(applyFilters(job({ salaryMin: 12000, salaryMax: 15000, salaryCurrency: "SAR", salaryPeriod: "month" }), monthly15k).passed).toBe(true);
  });

  test("not stated passes with salary_not_stated", () => {
    expect(applyFilters(job(), monthly15k)).toEqual({ passed: true, failed: [], labels: ["salary_not_stated"] });
  });

  test("a yearly posting is compared against a monthly minimum at 12 months a year", () => {
    const yearly = (amount: number) => job({ salaryMin: amount, salaryCurrency: "sar", salaryPeriod: "year" });
    expect(applyFilters(yearly(170000), monthly15k).failed).toEqual(["salary"]);
    expect(applyFilters(yearly(180000), monthly15k).passed).toBe(true);
  });

  test("a monthly posting is compared against a yearly minimum", () => {
    const perYear = prefs({ salaryMin: { amount: 240000, currency: "SAR", period: "year" } });
    expect(applyFilters(job({ salaryMin: 19000, salaryCurrency: "SAR", salaryPeriod: "month" }), perYear).failed).toEqual(["salary"]);
    expect(applyFilters(job({ salaryMin: 20000, salaryCurrency: "SAR", salaryPeriod: "month" }), perYear).passed).toBe(true);
  });

  test("another currency or no period passes as not comparable, never converted", () => {
    for (const over of [
      { salaryMin: 3000, salaryCurrency: "USD", salaryPeriod: "month" as const },
      { salaryMin: 3000, salaryCurrency: "SAR", salaryPeriod: null },
      { salaryMin: 3000, salaryCurrency: null, salaryPeriod: "month" as const },
    ]) {
      expect(applyFilters(job(over), monthly15k)).toEqual({ passed: true, failed: [], labels: ["salary_not_comparable"] });
    }
  });

  test("with no minimum set, salary never hides or labels a job", () => {
    expect(applyFilters(job({ salaryMin: 1, salaryCurrency: "SAR", salaryPeriod: "month" }), prefs({}))).toEqual({ passed: true, failed: [], labels: [] });
  });
});

describe("excluded title terms", () => {
  const exclude = prefs({ excludeTitleTerms: ["Intern", "Sales Executive", "متدرب", "مبيعات"] });

  test.each([
    ["Data Analyst Intern"],
    ["SENIOR SALES EXECUTIVE"],
    ["متدرب تحليل بيانات"],
    ["مسؤول المبيعات"],
    ["مُتَدَرِّب موارد بشرية"],
  ])("%s fails", (title) => {
    expect(applyFilters(job({ title }), exclude).failed).toEqual(["title_terms"]);
  });

  test.each([["Internal Auditor"], ["Sales Operations Analyst"], ["محلل بيانات"]])("%s passes", (title) => {
    expect(applyFilters(job({ title }), exclude).passed).toBe(true);
  });
});

describe("location", () => {
  const riyadhOnly = prefs({ locations: { allowed: ["Riyadh", "Eastern Province"], remote: false } });

  test("an allowed city passes in English and in Arabic", () => {
    expect(applyFilters(job({ location: "Riyadh" }), riyadhOnly).passed).toBe(true);
    expect(applyFilters(job({ location: "الرياض، المملكة العربية السعودية" }), riyadhOnly).passed).toBe(true);
    expect(applyFilters(job({ location: "Dammam, Eastern Province" }), riyadhOnly).passed).toBe(true);
  });

  test("another city fails, and so does remote when remote is off", () => {
    expect(applyFilters(job({ location: "جدة" }), riyadhOnly).failed).toEqual(["location"]);
    expect(applyFilters(job({ location: "Remote" }), riyadhOnly).failed).toEqual(["work_mode"]);
  });

  test("remote passes when remote is allowed", () => {
    expect(applyFilters(job({ location: "عن بعد" }), prefs({ locations: { allowed: ["Riyadh"], remote: true } })).passed).toBe(true);
  });

  test("a posting the source flags remote counts as remote whatever its location text says", () => {
    const amman = job({ location: "Amman, Jordan", remote: true });
    expect(applyFilters(amman, prefs({ locations: { allowed: ["Riyadh"], remote: true } })).passed).toBe(true);
    expect(applyFilters(amman, riyadhOnly).failed).toEqual(["work_mode"]);
  });

  test("no location stated passes with a label", () => {
    expect(applyFilters(job({ location: null }), riyadhOnly)).toEqual({ passed: true, failed: [], labels: ["work_mode_not_stated", "location_not_stated"] });
  });

  // The owner's file, as setup wrote it: Eastern Province cities and Riyadh, plus the country three ways.
  const owner = prefs({
    locations: { allowed: ["Dammam", "Khobar", "Jubail", "Eastern Province", "المنطقة الشرقية", "Riyadh", "Saudi Arabia", "KSA", "السعودية"] },
    workModes: ["onsite", "hybrid"],
  });
  const where = (location: string, p = owner) => {
    const { failed, labels } = applyFilters(job({ location }), p);
    return failed.length ? "hidden" : labels.includes("location_not_specific") ? "broad" : "shown";
  };

  test("a region shows its cities, as LinkedIn and users write it", () => {
    // LinkedIn's "Eastern Region" was hidden on the first real check: nothing mapped it to the province.
    expect(where("Eastern Region")).toBe("shown");
    expect(where("Ras Al Khair, Eastern, Saudi Arabia")).toBe("shown");
    expect(where("Al Khobar, Eastern, Saudi Arabia")).toBe("shown");
    expect(where("Riyadh Region")).toBe("shown");
    // A region holding an allowed city, with the region itself not allowed, passes but is labelled.
    expect(where("Eastern Region", prefs({ locations: { allowed: ["Dammam"] } }))).toBe("broad");
    expect(where("Makkah Region", prefs({ locations: { allowed: ["Dammam"] } }))).toBe("hidden");
  });

  test("a country beside cities lets only the country-only postings through, labelled", () => {
    expect(where("Jeddah, Saudi Arabia")).toBe("hidden");
    expect(where("Saudi Arabia")).toBe("broad");
    expect(where("Belgrade, Remote/Serbia")).toBe("hidden");
    // With only the country listed, every Saudi place passes.
    expect(where("Jeddah, Saudi Arabia", prefs({ locations: { allowed: ["Saudi Arabia"] } }))).toBe("shown");
  });
});

describe("work mode", () => {
  const onsiteHybrid = prefs({ workModes: ["onsite", "hybrid"] });

  test("a mode the user did not pick fails, read from the title or the place", () => {
    expect(applyFilters(job({ title: "Junior Vue.js Developer – Remote" }), onsiteHybrid).failed).toEqual(["work_mode"]);
    expect(applyFilters(job({ location: "Riyadh (Hybrid)" }), onsiteHybrid).passed).toBe(true);
    expect(applyFilters(job({ location: "Riyadh (Hybrid)" }), prefs({ workModes: ["remote"] })).failed).toEqual(["work_mode"]);
  });

  test("a remote job ignores places; every mode allowed judges nothing", () => {
    expect(applyFilters(job({ location: "Cairo, Egypt (remote)" }), prefs({ locations: { allowed: ["Riyadh"] }, workModes: ["remote"] })).passed).toBe(true);
    expect(applyFilters(job({ location: "Riyadh" }), prefs({ workModes: ["onsite", "hybrid", "remote"] }))).toEqual({ passed: true, failed: [], labels: [] });
  });
});

describe("employment type", () => {
  test("internships and co-ops are read from the title when the source says nothing", () => {
    const interns = prefs({ employmentTypes: ["internship", "coop"] });
    expect(applyFilters(job({ title: "AI Engineer Intern" }), interns).passed).toBe(true);
    expect(applyFilters(job({ title: "Co-op Trainee - Cloud" }), interns).passed).toBe(true);
    expect(applyFilters(job({ title: "Cloud Engineer", employmentType: "full_time" }), interns).failed).toEqual(["employment_type"]);
  });
});

describe("employment type", () => {
  const fullTime = prefs({ employmentTypes: ["full_time"] });

  test("a listed type passes and another fails", () => {
    expect(applyFilters(job({ employmentType: "full_time" }), fullTime).passed).toBe(true);
    expect(applyFilters(job({ employmentType: "contract" }), fullTime).failed).toEqual(["employment_type"]);
  });

  test("no type stated passes with a label", () => {
    expect(applyFilters(job(), fullTime).labels).toEqual(["employment_type_not_stated"]);
  });
});

test("every failing filter is reported, not just the first", () => {
  const strict = prefs({
    salaryMin: { amount: 15000, currency: "SAR", period: "month" },
    locations: { allowed: ["Riyadh"], remote: false },
    excludeTitleTerms: ["intern"],
  });
  const bad = job({ title: "Intern", location: "Jeddah", salaryMin: 4000, salaryCurrency: "SAR", salaryPeriod: "month" });
  expect(applyFilters(bad, strict)).toEqual({ passed: false, failed: ["salary", "location", "title_terms"], labels: ["work_mode_not_stated"] });
});

test("a stored job keeps the fields the filters read", () => {
  const store = open(":memory:");
  const id = upsertJob(store, { source: "test", url: "https://example.com/jobs/1", company: "Acme", title: "Data Analyst",
    location: "Riyadh", salaryMin: 9000, salaryCurrency: "SAR", salaryPeriod: "month", employmentType: "part_time" }).id;
  const filters = prefs({ salaryMin: { amount: 15000, currency: "SAR", period: "month" }, employmentTypes: ["full_time"] });
  expect(applyFilters(getJob(store, id)!, filters).failed).toEqual(["salary", "employment_type"]);
});
