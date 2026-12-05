// Recruitee public Careers Site API. No authentication; see url-reference.md.
import { countryName, htmlToText, jsonFetch, text, withWorkMode, type WorkMode } from "../helpers.js"
import { postingId, type EmploymentType, type Posting, type Reader } from "../posting.js"

// Hosts are built from a constant, as in workable.ts, so upstream's /apply host check does not
// read them as installed portal boards. Each company's career site is `<company>.recruitee.com`;
// a site on the company's own domain serves the same API but is not detected from its URL.
const DOMAIN = ".recruitee.com"
const SLUG = /^[A-Za-z0-9][A-Za-z0-9-]*$/
const JOB_ID = /^\d+$/
// Recruitee's own sites on the same domain, which name no company.
const NOT_BOARDS = new Set(["www", "app", "api", "docs", "help", "support", "blog", "status", "partners", "marketplace"])

function detect(url: URL): string | null {
  const host = url.hostname.toLowerCase()
  const board = host.endsWith(DOMAIN) ? host.slice(0, -DOMAIN.length) : undefined
  return board && SLUG.test(board) && !NOT_BOARDS.has(board) && !url.port ? board : null
}

const api = (board: string) => `https://${board}${DOMAIN}/api/offers`

/** `employment_type_code`: `fulltime_permanent`, `parttime_fixed_term`, `freelance`, `internship`, ... */
function employment(code: string | null): EmploymentType | null {
  if (!code) return null
  if (code.startsWith("fulltime")) return "full_time"
  if (code.startsWith("parttime")) return "part_time"
  if (code === "freelance") return "freelance"
  if (code === "contract" || code === "temporary") return "contract"
  return null
}

/** One place, `City, Country`, with the country's English name from its code. */
function place(raw: unknown): string | null {
  const loc = (raw ?? {}) as Record<string, unknown>
  const parts = [text(loc.city), countryName(text(loc.country_code)) ?? text(loc.country)].filter(Boolean)
  return parts.length > 0 ? parts.join(", ") : text(loc.name)
}

/** Hybrid wins over the other flags; an offer open to remote work and an office reads as remote. */
function mode(offer: Record<string, unknown>): WorkMode | null {
  if (offer.hybrid === true) return "hybrid"
  if (offer.remote === true) return "remote"
  if (offer.on_site === true) return "on-site"
  return null
}

/** One offer, or null when it lacks an id, title or link, or is not published. */
export function parseRecruiteeOffer(raw: unknown, board: string): Posting | null {
  if (raw === null || typeof raw !== "object") return null
  const offer = raw as Record<string, unknown>
  const jobId = typeof offer.id === "number" ? String(offer.id) : text(offer.id)
  const title = text(offer.title)
  const url = text(offer.careers_url)
  if (!jobId || !JOB_ID.test(jobId) || !title || !url) return null
  if (offer.status !== undefined && offer.status !== "published") return null
  const listed = Array.isArray(offer.locations) ? offer.locations : []
  const places = [...new Set(listed.map(place).filter((p): p is string => !!p))]
  const fallback = [text(offer.city), countryName(text(offer.country_code)) ?? text(offer.country)].filter(Boolean).join(", ")
  const worked = mode(offer)
  const blocks = [text(offer.description), text(offer.requirements)].map((h) => (h ? htmlToText(h) : null)).filter(Boolean)
  return {
    id: postingId("recruitee", board, jobId),
    title,
    company: text(offer.company_name),
    location: withWorkMode(places.join("; ") || fallback || text(offer.location), worked),
    // The API also lists offers published long ago; the publish date lets --jobage drop them.
    date: text(offer.published_at)?.slice(0, 10) ?? null,
    url,
    vendor: "recruitee",
    job_id: jobId,
    remote: worked === "remote",
    employment_type: employment(text(offer.employment_type_code)),
    description: blocks.length > 0 ? blocks.join("\n\n") : null,
  }
}

/** The `offers` array of a list response; malformed offers are skipped, not fatal. */
export function parseRecruiteeOffers(body: unknown, board: string): Posting[] {
  const offers = (body as { offers?: unknown } | null)?.offers
  if (!Array.isArray(offers)) throw new Error(`Recruitee site "${board}" returned no offers array`)
  return offers.flatMap((offer) => parseRecruiteeOffer(offer, board) ?? [])
}

export const recruitee: Reader = {
  vendor: "recruitee",
  detect,
  async list(board) {
    const body = await jsonFetch(`${api(board)}/`)
    return body === null ? null : parseRecruiteeOffers(body, board)
  },
  async detail(board, jobId) {
    const body = await jsonFetch(`${api(board)}/${encodeURIComponent(jobId)}`)
    return body === null ? null : parseRecruiteeOffer((body as { offer?: unknown } | null)?.offer, board)
  },
}
