// Developer check: do the ladder rungs see the same job postings? Runs every
// rung against each site without stopping at the first success, extracts each
// rung's set of job links, and reports which rung found links the others missed.
//
//   bun ui/scripts/compare_ladder.ts [--rungs 1,2,3] [--sites <file>] [--out <file>]
//                                    [--profile <dir>] [--session <prefix>] [--max-distance 0.2]
//
// Exits 1 when any site's rungs disagree by more than --max-distance (Jaccard
// distance of the link sets). A robots.txt "do not retry" keeps the browser
// rungs out of the comparison. A captcha ends only the rung that met it, which
// then counts as having found nothing. Not part of the refresh path.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { jobLinks } from "../server/fetch/detect.ts";
import { attempt, robotsOnce, RUNG_ORDER, systemRunner, type Outcome, type Rung, type Runner } from "../server/fetch/ladder.ts";
import { outcomeLabel, parseRungs, type Site } from "./measure_ladder.ts";

export type RungLinks = { rung: Rung; outcome: Outcome; links: ReadonlySet<string> };

export type RungDiff = { rung: Rung; outcome: Outcome; size: number; only: string[]; missing: number };

// rungs: those robots.txt let try; excluded: the rest. distance: 1 - inAll / union over rungs.
export type SiteDiff = { site: Site; rungs: RungDiff[]; excluded: RungLinks[]; union: number; inAll: number; distance: number };

export const DEFAULT_MAX_DISTANCE = 0.2;

export async function collectSite(site: Site, rungs: Rung[], runner: Runner, profileDir?: string, sessionPrefix?: string): Promise<RungLinks[]> {
  const ctx = { runner, profileDir, sessionPrefix, robots: robotsOnce(site.url, runner) };
  const out: RungLinks[] = [];
  for (const rung of RUNG_ORDER.filter((r) => rungs.includes(r))) {
    const outcome = await attempt(rung, site.url, ctx);
    out.push({ rung, outcome, links: outcome.kind === "ok" ? jobLinks(outcome.html, outcome.finalUrl) : new Set() });
  }
  return out;
}

export function diffSite(site: Site, results: RungLinks[]): SiteDiff {
  // A rung robots.txt kept out, by a Disallow or by not being loadable, read nothing to compare.
  const kept = (r: RungLinks) => r.outcome.kind === "robots_disallowed" || r.outcome.kind === "robots_unconfirmed";
  const compared = results.filter((r) => !kept(r));
  const excluded = results.filter(kept);
  const union = new Set(compared.flatMap((r) => [...r.links]));
  const inAll = [...union].filter((l) => compared.every((r) => r.links.has(l))).length;
  const rungs = compared.map(({ rung, outcome, links }) => ({
    rung,
    outcome,
    size: links.size,
    only: [...links].filter((l) => compared.every((o) => o.rung === rung || !o.links.has(l))).sort(),
    missing: union.size - links.size,
  }));
  return { site, rungs, excluded, union: union.size, inAll, distance: union.size === 0 ? 0 : 1 - inAll / union.size };
}

export const disagrees = (d: SiteDiff, maxDistance: number) => d.distance > maxDistance;

const md = (s: string) => s.replace(/\|/g, "\\|").replace(/\s+/g, " ");
const SAMPLE = 5;

function cell(d: SiteDiff, rung: Rung): string {
  const r = d.rungs.find((x) => x.rung === rung);
  if (!r) return d.excluded.find((x) => x.rung === rung)?.outcome.kind ?? "not measured";
  const label = r.outcome.kind === "ok" ? String(r.size) : `${outcomeLabel(r.outcome)}, 0`;
  return `${label} (+${r.only.length} only, -${r.missing})`;
}

export function formatComparison(diffs: SiteDiff[], maxDistance: number): string {
  const head = ["Site", ...RUNG_ORDER, "union", "in all", "distance", "verdict"];
  const lines = [
    `Cells: links found (+links no other rung found, -links this rung missed). Disagree means distance > ${maxDistance}.`,
    "",
    `| ${head.join(" | ")} |`,
    `|${head.map(() => "---").join("|")}|`,
  ];
  for (const d of diffs) {
    const verdict = d.rungs.length < 2 ? "n/a (one rung)" : disagrees(d, maxDistance) ? "disagree" : "agree";
    lines.push(`| ${[md(d.site.name), ...RUNG_ORDER.map((r) => cell(d, r)), d.union, d.inAll, d.distance.toFixed(2), verdict].join(" | ")} |`);
  }
  const details = diffs.flatMap((d) =>
    d.rungs
      .filter((r) => r.only.length > 0)
      .map((r) => `- ${md(d.site.name)}, only ${r.rung} (${r.only.length}): ${r.only.slice(0, SAMPLE).join(" ")}${r.only.length > SAMPLE ? " ..." : ""}`),
  );
  if (details.length) lines.push("", "Links one rung found and no other did:", "", ...details);
  const bad = diffs.filter((d) => disagrees(d, maxDistance)).length;
  lines.push("", `${bad} of ${diffs.length} sites disagree beyond ${maxDistance}.`);
  return lines.join("\n") + "\n";
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      rungs: { type: "string", default: "1,2,3" },
      sites: { type: "string", default: join(import.meta.dir, "ladder_sites.json") },
      out: { type: "string" },
      profile: { type: "string" },
      session: { type: "string" },
      "max-distance": { type: "string", default: String(DEFAULT_MAX_DISTANCE) },
    },
  });
  const rungs = parseRungs(values.rungs);
  if (rungs.includes("visible") && !values.profile) throw new Error("rung 3 needs --profile <dir>");
  const maxDistance = Number(values["max-distance"]);
  if (!(maxDistance >= 0 && maxDistance <= 1)) throw new Error("--max-distance takes a number from 0 to 1");
  const sites = JSON.parse(readFileSync(values.sites, "utf8")) as Site[];
  const diffs: SiteDiff[] = [];
  for (const site of sites) {
    console.error(`comparing ${site.name}`);
    diffs.push(diffSite(site, await collectSite(site, rungs, systemRunner, values.profile, values.session)));
  }
  const report = formatComparison(diffs, maxDistance);
  process.stdout.write(report);
  if (values.out) writeFileSync(values.out, report);
  process.exitCode = diffs.some((d) => disagrees(d, maxDistance)) ? 1 : 0;
}
