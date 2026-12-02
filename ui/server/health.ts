// How well each followed company is being read, from what the store already records: how discovery last found it
// (company_sources) and the company's refresh runs (source_runs). Read-only.
import { companyMatcher, type Company } from "./companies.ts";
import { getCompanySource, matchingJobs, sourceRuns, type CompanySource, type SourceRun, type Store } from "./db/index.ts";
import { blockOf, blockOfTrail, sourceName, type Block } from "./discover/company.ts";
import { nameDoubt } from "./discover/discover.ts";
import { needsAttention } from "./refresh.ts";

// `unchecked`: followed, not read yet. `working`: the last read listed its jobs. `needs_look`: the site answers but
// the way we read it no longer finds jobs, and a better careers link fixes it. `blocked`: the careers page turned the
// app away (`why`), which trying again does not fix. `cant_reach`: the last read failed some other way; trying again
// may be enough. Times are ISO strings: when that read started.
//
// `openJobs` counts the jobs the last read listed that pass the user's hard filters and the title gate: what the
// user would see. `onBoard` counts every posting it read, before those, and is what health is judged on: boards are
// read whole, with no date window, so a zero means the board listed nothing.
export type CompanyHealth =
  | { state: "unchecked" }
  | { state: "working"; openJobs: number; onBoard: number; checkedAt: string }
  | { state: "needs_look"; reason: "no_jobs_page" | "found_none"; checkedAt: string | null }
  | { state: "blocked"; why: Block; checkedAt: string | null; lastReachedAt: string | null }
  | { state: "cant_reach"; checkedAt: string; lastReachedAt: string | null };

type Finished = Extract<SourceRun, { outcome: "ok" | "error" }>;

// `runs` oldest first, as sourceRuns returns them. `matching` counts the jobs a read starting at `since` listed that
// the user would see; without it, every posting read counts.
export function healthOf(source: CompanySource | null, runs: readonly SourceRun[], matching?: (since: string) => number): CompanyHealth {
  const finished = runs.filter((r): r is Finished => r.outcome !== null);
  const last = finished.at(-1);
  const lastReachedAt = finished.findLast((r) => r.outcome === "ok")?.startedAt ?? null;
  if (source?.method.kind === "none") {
    const why = blockOfTrail(source.trail);
    const checkedAt = last ? last.startedAt : null;
    return why ? { state: "blocked", why, checkedAt, lastReachedAt } : { state: "needs_look", reason: "no_jobs_page", checkedAt };
  }
  if (!last) return { state: "unchecked" };
  if (last.outcome === "error") {
    const why = blockOf(last.error);
    return why ? { state: "blocked", why, checkedAt: last.startedAt, lastReachedAt } : { state: "cant_reach", checkedAt: last.startedAt, lastReachedAt };
  }
  if (needsAttention(finished)) return { state: "needs_look", reason: "found_none", checkedAt: last.startedAt };
  return { state: "working", openJobs: matching ? matching(last.startedAt) : last.fetched, onBoard: last.fetched, checkedAt: last.startedAt };
}

export function companyHealth(store: Store, company: Pick<Company, "name">): CompanyHealth {
  const name = sourceName(company.name);
  return healthOf(getCompanySource(store, company.name), sourceRuns(store, name), (since) => matchingJobs(store, name, since));
}

// A followed company as the Companies screen lists it. `inbox` counts the Inbox jobs that name it, whichever source
// found them: what a search for the company in the Inbox lists. `viaLinkedin` is true when LinkedIn is also searched
// for it by name, so its jobs still arrive when its careers page cannot be read. `doubt` holds what the careers site
// called itself when it was found by the company's name and discovery was not sure it is that company's.
export type FollowedView = { name: string; careersUrl: string; health: CompanyHealth; inbox: number; viaLinkedin: boolean; doubt: string[] | null };

export function followedViews(
  store: Store,
  followed: readonly Company[],
  { inbox, linkedinByName }: { inbox: readonly { company: string | null }[]; linkedinByName: boolean },
): FollowedView[] {
  const match = companyMatcher(followed);
  const counts = new Map<string, number>();
  for (const job of inbox) {
    const company = match(job.company);
    if (company) counts.set(company.name, (counts.get(company.name) ?? 0) + 1);
  }
  return followed.map(({ name, careersUrl }) => {
    const source = getCompanySource(store, name);
    return {
      name,
      careersUrl,
      health: companyHealth(store, { name }),
      inbox: counts.get(name) ?? 0,
      // refreshSources searches LinkedIn by name for every followed company it has no ATS reader for.
      viaLinkedin: linkedinByName && source?.method.kind !== "reader",
      doubt: source ? nameDoubt(source.trail) : null,
    };
  });
}
