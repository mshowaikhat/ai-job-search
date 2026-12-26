// Teamtailor career sites: the public jobs RSS feed. No authentication; see url-reference.md.
import { clean, htmlToText, MAX_PAGES, textFetch, withWorkMode, type WorkMode, rowKey } from "../helpers.js"
import { postingId, type Posting, type Reader } from "../posting.js"

// Hosts are built from a constant, as in workable.ts, so upstream's /apply host check does not
// read them as installed portal boards. Each company's career site is `<company>.teamtailor.com`;
// a site on the company's own domain serves the same feed but is not detected from its URL.
const DOMAIN = ".teamtailor.com"
const SLUG = /^[A-Za-z0-9][A-Za-z0-9-]*$/
// Teamtailor's own sites on the same domain, which name no company.
const NOT_BOARDS = new Set(["www", "app", "api", "docs", "support", "status", "partner", "partners", "marketplace", "blog"])

// The feed holds at most this many postings; `?offset=` reads the next ones.
const PAGE_SIZE = 100

function detect(url: URL): string | null {
  const host = url.hostname.toLowerCase()
  const board = host.endsWith(DOMAIN) ? host.slice(0, -DOMAIN.length) : undefined
  return board && SLUG.test(board) && !NOT_BOARDS.has(board) && !url.port ? board : null
}

const feed = (board: string, offset: number) => `https://${board}${DOMAIN}/jobs.rss?offset=${offset}`

const XML_ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" }

/**
 * XML's escapes undone in one pass, so `&amp;lt;` becomes `&lt;` (text the description shows)
 * and never `<` (markup). decodeHtmlEntities replaces `&amp;` first and would do both.
 */
function unescapeXml(value: string): string {
  return value.replace(/&(?:(amp|lt|gt|quot|apos)|#(\d+)|#[xX]([0-9a-fA-F]+));/g, (_, name, dec, hex) => {
    if (name) return XML_ENTITIES[name]
    const cp = dec ? parseInt(dec, 10) : parseInt(hex, 16)
    return cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : ""
  })
}

/** The text of the first `<name>` element in an XML fragment, unescaped; null when absent or empty. */
function element(xml: string, name: string): string | null {
  const m = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}\\s*>`).exec(xml)
  if (!m) return null
  const cdata = /^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/.exec(m[1])
  return (cdata ? cdata[1] : unescapeXml(m[1])).trim() || null
}

const MODE: Record<string, WorkMode> = { fully: "remote", hybrid: "hybrid", onsite: "on-site" }

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"]

/** An RFC 822 `pubDate` as the calendar date it names (`Sun, 04 Oct 2026 18:04:51 +0300` is 2026-10-04). */
export function rssDate(value: string | null): string | null {
  const m = /(\d{1,2})\s+([A-Za-z]{3})[A-Za-z]*\s+(\d{4})/.exec(value ?? "")
  const month = m ? MONTHS.indexOf(m[2].toLowerCase()) : -1
  if (!m || month < 0) return null
  return `${m[3]}-${String(month + 1).padStart(2, "0")}-${m[1].padStart(2, "0")}`
}

/** One `<item>`, or null when it lacks a title or a link with Teamtailor's numeric job id. */
export function parseTeamtailorItem(item: string, board: string, company: string | null): Posting | null {
  const rawTitle = element(item, "title")
  const title = rawTitle ? clean(rawTitle) : null
  const url = element(item, "link")
  const jobId = url ? /\/jobs\/(\d+)(?:[-/?#]|$)/.exec(url)?.[1] : undefined
  if (!title || !url || !jobId) return null
  const places = [...item.matchAll(/<tt:location(?:\s[^>]*)?>([\s\S]*?)<\/tt:location\s*>/g)].map(([, loc]) => {
    const parts = [element(loc, "tt:city"), element(loc, "tt:country")].filter(Boolean)
    return parts.length > 0 ? parts.join(", ") : element(loc, "tt:name")
  })
  const worked = MODE[element(item, "remoteStatus") ?? ""] ?? null
  const body = element(item, "description")
  return {
    id: postingId("teamtailor", board, jobId),
    title,
    company,
    location: withWorkMode([...new Set(places.filter((p): p is string => !!p))].join("; ") || null, worked),
    date: rssDate(element(item, "pubDate")),
    url,
    vendor: "teamtailor",
    job_id: jobId,
    remote: worked === "remote",
    employment_type: null,
    description: body ? htmlToText(body) : null,
  }
}

/**
 * One feed page: its postings, how many items it held (a full page means there may be more) and
 * the channel's title, the company. Text that is not an RSS channel is an error.
 */
export function parseTeamtailorFeed(xml: string, board: string) {
  const channel = /<channel(?:\s[^>]*)?>([\s\S]*)<\/channel\s*>/.exec(xml)?.[1]
  if (channel === undefined) throw new Error(`Teamtailor site "${board}" returned no RSS channel`)
  const items = [...channel.matchAll(/<item(?:\s[^>]*)?>([\s\S]*?)<\/item\s*>/g)].map((m) => m[1])
  // The channel's own title sits before its first item.
  const head = channel.split(/<item[\s>]/)[0]
  const named = element(head, "title")
  const company = named ? clean(named) || null : null
  return { postings: items.flatMap((item) => parseTeamtailorItem(item, board, company) ?? []), size: items.length }
}

export const teamtailor: Reader = {
  vendor: "teamtailor",
  detect,
  async list(board) {
    const postings: Posting[] = []
    const seen = new Set<string>()
    for (let offset = 0, pages = 0; pages < MAX_PAGES; pages++) {
      const xml = await textFetch(feed(board, offset), "application/rss+xml, application/xml;q=0.9")
      if (xml === null) {
        if (offset === 0) return null
        throw new Error(`Teamtailor site "${board}" feed at offset ${offset} returned 404`)
      }
      const page = parseTeamtailorFeed(xml, board)
      const fresh = page.postings.filter((p) => !seen.has(rowKey(p)))
      for (const p of fresh) seen.add(rowKey(p))
      postings.push(...fresh)
      offset += page.size
      // A page short of the cap is the last one; a page that brings nothing new means the feed
      // ignored the offset, so reading on would loop.
      if (page.size < PAGE_SIZE || fresh.length === 0) break
    }
    return postings
  },
  // The feed carries each posting's text and there is no single-job feed, so `detail` finds
  // the job on the board.
}
