// Workday career sites, read through the public JSON search their pages call. No authentication;
// see url-reference.md.
import { MAX_PAGES, fold, htmlToText, jsonFetch, morePages, namedPlace, saysRemote, text, rowKey } from "../helpers.js"
import { postingId, type EmploymentType, type Posting, type Reader } from "../posting.js"

// Hosts are matched by their domain constants and built from the board, never written as
// `https://` literals, so upstream's /apply host check does not read them as installed portals.
const JOBS_DOMAIN = "myworkdayjobs.com"
const SITE_DOMAIN = "myworkdaysite.com"
const PAGE_SIZE = 20
// A pause before every request after a board's first. Workday pages 20 postings at a time, so a
// big board is many requests in a row.
const PAGE_PAUSE_MS = 250
const WD = /^wd\d+$/
const SLUG = /^[A-Za-z0-9_-]+$/
const LANGUAGE = /^[a-z]{2,3}-[A-Z]{2}$/
// Workday's filter ids are 32 hex digits. Any other query parameter (`q`, `source`, `utm_*`) is
// not a filter and is left out of the board.
const FACET_NAME = /^[A-Za-z][A-Za-z0-9_]*$/
const FACET_ID = /^[0-9a-fA-F]{32}$/
// The board in a `detail` id: `<host>/<tenant>/<site>` on a Workday host, so an id can send the
// CLI nowhere else. `detect` also keeps the URL's filters in a board as `?<facet>=<id>&...`; the
// ids `search` prints never carry them.
const dotted = (domain: string) => domain.replaceAll(".", String.raw`\.`)
const BOARD = new RegExp(
  String.raw`^(?:[a-z0-9-]+\.wd\d+\.${dotted(JOBS_DOMAIN)}|wd\d+\.${dotted(SITE_DOMAIN)})/[A-Za-z0-9_-]+/[A-Za-z0-9_-]+$`,
)
const COUNTRY_FACET = /country/i
const SAUDI_NAME = /saudi|\bksa\b|السعود/

type Facets = Record<string, string[]>

interface Parsed {
  host: string
  tenant: string
  site: string
  /** `<host>/<tenant>/<site>`: the board without its filters. */
  base: string
  facets: Facets
}

/**
 * The board a careers URL names: `<host>/<tenant>/<site>` plus the URL's filters, or null when
 * the URL is not a Workday portal. Two shapes: `<tenant>.wd<N>.<jobs domain>/[<lang>/]<site>`
 * (the tenant is the host's first label) and `wd<N>.<site domain>/[<lang>/]recruiting/<tenant>/<site>`.
 * The host must match exactly, never by `includes`.
 */
function detect(url: URL): string | null {
  if (url.port || url.username || url.password) return null
  const host = url.hostname.toLowerCase()
  const labels = host.split(".")
  let parts = url.pathname.split("/").filter(Boolean)
  if (LANGUAGE.test(parts[0] ?? "")) parts = parts.slice(1)
  let tenant: string | undefined
  let site: string | undefined
  if (labels.length === 4 && WD.test(labels[1]) && labels.slice(2).join(".") === JOBS_DOMAIN) {
    tenant = labels[0]
    site = parts[0]
  } else if (labels.length === 3 && WD.test(labels[0]) && labels.slice(1).join(".") === SITE_DOMAIN) {
    if (parts[0] === "recruiting") [tenant, site] = [parts[1], parts[2]]
  }
  if (!tenant || !site || !SLUG.test(tenant) || !SLUG.test(site)) return null
  const filters = [...url.searchParams].filter(([k, v]) => FACET_NAME.test(k) && FACET_ID.test(v)).map(([k, v]) => `${k}=${v}`)
  return `${host}/${tenant}/${site}` + (filters.length > 0 ? `?${filters.join("&")}` : "")
}

function parseBoard(board: string): Parsed {
  const [base, query = ""] = board.split("?")
  const [host, tenant, site] = base.split("/")
  const facets: Facets = {}
  for (const [name, id] of new URLSearchParams(query)) (facets[name] ??= []).push(id)
  return { host, tenant, site, base, facets }
}

const api = (b: Parsed) => `https://${b.host}/wday/cxs/${b.tenant}/${b.site}`

/** The public job page: the site domain keeps the tenant and site in the path, the jobs domain in the host. */
function publicUrl(b: Parsed, path: string): string {
  return b.host.endsWith(`.${SITE_DOMAIN}`) ? `https://${b.host}/recruiting/${b.tenant}/${b.site}${path}` : `https://${b.host}/${b.site}${path}`
}

/** A job's `externalPath` goes into a URL: one absolute path with no query, fragment, backslash or dot segment. */
const PATH = /^(?:\/[^/?#\\\s]+)+$/
const isPath = (p: string | null): p is string => p !== null && PATH.test(p) && !p.split("/").some((s) => s === "." || s === "..")

/**
 * The job id: the last path segment's part after its last `_`. Workday writes the segment as
 * `<title-slug>_<requisition id>`, so the id survives a changed title; a segment with no `_` is
 * the id whole. Null when the id holds a character the CLI's ids may not.
 */
function jobIdOf(path: string): string | null {
  const last = path.split("/").pop() ?? ""
  const id = last.includes("_") ? last.slice(last.lastIndexOf("_") + 1) : last
  return SLUG.test(id) ? id : null
}

const EMPLOYMENT: Record<string, EmploymentType> = {
  "full time": "full_time",
  "part time": "part_time",
  contract: "contract",
  temporary: "contract",
  "fixed term": "contract",
}

/**
 * The date a relative `postedOn` ("Posted Today", "Posted Yesterday", "Posted 3 Days Ago",
 * "Posted 30+ Days Ago") names, counted back from `now` in UTC. "30+" is read as 30, the newest
 * it can be. Null for any other text, such as a translated label.
 */
export function postedDate(postedOn: string | null, now: Date): string | null {
  const t = postedOn?.toLowerCase() ?? ""
  let days: number | null = null
  if (/\btoday\b/.test(t)) days = 0
  else if (/\byesterday\b/.test(t)) days = 1
  else {
    const m = /(\d+)\+?\s*(minute|hour|day|week|month)s?\s+ago/.exec(t)
    if (m) days = m[2] === "day" ? +m[1] : m[2] === "week" ? 7 * +m[1] : m[2] === "month" ? 30 * +m[1] : 0
  }
  return days === null ? null : new Date(now.getTime() - days * 86400000).toISOString().slice(0, 10)
}

/**
 * One posting from a search page, with its `externalPath`, or null when it lacks a title or a
 * usable path: a malformed entry is skipped, never fatal. The list carries no description,
 * employment type or company; `detail` reads them. `locationsText` is the place as the page
 * shows it, which for a role in several places is only a count ("2 Locations").
 */
export function parseWorkdayPosting(raw: unknown, board: string, now: Date): { posting: Posting; path: string } | null {
  if (raw === null || typeof raw !== "object") return null
  const job = raw as Record<string, unknown>
  const path = text(job.externalPath)
  const title = text(job.title)
  if (!isPath(path) || !title) return null
  const jobId = jobIdOf(path)
  if (!jobId) return null
  const b = parseBoard(board)
  const location = text(job.locationsText)
  return {
    path,
    posting: {
      id: postingId("workday", b.base, jobId),
      title,
      company: null,
      location,
      date: postedDate(text(job.postedOn), now),
      url: publicUrl(b, path),
      vendor: "workday",
      job_id: jobId,
      remote: location !== null && saysRemote(location),
      employment_type: null,
      description: null,
    },
  }
}

/**
 * One search page: its postings, how many entries it held (the next offset step), the board's
 * total and its facets. Workday states the total on the first page and 0 on the later ones, so
 * the reader keeps the first page's.
 */
export function parseWorkdayPage(body: unknown, board: string, now: Date) {
  const page = body as { jobPostings?: unknown; total?: unknown; facets?: unknown } | null
  if (!Array.isArray(page?.jobPostings)) throw new Error(`Workday board "${parseBoard(board).base}" returned no jobPostings array`)
  return {
    entries: page.jobPostings.flatMap((job) => parseWorkdayPosting(job, board, now) ?? []),
    size: page.jobPostings.length,
    total: typeof page.total === "number" ? page.total : 0,
    facets: page.facets,
  }
}

/**
 * The posting behind a job's detail response (`jobPostingInfo`), or null when it lacks a title.
 * `startDate` is the real posting date; the description is HTML. A role in several places lists
 * them in `additionalLocations`.
 */
export function parseWorkdayDetail(raw: unknown, board: string, path: string): Posting | null {
  const top = (raw ?? {}) as { jobPostingInfo?: unknown; hiringOrganization?: unknown }
  if (top.jobPostingInfo === null || typeof top.jobPostingInfo !== "object") return null
  const info = top.jobPostingInfo as Record<string, unknown>
  const title = text(info.title)
  const jobId = isPath(path) ? jobIdOf(path) : null
  if (!title || !jobId) return null
  const b = parseBoard(board)
  const extra = Array.isArray(info.additionalLocations) ? info.additionalLocations : []
  const places = [...new Set([info.location, ...extra].map(text).filter((n): n is string => n !== null))]
  const says = places.some(saysRemote)
  const remote = /remote/i.test(text(info.remoteType) ?? "") || says
  const where = places.join("; ")
  const body = typeof info.jobDescription === "string" ? htmlToText(info.jobDescription) : null
  const external = text(info.externalUrl)
  return {
    id: postingId("workday", b.base, jobId),
    title,
    company: text((top.hiringOrganization as { name?: unknown } | null | undefined)?.name),
    location: !where ? (remote ? "Remote" : null) : remote && !says ? `${where} (remote)` : where,
    date: text(info.startDate)?.slice(0, 10) ?? null,
    url: external !== null && safeExternal(external, b) ? external : publicUrl(b, path),
    vendor: "workday",
    job_id: jobId,
    remote,
    employment_type: EMPLOYMENT[fold(text(info.timeType) ?? "").replace(/[-_]/g, " ")] ?? null,
    description: body,
  }
}

/** The page URL a detail response names is kept only when it is on the board's own host. */
function safeExternal(url: string, b: Parsed): boolean {
  try {
    const u = new URL(url)
    return u.protocol === "https:" && u.hostname.toLowerCase() === b.host
  } catch {
    return false
  }
}

export type CountryFilter = { kind: "found"; name: string; ids: string[] } | { kind: "none" } | { kind: "absent" }

/**
 * The Saudi Arabia value of a search response's country facet. The facet sits under a group in
 * most tenants and at the top in others, so every level is searched for a facet whose name holds
 * "country". `found`: the facet's name and the ids of its Saudi values (an English and an Arabic
 * descriptor are both kept). `none`: a country facet with values, none of them Saudi. `absent`:
 * the portal has no country facet.
 */
export function saudiCountry(facets: unknown): CountryFilter {
  const find = (nodes: unknown): CountryFilter | null => {
    if (!Array.isArray(nodes)) return null
    for (const node of nodes) {
      if (node === null || typeof node !== "object") continue
      const { facetParameter, values } = node as { facetParameter?: unknown; values?: unknown }
      const name = text(facetParameter)
      const leaves = (Array.isArray(values) ? values : []).flatMap((v) => {
        const { id, descriptor, values: inner } = (v ?? {}) as { id?: unknown; descriptor?: unknown; values?: unknown }
        return !Array.isArray(inner) && text(id) && text(descriptor) ? [{ id: text(id)!, descriptor: text(descriptor)! }] : []
      })
      if (name && FACET_NAME.test(name) && COUNTRY_FACET.test(name) && leaves.length > 0) {
        const ids = leaves.filter((l) => SAUDI_NAME.test(fold(l.descriptor)) && SLUG.test(l.id)).map((l) => l.id)
        return ids.length > 0 ? { kind: "found", name, ids } : { kind: "none" }
      }
      const inner = find(values)
      if (inner) return inner
    }
    return null
  }
  return find(facets) ?? { kind: "absent" }
}

/** Whether a board's own filters already pick a country. */
const picksCountry = (facets: Facets) => Object.keys(facets).some((k) => COUNTRY_FACET.test(k))

// A facet of places: its parameter or its label names a kind of place. A tenant labels its facets as it likes
// ("locationHierarchy1" labelled "Country" may hold cities), so the label and the values decide, never the kind.
const PLACE_FACET = /locat|country|city|state|province|region|area|office|site/i

/** One value of a place facet, with the count of postings the board states for it (null when it states none). */
export type PlaceValue = { param: string; id: string; name: string; count: number | null }

/**
 * The values of the board's place facets whose text names one of the places, each once, the largest first. `any`:
 * whether the board has a place facet at all, so a board whose place facets name none of the places is told from a
 * board that cannot be asked for a place.
 */
export function placeValues(facets: unknown, places: readonly string[]): { any: boolean; matched: PlaceValue[] } {
  const matched = new Map<string, PlaceValue>()
  let any = false
  const walk = (nodes: unknown, param: string | null, ofPlaces: boolean) => {
    if (!Array.isArray(nodes)) return
    for (const node of nodes) {
      if (node === null || typeof node !== "object") continue
      const { facetParameter, descriptor, id, count, values } = node as Record<string, unknown>
      const own = text(facetParameter)
      if (own) {
        walk(values, own, PLACE_FACET.test(`${own} ${text(descriptor) ?? ""}`))
        continue
      }
      if (Array.isArray(values)) {
        walk(values, param, ofPlaces)
        continue
      }
      const [key, name] = [text(id), text(descriptor)]
      if (!ofPlaces || !param || !key || !name || !FACET_NAME.test(param) || !SLUG.test(key)) continue
      any = true
      if (namedPlace(name, places)) matched.set(`${param}=${key}`, { param, id: key, name, count: typeof count === "number" ? count : null })
    }
  }
  walk(facets, null, false)
  return { any, matched: [...matched.values()].sort((a, b) => (b.count ?? 0) - (a.count ?? 0)) }
}

/**
 * The board's postings in the places, each place value asked on its own and the answers joined: two values together
 * may answer nothing where each alone answers its jobs. Null when the answers do not add up to what the facets state,
 * and the board is to be read whole instead. A value adds up when its search states the count its facet does and gives
 * every posting, or, when a search answers fewer (a city value that answers none though its facet counts two), when
 * the postings joined already name it that many times. A search that answers more than its facet states, or a value
 * with no stated count, does not add up.
 */
async function readInPlaces(b: Parsed, board: string, values: readonly PlaceValue[], places: readonly string[], pace: () => Promise<void>, now: Date) {
  const joined = new Map<string, { posting: Posting; matched: string[] }>()
  const answered: { value: PlaceValue; total: number; read: number }[] = []
  for (const value of values) {
    const facets = { ...b.facets, [value.param]: [value.id] }
    const first = await searchPage(b, facets, 0, "", pace)
    if (first === null) throw new Error(`Workday board "${b.base}" filtered page returned 404`)
    const total = parseWorkdayPage(first, board, now).total
    const postings = await readFrom(b, board, facets, first, pace, now)
    answered.push({ value, total, read: postings.length })
    for (const posting of postings) {
      const seen = joined.get(posting.id)
      if (seen) seen.matched.push(value.name)
      else joined.set(posting.id, { posting, matched: [value.name] })
    }
  }
  const naming = (name: string) => [...joined.values()].filter((j) => j.posting.location !== null && namedPlace(j.posting.location, [name])).length
  const addsUp = ({ value, total, read }: (typeof answered)[number]) =>
    value.count !== null && total <= value.count && read >= total && (total === value.count || naming(value.name) >= value.count)
  if (!answered.every(addsUp)) return null
  return [...joined.values()].map(({ posting, matched }) => {
    if (posting.location !== null && namedPlace(posting.location, places)) return posting
    const location = matched.join("; ")
    return { ...posting, location, remote: posting.remote || saysRemote(location) }
  })
}

/** A waiting line for one read: nothing before its first request, `PAGE_PAUSE_MS` before each later one. */
function pacer() {
  let first = true
  return async () => {
    if (!first) await new Promise((r) => setTimeout(r, PAGE_PAUSE_MS))
    first = false
  }
}

async function searchPage(b: Parsed, facets: Facets, offset: number, searchText: string, pace: () => Promise<void>) {
  await pace()
  return jsonFetch(`${api(b)}/jobs`, {
    body: { appliedFacets: facets, limit: PAGE_SIZE, offset, searchText },
    headers: { "Accept-Language": "en-US" },
  })
}

/** The board's postings from a first page on, paged by offset to the total the first page states. */
async function readFrom(b: Parsed, board: string, facets: Facets, first: unknown, pace: () => Promise<void>, now: Date) {
  const postings: Posting[] = []
  const seen = new Set<string>()
  let body = first
  let offset = 0
  let total = 0
  for (let n = 0; n < MAX_PAGES; n++) {
    const page = parseWorkdayPage(body, board, now)
    if (n === 0) total = page.total
    const fresh = page.entries.map((e) => e.posting).filter((p) => !seen.has(rowKey(p)))
    for (const p of fresh) seen.add(rowKey(p))
    postings.push(...fresh)
    offset += page.size
    if (!morePages({ size: page.size, total }, offset, fresh.length)) break
    body = await searchPage(b, facets, offset, "", pace)
    if (body === null) throw new Error(`Workday board "${b.base}" page at offset ${offset} returned 404`)
  }
  return postings
}

/** Where a job id sits on the board: its `externalPath`, found by searching for the id, then by reading the whole board. */
async function findPath(b: Parsed, jobId: string): Promise<string | null> {
  const now = new Date()
  const pace = pacer()
  for (const searchText of [jobId, ""]) {
    let offset = 0
    let total = 0
    for (let n = 0; n < MAX_PAGES; n++) {
      const body = await searchPage(b, {}, offset, searchText, pace)
      if (body === null) return null
      const page = parseWorkdayPage(body, b.base, now)
      if (n === 0) total = page.total
      const hit = page.entries.find((e) => e.posting.job_id === jobId)
      if (hit) return hit.path
      offset += page.size
      if (!morePages({ size: page.size, total }, offset, page.entries.length)) break
    }
  }
  return null
}

export const workday: Reader = {
  vendor: "workday",
  boardPattern: BOARD,
  detect,
  // A board's filters come from the careers URL. When none of them picks a country, the board is
  // read for its Saudi Arabia value (from the facets of the first page) so a global employer's
  // list is a few requests, not the whole world. A portal with no country facet is read whole.
  //
  // With the user's places, every place value that names one of them is asked on its own (readInPlaces). A board with
  // no place facet, one whose answers do not add up, and one where asking each value would cost more requests than
  // reading the board whole are read whole, with the link's own filters only, as a reader that cannot filter.
  list: (async (board: string, places?: readonly string[]) => {
    const b = parseBoard(board)
    const now = new Date()
    const pace = pacer()
    const first = await searchPage(b, b.facets, 0, "", pace)
    if (first === null) return null
    if (places?.length) {
      const page = parseWorkdayPage(first, board, now)
      const { any, matched } = placeValues(page.facets, places)
      const total = page.total || null
      if (any && matched.length === 0) return { inPlaces: [], asked: "places", total }
      if (any && 1 + matched.length <= Math.ceil(page.total / PAGE_SIZE)) {
        const inPlaces = await readInPlaces(b, board, matched, places, pace, now)
        if (inPlaces) return { inPlaces, asked: "places", total }
      }
      return readFrom(b, board, b.facets, first, pace, now)
    }
    if (picksCountry(b.facets)) return readFrom(b, board, b.facets, first, pace, now)
    const country = saudiCountry(parseWorkdayPage(first, board, now).facets)
    if (country.kind === "absent") return readFrom(b, board, b.facets, first, pace, now)
    if (country.kind === "none") return []
    const facets = { ...b.facets, [country.name]: country.ids }
    const filtered = await searchPage(b, facets, 0, "", pace)
    if (filtered === null) throw new Error(`Workday board "${b.base}" filtered page returned 404`)
    return readFrom(b, board, facets, filtered, pace, now)
  }) as Reader["list"],
  // The board's own total with only the careers URL's filters: a global board with no Saudi jobs (124 on one) is a
  // board with jobs, not an empty one.
  async size(board) {
    const b = parseBoard(board)
    const first = await searchPage(b, b.facets, 0, "", pacer())
    return first === null ? null : parseWorkdayPage(first, board, new Date()).total
  },
  // The detail endpoint is keyed by the job's `externalPath`, which carries a place the id does
  // not, so the path is found on the board first (without the board's filters: an id never
  // carries them).
  async detail(board, jobId) {
    const b = parseBoard(board)
    const path = await findPath(b, jobId)
    if (path === null) return null
    const body = await jsonFetch(`${api(b)}${path}`, { headers: { "Accept-Language": "en-US" } })
    return body === null ? null : parseWorkdayDetail(body, board, path)
  },
}
