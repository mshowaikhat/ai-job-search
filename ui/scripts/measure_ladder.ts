// Runs every ladder rung on its own against each site, so each rung gets its
// own success rate, and prints a Markdown table plus a per-rung summary.
//
//   bun ui/scripts/measure_ladder.ts [--rungs 1,2,3] [--sites <file>] [--out <file>] [--profile <dir>] [--session <prefix>]
//
// Sites are visited one at a time with one attempt per rung. A robots.txt
// "do not retry" skips the browser rungs, and a captcha skips every rung above it.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { jobLinks } from "../server/fetch/detect.ts";
import { attempt, robotsOnce, RUNG_ORDER, systemRunner, type Outcome, type Rung, type Runner } from "../server/fetch/ladder.ts";

export type Site = { name: string; url: string };
export type Cell = { kind: "measured"; outcome: Outcome; jobs: number | null } | { kind: "skipped"; why: string };
export type Row = { site: Site; cells: Partial<Record<Rung, Cell>> };

export function parseRungs(spec: string): Rung[] {
  return spec.split(",").map((s) => {
    const rung = RUNG_ORDER[Number(s.trim()) - 1];
    if (!rung) throw new Error(`--rungs takes numbers 1-${RUNG_ORDER.length}, got "${s}"`);
    return rung;
  });
}

export async function measureSite(site: Site, rungs: Rung[], runner: Runner, profileDir?: string, sessionPrefix?: string): Promise<Row> {
  const ctx = { runner, profileDir, sessionPrefix, robots: robotsOnce(site.url, runner) };
  const cells: Row["cells"] = {};
  let stop: string | undefined;
  for (const rung of RUNG_ORDER.filter((r) => rungs.includes(r))) {
    if (stop) {
      cells[rung] = { kind: "skipped", why: stop };
      continue;
    }
    const outcome = await attempt(rung, site.url, ctx);
    cells[rung] = { kind: "measured", outcome, jobs: outcome.kind === "ok" ? jobLinks(outcome.html, outcome.finalUrl).size : null };
    if (outcome.kind === "captcha") stop = `after captcha on ${rung}`;
    if (outcome.kind === "robots_disallowed" || outcome.kind === "robots_unconfirmed") stop = outcome.kind;
  }
  return { site, cells };
}

const md = (s: string) => s.replace(/\|/g, "\\|").replace(/\s+/g, " ");

export function outcomeLabel(o: Outcome): string {
  switch (o.kind) {
    case "blocked":
      return `blocked(${o.reason === "status" ? o.status : o.reason})`;
    case "error":
      return `error: ${md(o.message).slice(0, 60)}`;
    default:
      return o.kind;
  }
}

function cellLabel(cell: Cell | undefined): string {
  if (!cell) return "not measured";
  return cell.kind === "skipped" ? `skipped (${cell.why})` : outcomeLabel(cell.outcome);
}

const SUMMARY_KINDS = ["ok", "blocked", "captcha", "needs_visible", "robots_disallowed", "robots_unconfirmed", "error"] as const;

export function formatReport(rows: Row[], measured: Rung[]): string {
  const jobRungs = RUNG_ORDER.filter((r) => measured.includes(r));
  const head = ["Site", ...RUNG_ORDER, ...jobRungs.map((r) => `${r} job links`)];
  const lines = [`| ${head.join(" | ")} |`, `|${head.map(() => "---").join("|")}|`];
  for (const { site, cells } of rows) {
    const jobs = jobRungs.map((r) => {
      const c = cells[r];
      return c?.kind === "measured" && c.jobs !== null ? String(c.jobs) : "-";
    });
    lines.push(`| ${[md(site.name), ...RUNG_ORDER.map((r) => cellLabel(cells[r])), ...jobs].join(" | ")} |`);
  }
  const sumHead = ["Rung", "ok", "ok with job links", ...SUMMARY_KINDS.slice(1), "skipped"];
  lines.push("", `| ${sumHead.join(" | ")} |`, `|${sumHead.map(() => "---").join("|")}|`);
  const n = rows.length;
  for (const rung of jobRungs) {
    const cells = rows.map((r) => r.cells[rung]);
    const outcomes = cells.flatMap((c) => (c?.kind === "measured" ? [c] : []));
    const count = (kind: Outcome["kind"]) => outcomes.filter((c) => c.outcome.kind === kind).length;
    const withJobs = outcomes.filter((c) => (c.jobs ?? 0) > 0).length;
    const skipped = cells.filter((c) => c?.kind === "skipped").length;
    lines.push(`| ${[rung, `${count("ok")}/${n}`, `${withJobs}/${n}`, ...SUMMARY_KINDS.slice(1).map((k) => String(count(k))), String(skipped)].join(" | ")} |`);
  }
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
    },
  });
  const rungs = parseRungs(values.rungs);
  if (rungs.includes("visible") && !values.profile) throw new Error("rung 3 needs --profile <dir>");
  const sites = JSON.parse(readFileSync(values.sites, "utf8")) as Site[];
  const rows: Row[] = [];
  for (const site of sites) {
    console.error(`measuring ${site.name}`);
    rows.push(await measureSite(site, rungs, systemRunner, values.profile, values.session));
  }
  const report = formatReport(rows, rungs);
  process.stdout.write(report);
  if (values.out) writeFileSync(values.out, report);
}
