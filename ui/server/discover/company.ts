// A followed company as a refresh source. Discovery finds how to read it the
// first time and remembers that in the DB; every refresh reads it that way,
// and a refresh that needs attention runs discovery again from the start URL.
import { existsSync, readFileSync } from "node:fs";
import { getCompanySource, setCompanySource, type CompanySource, type JobInput, type Store } from "../db/index.ts";
import { jobAnchors } from "../fetch/detect.ts";
import type { Outcome } from "../fetch/ladder.ts";
import type { Source, SourceResult, Window } from "../refresh.ts";
import type { Method, SourceMethod } from "./ats.ts";
import { nextStep, sameMethod, type DiscoverStart, type Discovery } from "./discover.ts";

export type Followed = { name: string; careersUrl: string };

export type CompanyDeps = {
  discover(start: DiscoverStart): Promise<Discovery>;
  // Runs the ats-search CLI on the reader's careers URL.
  readReader(method: Extract<SourceMethod, { kind: "reader" }>, window: Window): Promise<SourceResult>;
  // Renders a job list page through the ladder.
  readList(url: string): Promise<Outcome>;
};

export const sourceName = (company: string) => `company:${company}`;

function listPostings(source: string, company: string, out: Outcome): SourceResult {
  switch (out.kind) {
    case "ok":
      return {
        kind: "ok",
        postings: jobAnchors(out.html, out.finalUrl).map((a): JobInput => ({ source, url: a.url, title: a.title, company })),
      };
    case "captcha":
      return { kind: "error", message: `captcha at ${out.url}; open it and solve it yourself` };
    case "robots_disallowed":
      return { kind: "error", message: `robots.txt disallows ${out.url}` };
    case "blocked":
      return { kind: "error", message: `blocked on the ${out.rung} rung (${out.reason}${out.status ? ` ${out.status}` : ""})` };
    case "error":
      return { kind: "error", message: out.message };
  }
}

export function followedSource(store: Store, company: Followed, deps: CompanyDeps): Source {
  const name = sourceName(company.name);
  // Discovery runs at most once per refresh of this company.
  let discovered = false;

  // A `none` never replaces a way that worked: the site may only be down.
  async function find(previous: Method | null): Promise<boolean> {
    discovered = true;
    const d = await deps.discover({ url: company.careersUrl });
    if (previous && previous.kind !== "none" && d.method.kind === "none") return false;
    setCompanySource(store, company.name, { startUrl: company.careersUrl, method: d.method, trail: d.trail });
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
      case "list":
        return listPostings(name, company.name, await deps.readList(method.url));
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
      return find(getCompanySource(store, company.name)?.method ?? null);
    },
  };
}

// profile/followed_companies.json: the list the ats-search CLI reads too.
export function loadFollowed(path: string): Followed[] {
  if (!existsSync(path)) return [];
  const body: unknown = JSON.parse(readFileSync(path, "utf8"));
  if (!Array.isArray(body)) throw new Error(`${path} must hold a JSON list of { "name", "careers_url" } objects`);
  return body.map((e: unknown, i) => {
    const { name, careers_url } = (e ?? {}) as { name?: unknown; careers_url?: unknown };
    if (typeof careers_url !== "string" || !URL.canParse(careers_url.trim())) throw new Error(`${path} entry ${i} needs a "careers_url" URL`);
    const url = careers_url.trim();
    return { name: typeof name === "string" && name.trim() ? name.trim() : new URL(url).hostname, careersUrl: url };
  });
}
