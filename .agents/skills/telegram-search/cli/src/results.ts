// Posts to result rows, with no network: one row per apply link, so the app's job key for a LinkedIn or job-board
// link is the same as the copy LinkedIn or the careers page gives, and the job is stored once.
import type { ChannelMessage, Link, Picture } from "./message.ts"

export interface Result {
  // Always null: the apply link is the job's identity (a channel id would keep the same job from merging).
  id: null
  title: string
  // The role the post names, or null when the title is only the post's kind of offer or its first line.
  role: string | null
  company: string | null
  location: string | null
  // The day it was posted, or the day an "Updated" reply pinged it, whichever is later (YYYY-MM-DD).
  date: string | null
  url: string
  // The post the row was read from.
  post: string
  // "picture": the post is a picture with no words, so there is nothing to read here.
  missing: "picture" | null
  // The post's first picture, which often holds the offer's facts. Its link expires within hours: save it, never link it.
  picture: Picture | null
}

export type Dropped = "service" | "ping" | "soon" | "cross_channel" | "empty" | "repeat"

export interface Rows {
  results: Result[]
  dropped: Record<Dropped, number>
}

// Arabic short vowels and the shadda, which a channel may or may not write.
const plain = (s: string) => s.replace(/[ً-ْ]/g, "").toLowerCase()

// A line or label that says "apply here", in English or Arabic.
const APPLY = /\b(apply|register|registration|sign up)\b|التسجيل|سجل|قدم|التقديم/
// A link to read about the offer, not to apply.
const READ_MORE = /\b(learn more|read more|about|details)\b|المزيد|التفاصيل/
const SOON = /\bsoon\b|🔜|قريبا/
const HEADER = /^(.{2,80}?)\s+\|\s+(.{2,80})$/
// The left side of a kind line: a kind of offer, not a role.
const KIND = /\b(program(me)?s?|gdp|opportunit(y|ies)|co-?op|internships?|tamheer|training|hiring|graduates?|trainees?|academy|bootcamp|fellowship|scholarship)\b|برنامج|برامج|تمهير|تدريب|فرص/i
// Bullet lines that say something of the offer, not which role it is.
const NOT_A_ROLE = /^(employment potential|general apply|multiple roles|((fresh )?grad(uate)?s?|students?)(\s*[/&,]\s*((fresh )?grad(uate)?s?|students?))*)$/i

export const postUrl = (m: Pick<ChannelMessage, "channel" | "id">) => `https://t.me/${m.channel}/${m.id}`
const isTelegram = (url: string) => /^https?:\/\/(www\.)?(t\.me|telegram\.me)\//i.test(url)
const bare = (s: string) => s.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N})]+$/gu, "").trim()
const label = (line: string) => /^\s*-?\s*([^:]{1,40}):\s*(.*)$/.exec(line)

/** A link to apply with: not to Telegram, and on a line or under a label that says to apply. */
export function isApplyLink(link: Link, line: string): boolean {
  if (isTelegram(link.url)) return false
  const text = plain(link.label)
  if (READ_MORE.test(text)) return false
  if (APPLY.test(text)) return true
  const field = label(line)
  return field !== null && APPLY.test(plain(field[1]!))
}

/** Removes the tracking a channel's link carries, and the fragment. */
export function cleanLink(raw: string): string {
  try {
    const url = new URL(raw)
    for (const key of [...url.searchParams.keys()]) if (/^(utm_.*|fbclid|gclid|igshid)$/i.test(key)) url.searchParams.delete(key)
    url.hash = ""
    return url.toString()
  } catch {
    return raw
  }
}

/** An "Updated" reply: it answers an older post and adds no link of its own. */
export function isPing(m: ChannelMessage): boolean {
  return m.replyTo !== null && !m.links.some((l) => !isTelegram(l.url)) && /^updated?\b|^تم التحديث|^تحديث/i.test(plain(m.lines.join(" ").trim()))
}

const day = (iso: string | null) => (iso && /^\d{4}-\d{2}-\d{2}/.test(iso) ? iso.slice(0, 10) : null)

// The kind and company of a header line ("Internship Program | Company").
type Header = { kind: string; company: string }

/** A post's rows as one format reads them: the caption's own rows, or why it gives none. */
export type Row = Omit<Result, "date">
type Read = Row[] | Dropped

/**
 * A way a channel writes its posts. `read` answers null for a post not written this way, and the next format is tried.
 * Adding a format for a channel: one function here, a made-up page shaped like the channel's own in tests/fixtures,
 * and a test (SKILL.md, "When a channel reads poorly").
 */
export interface Format {
  name: string
  read(m: ChannelMessage): Read | null
}

/** The formats, tried in order. The last one reads any post. */
export const FORMATS: readonly Format[] = [
  // "Internship Program | Company", the role on a line or a bullet under it, and "- Registration: Apply Now".
  { name: "kind-and-company", read: (m) => (m.lines.some((l) => HEADER.test(l.trim()) && !l.trim().startsWith("-")) ? captionRows(m, true) : null) },
  // Any other post: one row per apply link, titled by its first line.
  { name: "plain", read: (m) => captionRows(m, false) },
]

/** One post's rows, before the window's pings and repeats are applied, or why it gives none. */
export function rowsOf(m: ChannelMessage, channelTitle: string | null): Read {
  if (m.service) return "service"
  if (isPing(m)) return "ping"
  if (m.lines.length === 0) {
    if (m.photos === 0) return "empty"
    const post = postUrl(m)
    const name = channelTitle ?? m.channel
    return [{ id: null, title: `${name}, ${day(m.date) ?? `post ${m.id}`}`, role: null, company: null, location: null, url: post, post, missing: "picture", picture: m.picture }]
  }
  for (const format of FORMATS) {
    const rows = format.read(m)
    if (rows !== null) return rows
  }
  return "empty"
}

// A caption's rows: one per apply link, else one on the post's own link. With `headers`, a "Kind | Company" line names
// the company and the kind of offer, and the lines under it the roles.
function captionRows(m: ChannelMessage, headers: boolean): Read {
  const post = postUrl(m)
  const rows: Row[] = []
  const opening = bare(m.lines.find((l) => bare(l)) ?? "") || m.channel
  let header: Header | null = null
  let first: Header | null = null
  let role: string | null = null
  // The roles a post names under its headers, and the place it states.
  const roles: string[] = []
  let location: string | null = null
  // A programme's kind says what the role is ("Accounting - Internship Program"); "Career Opportunity" says nothing.
  const titled = (named: string, kind: Header | null) => (kind && !/^career opportunit/i.test(kind.kind) ? `${named} - ${kind.kind}` : named)
  // What the last line with a bar was read as: a kind line, a role with its team ("External Audit | Audit & Assurance"),
  // or none yet. `under` is true while no other line came after the kind line.
  let bar: "kind" | "role" | null = null
  let under = false
  for (const [i, line] of m.lines.entries()) {
    const text = line.trim()
    if (!text) continue
    const head = headers ? HEADER.exec(text) : null
    const field = label(text)
    // A bar line that names no kind of offer, right under the kind line or under another such line, is the role.
    const teamRole = head && header && !KIND.test(head[1]!) && (under || bar === "role")
    if (head && !text.startsWith("-") && !teamRole) {
      header = { kind: bare(head[1]!), company: bare(head[2]!) }
      first ??= header
      role = null
      bar = "kind"
      under = true
      continue
    }
    under = false
    if (teamRole) {
      bar = "role"
      role = text.split(/\s+\|\s+/).map(bare).join(", ")
      roles.push(role)
      continue
    }
    if (field && /^(location|الموقع|المدينة)$/.test(plain(field[1]!).trim())) location = bare(field[2]!) || location
    const applies = m.links.filter((l) => l.line === i && isApplyLink(l, text))
    for (const link of applies) {
      const title = role ? titled(role, header) : (header?.kind ?? opening)
      rows.push({ id: null, title, role, company: header?.company ?? null, location, url: cleanLink(link.url), post, missing: null, picture: m.picture })
    }
    if (applies.length) role = null
    else if (header && !field) {
      // A bullet names the role only when no line above it did ("- Human Resources"); a note about the offer or who
      // may apply ("- Employment Potential", "- Students") is no role.
      const name = bare(text)
      const bullet = /^[-•]/.test(text)
      if (name && (!bullet || (role === null && !NOT_A_ROLE.test(name)))) {
        role = name
        roles.push(role)
      }
    }
  }
  if (rows.length) return rows
  if (m.links.length && m.links.every((l) => isTelegram(l.url))) return "cross_channel"
  if (SOON.test(plain(m.lines.join(" ")))) return "soon"
  const named = roles.length ? roles.join(", ") : null
  const title = named ? titled(named, first) : (first?.kind ?? opening)
  return [{ id: null, title, role: named, company: first?.company ?? null, location, url: post, post, missing: null, picture: m.picture }]
}

/**
 * The rows of a window of posts. `messages` holds the window's posts and the older posts an "Updated" reply in it
 * answers: a post a ping answers takes the ping's day when that is later. A link two posts share (a repost, a forward)
 * gives one row, from the newest post.
 */
export function toResults(messages: readonly ChannelMessage[], channelTitle: string | null = null): Rows {
  const dropped: Record<Dropped, number> = { service: 0, ping: 0, soon: 0, cross_channel: 0, empty: 0, repeat: 0 }
  const pinged = new Map<string, string>()
  for (const m of messages) {
    if (!isPing(m) || !m.date) continue
    const key = `${m.channel}/${m.replyTo}`
    if (!pinged.has(key) || pinged.get(key)! < m.date) pinged.set(key, m.date)
  }
  const results: Result[] = []
  const seen = new Set<string>()
  for (const m of [...messages].sort((a, b) => b.id - a.id)) {
    const rows = rowsOf(m, channelTitle)
    if (typeof rows === "string") {
      dropped[rows]++
      continue
    }
    const ping = pinged.get(`${m.channel}/${m.id}`)
    const date = day(ping && (!m.date || ping > m.date) ? ping : m.date)
    for (const row of rows) {
      if (seen.has(row.url)) {
        dropped.repeat++
        continue
      }
      seen.add(row.url)
      results.push({ ...row, date })
    }
  }
  return { results, dropped }
}
