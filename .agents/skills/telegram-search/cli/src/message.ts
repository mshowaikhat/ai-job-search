// A channel's public preview page (https://t.me/s/<channel>) as data: one ChannelMessage per post. Parsing only; the
// requests are in fetch.ts, so the tests read saved pages with no network.
import { ATTRS, decodeHtmlEntities, divContent, textOf, visibleHtml } from "./html.ts"

export interface Link {
  label: string
  url: string
  // The index in `lines` of the line the link sits on.
  line: number
}

export interface ChannelMessage {
  channel: string
  id: number
  // When it was posted, as the page states it (ISO 8601); null when the page gives no time.
  date: string | null
  edited: boolean
  // The caption as the reader sees it, one entry per line; empty for a post with no words.
  lines: string[]
  links: Link[]
  photos: number
  // The first picture: its link on Telegram's file host (it expires within hours) and its shape as the page lays it out.
  picture: Picture | null
  // The post this one answers, in the same channel.
  replyTo: number | null
  // The link (or the name, when there is no link) of the post this one was forwarded from.
  forwardedFrom: string | null
  // A row Telegram writes itself, such as "pinned a photo".
  service: boolean
}

export interface Picture {
  url: string
  width: number
  height: number
}

export interface ChannelPage {
  channel: string
  // The channel's display name.
  title: string | null
  // Newest last, as the page lists them.
  messages: ChannelMessage[]
  // The id to ask for older posts with (`?before=`), or null on the channel's first page.
  before: number | null
}

// A channel encodes some links twice ("?a=1&amp;amp;b=2"): decoded until it stops changing, the link opens the page
// it names and keys the same as another source's copy.
const attr = (tag: string, name: string): string | null => {
  const m = new RegExp(`\\s${name}="([^"]*)"`).exec(tag)
  if (!m) return null
  let value = m[1]!
  for (let next = decodeHtmlEntities(value); next !== value; next = decodeHtmlEntities(value)) value = next
  return value
}

/** The caption markup as lines, and the links in it with the line each sits on. */
export function captionOf(html: string): { lines: string[]; links: Link[] } {
  const lines: string[] = []
  const links: Link[] = []
  for (const part of visibleHtml(html).split(/<br\s*\/?>/i)) {
    const line = lines.length
    for (const a of part.matchAll(new RegExp(`<a\\b(${ATTRS})>([\\s\\S]*?)</a>`, "gi"))) {
      const href = attr(a[1]!, "href")
      if (href && /^https?:\/\//i.test(href)) links.push({ label: textOf(a[2]!), url: href.trim(), line })
    }
    lines.push(textOf(part))
  }
  while (lines.length && !lines[lines.length - 1]) lines.pop()
  return { lines, links: links.filter((l) => l.line < lines.length) }
}

/** The first picture's link and shape: the wrap's width and the padding that gives its height as a share of it. */
export function pictureOf(chunk: string): Picture | null {
  const wrap = new RegExp(`<a\\b[^>]*class="tgme_widget_message_photo_wrap\\b[^"]*"(${ATTRS})>\\s*<div\\b[^>]*style="([^"]*)"`).exec(chunk)
  if (!wrap) return null
  const style = attr(wrap[0], "style") ?? ""
  const url = /background-image:\s*url\(['"]?(https:\/\/[^'")]+)['"]?\)/.exec(style)?.[1]
  const width = Number(/(?:^|;)\s*width:\s*(\d+(?:\.\d+)?)px/.exec(style)?.[1])
  const share = Number(/padding-top:\s*(\d+(?:\.\d+)?)%/.exec(wrap[2]!)?.[1])
  if (!url || !(width > 0) || !(share > 0)) return null
  return { url, width: Math.round(width), height: Math.round((width * share) / 100) }
}

/** One post's markup (the inside of a `tgme_widget_message_wrap`) as a message; null when it names no post. */
export function parseMessage(chunk: string): ChannelMessage | null {
  const post = /data-post="([^"/]+)\/(\d+)"/.exec(chunk)
  if (!post) return null
  const [, channel, id] = post
  const time = /<time\b[^>]*datetime="([^"]+)"/.exec(chunk)
  const reply = new RegExp(`<a\\b[^>]*class="tgme_widget_message_reply\\b[^"]*"[^>]*href="https?://t\\.me/${channel}/(\\d+)"`, "i").exec(chunk)
  const forward = /class="tgme_widget_message_forwarded_from_name"([^>]*)>([\s\S]*?)<\/(?:a|span)>/.exec(chunk)
  const caption = divContent(chunk, "js-message_text")
  const { lines, links } = caption === null ? { lines: [], links: [] } : captionOf(caption)
  return {
    channel: channel!,
    id: Number(id),
    date: time ? time[1]! : null,
    edited: /class="tgme_widget_message_meta">\s*edited\b/.test(chunk),
    lines,
    links,
    photos: (chunk.match(/class="tgme_widget_message_photo_wrap\b/g) ?? []).length,
    picture: pictureOf(chunk),
    replyTo: reply ? Number(reply[1]) : null,
    forwardedFrom: forward ? (attr(forward[1]!, "href") ?? textOf(forward[2]!)) || null : null,
    service: /class="tgme_widget_message\b[^"]*\bservice_message\b/.test(chunk),
  }
}

/** A preview page as its posts, the channel's name and the cursor to the posts before them. */
export function parsePage(html: string, channel: string): ChannelPage {
  const messages = html
    .split(/<div class="tgme_widget_message_wrap\b/)
    .slice(1)
    .map(parseMessage)
    .filter((m): m is ChannelMessage => m !== null && m.channel.toLowerCase() === channel.toLowerCase())
  const title = /<meta property="og:title" content="([^"]*)"/.exec(html)
  const before = new RegExp(`href="/s/${channel}\\?before=(\\d+)"`, "i").exec(html)
  return { channel, title: title ? decodeHtmlEntities(title[1]!).trim() || null : null, messages, before: before ? Number(before[1]) : null }
}
