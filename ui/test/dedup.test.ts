import { expect, test } from "bun:test";
import { answerDuplicate, answeredPairs, getJob, open, PairRefused, upsertJob } from "../server/db/index.ts";
import { certainKey, cleanUrl, likelyDuplicates, type CompanyAlias, type DedupJob } from "../server/dedup.ts";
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
  // Not paired: Data Analyst vs Data Engineer (titles differ), the two copies
  // of careers/42 (certain duplicates), Globex (another company), and the
  // Arabic Riyadh post vs the Jeddah backend role (locations differ).
  expect(likelyDuplicates(jobs, aliases)).toEqual([
    ["acme-riyadh_data-analyst", "acme-riyadh_senior-data-analyst"],
    ["acme-riyadh_data-analyst-li", "acme-riyadh_senior-data-analyst"],
    ["company-1a2b3c_910233", "tamara_data-analyst"],
  ]);
});

test("an Arabic and an English posting in different cities are not paired", () => {
  const ar = { ...jobs[1]!, location: "جدة" };
  expect(likelyDuplicates([jobs[0]!, ar], aliases)).toEqual([]);
});

test("an answered pair is recorded and not resurfaced", () => {
  const store = open(":memory:");
  const en = { source: "lever", url: jobs[0]!.url, company: "Tamara", title: "Data Analyst", location: "Riyadh, Saudi Arabia" };
  const ar = { source: "bayt", url: jobs[1]!.url, company: "تمارا", title: "محلل بيانات", location: "الرياض" };
  const loaded = [upsertJob(store, en).id, upsertJob(store, ar).id].map((id) => getJob(store, id)!);
  const pairs = likelyDuplicates(loaded, aliases);
  expect(pairs).toHaveLength(1);
  const [a, b] = pairs[0]!;

  expect(answerDuplicate(store, [b, a], "different")).toEqual({ answer: "different" });
  expect(answeredPairs(store)).toEqual([[a, b]]);
  expect(likelyDuplicates(loaded, aliases, answeredPairs(store))).toEqual([]);

  expect(answerDuplicate(store, [a, b], "different")).toEqual({ answer: "different" });
  expect(() => answerDuplicate(store, [a, b], "same")).toThrow(PairRefused);
  expect(answeredPairs(store)).toEqual([[a, b]]);
  store.db.close();
});

test("two IDs from one employer board are two postings, while LinkedIn and URL keys can still pair", () => {
  const job = (id: string): DedupJob => ({ id, url: `https://example.com/${encodeURIComponent(id)}`, company: "Tabby", title: "Risk Analyst", location: "Remote" });
  const boards = [job("pinpoint:tabby/aa11"), job("pinpoint:tabby/bb22"), job("greenhouse:1001"), job("greenhouse:1002")];
  expect(likelyDuplicates(boards, [])).toEqual([
    ["greenhouse:1001", "pinpoint:tabby/aa11"],
    ["greenhouse:1001", "pinpoint:tabby/bb22"],
    ["greenhouse:1002", "pinpoint:tabby/aa11"],
    ["greenhouse:1002", "pinpoint:tabby/bb22"],
  ]);
  const elsewhere = [job("linkedin:1"), job("linkedin:2"), job("url:https://a.sa/1"), job("url:https://a.sa/2")];
  expect(likelyDuplicates(elsewhere, [])).toHaveLength(6);
});
