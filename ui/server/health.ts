// How well each followed company is being read, from what the store already records: how discovery last found it
// (company_sources) and the company's refresh runs (source_runs). Read-only.
import type { Company } from "./companies.ts";
import { getCompanySource, matchingJobs, sourceRuns, type CompanySource, type SourceRun, type Store } from "./db/index.ts";
import { sourceName } from "./discover/company.ts";
import { needsAttention } from "./refresh.ts";

// `unchecked`: followed, not read yet. `working`: the last read listed its jobs. `needs_look`: the site answers but
// the way we read it no longer finds jobs, and a better careers link fixes it. `cant_reach`: the last read failed;
// trying again may be enough. Times are ISO strings: when that read started.
//
// `openJobs` counts the jobs the last read listed that pass the user's hard filters and the title gate: what the
// user would see. `onBoard` counts every posting it read, before those, and is what health is judged on: boards are
// read whole, with no date window, so a zero means the board listed nothing.
export type CompanyHealth =
  | { state: "unchecked" }
  | { state: "working"; openJobs: number; onBoard: number; checkedAt: string }
  | { state: "needs_look"; reason: "no_jobs_page" | "found_none"; checkedAt: string | null }
  | { state: "cant_reach"; checkedAt: string; lastReachedAt: string | null };

// Where the jobs are read from: an ATS reader by vendor, or the careers page itself.
export type ReadFrom = { vendor: string } | { page: string } | null;

type Finished = Extract<SourceRun, { outcome: "ok" | "error" }>;

// `runs` oldest first, as sourceRuns returns them. `matching` counts the jobs a read starting at `since` listed that
// the user would see; without it, every posting read counts.
export function healthOf(source: CompanySource | null, runs: readonly SourceRun[], matching?: (since: string) => number): CompanyHealth {
  const finished = runs.filter((r): r is Finished => r.outcome !== null);
  const last = finished.at(-1);
  if (source?.method.kind === "none") return { state: "needs_look", reason: "no_jobs_page", checkedAt: last ? last.startedAt : null };
  if (!last) return { state: "unchecked" };
  if (last.outcome === "error") {
    const reached = finished.findLast((r) => r.outcome === "ok");
    return { state: "cant_reach", checkedAt: last.startedAt, lastReachedAt: reached ? reached.startedAt : null };
  }
  if (needsAttention(finished)) return { state: "needs_look", reason: "found_none", checkedAt: last.startedAt };
  return { state: "working", openJobs: matching ? matching(last.startedAt) : last.fetched, onBoard: last.fetched, checkedAt: last.startedAt };
}

function readFrom(source: CompanySource | null): ReadFrom {
  if (!source || source.method.kind === "none") return null;
  if (source.method.vendor) return { vendor: source.method.vendor };
  return { page: source.method.url };
}

export function companyHealth(store: Store, company: Pick<Company, "name">): { health: CompanyHealth; readFrom: ReadFrom } {
  const source = getCompanySource(store, company.name);
  const name = sourceName(company.name);
  return { health: healthOf(source, sourceRuns(store, name), (since) => matchingJobs(store, name, since)), readFrom: readFrom(source) };
}
