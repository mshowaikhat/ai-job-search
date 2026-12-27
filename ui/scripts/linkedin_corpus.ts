// The LinkedIn corpus the request harness replays (scripts/linkedin_harness.ts, test/fake_linkedin_cli.ts): the
// LinkedIn cards a real profile stored, its preferences and follow list, and how each followed company's careers page
// is read. The corpus is a person's own data, so it lives outside the repository (LINKEDIN_CORPUS); this file holds
// only its shape, the loader and the builder.
//
//   bun scripts/linkedin_corpus.ts --profile <profile folder> [--db <its jobs.db, or a whole copy>] --out <corpus folder>
//
// The preferences are copied without `scoring`: the harness never scores, and a runtime this copy of the app does not
// know would stop it loading them. A company's careers jobs are capped at CAREERS_JOBS: the harness counts LinkedIn
// requests, and a careers page only needs to take about as long as it did.
import { Database } from "bun:sqlite";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { companyMatcher, loadCompanies } from "../server/companies.ts";

export const CORPUS = process.env.LINKEDIN_CORPUS ?? "";
const CAREERS_JOBS = 20;
const DAY_MS = 86_400_000;

// One stored LinkedIn card. `ageDays` is how old the posting was on the day the profile stored it.
export type Card = {
  id: string; url: string; title: string; company: string | null; companyUrl: string | null; location: string | null;
  ageDays: number; description: string | null;
};
export type CareersJob = { url: string; title: string; location: string | null; description: string | null };
// How the app reads a followed company's careers page (db company_sources), and the jobs it listed.
export type Careers = {
  name: string; startUrl: string; kind: "reader" | "list" | "none"; vendor: string | null; board: string | null; url: string | null;
  rung: "plain" | "headless" | "visible" | null; jobs: CareersJob[];
};

export const corpusFiles = (dir: string) => ({
  cards: join(dir, "cards.json"),
  careers: join(dir, "careers.json"),
  prefs: join(dir, "preferences.json"),
  companies: join(dir, "followed_companies.json"),
});

export function loadCards(dir: string): Card[] {
  return JSON.parse(readFileSync(corpusFiles(dir).cards, "utf8")) as Card[];
}

export function loadCareers(dir: string): Careers[] {
  return JSON.parse(readFileSync(corpusFiles(dir).careers, "utf8")) as Careers[];
}

type JobRow = { portalId: string | null; url: string; title: string; company: string | null; location: string | null; postedAt: string | null; firstSeen: string; description: string | null };
type SourceRow = { name: string; startUrl: string; kind: Careers["kind"]; vendor: string | null; board: string | null; url: string | null; rung: Careers["rung"] };

function build(profile: string, dbPath: string, out: string): void {
  const files = corpusFiles(out);
  const followedFile = join(profile, "followed_companies.json");
  const loaded = loadCompanies(followedFile, "followed");
  if (!loaded.ok) throw new Error(loaded.errors.join("\n"));
  const byName = companyMatcher(loaded.companies);
  const db = new Database(dbPath, { readonly: true });
  const jobs = db.query<JobRow, []>(
    `SELECT j.portal_id AS portalId, j.url, j.title, c.name AS company, j.location, j.posted_at AS postedAt, j.first_seen AS firstSeen, j.description
     FROM jobs j LEFT JOIN companies c ON c.id = j.company_id ORDER BY j.id`,
  ).all();
  const isLinkedIn = (url: string) => /(^|\.)linkedin\.com\/jobs\/view\//i.test(url.replace(/^https?:\/\//, ""));
  const cards: Card[] = jobs.filter((j) => isLinkedIn(j.url)).map((j) => {
    const seen = Date.parse(j.firstSeen.slice(0, 10));
    const posted = j.postedAt ? Date.parse(j.postedAt) : seen;
    return {
      id: j.portalId ?? j.url.match(/(\d+)\/?$/)?.[1] ?? j.url, url: j.url, title: j.title, company: j.company,
      companyUrl: (j.company && byName(j.company)?.linkedinUrl) || null, location: j.location,
      ageDays: Math.max(0, Math.round((seen - posted) / DAY_MS)), description: j.description,
    };
  });
  const sources = db.query<SourceRow, []>(
    `SELECT c.name, s.start_url AS startUrl, s.kind, s.vendor, s.board, s.url, s.read_rung AS rung FROM company_sources s JOIN companies c ON c.id = s.company_id`,
  ).all();
  const careersJobs = db.query<CareersJob, [string]>(
    `SELECT j.url, j.title, j.location, j.description FROM jobs j JOIN companies c ON c.id = j.company_id
     WHERE c.name = ? AND j.url NOT LIKE '%linkedin.com/%' ORDER BY j.first_seen, j.id LIMIT ${CAREERS_JOBS}`,
  );
  const careers: Careers[] = sources.map((s) => ({ ...s, jobs: careersJobs.all(s.name) }));
  db.close();
  const { scoring: _scoring, ...prefs } = JSON.parse(readFileSync(join(profile, "preferences.json"), "utf8")) as Record<string, unknown>;
  mkdirSync(out, { recursive: true });
  writeFileSync(files.cards, JSON.stringify(cards, null, 1) + "\n");
  writeFileSync(files.careers, JSON.stringify(careers, null, 1) + "\n");
  writeFileSync(files.prefs, JSON.stringify(prefs, null, 2) + "\n");
  writeFileSync(files.companies, readFileSync(followedFile));
  console.log(`${cards.length} cards, ${careers.length} careers pages, ${loaded.companies.length} followed companies written to ${out}`);
}

if (import.meta.main) {
  const { values } = parseArgs({ options: { profile: { type: "string" }, db: { type: "string" }, out: { type: "string", default: CORPUS } } });
  if (!values.profile || !values.out) throw new Error("usage: bun scripts/linkedin_corpus.ts --profile <folder> [--db <jobs.db>] --out <folder>");
  const profile = resolve(values.profile);
  build(profile, resolve(values.db ?? join(profile, "jobs.db")), resolve(values.out));
}
