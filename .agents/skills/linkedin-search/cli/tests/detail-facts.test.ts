import { expect, test } from "bun:test";
import { join } from "node:path";
import { parseJobDetail } from "../src/helpers.ts";

// A guest `jobPosting` response captured in December 2026, with the company, ids and description replaced by invented
// ones (see fixtures/README.md). It holds the sign-in modal, the AI buttons and the referral prompt around the posting.
const page = await Bun.file(join(import.meta.dir, "fixtures/detail-guest-2026-12.html")).text();

test("a guest posting page gives the job's own facts and only its description", () => {
  const job = parseJobDetail(page, "4400000001");
  expect(job).toMatchObject({
    title: "DevOps Engineer",
    company: "Northwind Cloud",
    location: "Riyadh, Saudi Arabia",
    employmentType: "Full-time",
    seniority: "Mid-Senior level",
    posted: "3 days ago",
    applicants: "Over 200 applicants",
    workMode: null,
    isActive: true,
  });
  expect(job.description).toContain("Automate provisioning with Terraform and Ansible.");
  for (const chrome of ["Join or sign in", "Sign in", "Tailor my resume", "Referrals increase", "Similar jobs", "Show more"]) {
    expect(job.description).not.toContain(chrome);
  }
});

test("a criteria row for the workplace gives the work mode", () => {
  const row = (label: string, value: string) =>
    `<li class="description__job-criteria-item"><h3 class="description__job-criteria-subheader">${label}</h3>` +
    `<span class="description__job-criteria-text description__job-criteria-text--criteria">${value}</span></li>`;
  // The criteria list is the last list on the page.
  const end = page.lastIndexOf("</ul>");
  const withMode = (value: string) => parseJobDetail(page.slice(0, end) + row("Workplace type", value) + page.slice(end), "4400000001");
  expect(withMode("Hybrid").workMode).toBe("hybrid");
  expect(withMode("On-site").workMode).toBe("onsite");
  expect(withMode("Remote").workMode).toBe("remote");
});
