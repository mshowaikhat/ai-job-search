// SmartRecruiters public Posting API. No authentication; see url-reference.md.
import { MAX_PAGES, htmlToText, jsonFetch, morePages, text, rowKey } from "../helpers.js"
import { postingId, type EmploymentType, type Posting, type Reader } from "../posting.js"

// Hosts are built from constants, as in workable.ts, so upstream's /apply host check does
// not read them as installed portal boards.
const API_HOST = "api.smartrecruiters.com"
const CAREERS_HOST = "jobs.smartrecruiters.com"
const API = `https://${API_HOST}/v1/companies`
const BOARD_HOSTS = new Set([CAREERS_HOST, "careers.smartrecruiters.com"])
const SLUG = /^[A-Za-z0-9_-]+$/
const PAGE_SIZE = 100

function detect(url: URL): string | null {
  const host = url.hostname.toLowerCase()
  const parts = url.pathname.split("/").filter(Boolean)
  let board: string | undefined
  if (host === API_HOST) {
    if (parts[0] === "v1" && parts[1] === "companies") board = parts[2]
  } else if (BOARD_HOSTS.has(host)) {
    board = parts[0]
  }
  return board && SLUG.test(board) ? board : null
}

const EMPLOYMENT: Record<string, EmploymentType> = {
  "full-time": "full_time",
  "part-time": "part_time",
  contract: "contract",
  temporary: "contract",
  freelance: "freelance",
}

/** `fullLocation` leaves empty parts in (`Riyadh, , Saudi Arabia`) and repeats a city as its region; both are dropped. */
function place(location: Record<string, unknown>): string | null {
  const parts = (text(location.fullLocation) ?? "").split(",").map((p) => p.trim()).filter(Boolean)
  return [...new Set(parts)].join(", ") || null
}

/** The job ad's sections (company, job, qualifications, additional) as one plain text. */
function description(job: Record<string, unknown>): string | null {
  const sections = (job.jobAd as { sections?: unknown } | undefined)?.sections
  if (sections === null || typeof sections !== "object") return null
  const blocks = Object.values(sections).flatMap((section) => {
    const { title, text: html } = (section ?? {}) as { title?: unknown; text?: unknown }
    const body = typeof html === "string" ? htmlToText(html) : null
    return body ? [[text(title), body].filter(Boolean).join("\n")] : []
  })
  return blocks.length > 0 ? blocks.join("\n\n") : null
}

/** One posting from a list page or the single-posting endpoint, or null when it lacks an id or title. */
export function parseSmartRecruitersPosting(raw: unknown, board: string): Posting | null {
  if (raw === null || typeof raw !== "object") return null
  const job = raw as Record<string, unknown>
  const jobId = text(job.id)
  const title = text(job.name)
  if (!jobId || !SLUG.test(jobId) || !title) return null
  const location = (job.location ?? {}) as Record<string, unknown>
  const remote = location.remote === true
  const where = place(location)
  return {
    id: postingId("smartrecruiters", board, jobId),
    title,
    company: text((job.company as { name?: unknown } | undefined)?.name),
    location: remote ? (where ? `${where} (remote)` : "Remote") : where,
    date: text(job.releasedDate)?.slice(0, 10) ?? null,
    url: text(job.postingUrl) ?? `https://${CAREERS_HOST}/${board}/${jobId}`,
    vendor: "smartrecruiters",
    job_id: jobId,
    remote,
    employment_type:
      EMPLOYMENT[text((job.typeOfEmployment as { label?: unknown } | undefined)?.label)?.toLowerCase() ?? ""] ?? null,
    description: description(job),
  }
}

/**
 * One list page: its postings, how many entries it held (the next page's offset step) and
 * the board's total. Malformed postings are skipped, not fatal.
 */
export function parseSmartRecruitersPage(body: unknown, board: string) {
  const page = body as { content?: unknown; totalFound?: unknown } | null
  if (!Array.isArray(page?.content)) throw new Error(`SmartRecruiters company "${board}" returned no content array`)
  return {
    postings: page.content.flatMap((job) => parseSmartRecruitersPosting(job, board) ?? []),
    size: page.content.length,
    total: typeof page.totalFound === "number" ? page.totalFound : 0,
  }
}

export const smartrecruiters: Reader = {
  vendor: "smartrecruiters",
  detect,
  async list(board) {
    const postings: Posting[] = []
    const seen = new Set<string>()
    let offset = 0
    for (let n = 0; n < MAX_PAGES; n++) {
      const body = await jsonFetch(`${API}/${board}/postings?limit=${PAGE_SIZE}&offset=${offset}`)
      if (body === null) {
        if (offset === 0) return null
        throw new Error(`SmartRecruiters company "${board}" page at offset ${offset} returned 404`)
      }
      const page = parseSmartRecruitersPage(body, board)
      const fresh = page.postings.filter((p) => !seen.has(rowKey(p)))
      for (const p of fresh) seen.add(rowKey(p))
      postings.push(...fresh)
      offset += page.size
      if (!morePages(page, offset, fresh.length)) break
    }
    return postings
  },
  async detail(board, jobId) {
    const body = await jsonFetch(`${API}/${board}/postings/${encodeURIComponent(jobId)}`)
    return body === null ? null : parseSmartRecruitersPosting(body, board)
  },
}
