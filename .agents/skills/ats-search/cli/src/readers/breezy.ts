// Breezy HR career sites: the board's public JSON list and each posting's page. No
// authentication; see url-reference.md.
import { closeTag, countryName, htmlFetch, htmlToText, jsonFetch, text, withWorkMode, type WorkMode } from "../helpers.js"
import { postingId, type EmploymentType, type Posting, type Reader } from "../posting.js"

// Hosts are built from a constant, as in workable.ts, so upstream's /apply host check does not
// read them as installed portal boards. Each company's career site is `<company>.breezy.hr`.
const DOMAIN = ".breezy.hr"
const SLUG = /^[A-Za-z0-9][A-Za-z0-9-]*$/
const JOB_ID = /^[0-9a-f]{6,32}$/
// Breezy's own sites on the same domain, which name no company.
const NOT_BOARDS = new Set(["www", "app", "api", "help", "developer", "developers", "resources", "marketplace", "status", "blog", "assets", "attachments"])

function detect(url: URL): string | null {
  const host = url.hostname.toLowerCase()
  const board = host.endsWith(DOMAIN) ? host.slice(0, -DOMAIN.length) : undefined
  return board && SLUG.test(board) && !NOT_BOARDS.has(board) && !url.port ? board : null
}

const site = (board: string) => `https://${board}${DOMAIN}`

const EMPLOYMENT: Record<string, EmploymentType> = {
  fullTime: "full_time",
  partTime: "part_time",
  contract: "contract",
  temporary: "contract",
  freelance: "freelance",
}

/** One place, `City, Country`, with the country's English name from its code. */
function place(raw: unknown): string | null {
  const loc = (raw ?? {}) as Record<string, unknown>
  const country = (loc.country ?? {}) as Record<string, unknown>
  const countryText = countryName(text(country.id)) ?? text(country.name)
  const city = text(loc.city)
  const parts = [city, countryText].filter(Boolean)
  return parts.length > 0 ? parts.join(", ") : text(loc.name)
}

/**
 * The work mode of a set of places. Breezy sets `is_remote` for hybrid places too and says
 * which in `remote_details.value` (`hybrid`, `remote-location`, ...); a remote place without
 * details is remote.
 */
function mode(locations: Record<string, unknown>[]): WorkMode | null {
  const remote = locations.filter((l) => l.is_remote === true)
  if (remote.length === 0) return null
  const hybrid = remote.every((l) => text(((l.remote_details ?? {}) as Record<string, unknown>).value) === "hybrid")
  return hybrid ? "hybrid" : "remote"
}

/** One posting from the board's list, without its description, or null when it lacks an id, title or URL. */
export function parseBreezyPosting(raw: unknown, board: string): Posting | null {
  if (raw === null || typeof raw !== "object") return null
  const job = raw as Record<string, unknown>
  const jobId = text(job.id)
  const title = text(job.name)
  const url = text(job.url)
  if (!jobId || !JOB_ID.test(jobId) || !title || !url) return null
  const listed = Array.isArray(job.locations) && job.locations.length > 0 ? job.locations : [job.location]
  const locations = listed.filter((l): l is Record<string, unknown> => l !== null && typeof l === "object")
  const places = [...new Set(locations.map(place).filter((p): p is string => !!p))]
  const worked = mode(locations)
  return {
    id: postingId("breezy", board, jobId),
    title,
    company: text(((job.company ?? {}) as Record<string, unknown>).name),
    location: withWorkMode(places.join("; ") || null, worked),
    date: text(job.published_date)?.slice(0, 10) ?? null,
    url,
    vendor: "breezy",
    job_id: jobId,
    remote: worked === "remote",
    employment_type: EMPLOYMENT[text(((job.type ?? {}) as Record<string, unknown>).id) ?? ""] ?? null,
    description: null,
  }
}

/** The board's list, a bare array; malformed postings are skipped, not fatal. */
export function parseBreezyPostings(body: unknown, board: string): Posting[] {
  if (!Array.isArray(body)) throw new Error(`Breezy board "${board}" returned no postings array`)
  return body.flatMap((job) => parseBreezyPosting(job, board) ?? [])
}

/**
 * A posting page's description as plain text: the `description` of its JobPosting JSON-LD,
 * else the page's `description` block. Null when the page has neither.
 */
export function parseBreezyDescription(page: string): string | null {
  for (const m of page.matchAll(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script\s*>/gi)) {
    let data: unknown
    try {
      data = JSON.parse(m[1])
    } catch {
      continue
    }
    const ld = (data ?? {}) as Record<string, unknown>
    const body = ld["@type"] === "JobPosting" ? text(ld.description) : null
    if (body) return htmlToText(body)
  }
  const open = /<div[^>]*class=["']description["'][^>]*>/i.exec(page)
  if (!open) return null
  const end = closeTag(page, open.index + open[0].length, "div")?.start ?? page.length
  return htmlToText(page.slice(open.index + open[0].length, end))
}

export const breezy: Reader = {
  vendor: "breezy",
  detect,
  async list(board) {
    const body = await jsonFetch(`${site(board)}/json`)
    return body === null ? null : parseBreezyPostings(body, board)
  },
  // The list has no description: find the posting on the board, then read its page. A closed
  // posting's page redirects to the board, which htmlFetch reads as not found.
  async detail(board, jobId) {
    const body = await jsonFetch(`${site(board)}/json`)
    const posting = body === null ? null : parseBreezyPostings(body, board).find((p) => p.job_id === jobId)
    if (!posting) return null
    const page = await htmlFetch(`${site(board)}/p/${encodeURIComponent(jobId)}`)
    return page === null ? null : { ...posting, description: parseBreezyDescription(page) }
  },
}
