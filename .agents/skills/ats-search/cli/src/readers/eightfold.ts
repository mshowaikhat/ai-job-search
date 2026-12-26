// Eightfold AI ("PCS") career sites, read through the public JSON their pages call. No
// authentication; see url-reference.md.
import { MAX_PAGES, countryName, countryOf, fold, htmlToText, jsonFetch, morePages, officesIn, saysRemote, text, rowKey } from "../helpers.js"
import { postingId, type InPlaces, type Posting, type Reader } from "../posting.js"

// A board is `<careers host>/<domain>`: the host serves the site (the company's own, such as
// jobs.acme.com, or `<tenant>.eightfold.ai`) and the domain is the tenant the API is asked for
// (`?domain=acme.com`). Hosts come from the careers URL, never from an https:// literal, so
// upstream's /apply host check does not read them as installed portal boards.
const VENDOR = "eightfold"
const NAME = "[a-z0-9-]+(?:\\.[a-z0-9-]+)+"
const BOARD = new RegExp(`^${NAME}\\/${NAME}$`)
const DOMAIN = new RegExp(`^${NAME}$`)
const JOB_ID = /^\d+$/

/**
 * A careers URL on an Eightfold site: the `/careers` path with the tenant's `domain` parameter
 * (`jobs.acme.com/careers?domain=acme.com`). A plain `/careers` page says nothing of its
 * vendor, so the domain parameter, which only Eightfold's site takes, is required; a URL with
 * a port is not read.
 */
function detect(url: URL): string | null {
  const host = url.hostname.toLowerCase()
  const domain = url.searchParams.get("domain")?.toLowerCase() ?? ""
  if (url.port || !/^\/careers(?:\/|$)/.test(url.pathname) || !DOMAIN.test(domain)) return null
  const board = `${host}/${domain}`
  return BOARD.test(board) ? board : null
}

function splitBoard(board: string): { host: string; domain: string } {
  const [host, domain] = board.split("/")
  return { host, domain }
}

/** A Unix time in seconds (a number or a numeric string) as YYYY-MM-DD; null otherwise. */
function day(value: unknown): string | null {
  const n = typeof value === "number" ? value : typeof value === "string" && /^\d+$/.test(value) ? Number(value) : NaN
  return Number.isFinite(n) && n > 0 ? new Date(n * 1000).toISOString().slice(0, 10) : null
}

function names(value: unknown): string[] {
  return Array.isArray(value) ? value.map(text).filter((v): v is string => v !== null) : []
}

/**
 * A place as the site writes it, with a leading country code spelled out: a site may list offices
 * as `SA - Dammam - Plant 2` or `IN Kolkata`, and only the country's name tells the app's place
 * checks which country that is. A place without a code is left as it is.
 */
export function eightfoldPlace(place: string): string {
  const code = /^([A-Z]{2})(?:\s*-\s*|\s+)\S/.exec(place)?.[1]
  const country = countryName(code)
  return country && !fold(place).includes(fold(country)) ? `${place}, ${country}` : place
}

/**
 * One position from a search page or from position_details, or null when it lacks an id or
 * title. Its place is every location it lists, joined: a role open in many countries names each
 * of them.
 */
export function parseEightfoldPosting(raw: unknown, board: string, inPlaces: readonly string[] = []): Posting | null {
  if (raw === null || typeof raw !== "object") return null
  const job = raw as Record<string, unknown>
  const jobId = typeof job.id === "number" ? String(job.id) : text(job.id)
  const title = text(job.name)
  if (!jobId || !JOB_ID.test(jobId) || !title) return null
  const { host } = splitBoard(board)
  const offices = [...new Set((names(job.locations).length ? names(job.locations) : names([job.location])).map(eightfoldPlace))]
  // With the user's places, a role open in many countries shows only the offices in those places (all of them when
  // none is), so the place it is judged and shown by is the one the user would work in.
  const location = officesIn(offices, inPlaces).join("; ") || null
  const body = text(job.jobDescription)
  return {
    id: postingId(VENDOR, board, jobId),
    title,
    company: null,
    location,
    date: day(job.postedTs) ?? day(job.creationTs),
    url: `https://${host}/careers/job/${jobId}`,
    vendor: VENDOR,
    job_id: jobId,
    remote: text(job.workLocationOption)?.toLowerCase() === "remote" || offices.some(saysRemote),
    employment_type: null,
    description: body ? htmlToText(body) : null,
  }
}

/** One search page: its postings, how many it held and the board's total. */
export function parseEightfoldPage(body: unknown, board: string, inPlaces: readonly string[] = []) {
  const data = (body as { data?: { positions?: unknown; count?: unknown } } | null)?.data
  if (!Array.isArray(data?.positions)) throw new Error(`Eightfold site "${board}" returned no positions`)
  return {
    postings: data.positions.flatMap((job) => parseEightfoldPosting(job, board, inPlaces) ?? []),
    size: data.positions.length,
    total: typeof data.count === "number" ? data.count : 0,
  }
}

const searchUrl = (board: string, country: string, start: number) => {
  const { host, domain } = splitBoard(board)
  const where = country ? `&location=${encodeURIComponent(country)}` : ""
  return `https://${host}/api/pcsx/search?domain=${encodeURIComponent(domain)}&query=${where}&start=${start}&sort_by=timestamp`
}

/** The postings of one search (`country` empty: the whole board), from its first page on. */
async function readFrom(board: string, country: string, first: unknown, places: readonly string[]): Promise<Posting[]> {
  const postings: Posting[] = []
  const seen = new Set<string>()
  let body = first
  let start = 0
  for (let n = 0; n < MAX_PAGES; n++) {
    const page = parseEightfoldPage(body, board, places)
    const fresh = page.postings.filter((p) => !seen.has(rowKey(p)))
    for (const p of fresh) seen.add(rowKey(p))
    postings.push(...fresh)
    start += page.size
    if (!morePages(page, start, fresh.length)) break
    body = await jsonFetch(searchUrl(board, country, start))
    if (body === null) throw new Error(`Eightfold site "${board}" page at ${start} returned 404`)
  }
  return postings
}

export const eightfold: Reader = {
  vendor: VENDOR,
  boardPattern: BOARD,
  detect,
  // With the user's places, a board bigger than its first page is asked for their country through the search's
  // `location`. A role open in many countries comes back when one of its offices is there, so the list is `country`,
  // judged by place in the app; the first page, read whole, gives the board's total.
  list: (async (board: string, places?: readonly string[]): Promise<Posting[] | InPlaces | null> => {
    const first = await jsonFetch(searchUrl(board, "", 0))
    if (first === null) return null
    const country = places?.length ? countryOf(places) : null
    const whole = parseEightfoldPage(first, board)
    if (country === null || !morePages(whole, whole.size, whole.postings.length)) return readFrom(board, "", first, places ?? [])
    const filtered = await jsonFetch(searchUrl(board, country, 0))
    if (filtered === null) throw new Error(`Eightfold site "${board}" search for ${country} returned 404`)
    return { inPlaces: await readFrom(board, country, filtered, places ?? []), asked: "country", total: whole.total || null }
  }) as Reader["list"],
  async detail(board, jobId) {
    const { host, domain } = splitBoard(board)
    const body = (await jsonFetch(
      `https://${host}/api/pcsx/position_details?position_id=${encodeURIComponent(jobId)}&domain=${encodeURIComponent(domain)}`,
    )) as { data?: unknown } | null
    return body === null ? null : parseEightfoldPosting(body.data, board)
  },
}
