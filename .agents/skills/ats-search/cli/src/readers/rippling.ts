// Rippling job boards: the public board API behind ats.rippling.com. No authentication; see
// url-reference.md.
import { htmlToText, jsonFetch, saysRemote, text } from "../helpers.js"
import { postingId, type EmploymentType, type Posting, type Reader } from "../posting.js"

// Hosts are built from a constant, as in workable.ts, so upstream's /apply host check does not
// read them as installed portal boards. Boards show on `ats.<domain>/<board>/jobs`; their data
// comes from the API host.
const DOMAIN = "rippling.com"
const API = `https://api.${DOMAIN}/platform/api/ats/v1/board`
const BOARD = /^[A-Za-z0-9_-]+$/
const JOB_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
// A board page may start with a language (`/en-GB/<board>/jobs`).
const LOCALE = /^[a-z]{2}-[A-Z]{2}$/
const NOT_BOARDS = new Set(["internal", "api", "app"])

function detect(url: URL): string | null {
  const host = url.hostname.toLowerCase()
  const parts = url.pathname.split("/").filter(Boolean)
  let board: string | undefined
  if (host === `ats.${DOMAIN}`) board = LOCALE.test(parts[0] ?? "") ? parts[1] : parts[0]
  else if (host === `api.${DOMAIN}` && parts.slice(0, 5).join("/") === "platform/api/ats/v1/board") board = parts[5]
  return board && BOARD.test(board) && !LOCALE.test(board) && !NOT_BOARDS.has(board.toLowerCase()) && !url.port ? board : null
}

// `employmentType.label` on the job endpoint.
const EMPLOYMENT: Record<string, EmploymentType> = {
  SALARIED_FT: "full_time",
  HOURLY_FT: "full_time",
  SALARIED_PT: "part_time",
  HOURLY_PT: "part_time",
  CONTRACTOR: "contract",
  TEMPORARY: "contract",
}

/**
 * The board's list: one entry per job and place, so a job open in three places is three entries
 * with one uuid. They are merged into one posting per job, its places joined with `; `. The list
 * has no date, description or employment type; `detail` reads them.
 */
export function parseRipplingJobs(body: unknown, board: string): Posting[] {
  if (!Array.isArray(body)) throw new Error(`Rippling board "${board}" returned no jobs array`)
  const jobs = new Map<string, { posting: Posting; places: string[] }>()
  for (const raw of body) {
    if (raw === null || typeof raw !== "object") continue
    const job = raw as Record<string, unknown>
    const jobId = text(job.uuid)
    const title = text(job.name)
    const url = text(job.url)
    if (!jobId || !JOB_ID.test(jobId) || !title || !url) continue
    const label = text(((job.workLocation ?? {}) as Record<string, unknown>).label)
    const known = jobs.get(jobId)
    if (known) {
      if (label && !known.places.includes(label)) known.places.push(label)
      continue
    }
    jobs.set(jobId, {
      places: label ? [label] : [],
      posting: {
        id: postingId("rippling", board, jobId),
        title,
        company: null,
        location: null,
        date: null,
        url,
        vendor: "rippling",
        job_id: jobId,
        remote: false,
        employment_type: null,
        description: null,
      },
    })
  }
  return [...jobs.values()].map(({ posting, places }) => withPlaces(posting, places))
}

/** Rippling writes the work mode into each place (`Remote (United Arab Emirates)`, `Hybrid (Singapore)`). */
function withPlaces(posting: Posting, places: string[]): Posting {
  return { ...posting, location: places.join("; ") || null, remote: places.length > 0 && places.every(saysRemote) }
}

/** The job endpoint's answer: the whole posting, or null when it lacks an id, title or link. */
export function parseRipplingJob(raw: unknown, board: string): Posting | null {
  if (raw === null || typeof raw !== "object") return null
  const job = raw as Record<string, unknown>
  const jobId = text(job.uuid)
  const title = text(job.name)
  const url = text(job.url)
  if (!jobId || !JOB_ID.test(jobId) || !title || !url) return null
  const places = Array.isArray(job.workLocations) ? job.workLocations.map(text).filter((p): p is string => !!p) : []
  const parts = (job.description ?? {}) as Record<string, unknown>
  // The page shows the company's text, then the role's.
  const blocks = [text(parts.company), text(parts.role)].map((h) => (h ? htmlToText(h) : null)).filter(Boolean)
  return withPlaces(
    {
      id: postingId("rippling", board, jobId),
      title,
      company: text(job.companyName),
      location: null,
      date: text(job.createdOn)?.slice(0, 10) ?? null,
      url,
      vendor: "rippling",
      job_id: jobId,
      remote: false,
      employment_type: EMPLOYMENT[text(((job.employmentType ?? {}) as Record<string, unknown>).label) ?? ""] ?? null,
      description: blocks.length > 0 ? blocks.join("\n\n") : null,
    },
    [...new Set(places)],
  )
}

export const rippling: Reader = {
  vendor: "rippling",
  detect,
  async list(board) {
    const body = await jsonFetch(`${API}/${board}/jobs`)
    return body === null ? null : parseRipplingJobs(body, board)
  },
  async detail(board, jobId) {
    const body = await jsonFetch(`${API}/${board}/jobs/${encodeURIComponent(jobId)}`)
    return body === null ? null : parseRipplingJob(body, board)
  },
}
