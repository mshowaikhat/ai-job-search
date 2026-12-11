// List reading over real careers lists saved with every link labelled by hand as a posting or not (the JOBLINKS_CORPUS
// folder: set.json and its pages). It never reaches a site. Skipped without JOBLINKS_CORPUS, which is private data.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { jobAnchors } from "../server/fetch/detect.ts";

const CORPUS = process.env.JOBLINKS_CORPUS ?? "";

type Entry = { company: string; list: string; page?: string; anchors?: { url: string; title: string }[]; labels: Record<string, "real" | "junk"> };

// Kept rows by label, per list. A list saved from a run's stored links is rebuilt as a page of those links.
function measure() {
  const set = JSON.parse(readFileSync(join(CORPUS, "set.json"), "utf8")) as Entry[];
  return set.map((e) => {
    const page = e.page
      ? readFileSync(join(CORPUS, e.page), "utf8")
      : `<html><body>${(e.anchors ?? []).map((a) => `<a href="${a.url}">${a.title}</a>`).join("\n")}</body></html>`;
    const kept = jobAnchors(page, e.list).map((a) => a.url);
    const label = (u: string) => e.labels[u] ?? e.labels[decodeURI(u)] ?? "unlabelled";
    const real = Object.values(e.labels).filter((l) => l === "real").length;
    return {
      company: e.company,
      real,
      kept: kept.length,
      keptReal: kept.filter((u) => label(u) === "real").length,
      keptJunk: kept.filter((u) => label(u) === "junk").length,
      keptOther: kept.filter((u) => label(u) === "unlabelled"),
    };
  });
}

// Before the list rules that need a posting to look like one: 175 kept, 173 of them postings; junk was a lone category link on two lists.
test.skipIf(!CORPUS)("on the labelled lists every posting kept before is kept, and junk only as a lone link left to its page", () => {
  const rows = measure();
  const sum = (k: "real" | "kept" | "keptReal" | "keptJunk") => rows.reduce((n, r) => n + r[k], 0);
  console.log(rows.map((r) => `${r.company.padEnd(22)} real ${r.real} kept ${r.kept} postings ${r.keptReal} junk ${r.keptJunk} other ${r.keptOther.length}`).join("\n"));
  console.log(`TOTAL real ${sum("real")} kept ${sum("kept")} postings ${sum("keptReal")} junk ${sum("keptJunk")}`);
  expect(sum("keptReal")).toBeGreaterThanOrEqual(173);
  expect(rows.filter((r) => r.keptJunk > 0 && r.kept > 1).map((r) => r.company)).toEqual([]);
});
