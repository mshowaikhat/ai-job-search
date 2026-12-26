// Elevatus career portals, read through the public JSON their page calls. No authentication; see url-reference.md.
import { MAX_PAGES, dayOf, htmlPage, htmlToText, jsonFetch, morePages, saysRemote, text, textFetch, rowKey } from "../helpers.js"
import { postingId, type EmploymentType, type Posting, type Reader } from "../posting.js"

// A board is `<portal host>/<company uuid>`: the portal sits on the company's own host (careers.acme.com) and the API
// answers only for the company its page names, sent in an Accept-Company header. The API host differs by Elevatus
// region (`<region>-core-api.elevatus.io`) and is named only in the portal's own script, so every read asks the
// portal's page for it, as a visitor's browser does. Hosts come from the board, never from an https:// literal.
const VENDOR = "elevatus"
const NAME = "[a-z0-9-]+(?:\\.[a-z0-9-]+)+"
const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}"
const BOARD = new RegExp(`^${NAME}\\/${UUID}$`)
const COMPANY = new RegExp(`^${UUID}$`)
// A job's address part (`senior-auditor-1784455734`); an Arabic title gives Arabic letters.
const JOB_ID = /^[\p{L}\p{N}_-]+$/u
const PAGE_SIZE = 20

/**
 * A careers URL of an Elevatus portal: the portal's host with the company's id as `company_uuid`
 * (`careers.acme.com/jobs?company_uuid=<uuid>`). The portal's own address says nothing of its vendor; the app finds the
 * id in the page's data (ui/server/discover/ats.ts matchPage) and builds this URL. A URL with a port is not read.
 */
function detect(url: URL): string | null {
  const company = url.searchParams.get("company_uuid")?.toLowerCase() ?? ""
  if (url.port || !COMPANY.test(company)) return null
  const board = `${url.hostname.toLowerCase()}/${company}`
  return BOARD.test(board) ? board : null
}

function splitBoard(board: string): { host: string; company: string } {
  const [host, company] = board.split("/")
  return { host, company }
}

/**
 * What the portal's page names in its Next.js data: the company's id and name, and the address of the script that
 * holds the API host. Null when the page is not an Elevatus portal.
 */
export function parseElevatusPortal(html: string): { company: string; name: string | null; script: string | null } | null {
  const data = /<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/.exec(html)?.[1]
  if (!data) return null
  let layout: { company_uuid?: { id?: unknown; name?: unknown } } | undefined
  try {
    layout = (JSON.parse(data) as { props?: { portalLayout?: typeof layout } }).props?.portalLayout
  } catch {
    return null
  }
  const company = text(layout?.company_uuid?.id)?.toLowerCase()
  if (!company || !COMPANY.test(company)) return null
  const script = /<script[^>]+src="(\/_next\/static\/chunks\/pages\/_app-[\w-]+\.js)"/.exec(html)?.[1] ?? null
  return { company, name: text(layout?.company_uuid?.name), script }
}

/** The API host the portal's script calls (`dammam-core-api.elevatus.io`), or null. */
export function elevatusApiHost(script: string): string | null {
  return /["']https:\/\/((?:[a-z0-9-]+-)?core-api\.elevatus\.io)["']/.exec(script)?.[1] ?? null
}

type Portal = { api: string; name: string | null }

/** The portal's API host and company name, from its page and script; an error when the page names another company. */
async function portalOf(board: string): Promise<Portal | null> {
  const { host, company } = splitBoard(board)
  const page = await htmlPage(`https://${host}/jobs`)
  if (page.kind === "not_found") return null
  if (page.kind === "redirect") throw new Error(`Elevatus portal "${host}" redirected its jobs page`)
  const portal = parseElevatusPortal(page.html)
  if (!portal) throw new Error(`"${host}" is not an Elevatus portal: its jobs page carries no company id`)
  if (portal.company !== company) {
    throw new Error(`Elevatus portal "${host}" is company ${portal.company}, not ${company}; follow https://${host}/jobs?company_uuid=${portal.company}`)
  }
  const script = portal.script ? await textFetch(`https://${host}${portal.script}`, "application/javascript") : null
  const api = script ? elevatusApiHost(script) : null
  if (!api) throw new Error(`Elevatus portal "${host}" names no API host in its script`)
  return { api, name: portal.name }
}

const EMPLOYMENT: Record<string, EmploymentType> = {
  "full time": "full_time",
  "part time": "part_time",
  contract: "contract",
  freelance: "freelance",
}

/** A job's place: the location's English name, else its city, with its country when it names one. */
function placeOf(raw: unknown): string | null {
  if (raw === null || typeof raw !== "object") return null
  const location = raw as { name?: { en?: unknown }; city?: unknown; country?: unknown }
  const place = text(location.name?.en) ?? text(location.city)
  const country = text(location.country)
  return [place, country].filter(Boolean).join(", ") || null
}

/**
 * One job from a jobs page or from the job's own response, or null when it lacks an address or title. The list
 * carries the whole text, so `description` is the description and the requirements, in that order.
 */
export function parseElevatusPosting(raw: unknown, board: string): Posting | null {
  if (raw === null || typeof raw !== "object") return null
  const job = raw as Record<string, unknown>
  const jobId = text(job.uri)
  const title = text(job.title)
  if (!jobId || !JOB_ID.test(jobId) || !title) return null
  const { host } = splitBoard(board)
  const location = placeOf(job.location)
  const types = Array.isArray(job.job_type) ? job.job_type.map(text) : []
  const body = [job.description, job.requirements].map(text).filter(Boolean).join("\n")
  return {
    id: postingId(VENDOR, board, jobId),
    title,
    company: null,
    location,
    date: dayOf(job.posted_at),
    url: `https://${host}/jobs/${encodeURIComponent(jobId)}`,
    vendor: VENDOR,
    job_id: jobId,
    remote: location !== null && saysRemote(location),
    employment_type: types.map((t) => EMPLOYMENT[t?.toLowerCase() ?? ""]).find(Boolean) ?? null,
    description: body ? htmlToText(body) : null,
    closing_date: dayOf(job.end_schedule_date),
  }
}

/** One jobs page: its postings, how many it held and the board's total. */
export function parseElevatusPage(body: unknown, board: string) {
  const results = (body as { results?: { jobs?: unknown; total?: unknown } } | null)?.results
  if (!Array.isArray(results?.jobs)) throw new Error(`Elevatus portal "${board}" returned no jobs array`)
  return {
    postings: results.jobs.flatMap((job) => parseElevatusPosting(job, board) ?? []),
    size: results.jobs.length,
    total: typeof results.total === "number" ? results.total : 0,
  }
}

const headers = (board: string) => ({ "Accept-Company": splitBoard(board).company, "Accept-Language": "en" })

export const elevatus: Reader = {
  vendor: VENDOR,
  boardPattern: BOARD,
  detect,
  // The API's pages count from 0.
  async list(board) {
    const portal = await portalOf(board)
    if (portal === null) return null
    const postings: Posting[] = []
    const seen = new Set<string>()
    let offset = 0
    for (let n = 0; n < MAX_PAGES; n++) {
      const body = await jsonFetch(`https://${portal.api}/api/v1/jobs?category_uuid=&limit=${PAGE_SIZE}&page=${n}`, { headers: headers(board) })
      if (body === null) throw new Error(`Elevatus portal "${board}" page ${n} returned 404`)
      const page = parseElevatusPage(body, board)
      const fresh = page.postings.filter((p) => !seen.has(rowKey(p)))
      for (const p of fresh) seen.add(rowKey(p))
      postings.push(...fresh.map((p) => ({ ...p, company: portal.name })))
      offset += page.size
      if (!morePages(page, offset, fresh.length)) break
    }
    return postings
  },
  // The job's own response, by its address; a closed job answers 404.
  async detail(board, jobId) {
    const portal = await portalOf(board)
    if (portal === null) return null
    const body = (await jsonFetch(`https://${portal.api}/api/v1/jobs/uri?uri=${encodeURIComponent(jobId)}`, { headers: headers(board) })) as
      | { results?: unknown }
      | null
    const job = body === null ? null : parseElevatusPosting(body.results, board)
    return job && { ...job, company: portal.name }
  },
}
