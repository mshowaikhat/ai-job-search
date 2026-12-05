// Pinpoint careers-site postings feed. No authentication; see url-reference.md.
import { dayOf, htmlToText, jsonFetch, saysRemote, text } from "../helpers.js"
import { postingId, type EmploymentType, type Posting, type Reader } from "../posting.js"

// The host is built from a constant, as in workable.ts, so upstream's /apply host check does
// not read it as an installed portal board.
const DOMAIN = ".pinpointhq.com"
const SLUG = /^[A-Za-z0-9_-]+$/
const NOT_TENANTS = new Set(["www", "app", "api", "developers", "help"])

function detect(url: URL): string | null {
  const host = url.hostname.toLowerCase()
  const tenant = host.endsWith(DOMAIN) ? host.slice(0, -DOMAIN.length) : undefined
  return tenant && SLUG.test(tenant) && !NOT_TENANTS.has(tenant) ? tenant : null
}

const EMPLOYMENT: Record<string, EmploymentType> = {
  full_time: "full_time",
  part_time: "part_time",
  contract: "contract",
  temporary: "contract",
  freelance: "freelance",
}

// Section bodies in the order the posting page shows them, each with the header field that titles it.
const SECTIONS: [string, string | null][] = [
  ["description", null],
  ["key_responsibilities", "key_responsibilities_header"],
  ["skills_knowledge_expertise", "skills_knowledge_expertise_header"],
  ["benefits", "benefits_header"],
]

/** `City, Label` from the posting's location; placeholder parts such as `/` and `-` are dropped. */
function place(location: Record<string, unknown>): string | null {
  const parts = [text(location.city), text(location.name)].filter((p): p is string => !!p && /\p{L}/u.test(p))
  return [...new Set(parts)].join(", ") || null
}

function description(job: Record<string, unknown>): string | null {
  const blocks = SECTIONS.flatMap(([field, header]) => {
    const html = text(job[field])
    const body = html ? htmlToText(html) : null
    return body ? [[header ? text(job[header]) : null, body].filter(Boolean).join("\n")] : []
  })
  return blocks.length > 0 ? blocks.join("\n\n") : null
}

/** One posting from the feed, or null when it lacks an id, title or URL. */
export function parsePinpointPosting(raw: unknown, board: string): Posting | null {
  if (raw === null || typeof raw !== "object") return null
  const job = raw as Record<string, unknown>
  const jobId = text(job.id)
  const title = text(job.title)
  const url = text(job.url)
  if (!jobId || !SLUG.test(jobId) || !title || !url) return null
  const remote = job.workplace_type === "remote"
  const where = place((job.location ?? {}) as Record<string, unknown>)
  return {
    id: postingId("pinpoint", board, jobId),
    title,
    company: null,
    location: remote && !(where && saysRemote(where)) ? (where ? `${where} (remote)` : "Remote") : where,
    date: null,
    url,
    vendor: "pinpoint",
    job_id: jobId,
    remote,
    employment_type: EMPLOYMENT[text(job.employment_type) ?? ""] ?? null,
    description: description(job),
    closing_date: dayOf(job.deadline_at),
  }
}

/** The feed's `data` array; malformed postings are skipped, not fatal. */
export function parsePinpointPostings(body: unknown, board: string): Posting[] {
  const data = (body as { data?: unknown } | null)?.data
  if (!Array.isArray(data)) throw new Error(`Pinpoint tenant "${board}" returned no data array`)
  return data.flatMap((job) => parsePinpointPosting(job, board) ?? [])
}

export const pinpoint: Reader = {
  vendor: "pinpoint",
  detect,
  async list(board) {
    const body = await jsonFetch(`https://${board}${DOMAIN}/postings.json`)
    return body === null ? null : parsePinpointPostings(body, board)
  },
}
