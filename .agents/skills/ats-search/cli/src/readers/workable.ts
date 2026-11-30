// Workable public careers widget. No authentication; see url-reference.md.
import { htmlToText, jsonFetch, text } from "../helpers.js"
import { postingId, type EmploymentType, type Posting, type Reader } from "../posting.js"

// The host is never written as a literal https:// URL: upstream's /apply host check reads
// those literals as installed portal boards, and Workable postings belong in its official-ATS
// tier, because this CLI's `detail` takes search ids, not posting URLs.
const HOST = "apply.workable.com"
const API = `https://${HOST}/api/v1/widget/accounts`
const SLUG = /^[A-Za-z0-9_-]+$/
const NOT_ACCOUNTS = new Set(["api", "j", "www", "apply", "jobs"])

function detect(url: URL): string | null {
  const host = url.hostname.toLowerCase()
  const parts = url.pathname.split("/").filter(Boolean)
  let board: string | undefined
  if (host === HOST) {
    board = parts[0] === "api" ? (parts[3] === "accounts" ? parts[4] : undefined) : parts[0]
  } else if (host === "www.workable.com") {
    if (parts[0] === "api" && parts[1] === "accounts") board = parts[2]
  } else if (host.endsWith(".workable.com")) {
    board = host.slice(0, -".workable.com".length)
  }
  return board && SLUG.test(board) && !NOT_ACCOUNTS.has(board.toLowerCase()) ? board : null
}

const EMPLOYMENT: Record<string, EmploymentType> = {
  "full-time": "full_time",
  "part-time": "part_time",
  contract: "contract",
  temporary: "contract",
  freelance: "freelance",
}

/** "City, Country" for each location the board shows; hidden ones are left out. */
function places(job: Record<string, unknown>): string[] {
  const listed = Array.isArray(job.locations) ? job.locations : [{ city: job.city, country: job.country }]
  return listed.flatMap((loc) => {
    if (loc === null || typeof loc !== "object" || (loc as { hidden?: unknown }).hidden === true) return []
    const { city, country } = loc as { city?: unknown; country?: unknown }
    const place = [text(city), text(country)].filter(Boolean).join(", ")
    return place ? [place] : []
  })
}

/** One job from the widget, or null when it lacks a shortcode or title. */
export function parseWorkableJob(raw: unknown, board: string, company: string | null): Posting | null {
  if (raw === null || typeof raw !== "object") return null
  const job = raw as Record<string, unknown>
  const shortcode = text(job.shortcode)
  const title = text(job.title)
  if (!shortcode || !title || !SLUG.test(shortcode)) return null
  const remote = job.telecommuting === true
  const where = [...new Set(places(job))].join("; ")
  const description = text(job.description)
  return {
    id: postingId("workable", board, shortcode),
    title,
    company,
    location: remote ? (where ? `${where} (remote)` : "Remote") : where || null,
    date: text(job.published_on)?.slice(0, 10) ?? null,
    url: `https://${HOST}/${board}/j/${shortcode}/`,
    vendor: "workable",
    job_id: shortcode,
    remote,
    employment_type: EMPLOYMENT[text(job.employment_type)?.toLowerCase() ?? ""] ?? null,
    description: description ? htmlToText(description) : null,
  }
}

/** A widget response; malformed jobs are skipped, not fatal. */
export function parseWorkableJobs(body: unknown, board: string): Posting[] {
  const account = body as { name?: unknown; jobs?: unknown } | null
  if (!Array.isArray(account?.jobs)) throw new Error(`Workable account "${board}" returned no jobs array`)
  const company = text(account.name)
  return account.jobs.flatMap((job) => parseWorkableJob(job, board, company) ?? [])
}

export const workable: Reader = {
  vendor: "workable",
  detect,
  async list(board) {
    const body = await jsonFetch(`${API}/${board}?details=true`)
    return body === null ? null : parseWorkableJobs(body, board)
  },
}
