// The requests: a channel's preview pages and the target of a short link. One request a second at most, whatever
// host, from one process; retries a 429 or 5xx with backoff.
import { parsePage, type ChannelPage } from "./message.ts"

const UA = "Mozilla/5.0 (compatible; telegram-search-cli/1.0)"
export const GAP_MS = 1000
const MAX_TRIES = 6

let last = 0

// Waits until GAP_MS has passed since the last request this process sent.
async function turn(): Promise<void> {
  const wait = last + GAP_MS - Date.now()
  if (wait > 0) await new Promise((r) => setTimeout(r, wait))
  last = Date.now()
}

async function request(url: string, redirect: RequestRedirect): Promise<Response> {
  let delay = 1000
  for (let attempt = 1; ; attempt++) {
    await turn()
    const res = await fetch(url, {
      headers: { "User-Agent": UA, Accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.8", "Accept-Language": "en-US,en;q=0.9" },
      redirect,
      signal: AbortSignal.timeout(15000),
    })
    if ((res.status === 429 || res.status >= 500) && attempt < MAX_TRIES) {
      const after = Number(res.headers.get("retry-after"))
      await new Promise((r) => setTimeout(r, Number.isFinite(after) && after > 0 ? after * 1000 : delay + Math.floor(Math.random() * 500)))
      delay = Math.min(delay * 2, 8000)
      continue
    }
    return res
  }
}

export class NotAChannel extends Error {}

/** A channel's preview page: the newest posts, or those before `before`. */
export async function readPage(channel: string, before?: number): Promise<ChannelPage> {
  const url = `https://t.me/s/${encodeURIComponent(channel)}${before === undefined ? "" : `?before=${before}`}`
  const res = await request(url, "manual")
  // t.me sends a channel that has no public preview (a group, a private channel, a user) to its join page.
  if (res.status >= 300 && res.status < 400) throw new NotAChannel(`${channel} has no public preview page (it may be a group or private)`)
  if (!res.ok) throw new Error(`t.me answered ${res.status} for ${url}`)
  const page = parsePage(await res.text(), channel)
  if (page.messages.length === 0 && before === undefined) throw new NotAChannel(`${channel} shows no posts on its public preview page`)
  return page
}

const SHORT = /^https?:\/\/lnkd\.in\//i

/** The link a LinkedIn short link leads to; the short link itself when it cannot be followed. */
export async function unshorten(url: string): Promise<string> {
  let at = url
  for (let hop = 0; hop < 3 && SHORT.test(at); hop++) {
    try {
      const res = await request(at, "manual")
      const to = res.headers.get("location")
      if (!to) return at
      at = new URL(to, at).toString()
    } catch {
      return at
    }
  }
  return at
}
