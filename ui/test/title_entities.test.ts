// A job title enters the app from two kinds of source: a CLI's JSON (the job-system readers and LinkedIn) and a careers
// page's links. Either may carry HTML entities, sometimes encoded twice ("R&amp;amp;D"); the title is stored decoded.
import { expect, test } from "bun:test";
import { getJob, open, upsertJob } from "../server/db/index.ts";
import { jobAnchors } from "../server/fetch/detect.ts";
import { parseSearchOutput } from "../server/sources.ts";

const result = (title: string) => ({ id: "x:1", title, company: "Acme", url: "https://boards.example.test/acme/jobs/1" });

test.each([
  ["Sales &amp; Marketing Lead", "Sales & Marketing Lead"],
  ["R&amp;amp;D Engineer", "R&D Engineer"],
  ["Head of Risk &#38;amp; Compliance", "Head of Risk & Compliance"],
  ["Engineer &lt;Senior&gt; &#8211; Riyadh", "Engineer <Senior> – Riyadh"],
  ["Q&A Analyst", "Q&A Analyst"],
])("a CLI's title %s is stored as %s", (raw, title) => {
  const out = parseSearchOutput("ats-search", JSON.stringify({ meta: { companies: [] }, results: [result(raw)] }));
  expect(out.kind === "ok" && out.postings.map((p) => p.title)).toEqual([title]);
});

test("a careers page's link text encoded twice is decoded fully", () => {
  const page = `<html><body><ul>
    <li><a href="/jobs/101">R&amp;amp;D Engineer</a></li>
    <li><a href="/jobs/102">Sales &amp;amp; Marketing Lead</a></li>
    <li><a href="/jobs/103">Data Analyst</a></li>
  </ul></body></html>`;
  expect(jobAnchors(page, "https://careers.acme.test/").map((a) => a.title)).toEqual(["R&D Engineer", "Sales & Marketing Lead", "Data Analyst"]);
});

test("a job stored with an encoded title is decoded when a check reads it again", () => {
  const store = open(":memory:", "");
  const job = { source: "ats-search", url: "https://boards.example.test/acme/jobs/1", company: "Acme" };
  const { id } = upsertJob(store, { ...job, title: "R&amp;D Engineer" });
  upsertJob(store, { ...job, title: "R&D Engineer" });
  expect(getJob(store, id)!.title).toBe("R&D Engineer");
});
