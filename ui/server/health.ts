// How well each followed company is being read, from what the store already records: how discovery last found it
// (company_sources) and the company's refresh runs (source_runs). Read-only.
import type { Company } from "./companies.ts";
import { getCompanySource, sourceRuns, type CompanySource, type SourceRun, type Store } from "./db/index.ts";
import { sourceName } from "./discover/company.ts";
import { needsAttention } from "./refresh.ts";

// `unchecked`: followed, not read yet. `working`: the last read listed its jobs. `needs_look`: the site answers but
// the way we read it no longer finds jobs, and a better careers link fixes it. `cant_reach`: the last read failed;
// trying again may be enough. Times are ISO strings: when that read started.
export type CompanyHealth =
  | { state: "unchecked" }
  | { state: "working"; openJobs: number; checkedAt: string }
  | { state: "needs_look"; reason: "no_jobs_page" | "found_none"; checkedAt: string | null }
  | { state: "cant_reach"; checkedAt: string; lastReachedAt: string | null };

// Where the jobs are read from: an ATS reader by vendor, or the careers page itself.
export type ReadFrom = { vendor: string } | { page: string } | null;

type Finished = Extract<SourceRun, { outcome: "ok" | "error" }>;

// `runs` oldest first, as sourceRuns returns them.
export function healthOf(source: CompanySource | null, runs: readonly SourceRun[]): CompanyHealth {
  const finished = runs.filter((r): r is Finished => r.outcome !== null);
  const last = finished.at(-1);
  if (source?.method.kind === "none") return { state: "needs_look", reason: "no_jobs_page", checkedAt: last ? last.startedAt : null };
  if (!last) return { state: "unchecked" };
  if (last.outcome === "error") {
    const reached = finished.findLast((r) => r.outcome === "ok");
    return { state: "cant_reach", checkedAt: last.startedAt, lastReachedAt: reached ? reached.startedAt : null };
  }
  if (needsAttention(finished)) return { state: "needs_look", reason: "found_none", checkedAt: last.startedAt };
  return { state: "working", openJobs: last.fetched, checkedAt: last.startedAt };
}

function readFrom(source: CompanySource | null): ReadFrom {
  if (!source || source.method.kind === "none") return null;
  if (source.method.vendor) return { vendor: source.method.vendor };
  return { page: source.method.url };
}

export function companyHealth(store: Store, company: Pick<Company, "name">): { health: CompanyHealth; readFrom: ReadFrom } {
  const source = getCompanySource(store, company.name);
  return { health: healthOf(source, sourceRuns(store, sourceName(company.name))), readFrom: readFrom(source) };
}
