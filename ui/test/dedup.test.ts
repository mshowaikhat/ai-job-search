import { expect, test } from "bun:test";
import { getJob, open, upsertJob } from "../server/db/index.ts";
import { certainKey, cleanUrl, likelyDuplicates, silentMerges, uncertain, type CompanyAlias, type DedupJob, type MergeJob } from "../server/dedup.ts";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const { jobs, aliases }: { jobs: DedupJob[]; aliases: CompanyAlias[] } = JSON.parse(
  readFileSync(join(import.meta.dir, "fixtures", "dedup_jobs.json"), "utf8"),
);

test.each([
  ["https://www.linkedin.com/jobs/view/3912345678/?refId=abc%3D%3D&trackingId=xyz&trk=public_jobs&currentJobId=3912345678", "https://www.linkedin.com/jobs/view/3912345678"],
  ["https://SA.LinkedIn.com/jobs/view/data-analyst-at-acme-3912345678?position=3&pageNum=0&originalSubdomain=sa", "https://sa.linkedin.com/jobs/view/data-analyst-at-acme-3912345678"],
  ["https://boards.greenhouse.io/acme/jobs/4567890?gh_src=abc&utm_medium=social#app", "https://boards.greenhouse.io/acme/jobs/4567890"],
  ["https://jobs.example.sa/posting/48213377/?utm_source=feed&utm_campaign=x&gclid=1&fbclid=2#apply", "https://jobs.example.sa/posting/48213377"],
  ["  https://Careers.Example.com/search?b=2&a=1&lever-source%5B%5D=LinkedIn  ", "https://careers.example.com/search?a=1&b=2"],
  ["https://www.bayt.com/en/saudi-arabia/jobs/data-analyst-4991234/", "https://www.bayt.com/en/saudi-arabia/jobs/data-analyst-4991234"],
  ["https://example.com/", "https://example.com"],
  ["https://example.com/jobs?q=data%20analyst&position=2", "https://example.com/jobs?position=2&q=data+analyst"],
])("cleanUrl(%s)", (raw, clean) => {
  expect(cleanUrl(raw)).toBe(clean);
  expect(cleanUrl(cleanUrl(raw))).toBe(clean);
});

test.each([
  ["https://www.linkedin.com/jobs/view/3912345678/?trk=abc", "linkedin:3912345678"],
  ["https://www.linkedin.com/jobs/search/?currentJobId=3912345678&keywords=analyst", "linkedin:3912345678"],
  ["https://job-boards.greenhouse.io/acme/jobs/4567890", "greenhouse:4567890"],
  ["https://careers.acme.example/open-roles?gh_jid=4567890", "greenhouse:4567890"],
  ["https://apply.workable.com/acme/j/3f9a1b2c4d/", "workable:3F9A1B2C4D"],
  ["https://jobs.lever.co/acme/0F3C2A1E-5B6D-4C7E-8F90-1A2B3C4D5E6F/apply", "lever:0f3c2a1e-5b6d-4c7e-8f90-1a2b3c4d5e6f"],
  ["https://jobs.smartrecruiters.com/AcmeGroup/744000012345678-data-analyst", "smartrecruiters:744000012345678"],
  ["https://acme.pinpointhq.com/en/postings/5b1d7c2e-aa10-4f6b-9a3e-0c9d8e7f6a5b", "pinpoint:acme/5b1d7c2e-aa10-4f6b-9a3e-0c9d8e7f6a5b"],
  ["https://career4.successfactors.com/career?company=AcmeKSA&career_job_req_id=10234&career_ns=job_listing", "successfactors:acmeksa/10234"],
  ["https://acme.breezy.hr/p/DA36110DDCEC-administrative-assistant?source=GoogleJobs", "breezy:acme/da36110ddcec"],
  ["https://acme.recruitee.com/o/bd-growth-associate-2/c/new", "recruitee:acme/bd-growth-associate-2"],
  ["https://acme.teamtailor.com/jobs/8495606-field-service-engineer", "teamtailor:8495606"],
  ["https://acme.teamtailor.com/en-GB/jobs/8495606-field-service-engineer/applications/new", "teamtailor:8495606"],
  ["https://ats.rippling.com/en-GB/acme/jobs/83033C4A-5BBE-4DEC-B82F-7D49A50D88F6", "rippling:83033c4a-5bbe-4dec-b82f-7d49a50d88f6"],
  ["https://acme.example.sa/careers/42?utm_source=x#top", "url:https://acme.example.sa/careers/42"],
])("certainKey(%s)", (url, key) => {
  expect(certainKey({ url })).toBe(key);
});

test("tracking noise does not change a certain key, so the two copies auto-merge", () => {
  const a = certainKey({ url: "https://www.linkedin.com/jobs/view/3912345678/?refId=1" });
  const b = certainKey({ url: "https://sa.linkedin.com/jobs/view/data-analyst-at-acme-3912345678?trk=email" });
  expect(a).toBe(b);
});

test("an Arabic and an English posting at Tamara surface as likely, not certain, duplicates", () => {
  const [en, ar] = [jobs[0]!, jobs[1]!];
  expect(certainKey(en)).not.toBe(certainKey(ar));
  expect(likelyDuplicates([en, ar], aliases)).toEqual([[ar.id, en.id]]);
  expect(likelyDuplicates([en, ar], [])).toEqual([]);
});

test("likely pairs across the fixture: similar titles, aliases, locations and certain keys", () => {
  // Not paired: Data Analyst vs Data Engineer (titles differ), Senior Data Analyst vs Data Analyst (they differ by a
  // career stage), the two copies of careers/42 (one title: merged silently, never asked), Globex (another company),
  // and the Arabic Riyadh post vs the Jeddah backend role (locations differ).
  expect(likelyDuplicates(jobs, aliases)).toEqual([["company-1a2b3c_910233", "tamara_data-analyst"]]);
});

test("titles that differ by a stage, a place or a number are different jobs, never a question", () => {
  const at = (title: string, location = "Riyadh") => ({ title, location });
  expect(uncertain(at("Lead QA Engineer"), at("QA Engineer"))).toBe(false);
  expect(uncertain(at("Linguist Arabic Najran Region"), at("Linguist Arabic Riyadh Region"))).toBe(false);
  // A place on one side only may be the same job.
  expect(uncertain(at("Senior Data Analyst"), at("Senior Data Analyst Riyadh"))).toBe(true);
  expect(uncertain(at("Software Engineer II"), at("Software Engineer"))).toBe(false);
  // One title: silentMerges settles it.
  expect(uncertain(at("Cloud Engineer"), at("cloud engineer", "Riyadh, KSA"))).toBe(false);
  // A word that may only be noise stays a question.
  expect(uncertain(at("Cloud Platform Engineer"), at("Cloud Platform Engineer Saudization"))).toBe(true);
});

const merging = (id: string, over: Partial<MergeJob> = {}): MergeJob => ({
  id, url: `https://example.com/${encodeURIComponent(id)}`, company: "Tabby", title: "Senior Analyst, Vendor Management",
  location: "Riyadh, Riyadh, Saudi Arabia", hidden: false, textLength: 0, firstSeen: "2026-12-01T00:00:00Z", ...over,
});

test("the same title at the same company in a compatible place merges silently into the board's copy", () => {
  // The owner's example: one Tabby job as two LinkedIn ids and one Pinpoint id, with three spellings of Riyadh.
  const jobs = [
    merging("linkedin:4101"),
    merging("linkedin:4102", { location: "Riyadh, Saudi Arabia" }),
    merging("pinpoint:tabby/9f1", { location: "Riyadh, KSA", textLength: 900 }),
    // stc on LinkedIn names Riyadh, its own board only the country: one place.
    merging("linkedin:5001", { company: "stc", title: "Cloud Engineer" }),
    merging("successfactors:stc/77", { company: "stc", title: "Cloud Engineer", location: "Saudi Arabia" }),
  ];
  expect(silentMerges(jobs, [])).toEqual([
    { job: "linkedin:4101", into: "pinpoint:tabby/9f1", kind: "identical" },
    { job: "linkedin:4102", into: "pinpoint:tabby/9f1", kind: "identical" },
    { job: "linkedin:5001", into: "successfactors:stc/77", kind: "identical" },
  ]);
  // Answered "different" once: never merged again.
  expect(silentMerges(jobs.slice(0, 3), [], [["linkedin:4101", "pinpoint:tabby/9f1"]]).map((m) => m.job)).toEqual(["linkedin:4102"]);
});

test("two ids from one board are two openings; other cities make one job with several places", () => {
  const boards = [merging("greenhouse:1001"), merging("greenhouse:1002"), merging("pinpoint:tabby/aa11"), merging("pinpoint:tabby/bb22")];
  // Each board copy finds a partner from the other board; the two openings of one board stay apart.
  expect(silentMerges(boards, [])).toEqual([
    { job: "pinpoint:tabby/aa11", into: "greenhouse:1001", kind: "identical" },
    { job: "pinpoint:tabby/bb22", into: "greenhouse:1002", kind: "identical" },
  ]);
  const cities = [
    merging("linkedin:1", { company: "Datamatics", title: "Platform Engineer", location: "Riyadh, Saudi Arabia" }),
    merging("linkedin:2", { company: "Datamatics", title: "Platform Engineer", location: "Dammam, Eastern, Saudi Arabia" }),
    merging("linkedin:3", { company: "Datamatics", title: "Platform Engineer", location: "Jubail, Eastern, Saudi Arabia" }),
    // A city the filters hide never hides behind one they show.
    merging("linkedin:4", { company: "Datamatics", title: "Platform Engineer", location: "Jeddah, Saudi Arabia", hidden: true }),
  ];
  expect(silentMerges(cities, [])).toEqual([
    { job: "linkedin:2", into: "linkedin:1", kind: "places" },
    { job: "linkedin:3", into: "linkedin:1", kind: "places" },
  ]);
});

// The owner's Set aside listed one remote job six times, once per country, each from the same board.
test("one job the filters hide in several countries folds into one, apart from the copies they show", () => {
  const remote = (id: string, location: string, hidden = true) => merging(`pinpoint:tabby/${id}`, { title: "Risk Analyst", location, hidden });
  const jobs = [
    remote("a1", "Portugal, Remote/Portugal"), remote("b2", "Spain, Remote/Spain"), remote("c3", "Belgrade, Remote/Serbia"), remote("d4", "Belgrade, Remote/Serbia"),
    remote("e5", "Riyadh, Saudi Arabia", false), remote("f6", "Dammam, Saudi Arabia", false),
  ];
  expect(silentMerges(jobs, [])).toEqual([
    { job: "pinpoint:tabby/f6", into: "pinpoint:tabby/e5", kind: "places" },
    { job: "pinpoint:tabby/b2", into: "pinpoint:tabby/a1", kind: "places" },
    { job: "pinpoint:tabby/c3", into: "pinpoint:tabby/a1", kind: "places" },
    { job: "pinpoint:tabby/d4", into: "pinpoint:tabby/a1", kind: "places" },
  ]);
  // Two openings of one board in one place stay two jobs, hidden or not.
  expect(silentMerges([remote("c3", "Belgrade, Remote/Serbia"), remote("d4", "Belgrade, Remote/Serbia")], [])).toEqual([]);
});

test("an Arabic and an English posting in different cities are not paired", () => {
  const ar = { ...jobs[1]!, location: "جدة" };
  expect(likelyDuplicates([jobs[0]!, ar], aliases)).toEqual([]);
});

test("an answered pair is not proposed again", () => {
  const store = open(":memory:");
  const en = { source: "lever", url: jobs[0]!.url, company: "Tamara", title: "Data Analyst", location: "Riyadh, Saudi Arabia" };
  const ar = { source: "bayt", url: jobs[1]!.url, company: "تمارا", title: "محلل بيانات", location: "الرياض" };
  const loaded = [upsertJob(store, en).id, upsertJob(store, ar).id].map((id) => getJob(store, id)!);
  const pairs = likelyDuplicates(loaded, aliases);
  expect(pairs).toHaveLength(1);
  const [a, b] = pairs[0]!;

  expect(likelyDuplicates(loaded, aliases, [[a, b]])).toEqual([]);
  store.db.close();
});

test("two IDs from one employer board are never asked about, while LinkedIn and URL keys can still pair", () => {
  const job = (id: string, title: string): DedupJob => ({ id, url: `https://example.com/${encodeURIComponent(id)}`, company: "Tabby", title, location: "Remote" });
  expect(likelyDuplicates([job("pinpoint:tabby/aa11", "Risk Analyst"), job("pinpoint:tabby/bb22", "Risk Analyst KSA")], [])).toEqual([]);
  expect(likelyDuplicates([job("linkedin:1", "Risk Analyst"), job("linkedin:2", "Risk Analyst KSA")], [])).toEqual([["linkedin:1", "linkedin:2"]]);
});
