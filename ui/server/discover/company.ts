// A followed company as a refresh source. Discovery finds how to read it the
// first time and remembers that in the DB; every refresh reads it that way,
// and a refresh that needs attention runs discovery again from the start URL.
import type { Company } from "../companies.ts";
import { linkedinCompanyLists } from "../linkedin.ts";
import { getCompanySource, setCompanySource, type CompanySource, type JobInput, type Store } from "../db/index.ts";
import { jobAnchors } from "../fetch/detect.ts";
import type { Outcome, RobotsOverride } from "../fetch/ladder.ts";
import type { Source, SourceResult, Window } from "../refresh.ts";
import type { SourceMethod } from "./ats.ts";
import { nameDoubt, nextStep, sameMethod, type DiscoverStart, type Discovery, type TrailStep } from "./discover.ts";

export type CompanyDeps = {
  // Both ladder uses get the company's robots override, null when it is off.
  discover(start: DiscoverStart, robotsOverride: RobotsOverride | null): Promise<Discovery>;
  // Runs the ats-search CLI on the reader's careers URL.
  readReader(method: Extract<SourceMethod, { kind: "reader" }>, window: Window): Promise<SourceResult>;
  // Renders a job list page through the ladder.
  readList(url: string, robotsOverride: RobotsOverride | null): Promise<Outcome>;
  // The user's LinkedIn places: a company's LinkedIn jobs list is read in each of them, not worldwide.
  places?: readonly string[];
};

export const sourceName = (company: string) => `company:${company}`;

// The ways a careers page turns the app away, as distinct from a page that is down: its robots.txt asks automated
// tools to stay out, it wants a person to pass a check, or it refuses the request. The Companies screen words each.
export type Block = "robots" | "captcha" | "refused";
type Blocking = Extract<Outcome["kind"], "robots_disallowed" | "captcha" | "blocked">;
const BLOCK: Record<Blocking, Block> = { robots_disallowed: "robots", captcha: "captcha", blocked: "refused" };
// How a failed read's error starts for each. One table writes the error and reads it back from a stored run.
const BLOCK_ERROR: Record<Block, string> = { robots: "robots.txt disallows ", captcha: "captcha at ", refused: "blocked on the " };

// Why a stored run's error says the page turned the app away, or null when it failed some other way.
export function blockOf(error: string): Block | null {
  return (Object.keys(BLOCK_ERROR) as Block[]).find((b) => error.startsWith(BLOCK_ERROR[b])) ?? null;
}

// The same for a discovery that found no job list: the last page on its way that turned the app away, if one did.
export function blockOfTrail(trail: readonly TrailStep[]): Block | null {
  const step = trail.findLast((s) => s.result in BLOCK);
  return step ? BLOCK[step.result as Blocking] : null;
}

function listPostings(source: string, company: string, out: Outcome): SourceResult {
  switch (out.kind) {
    case "ok":
      return {
        kind: "ok",
        postings: jobAnchors(out.html, out.finalUrl).map((a): JobInput => ({ source, url: a.url, title: a.title, company })),
      };
    case "captcha":
      return { kind: "error", message: `${BLOCK_ERROR.captcha}${out.url}; open it and solve it yourself` };
    case "robots_disallowed":
      return { kind: "error", message: `${BLOCK_ERROR.robots}${out.url}` };
    case "blocked":
      return { kind: "error", message: `${BLOCK_ERROR.refused}${out.rung} rung (${out.reason}${out.status ? ` ${out.status}` : ""})` };
    case "error":
      return { kind: "error", message: out.message };
  }
}

export function followedSource(store: Store, company: Pick<Company, "name" | "careersUrl" | "robotsOverride">, deps: CompanyDeps): Source {
  const name = sourceName(company.name);
  // Discovery runs at most once per refresh of this company.
  let discovered = false;

  // A `none` never replaces a way that worked: the site may only be down. A doubt about whose site the link is stays
  // with the link: looking again from it does not settle that.
  async function find(before: CompanySource | null): Promise<boolean> {
    discovered = true;
    const previous = before?.method ?? null;
    const d = await deps.discover({ url: company.careersUrl }, company.robotsOverride);
    if (previous && previous.kind !== "none" && d.method.kind === "none") return false;
    const doubt = before?.startUrl === company.careersUrl && nameDoubt(before.trail) ? before.trail[0]! : null;
    setCompanySource(store, company.name, { startUrl: company.careersUrl, method: d.method, trail: doubt ? [doubt, ...d.trail] : d.trail });
    return !previous || !sameMethod(previous, d.method);
  }

  async function read({ method, trail }: CompanySource, window: Window): Promise<SourceResult> {
    switch (method.kind) {
      case "reader": {
        const result = await deps.readReader(method, window);
        if (result.kind === "error") return result;
        // One board: a board the CLI could not read is this source's error, not a warning.
        if (result.postings.length === 0 && result.warnings?.length) return { kind: "error", message: result.warnings.join("; ") };
        return { ...result, postings: result.postings.map((p) => ({ ...p, source: name, company: company.name })) };
      }
      case "list": {
        const lists = linkedinCompanyLists(method.url, deps.places ?? []) ?? [method.url];
        const results = [];
        for (const url of lists) results.push(listPostings(name, company.name, await deps.readList(url, company.robotsOverride)));
        const ok = results.filter((r): r is Extract<SourceResult, { kind: "ok" }> => r.kind === "ok");
        // One place that cannot be read is a warning when another can; with none read, the first one's error.
        if (ok.length === 0) return results[0]!;
        const postings = [...new Map(ok.flatMap((r) => r.postings).map((p) => [p.url, p])).values()];
        const warnings = results.flatMap((r, i) => (r.kind === "error" ? [`${lists[i]}: ${r.message}`] : []));
        return { kind: "ok", postings, ...(warnings.length ? { warnings } : {}) };
      }
      case "none":
        return { kind: "error", message: nextStep(company.name, { method, trail }) };
    }
  }

  return {
    name,
    async run(window) {
      discovered = false;
      let stored = getCompanySource(store, company.name);
      if (!stored || stored.startUrl !== company.careersUrl) {
        await find(null);
        stored = getCompanySource(store, company.name)!;
      }
      return read(stored, window);
    },
    async rediscover() {
      if (discovered) return false;
      return find(getCompanySource(store, company.name));
    },
  };
}
