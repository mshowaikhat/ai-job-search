// The jobs the app finds, written into upstream's job_scraper/seen_jobs.json through upstream's own writer
// (tools/scrape_state.py store), so /scrape treats them as seen and /rank can rank them. The writer deduplicates
// against the file and the tracker and only ever adds entries, so sending every Inbox job each check is safe: a job
// already there is left as it is, its /rank fields included.
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Store } from "./db/index.ts";
import { isLinkedInPosting, LINKEDIN } from "./linkedin.ts";

const PYTHON = process.platform === "win32" ? "python" : "python3";
const UPSTREAM_TYPES = ["full_time", "part_time", "contract", "freelance"];
const day = (iso: string | null) => (iso && /^\d{4}-\d{2}-\d{2}/.test(iso) ? iso.slice(0, 10) : null);

// One entry in the shape /scrape stores (job-scraper SKILL.md Step 4). A set-aside job is stored `skipped` with fit
// low, as /scrape stores the postings it passes over.
export type ScrapeEntry = {
  title: string; company: string | null; url: string; location: string | null; first_seen: string; posted_date: string | null;
  deadline: null; employment_type: string | null; fit: "high" | "medium" | "low"; status: "new" | "skipped"; portal: string; source: "cli";
};

export function scrapeEntries({ db }: Store): ScrapeEntry[] {
  type Row = {
    title: string; company: string | null; url: string; location: string | null; firstSeen: string; postedAt: string | null;
    employmentType: string | null; source: string; tier: string | null; hidden: number;
  };
  return db
    .query<Row, []>(
      `SELECT j.title, c.name AS company, j.url, j.location, j.first_seen AS firstSeen, j.posted_at AS postedAt,
         j.employment_type AS employmentType, j.source, r.tier,
         EXISTS (SELECT 1 FROM filter_results f WHERE f.job_id = j.id AND f.outcome = 'failed') AS hidden
       FROM jobs j JOIN job_status s ON s.job_id = j.id LEFT JOIN companies c ON c.id = j.company_id
       LEFT JOIN job_relevance r ON r.job_id = j.id
       WHERE s.status = 'new' AND NOT EXISTS (SELECT 1 FROM merged_jobs m WHERE m.job_id = j.id)
       ORDER BY j.first_seen, j.id`,
    )
    .all()
    .filter((r) => /^https?:\/\/\S+$/.test(r.url) && r.title.trim())
    .map((r) => {
      const aside = r.hidden === 1 || r.tier === "off_target";
      return {
        title: r.title, company: r.company, url: r.url, location: r.location, first_seen: day(r.firstSeen)!, posted_date: day(r.postedAt),
        deadline: null, employment_type: r.employmentType && UPSTREAM_TYPES.includes(r.employmentType) ? r.employmentType : null,
        fit: aside ? "low" : r.tier === "on_target" ? "high" : "medium", status: aside ? "skipped" : "new",
        // A followed company's own board is read through ats-search or its careers page.
        portal: r.source === LINKEDIN || !r.source.startsWith("company:") ? r.source : isLinkedInPosting(r.url) ? LINKEDIN : "ats-search", source: "cli",
      };
    });
}

// Adds the entries seen_jobs.json lacks, through `<repo>/tools/scrape_state.py store`. Returns how many it added, or
// why it could not. A repo without upstream's tools (a bare profile folder) has nothing to keep in step.
export async function shareFound(repo: string, entries: readonly ScrapeEntry[]): Promise<{ added: number } | { error: string }> {
  const tool = join(repo, "tools", "scrape_state.py");
  if (!existsSync(tool)) return { error: `no ${tool}` };
  if (entries.length === 0) return { added: 0 };
  const dir = mkdtempSync(join(tmpdir(), "ksa-scrape-"));
  try {
    const file = join(dir, "found.json");
    writeFileSync(file, JSON.stringify(entries));
    const proc = Bun.spawn([PYTHON, tool, "store", "--results", file], {
      cwd: repo, windowsHide: true, stdout: "pipe", stderr: "pipe", env: { ...process.env, PYTHONIOENCODING: "utf-8" },
    });
    const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
    if (code !== 0) return { error: `scrape_state.py store exited ${code}: ${(stderr || stdout).trim().slice(0, 300)}` };
    return { added: (JSON.parse(stdout) as { added: string[] }).added.length };
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
