// Greenhouse public Job Board API. No authentication; see url-reference.md.
import { dayOf, decodeHtmlEntities, htmlToText, jsonFetch, saysRemote, text } from "../helpers.js"
import { postingId, type Posting, type Reader } from "../posting.js"

const API = "https://boards-api.greenhouse.io/v1/boards"
const BOARD_HOST = /^(?:job-)?boards(?:\.eu)?\.greenhouse\.io$/i
const API_HOST = /^boards-api(?:\.eu)?\.greenhouse\.io$/i
const SLUG = /^[A-Za-z0-9_-]+$/

function detect(url: URL): string | null {
  const parts = url.pathname.split("/").filter(Boolean)
  let board: string | undefined
  if (API_HOST.test(url.hostname)) {
    if (parts[0] === "v1" && parts[1] === "boards") board = parts[2]
  } else if (BOARD_HOST.test(url.hostname)) {
    board = parts[0] === "embed" ? url.searchParams.get("for") ?? undefined : parts[0]
  }
  return board && SLUG.test(board) ? board : null
}

/** One job from the API, or null when it lacks an id, title or URL. */
export function parseGreenhouseJob(raw: unknown, board: string): Posting | null {
  if (raw === null || typeof raw !== "object") return null
  const job = raw as Record<string, unknown>
  const jobId = typeof job.id === "number" || typeof job.id === "string" ? String(job.id) : null
  const title = text(job.title)
  const url = text(job.absolute_url)
  if (!jobId || !title || !url) return null
  const location = text((job.location as { name?: unknown } | null)?.name)
  const published = text(job.first_published) ?? text(job.updated_at)
  // `content` is HTML that is itself entity-escaped (`&lt;p&gt;`), so it is decoded once before parsing.
  const content = text(job.content)
  return {
    id: postingId("greenhouse", board, jobId),
    title,
    company: text(job.company_name),
    location,
    date: published ? published.slice(0, 10) : null,
    url,
    vendor: "greenhouse",
    job_id: jobId,
    remote: location ? saysRemote(location) : false,
    employment_type: null,
    description: content ? htmlToText(decodeHtmlEntities(content)) : null,
    closing_date: dayOf(job.application_deadline),
  }
}

/** The `jobs` array of a list response; malformed jobs are skipped, not fatal. */
export function parseGreenhouseJobs(body: unknown, board: string): Posting[] {
  const jobs = (body as { jobs?: unknown } | null)?.jobs
  if (!Array.isArray(jobs)) throw new Error(`Greenhouse board "${board}" returned no jobs array`)
  return jobs.flatMap((job) => parseGreenhouseJob(job, board) ?? [])
}

export const greenhouse: Reader = {
  vendor: "greenhouse",
  detect,
  async list(board) {
    const body = await jsonFetch(`${API}/${board}/jobs?content=true`)
    return body === null ? null : parseGreenhouseJobs(body, board)
  },
  async detail(board, jobId) {
    const body = await jsonFetch(`${API}/${board}/jobs/${encodeURIComponent(jobId)}`)
    return body === null ? null : parseGreenhouseJob(body, board)
  },
}
