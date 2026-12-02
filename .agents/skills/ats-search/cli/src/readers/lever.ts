// Lever public Postings API. No authentication; see url-reference.md.
import { htmlToText, jsonFetch, saysRemote, text } from "../helpers.js"
import { postingId, type EmploymentType, type Posting, type Reader } from "../posting.js"

// Hosts are built from constants, as in workable.ts, so upstream's /apply host check does not
// read them as installed portal boards. An EU account lives on its own hosts; its board id
// carries the region as `eu/<site>`.
const DOMAIN = "lever.co"
const SITE = /^[A-Za-z0-9_.-]+$/
const BOARD = /^(?:eu\/)?[A-Za-z0-9_.-]+$/

function detect(url: URL): string | null {
  const host = url.hostname.toLowerCase()
  const parts = url.pathname.split("/").filter(Boolean)
  let site: string | undefined
  let eu = false
  if (host === `jobs.${DOMAIN}` || host === `jobs.eu.${DOMAIN}`) {
    site = parts[0]
    eu = host === `jobs.eu.${DOMAIN}`
  } else if (host === `api.${DOMAIN}` || host === `api.eu.${DOMAIN}`) {
    if (parts[0] === "v0" && parts[1] === "postings") site = parts[2]
    eu = host === `api.eu.${DOMAIN}`
  }
  if (!site || !SITE.test(site)) return null
  return eu ? `eu/${site}` : site
}

function api(board: string): string {
  const [region, site] = board.startsWith("eu/") ? ["api.eu", board.slice(3)] : ["api", board]
  return `https://${region}.${DOMAIN}/v0/postings/${site}`
}

/** Lever's `commitment` is free text the account writes ("Full-time", "Permanent", "Short Term"). */
function employment(commitment: string | null): EmploymentType | null {
  const c = commitment?.toLowerCase() ?? ""
  if (/full[\s-]?time|permanent/.test(c)) return "full_time"
  if (/part[\s-]?time/.test(c)) return "part_time"
  if (/freelanc/.test(c)) return "freelance"
  if (/contract|temporary|fixed[\s-]?term|short[\s-]?term/.test(c)) return "contract"
  return null
}

const REGION_NAMES = new Intl.DisplayNames(["en"], { type: "region" })

/** Each place the posting names, with the country added when the place text lacks it. */
function where(job: Record<string, unknown>): string | null {
  const categories = (job.categories ?? {}) as Record<string, unknown>
  const all = Array.isArray(categories.allLocations) ? categories.allLocations.map(text) : []
  const listed = [...new Set([...all, text(categories.location)].filter((p): p is string => !!p))]
  const code = text(job.country)
  let country: string | null = null
  try {
    country = code && /^[A-Z]{2}$/.test(code) ? (REGION_NAMES.of(code) ?? null) : null
  } catch {}
  // With several places the country code is the first one's, so it is added only to a single place.
  if (listed.length === 1 && country && !listed[0].toLowerCase().includes(country.toLowerCase())) {
    return `${listed[0]}, ${country}`
  }
  return listed.join("; ") || country
}

const MODE: Record<string, string> = { onsite: "on-site", hybrid: "hybrid" }

/** The posting body: the opening text, then each titled list, then the closing text. */
function description(job: Record<string, unknown>): string | null {
  const html = (v: unknown) => {
    const s = text(v)
    return s ? htmlToText(s) : null
  }
  const lists = Array.isArray(job.lists) ? job.lists : []
  const blocks = [
    html(job.description),
    ...lists.map((l) => {
      const list = (l ?? {}) as Record<string, unknown>
      const body = html(list.content)
      return body ? [text(list.text), body].filter(Boolean).join("\n") : null
    }),
    html(job.additional),
  ].filter((b): b is string => !!b)
  return blocks.length > 0 ? blocks.join("\n\n") : null
}

/** One posting from the API, or null when it lacks an id, title or URL. */
export function parseLeverPosting(raw: unknown, board: string): Posting | null {
  if (raw === null || typeof raw !== "object") return null
  const job = raw as Record<string, unknown>
  const jobId = text(job.id)
  const title = text(job.text)
  const url = text(job.hostedUrl)
  if (!jobId || !/^[A-Za-z0-9-]+$/.test(jobId) || !title || !url) return null
  const mode = text(job.workplaceType)
  const place = where(job)
  const remote = mode === "remote"
  // The work mode is written into the location, as the other readers do for remote, so every
  // consumer that reads the place text sees it.
  const stated = remote ? "remote" : MODE[mode ?? ""]
  const location = stated && !(place && (remote ? saysRemote(place) : place.toLowerCase().includes(stated)))
    ? (place ? `${place} (${stated})` : remote ? "Remote" : null)
    : place
  const created = typeof job.createdAt === "number" && Number.isFinite(job.createdAt) ? new Date(job.createdAt) : null
  return {
    id: postingId("lever", board, jobId),
    title,
    company: null,
    location,
    date: created && !Number.isNaN(created.getTime()) ? created.toISOString().slice(0, 10) : null,
    url,
    vendor: "lever",
    job_id: jobId,
    remote,
    employment_type: employment(text(((job.categories ?? {}) as Record<string, unknown>).commitment)),
    description: description(job),
  }
}

/** A list response, a bare array; malformed postings are skipped, not fatal. */
export function parseLeverPostings(body: unknown, board: string): Posting[] {
  if (!Array.isArray(body)) throw new Error(`Lever site "${board}" returned no postings array`)
  return body.flatMap((job) => parseLeverPosting(job, board) ?? [])
}

export const lever: Reader = {
  vendor: "lever",
  boardPattern: BOARD,
  detect,
  async list(board) {
    const body = await jsonFetch(`${api(board)}?mode=json`)
    return body === null ? null : parseLeverPostings(body, board)
  },
  async detail(board, jobId) {
    const body = await jsonFetch(`${api(board)}/${encodeURIComponent(jobId)}?mode=json`)
    return body === null ? null : parseLeverPosting(body, board)
  },
}
