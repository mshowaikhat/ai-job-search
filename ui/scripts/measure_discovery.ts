// Runs careers discovery from each company's original landing page and checks
// where it lands against the job source a person found by hand.
//
//   bun ui/scripts/measure_discovery.ts [--sites <file>] [--out <file>] [--rung plain|headless]
//                                       [--session <prefix>] [--parallel 4]
//
// A site agrees when discovery picks the same reader and board, the same list
// page, or a reader on the host the person's list is on. A `found` of null means
// the person found no public list; there `none` agrees.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { matchUrl, type Method } from "../server/discover/ats.ts";
import { discover, type Discovery } from "../server/discover/discover.ts";
import { systemRunner } from "../server/fetch/ladder.ts";

export type DiscoverySite = { name: string; start: string; found: string | null };
export type Verdict = "same" | "different" | "missed" | "both none" | "extra";
export type Measured = { site: DiscoverySite; discovery: Discovery; verdict: Verdict; seconds: number };

const path = (u: URL) => u.pathname.replace(/\/+$/, "").toLowerCase();

export function sameSource(method: Method, found: string): boolean {
  if (method.kind === "none") return false;
  const human = matchUrl(found);
  if (method.kind === "reader" && human?.kind === "reader") return method.vendor === human.vendor && method.board.toLowerCase() === human.board.toLowerCase();
  const [ours, theirs] = [new URL(method.url), new URL(found)];
  if (ours.hostname !== theirs.hostname) return false;
  return method.kind === "reader" || path(theirs) === "" || path(ours) === path(theirs);
}

export function verdictFor(method: Method, found: string | null): Verdict {
  if (found === null) return method.kind === "none" ? "both none" : "extra";
  if (method.kind === "none") return "missed";
  return sameSource(method, found) ? "same" : "different";
}

const md = (s: string) => s.replace(/\|/g, "\\|").replace(/\s+/g, " ");

function describe(m: Method): string {
  if (m.kind === "reader") return `reader ${m.vendor} \`${m.board}\``;
  if (m.kind === "list") return `list${m.vendor ? ` (${m.vendor}, no reader)` : ""} ${m.url}`;
  return "none";
}

function trailCell(d: Discovery): string {
  return d.trail
    .map((s) => `${s.depth}:${s.result}${s.rung ? `/${s.rung}` : ""}${s.jobLinks ? ` ${s.jobLinks} links` : ""} ${s.url}${s.note ? ` (${s.note})` : ""}`)
    .join("<br>");
}

export function formatReport(rows: Measured[], when: string): string {
  const withSource = rows.filter((r) => r.site.found !== null);
  const same = withSource.filter((r) => r.verdict === "same").length;
  const noneAgree = rows.filter((r) => r.verdict === "both none").length;
  const count = (v: Verdict) => rows.filter((r) => r.verdict === v).length;
  return [
    `# Careers discovery from the original landing pages (${when})`,
    "",
    `Same source as the person found: **${same} of ${withSource.length}** sites where a person found one.`,
    `No source on either side: ${noneAgree} of ${rows.length - withSource.length}. Different: ${count("different")}. Missed: ${count("missed")}. Found where the person found none: ${count("extra")}.`,
    "",
    "| Site | Start | Discovery | Person found | Verdict | Pages | Seconds | Trail |",
    "|---|---|---|---|---|---|---|---|",
    ...rows.map((r) =>
      `| ${md(r.site.name)} | ${md(r.site.start)} | ${md(describe(r.discovery.method))} | ${md(r.site.found ?? "none")} | ${r.verdict} | ${r.discovery.trail.filter((s) => s.result !== "matched").length} | ${r.seconds} | ${md(trailCell(r.discovery))} |`),
    "",
  ].join("\n");
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      sites: { type: "string", default: join(import.meta.dir, "discovery_sites.json") },
      out: { type: "string" },
      rung: { type: "string", default: "headless" },
      session: { type: "string", default: "dm" },
      parallel: { type: "string", default: "4" },
    },
  });
  if (values.rung !== "plain" && values.rung !== "headless") throw new Error("--rung is plain or headless");
  const maxRung = values.rung;
  const sites = JSON.parse(readFileSync(values.sites, "utf8")) as DiscoverySite[];
  const rows: Measured[] = new Array(sites.length);
  let next = 0;
  const worker = async () => {
    while (next < sites.length) {
      const i = next++;
      const site = sites[i]!;
      const t0 = performance.now();
      const discovery = await discover({ url: site.start }, { runner: systemRunner, maxRung, sessionPrefix: `${values.session}-${i}` });
      rows[i] = { site, discovery, verdict: verdictFor(discovery.method, site.found), seconds: Math.round((performance.now() - t0) / 1000) };
      console.error(`${site.name}: ${describe(discovery.method)} -> ${rows[i]!.verdict} (${rows[i]!.seconds}s)`);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Number(values.parallel)) }, worker));
  const report = formatReport(rows, new Date().toISOString().slice(0, 16).replace("T", " ") + " UTC");
  if (values.out) writeFileSync(values.out, report);
  else console.log(report);
}

if (import.meta.main) await main();
