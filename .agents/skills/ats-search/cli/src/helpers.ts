// Shared fetching, text hygiene and matching for every ATS reader. The HTML
// hygiene functions (decodeHtmlEntities, stripInvisible, visibleHtml) are copied
// from community-portals' linkedin-search, the canonical portal CLI.

export function writeError(error: string, code: string): void {
  process.stderr.write(JSON.stringify({ error, code }) + "\n")
}

/** A failure the user can act on; main() writes it as the stderr JSON error and exits 1. */
export class CliError extends Error {
  constructor(message: string, readonly code: string) {
    super(message)
  }
}

const UA = "Mozilla/5.0 (compatible; ats-search-cli/1.0)"

/** What a request adds to the default GET: a JSON body (which makes it a POST) and extra headers. */
export interface RequestOptions {
  body?: unknown
  headers?: Record<string, string>
}

/**
 * Fetch JSON with exponential backoff and jitter on 429/5xx. Returns null on a 404. A `body`
 * is sent as JSON in a POST, for vendors whose search is a POST (the retries stay safe: a
 * search changes nothing).
 */
export async function jsonFetch(url: string, options: RequestOptions = {}): Promise<unknown> {
  const response = await fetchWithBackoff(url, "application/json", "follow", options)
  return response === null ? null : response.json()
}

/**
 * Fetch a page's HTML, with the same backoff as jsonFetch. Returns null on a 404 or a
 * redirect: a career site sends a gone page to an error path that robots.txt may disallow,
 * so the redirect is never followed.
 */
export async function htmlFetch(url: string): Promise<string | null> {
  const page = await htmlPage(url)
  return page.kind === "ok" ? page.html : null
}

/**
 * Like htmlFetch, but says which of the two it was: a 404 is a page that is not there, while
 * a redirect says nothing of whether it is (a closed job and a site that turns away a script
 * both redirect).
 */
export async function htmlPage(url: string): Promise<{ kind: "ok"; html: string } | { kind: "not_found" } | { kind: "redirect" }> {
  const response = await fetchWithBackoff(url, "text/html", "manual")
  if (response === null) return { kind: "not_found" }
  if (response.status >= 300 && response.status < 400) return { kind: "redirect" }
  return { kind: "ok", html: await response.text() }
}

/**
 * Fetch a feed or other text response (an RSS feed), with the same backoff as jsonFetch.
 * Returns null on a 404. Redirects are followed, as jsonFetch does: a vendor's feed may move
 * to the board's new address.
 */
export async function textFetch(url: string, accept: string): Promise<string | null> {
  const response = await fetchWithBackoff(url, accept)
  return response === null ? null : response.text()
}

/** null on a 404. With `redirect` "manual", a redirect is returned as it came, unread. */
async function fetchWithBackoff(
  url: string,
  accept: string,
  redirect: RequestRedirect = "follow",
  { body, headers }: RequestOptions = {},
): Promise<Response | null> {
  const maxRetries = 6
  let delay = 500
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const response = await fetch(url, {
      method: body === undefined ? "GET" : "POST",
      headers: { "User-Agent": UA, Accept: accept, ...(body === undefined ? {} : { "Content-Type": "application/json" }), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect,
      signal: AbortSignal.timeout(15000),
    })
    if (redirect === "manual" && response.status >= 300 && response.status < 400) return response
    if (response.status === 429 || response.status >= 500) {
      if (attempt === maxRetries) {
        throw new Error(`Request failed: ${response.status} ${response.statusText}`)
      }
      const jitter = Math.floor(Math.random() * 500)
      await new Promise((r) => setTimeout(r, delay + jitter))
      delay = Math.min(delay * 2, 8000)
      continue
    }
    if (response.status === 404) return null
    if (!response.ok) {
      throw new Error(`Request failed: ${response.status} ${response.statusText}`)
    }
    return response
  }
  throw new Error("Request failed after max retries")
}

/** The most pages one board is read for; a site that never says it is done stops here. */
export const MAX_PAGES = 200

/**
 * Whether a paged list has another page. A site that states its total is read until the offset
 * reaches it. A site that states none (total 0: the label changed, or the resource leaves it out)
 * is read until a page brings no posting not seen before, so a total the reader cannot find never
 * cuts a list at its first page.
 */
export function morePages(page: { size: number; total: number }, offset: number, fresh: number): boolean {
  if (page.size === 0) return false
  return page.total > 0 ? offset < page.total : fresh > 0
}

/**
 * What tells one row of a paged list from another. A board may list a job once per place under one id, and those rows
 * may fall on different pages, so a row is a repeat only when its place is the same too.
 */
export const rowKey = (p: { id: string; location: string | null }): string => `${p.id}\n${p.location ?? ""}`

/**
 * Convert a Unicode code point to a string. Uses `fromCodePoint` (not
 * `fromCharCode`) so supplementary-plane code points (e.g. emoji, U+1F600)
 * decode correctly, and drops out-of-range values instead of throwing.
 */
function numericEntity(cp: number): string {
  return cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : ""
}

export function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&apos;/g, "'")
    // Numeric character references: decimal (&#233;) and hexadecimal (&#xE9;).
    .replace(/&#(\d+);/g, (_, dec) => numericEntity(parseInt(dec, 10)))
    .replace(/&#[xX]([0-9a-fA-F]+);/g, (_, hex) => numericEntity(parseInt(hex, 16)))
    .replace(/&nbsp;/g, " ")
}

/**
 * Characters a reader of the posting never sees but a model reading this
 * output does: C0/C1 controls other than tab, newline and carriage return, the
 * soft hyphen, bidi marks/embeddings/overrides/isolates, zero-width characters
 * and invisible operators, the BOM, variation selectors, and Unicode tag
 * characters (U+E0000-E007F), which can spell out a whole hidden instruction.
 * Listing text is third-party data, and these arrive raw in a portal's JSON or
 * markup as easily as through a numeric entity.
 */
const INVISIBLE_CHARS =
  /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F­؜᠎​-‏‪-‮⁠-⁯︀-️﻿\u{E0000}-\u{E007F}\u{E0100}-\u{E01EF}]/gu

/** Strip INVISIBLE_CHARS from every string in a result, recursively: the CLI's output boundary. */
export function stripInvisible<T>(value: T): T {
  if (typeof value === "string") return value.replace(INVISIBLE_CHARS, "") as T
  if (Array.isArray(value)) return value.map(stripInvisible) as T
  if (value !== null && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype) {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, stripInvisible(v)])) as T
  }
  return value
}

// Quoted attribute values may hold `>` or a close-tag string; neither ends the tag.
export const ATTRS = String.raw`(?:[^>"']|"[^"]*"|'[^']*')*`

/**
 * Where the element whose opening `<tag ...>` ends at `from` closes, counting nested
 * same-name elements; null when it never closes. Every tag is matched whole, so a close
 * tag inside a quoted attribute is skipped.
 */
export function closeTag(src: string, from: number, tag: string): { start: number; end: number } | null {
  const same = new RegExp(`<(/?)([a-zA-Z][a-zA-Z0-9-]*)${ATTRS}>`, "g")
  same.lastIndex = from
  let depth = 1
  let s: RegExpExecArray | null
  while ((s = same.exec(src)) !== null) {
    if (s[2].toLowerCase() !== tag) continue
    depth += s[1] ? -1 : 1
    if (depth === 0) return { start: s.index, end: same.lastIndex }
  }
  return null
}

const VOID_TAGS = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"])

/** Whether an opening tag's attributes keep it from rendering: `hidden`, or an inline style that hides it. */
function isHiddenTag(attrs: string): boolean {
  for (const m of attrs.matchAll(/([^\s"'=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g)) {
    const name = m[1].toLowerCase()
    const value = m[2] ?? m[3] ?? m[4] ?? ""
    if (name === "hidden") return true
    if (name === "style" && /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden|mso-hide\s*:\s*all)\b/i.test(value)) {
      return true
    }
  }
  return false
}

/**
 * Drop markup a browser never renders - comments (including Word's
 * conditional ones), <script>/<style>/<template> blocks, and elements marked
 * hidden - before tags are stripped. A plain tag strip keeps their text, which
 * hands the model words the posting's reader never saw. CSS-only tricks
 * (off-screen, zero font size) need a renderer and are not caught here.
 */
export function visibleHtml(html: string): string {
  const src = html
    .replace(/<!--[\s\S]*?(?:-->|$)/g, "")
    .replace(/<(script|style|template)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi, "")
  // One pass, collecting what is kept: slicing the string per hidden element
  // would make a page full of them quadratic.
  const open = new RegExp(`<([a-zA-Z][a-zA-Z0-9-]*)(\\s${ATTRS})?>`, "g")
  const kept: string[] = []
  let from = 0
  let m: RegExpExecArray | null
  while ((m = open.exec(src)) !== null) {
    if (!m[2] || !isHiddenTag(m[2])) continue
    const tag = m[1].toLowerCase()
    // An unclosed hidden element runs to the end: failing closed drops visible
    // text, failing open would leak the hidden text.
    const end = VOID_TAGS.has(tag) ? open.lastIndex : (closeTag(src, open.lastIndex, tag)?.end ?? src.length)
    kept.push(src.slice(from, m.index))
    from = end
    open.lastIndex = end
  }
  kept.push(src.slice(from))
  return kept.join("")
}

function stripTags(html: string): string {
  return visibleHtml(html).replace(new RegExp(`<${ATTRS}>`, "g"), " ").replace(/\s+/g, " ").trim()
}

/** Visible text of an HTML fragment on one line, entities decoded. */
export function clean(html: string): string {
  return decodeHtmlEntities(stripTags(html)).trim()
}

/** A description's HTML as plain text, keeping paragraph and list-item breaks. */
export function htmlToText(html: string): string | null {
  // Hidden markup goes before the line split: a hidden element can span the
  // breaks, and cleaning line by line would only see half of it.
  const withBreaks = visibleHtml(html)
    .replace(/\s+/g, " ")
    .replace(/<\s*br\s*\/?>/gi, "\n")
    .replace(/<\/(p|li|ul|ol|div|h\d)>/gi, "\n")
  return withBreaks.split("\n").map(clean).join("\n").replace(/\n{3,}/g, "\n\n").trim() || null
}

/** The day a date-time value starts with (`2026-12-15`, `2026-12-15T00:00:00Z`) as YYYY-MM-DD; null for anything else. */
export function dayOf(value: unknown): string | null {
  const day = typeof value === "string" ? /^\s*(\d{4}-\d{2}-\d{2})(?!\d)/.exec(value)?.[1] : undefined
  return day && !Number.isNaN(Date.parse(`${day}T00:00:00Z`)) ? day : null
}

/** Collapse runs of whitespace; null for an empty or non-string value. */
export function text(value: unknown): string | null {
  if (typeof value !== "string") return null
  return value.replace(/\s+/g, " ").trim() || null
}

const REGION_NAMES = new Intl.DisplayNames(["en"], { type: "region" })

/** The English name of a two-letter country code (`SA` is Saudi Arabia), or null. */
export function countryName(code: string | null | undefined): string | null {
  if (!code || !/^[A-Za-z]{2}$/.test(code)) return null
  try {
    const name = REGION_NAMES.of(code.toUpperCase())
    return name && name !== code.toUpperCase() ? name : null
  } catch {
    return null
  }
}

/**
 * A place with a country code in its last comma part spelled out, in either case (`Riyadh, SA` and `Manama, bh` name
 * their countries). Only the last part is a country: a code before it is a state (`Adelaide, SA, AU` is South
 * Australia, `Houston, TX, US`). Repeated parts are dropped; null for an empty place.
 */
export function withCountryName(raw: string | null): string | null {
  const parts = (raw ?? "").split(",").map((p) => p.trim()).filter(Boolean)
  const last = parts.length - 1
  const named = parts.map((p, i) => (i === last ? countryName(p) ?? p : p))
  return [...new Set(named)].join(", ") || null
}

// Every region code with a name, keyed by its English and Arabic names folded.
const COUNTRY_CODES = (() => {
  const arabic = new Intl.DisplayNames(["ar"], { type: "region" })
  const byName = new Map<string, string>()
  for (const a of "ABCDEFGHIJKLMNOPQRSTUVWXYZ") {
    for (const b of "ABCDEFGHIJKLMNOPQRSTUVWXYZ") {
      const name = countryName(a + b)
      if (!name) continue
      byName.set(fold(name), a + b)
      const ar = arabic.of(a + b)
      if (ar && ar !== a + b) byName.set(fold(ar), a + b)
    }
  }
  return byName
})()

/**
 * The country among the user's places (the app passes it as one of the `--place` terms), as its English name, the
 * way a site's location search takes it; null when no term is a country's name.
 */
export function countryOf(places: readonly string[]): string | null {
  const code = places.map((p) => COUNTRY_CODES.get(fold(p))).find((c) => c !== undefined)
  return code ? countryName(code) : null
}

/**
 * The offices of a many-office posting that name one of the places, or all of them when none does: a role open in
 * ten countries is shown and judged by the office the user would work in.
 */
export function officesIn(offices: readonly string[], places: readonly string[]): string[] {
  const near = offices.filter((o) => namedPlace(o, places) !== null)
  return near.length > 0 ? near : [...offices]
}

export type WorkMode = "remote" | "hybrid" | "on-site"

/**
 * A place with the posting's work mode written after it (`Riyadh, Saudi Arabia (hybrid)`), as
 * the Lever and Ashby readers do, so every consumer that reads the place text sees it. A place
 * that already says the mode is left as it is; a remote posting with no place reads `Remote`.
 */
export function withWorkMode(place: string | null, mode: WorkMode | null): string | null {
  if (!mode) return place
  if (!place) return mode === "remote" ? "Remote" : null
  const says = mode === "remote" ? saysRemote(place) : place.toLowerCase().includes(mode)
  return says ? place : `${place} (${mode})`
}

/**
 * Fold text for case-insensitive matching in English and Arabic: NFKC, lower
 * case, Arabic diacritics and tatweel dropped, and the letters people type
 * interchangeably (alef forms, alef maqsura, ta marbuta) unified.
 */
export function fold(value: string): string {
  return value
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[ً-ٰٟـ]/g, "")
    .replace(/[أإآٱ]/g, "ا")
    .replace(/ى/g, "ي")
    .replace(/ة/g, "ه")
    .replace(/\s+/g, " ")
    .trim()
}

/** Text as words for phrase matching: folded, every run of other characters one space, padded with one at each end. */
const words = (value: string) => ` ${fold(value).replace(/[^\p{L}\p{N}]+/gu, " ").trim()} `

/**
 * The first of `places` that `text` names as a whole phrase ("SA-Eastern Province-Dhahran" names "Eastern Province",
 * not "Eastern"), folded as `fold` does; null when it names none.
 */
export function namedPlace(text: string, places: readonly string[]): string | null {
  const hay = words(text)
  return places.find((p) => words(p).trim() !== "" && hay.includes(words(p))) ?? null
}

const SAUDI = new RegExp(
  [
    "saudi", "\\bksa\\b", "riyadh", "jeddah", "jiddah", "dammam", "khobar", "dhahran", "makkah", "mecca",
    "madinah", "medina", "\\bneom\\b", "tabuk", "\\babha\\b", "\\btaif\\b", "jubail", "yanbu", "qassim", "buraidah",
    "السعوديه", "الرياض", "جده", "الدمام", "الخبر", "الظهران", "مكه", "المدينه", "نيوم", "تبوك",
  ].join("|"),
)

/** Whether a location names Saudi Arabia or a Saudi city, in English or Arabic. */
export function isSaudi(location: string): boolean {
  return SAUDI.test(fold(location))
}

/** Whether a location says the role is remote, in English or Arabic. */
export function saysRemote(location: string): boolean {
  return /remote|عن بعد/.test(fold(location))
}

// A posting's company, place and date as words, leaving out what it lacks:
// "stc in Riyadh, posted 2026-11-28".
export function factsLine(company: string | null | undefined, location: string | null | undefined, date?: string | null): string {
  const where = company && location ? `${company} in ${location}` : company || location || ""
  return [where, date ? `posted ${date}` : ""].filter(Boolean).join(", ") || "—"
}
