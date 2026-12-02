// Ashby public job posting API. No authentication; see url-reference.md.
import { htmlToText, jsonFetch, saysRemote, text } from "../helpers.js"
import { postingId, type EmploymentType, type Posting, type Reader } from "../posting.js"

// Hosts are built from constants, as in workable.ts, so upstream's /apply host check does not
// read them as installed portal boards.
const DOMAIN = "ashbyhq.com"
const API = `https://api.${DOMAIN}/posting-api/job-board`
const BOARD = /^[A-Za-z0-9_.-]+$/

function detect(url: URL): string | null {
  const host = url.hostname.toLowerCase()
  const parts = url.pathname.split("/").filter(Boolean)
  let board: string | undefined
  if (host === `jobs.${DOMAIN}`) board = parts[0]
  else if (host === `api.${DOMAIN}` && parts[0] === "posting-api" && parts[1] === "job-board") board = parts[2]
  return board && BOARD.test(board) ? board : null
}

const EMPLOYMENT: Record<string, EmploymentType> = {
  FullTime: "full_time",
  PartTime: "part_time",
  Contract: "contract",
  Temporary: "contract",
}

const MODE: Record<string, string> = { OnSite: "on-site", Hybrid: "hybrid", Remote: "remote" }

/** "Locality, Country" from a structured address, or null when it names neither. */
function address(raw: unknown): string | null {
  const postal = ((raw ?? {}) as { postalAddress?: Record<string, unknown> }).postalAddress ?? {}
  const parts = [text(postal.addressLocality), text(postal.addressCountry)].filter(Boolean)
  return parts.join(", ") || null
}

/** One place: the board's location name, with the address's country added when the name lacks it. */
function place(name: unknown, addr: unknown): string | null {
  const label = text(name)
  const full = address(addr)
  if (!label) return full
  const country = text(((addr ?? {}) as { postalAddress?: Record<string, unknown> }).postalAddress?.addressCountry)
  return country && !label.toLowerCase().includes(country.toLowerCase()) ? `${label}, ${country}` : label
}

function where(job: Record<string, unknown>): string | null {
  const secondary = Array.isArray(job.secondaryLocations) ? job.secondaryLocations : []
  const all = [
    place(job.location, job.address),
    ...secondary.map((s) => {
      const loc = (s ?? {}) as Record<string, unknown>
      return place(loc.location, loc.address)
    }),
  ].filter((p): p is string => !!p)
  return [...new Set(all)].join("; ") || null
}

/** One job from the board, or null when it lacks an id, title or URL, or is unlisted. */
export function parseAshbyJob(raw: unknown, board: string): Posting | null {
  if (raw === null || typeof raw !== "object") return null
  const job = raw as Record<string, unknown>
  const jobId = text(job.id)
  const title = text(job.title)
  const url = text(job.jobUrl)
  if (!jobId || !/^[A-Za-z0-9-]+$/.test(jobId) || !title || !url || job.isListed === false) return null
  const remote = job.workplaceType === "Remote" || (job.workplaceType == null && job.isRemote === true)
  const stated = remote ? "remote" : MODE[text(job.workplaceType) ?? ""]
  const at = where(job)
  // The work mode is written into the location, as the other readers do for remote, so every
  // consumer that reads the place text sees it.
  const location = stated && !(at && (remote ? saysRemote(at) : at.toLowerCase().includes(stated)))
    ? (at ? `${at} (${stated})` : remote ? "Remote" : null)
    : at
  const html = text(job.descriptionHtml)
  return {
    id: postingId("ashby", board, jobId),
    title,
    company: null,
    location,
    date: text(job.publishedAt)?.slice(0, 10) ?? null,
    url,
    vendor: "ashby",
    job_id: jobId,
    remote,
    employment_type: EMPLOYMENT[text(job.employmentType) ?? ""] ?? null,
    description: html ? htmlToText(html) : text(job.descriptionPlain),
  }
}

/** The `jobs` array of a board response; malformed jobs are skipped, not fatal. */
export function parseAshbyJobs(body: unknown, board: string): Posting[] {
  const jobs = (body as { jobs?: unknown } | null)?.jobs
  if (!Array.isArray(jobs)) throw new Error(`Ashby board "${board}" returned no jobs array`)
  return jobs.flatMap((job) => parseAshbyJob(job, board) ?? [])
}

export const ashby: Reader = {
  vendor: "ashby",
  boardPattern: BOARD,
  detect,
  async list(board) {
    const body = await jsonFetch(`${API}/${encodeURIComponent(board)}`)
    return body === null ? null : parseAshbyJobs(body, board)
  },
}
