import type { FollowedCompany } from "../companies.js"
import { CliError, factsLine, fold, isSaudi, stripInvisible } from "../helpers.js"
import type { Posting } from "../posting.js"
import { detect } from "../readers/index.js"

export interface SearchOpts {
  query: string
  /** undefined: Saudi Arabia or remote. "any": no filter. Otherwise a substring of the location. */
  location?: string
  jobage?: number
  page: number
  limit?: number
  format: "json" | "table" | "plain"
  companies: FollowedCompany[]
  /** Keep each posting's description in JSON output, for readers whose list already carries it. */
  withDescription?: boolean
  /** The user's places, the country among them: a reader that can filter asks the board for these only. */
  places?: string[]
}

type Status = "ok" | "no_reader" | "board_not_found" | "fetch_error"

interface CompanyReport {
  company: string
  status: Status
  vendor?: string
  board?: string
  count?: number
  error?: string
  /**
   * With --place, how the board was read. `asked`: the board was asked for the places themselves, and every posting it
   * answered is in one of them. `country`: the board was asked for the places' country through the site's own search,
   * which may answer jobs elsewhere, so each posting is to be judged by its place. `whole`: the board was read whole.
   */
  places?: "asked" | "country" | "whole"
  /**
   * With `places` asked or country: how many postings the whole board states, with no place filter. Left out when the
   * site states none. A board with none of its jobs in the places has `count` 0 and a `board_total` above 0.
   */
  board_total?: number
}

/** The search output contract: a posting without its description. */
function toResult(p: Posting) {
  return {
    id: p.id,
    title: p.title,
    company: p.company,
    location: p.location,
    date: p.date,
    url: p.url,
    vendor: p.vendor,
    job_id: p.job_id,
    remote: p.remote,
    employment_type: p.employment_type,
    closing_date: p.closing_date ?? null,
  }
}

type Result = ReturnType<typeof toResult>

const PARALLEL_BOARDS = 4

async function readCompany(entry: FollowedCompany, places: readonly string[]): Promise<{ report: CompanyReport; postings: Posting[] }> {
  const company = entry.name ?? entry.careers_url
  const found = detect(entry.careers_url)
  if (!found) return { report: { company, status: "no_reader" }, postings: [] }
  const { reader, board } = found
  const base = { company, vendor: reader.vendor, board }
  try {
    const read = places.length ? await reader.list(board, places) : await reader.list(board)
    if (read === null) return { report: { ...base, status: "board_not_found" }, postings: [] }
    const postings = Array.isArray(read) ? read : read.inPlaces
    const asked = !places.length
      ? {}
      : Array.isArray(read)
        ? { places: "whole" as const }
        : { places: read.asked === "places" ? ("asked" as const) : ("country" as const), ...(read.total !== null && { board_total: read.total }) }
    const named = entry.name ? postings.map((p) => ({ ...p, company: entry.name })) : postings
    return { report: { ...base, status: "ok", count: postings.length, ...asked }, postings: named }
  } catch (e) {
    return { report: { ...base, status: "fetch_error", error: e instanceof Error ? e.message : String(e) }, postings: [] }
  }
}

/** Read every board, a few at a time, keeping the companies' order in the report. */
async function readAll(companies: FollowedCompany[], places: readonly string[]) {
  const out: Awaited<ReturnType<typeof readCompany>>[] = new Array(companies.length)
  let next = 0
  const worker = async () => {
    while (next < companies.length) {
      const i = next++
      out[i] = await readCompany(companies[i], places)
    }
  }
  await Promise.all(Array.from({ length: Math.min(PARALLEL_BOARDS, companies.length) }, worker))
  return out
}

/** The term matched as one case-insensitive substring of the title; surrounding quotes are ignored. */
export function titleMatches(title: string, query: string): boolean {
  const term = fold(query.trim().replace(/^(["'])(.*)\1$/, "$2"))
  return fold(title).includes(term)
}

export function locationMatches(posting: Posting, location: string | undefined): boolean {
  if (location === undefined) return posting.remote || posting.location === null || isSaudi(posting.location)
  if (fold(location) === "any") return true
  return posting.location !== null && fold(posting.location).includes(fold(location))
}

export function isFresh(posting: Posting, jobage: number | undefined, today: Date): boolean {
  if (jobage === undefined || posting.date === null) return true
  const cutoff = new Date(today.getTime() - jobage * 86400000).toISOString().slice(0, 10)
  return posting.date >= cutoff
}

function problemLine(p: CompanyReport): string {
  return `! ${p.company}: ${p.status}${p.error ? ` (${p.error})` : ""}`
}

function renderTable(results: Result[], problems: CompanyReport[]): string {
  const lines: string[] = []
  if (results.length === 0) lines.push("No results.")
  else {
    const header = `${"TITLE".padEnd(42)} ${"COMPANY".padEnd(16)} ${"LOCATION".padEnd(28)} ${"DATE".padEnd(10)} ID`
    lines.push(header, "-".repeat(header.length + 24))
    for (const r of results) {
      lines.push(
        [
          r.title.slice(0, 42).padEnd(42),
          (r.company || "—").slice(0, 16).padEnd(16),
          (r.location || "—").slice(0, 28).padEnd(28),
          (r.date || "—").padEnd(10),
          r.id,
        ].join(" "),
      )
    }
  }
  return [...lines, ...problems.map(problemLine)].join("\n")
}

export async function runSearch(opts: SearchOpts): Promise<number> {
  const read = await readAll(opts.companies, opts.places ?? [])
  const companies = stripInvisible(read.map((r) => r.report))
  if (companies.some((c) => c.status === "fetch_error") && !companies.some((c) => c.status === "ok")) {
    const failures = companies.filter((c) => c.status === "fetch_error").map((c) => `${c.company}: ${c.error}`)
    throw new CliError(`every board failed to load - ${failures.join("; ")}`, "SEARCH_FAILED")
  }

  const today = new Date()
  const matched = read
    .flatMap((r) => r.postings)
    .filter((p) => titleMatches(p.title, opts.query) && locationMatches(p, opts.location) && isFresh(p, opts.jobage, today))
    .sort((a, b) => (b.date ?? "").localeCompare(a.date ?? ""))
  const size = opts.limit ?? matched.length
  const page = matched.slice((opts.page - 1) * size, opts.page * size)
  const results: Result[] = stripInvisible(
    page.map((p) => (opts.withDescription ? { ...toResult(p), description: p.description } : toResult(p))),
  )

  const problems = companies.filter((c) => c.status !== "ok")
  if (opts.format === "table") {
    process.stdout.write(renderTable(results, problems) + "\n")
  } else if (opts.format === "plain") {
    const blocks = results.map(
      (r) => `${r.title}\n  ${factsLine(r.company, r.location, r.date)}\n  id: ${r.id}\n  ${r.url}`,
    )
    process.stdout.write([...blocks, ...problems.map(problemLine)].join("\n\n") + "\n")
  } else {
    const meta = { count: results.length, total: matched.length, page: opts.page, companies }
    process.stdout.write(JSON.stringify({ meta, results }, null, 2) + "\n")
  }
  return 0
}
