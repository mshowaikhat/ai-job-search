// SAP SuccessFactors Recruiting Marketing (RMK) career sites, read as plain HTML. No
// authentication; see url-reference.md.
import { ATTRS, MAX_PAGES, clean, closeTag, countryOf, decodeHtmlEntities, htmlFetch, htmlPage, htmlToText, morePages, saysRemote, text, visibleHtml, withCountryName, rowKey } from "../helpers.js"
import { postingId, type InPlaces, type Posting, type Reader } from "../posting.js"

// A board is `<rmk host>/<company id>`: the host is the company's own career-site domain and
// the company id is the SuccessFactors tenant the site serves, which job ids belong to.
// Hosts come from the careers URL, never from an https:// literal, so upstream's /apply host
// check does not read them as installed portal boards.
const BOARD = /^[a-z0-9-]+(?:\.[a-z0-9-]+)+\/[A-Za-z0-9_-]+$/
const JOB_ID = /^\d+$/
// A search row's job link, `/job/<title slug>/<id>/`. A multi-brand site puts the brand first,
// `/<brand>/job/<title slug>/<id>/` (career.elm.sa lists `/elm/job/...`).
const JOB_HREF = /^(?:\/[^/?#]+)?\/job\/[^/?#]+\/(\d+)\/?$/
// SuccessFactors' own career-site hosts (`career23.sapsf.com/career?company=...`) disallow
// every path in robots.txt, so they are not read.
const CLASSIC_HOST = /^career[\w-]*\.(?:successfactors\.(?:com|eu)|sapsf\.(?:com|eu|cn)|hr\.cloud\.sap)$/

function detect(url: URL): string | null {
  const host = url.hostname.toLowerCase()
  const board = `${host}/${url.searchParams.get("company") ?? ""}`
  return !url.port && !CLASSIC_HOST.test(host) && BOARD.test(board) ? board : null
}

function splitBoard(board: string): { host: string; company: string } {
  const [host, company] = board.split("/")
  return { host, company }
}

function attr(attrs: string, name: string): string | null {
  const m = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i").exec(attrs)
  return m ? decodeHtmlEntities(m[1] ?? m[2]) : null
}

/** The inner HTML of the first element whose opening tag's attributes pass `test`. */
function element(html: string, test: (attrs: string) => boolean): string | null {
  const open = new RegExp(`<([a-zA-Z][a-zA-Z0-9-]*)(${ATTRS})>`, "g")
  let m: RegExpExecArray | null
  while ((m = open.exec(html)) !== null) {
    if (!test(m[2])) continue
    const close = closeTag(html, open.lastIndex, m[1].toLowerCase())
    return html.slice(open.lastIndex, close?.start ?? html.length)
  }
  return null
}

const hasExactClass = (name: string) => (attrs: string) => attr(attrs, "class")?.trim() === name
const hasItemprop = (name: string) => (attrs: string) => attr(attrs, "itemprop") === name

/** The `[attrs]` of every `<name ...>` tag in the HTML. */
function tagAttrs(html: string, name: string): string[] {
  return [...html.matchAll(new RegExp(`<${name}\\b(${ATTRS})>`, "gi"))].map((m) => m[1])
}

function plain(html: string | null): string | null {
  return html === null ? null : text(clean(html))
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"]

/** YYYY-MM-DD from an English month abbreviation, a day and a year; null for an unknown month. */
function ymd(month: string, day: string, year: string): string | null {
  const n = MONTHS.indexOf(month.slice(0, 3).toLowerCase()) + 1
  return n === 0 ? null : `${year}-${String(n).padStart(2, "0")}-${day.padStart(2, "0")}`
}

/** `Nov 28, 2026`, the en_US search page's date. */
function searchDate(raw: string | null): string | null {
  const m = /^([A-Za-z]{3,})\.? (\d{1,2}), (\d{4})$/.exec(raw ?? "")
  return m ? ymd(m[1], m[2], m[3]) : null
}

/** `Sat Nov 28 00:00:00 UTC 2026`, the posting page's `datePosted` and `validThrough`. */
function postedDate(raw: string | null): string | null {
  const m = /^[A-Za-z]{3} ([A-Za-z]{3}) (\d{1,2}) [\d:]+ [A-Z]+ (\d{4})$/.exec(raw ?? "")
  return m ? ymd(m[1], m[2], m[3]) : null
}

/**
 * Throws unless the page is an RMK page for the board's company, so a wrong id never reads
 * as an empty board. Every RMK page names its tenant in its `j2w.init` session settings,
 * inside a script, so this reads the raw page.
 */
function checkCompany(html: string, board: string): void {
  const { host, company } = splitBoard(board)
  const served = /["']ssoCompanyId["']\s*:\s*["']([^"']*)["']/.exec(html)?.[1]
  if (served === undefined) throw new Error(`${host} is not a SuccessFactors career site (its page has no ssoCompanyId)`)
  if (served.toLowerCase() !== company.toLowerCase()) {
    throw new Error(`${host} serves SuccessFactors company "${served}", not "${company}"; use ?company=${served}`)
  }
}

/** One `tr.data-row` of the search results table, or null when it lacks a job link or title. */
function parseRow(row: string, board: string): Posting | null {
  const link = [...row.matchAll(new RegExp(`<a\\b(${ATTRS})>([\\s\\S]*?)</a>`, "gi"))].find((m) =>
    (attr(m[1], "class") ?? "").split(/\s+/).includes("jobTitle-link"),
  )
  const href = link ? attr(link[1], "href") : null
  const jobId = href ? JOB_HREF.exec(href)?.[1] : undefined
  const title = link ? plain(link[2]) : null
  if (!jobId || !title) return null
  const location = withCountryName(plain(element(row, hasExactClass("jobLocation"))))
  return {
    id: postingId("successfactors", board, jobId),
    title,
    company: null,
    location,
    date: searchDate(plain(element(row, hasExactClass("jobDate")))),
    url: `https://${splitBoard(board).host}${href}`,
    vendor: "successfactors",
    job_id: jobId,
    remote: location !== null && saysRemote(location),
    employment_type: null,
    description: null,
  }
}

/**
 * One search results page: its postings, how many rows it held (the next page's startrow step)
 * and the board's total from the `Results 1 – 10 of 10` label (0 when the board is empty).
 * Hidden markup is dropped before the page is split into rows; malformed rows are skipped.
 */
export function parseSuccessFactorsPage(html: string, board: string) {
  checkCompany(html, board)
  const page = visibleHtml(html)
  const rows = page.split(/<tr\b(?=[^>]*\bclass\s*=\s*["']data-row\b)/i).slice(1).map((r) => r.split(/<\/tr\s*>/i)[0])
  const total = /class="paginationLabel"[^>]*>[\s\S]*?of\s*<b>\s*([\d,]+)\s*<\/b>/i.exec(page)?.[1]
  return {
    postings: rows.flatMap((row) => parseRow(row, board) ?? []),
    size: rows.length,
    total: total ? Number(total.replace(/,/g, "")) : 0,
  }
}

/** Whether a search page states it has no open positions (RMK's "There are currently no open positions" notice). */
export const statesNoPositions = (html: string): boolean =>
  /id=["']attention-img["']|there are currently no open positions|no (?:open )?(?:positions|jobs|results) (?:were )?found|لا توجد وظائف/i.test(html)

/** A posting page, or null when it holds no `schema.org/JobPosting` block. */
export function parseSuccessFactorsJob(html: string, board: string, jobId: string): Posting | null {
  checkCompany(html, board)
  const page = visibleHtml(html)
  const shell = element(page, (attrs) => /schema\.org\/JobPosting/i.test(attr(attrs, "itemtype") ?? ""))
  const title = shell === null ? null : plain(element(shell, hasItemprop("title")))
  if (shell === null || !title || !JOB_ID.test(jobId)) return null
  const metas = tagAttrs(shell, "meta")
  const meta = (name: string) => text(attr(metas.find((m) => attr(m, "itemprop") === name) ?? "", "content"))
  const { host } = splitBoard(board)
  // The canonical link carries the title slug; it is used only when it stays on the board's host.
  const canonical = tagAttrs(page, "link").find((m) => attr(m, "rel") === "canonical")
  const href = canonical ? attr(canonical, "href") : null
  const url = href && URL.canParse(href) && new URL(href).hostname === host ? href : `https://${host}/job/-/${jobId}/`
  const location = withCountryName(meta("streetAddress"))
  const body = element(shell, hasItemprop("description"))
  return {
    id: postingId("successfactors", board, jobId),
    title,
    company: meta("hiringOrganization"),
    location,
    date: postedDate(meta("datePosted")),
    url,
    vendor: "successfactors",
    job_id: jobId,
    remote: location !== null && saysRemote(location),
    employment_type: null,
    description: body ? htmlToText(body) : null,
    closing_date: postedDate(meta("validThrough")),
  }
}

const searchUrl = (host: string, where: string, startrow: number) =>
  `https://${host}/search/?q=&locationsearch=${encodeURIComponent(where)}&locale=en_US&startrow=${startrow}`

/** One search page, checked: a board is empty only when its page says so. */
function readPage(html: string, board: string, startrow: number) {
  const page = parseSuccessFactorsPage(html, board)
  // A Career Site Builder page loads its rows by script from an address robots.txt disallows, and a page with no rows
  // that says nothing is that, not an empty board.
  if (startrow === 0 && page.size === 0 && !statesNoPositions(html)) {
    throw new Error(`${splitBoard(board).host} search page is unreadable: it shows no rows and does not say it has none (its rows may load by script)`)
  }
  return page
}

/** The postings of one location search (`where` empty: the whole board), from its first page on. */
async function readFrom(board: string, where: string, firstHtml: string): Promise<Posting[]> {
  const { host } = splitBoard(board)
  const postings: Posting[] = []
  const seen = new Set<string>()
  let html: string | null = firstHtml
  let startrow = 0
  for (let n = 0; n < MAX_PAGES; n++) {
    const page = readPage(html, board, startrow)
    const fresh = page.postings.filter((p) => !seen.has(rowKey(p)))
    for (const p of fresh) seen.add(rowKey(p))
    postings.push(...fresh)
    startrow += page.size
    if (!morePages(page, startrow, fresh.length)) break
    html = await htmlFetch(searchUrl(host, where, startrow))
    if (html === null) {
      // Past the last page a site that never stated its total may answer with a redirect: that is its end.
      if (page.total === 0) break
      throw new Error(`${host} search page at startrow ${startrow} returned 404 or a redirect`)
    }
  }
  return postings
}

export const successfactors: Reader = {
  vendor: "successfactors",
  boardPattern: BOARD,
  detect,
  // With the user's places, a board bigger than its first page is asked for their country through the site's own
  // location search (`locationsearch`). That search matches text and may answer jobs elsewhere, so the list is
  // `country`, judged by place in the app; the first page, read whole, gives the board's total.
  list: (async (board: string, places?: readonly string[]): Promise<Posting[] | InPlaces | null> => {
    const { host } = splitBoard(board)
    const first = await htmlFetch(searchUrl(host, "", 0))
    if (first === null) return null
    const country = places?.length ? countryOf(places) : null
    const whole = readPage(first, board, 0)
    if (country === null || !morePages(whole, whole.size, whole.postings.length)) return readFrom(board, "", first)
    const filtered = await htmlFetch(searchUrl(host, country, 0))
    if (filtered === null) throw new Error(`${host} search for ${country} returned 404 or a redirect`)
    return { inPlaces: await readFrom(board, country, filtered), asked: "country", total: whole.total || null }
  }) as Reader["list"],
  async detail(board, jobId) {
    const { host } = splitBoard(board)
    // RMK ignores the title slug in a job URL but needs one there; `-` stands in for it.
    const page = await htmlPage(`https://${host}/job/-/${jobId}/`)
    if (page.kind === "ok") return parseSuccessFactorsJob(page.html, board, jobId)
    if (page.kind === "not_found") return null
    // A closed job answers 302 to /errorpage/, but so may a site that turns the request away, so
    // the board decides: the job is closed only when the board no longer lists it.
    const listed = await this.list(board)
    if (listed === null) throw new Error(`${host} redirected job ${jobId} and its board could not be read`)
    if (listed.some((p) => p.job_id === jobId)) throw new Error(`${host} redirected job ${jobId}, which its board still lists`)
    return null
  },
}
