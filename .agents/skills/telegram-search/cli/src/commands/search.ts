import { readPage, unshorten } from "../fetch.ts"
import { stripInvisible } from "../html.ts"
import type { ChannelMessage, ChannelPage } from "../message.ts"
import { isPing, toResults, type Dropped, type Result } from "../results.ts"

export interface SearchOpts {
  channels: string[]
  // Posts from the last this many days.
  jobage: number
  query?: string
  limit?: number
  format: "json" | "table" | "plain"
}

// Most pages read from one channel in one search: 20 posts a page.
export const MAX_PAGES = 10
// Most older posts read again in one search because an "Updated" reply in the window answers them.
export const MAX_PARENTS = 10

export type Read = (channel: string, before?: number) => Promise<ChannelPage>

export interface ChannelRun {
  channel: string
  status: "ok" | "error"
  error?: string
  pages: number
  messages: number
  results: number
  dropped: Record<Dropped, number>
}

/** The posts of one channel's window, newest page first, and the older posts its "Updated" replies answer. */
export async function readWindow(channel: string, since: Date, read: Read): Promise<{ title: string | null; messages: ChannelMessage[]; pages: number }> {
  const loaded = new Map<number, ChannelMessage>()
  let page = await read(channel)
  let pages = 1
  const title = page.title
  for (;;) {
    for (const m of page.messages) loaded.set(m.id, m)
    const oldest = page.messages[0]
    const done = !oldest || page.before === null || (oldest.date !== null && new Date(oldest.date) < since) || pages >= MAX_PAGES
    if (done) break
    page = await read(channel, page.before!)
    pages++
  }
  const inWindow = [...loaded.values()].filter((m) => m.date === null || new Date(m.date) >= since)
  const wanted = [...new Set(inWindow.filter(isPing).map((m) => m.replyTo!))].filter((id) => !inWindow.some((m) => m.id === id))
  const parents: ChannelMessage[] = []
  for (const id of wanted.slice(0, MAX_PARENTS)) {
    let parent = loaded.get(id)
    if (!parent) {
      const older = await read(channel, id + 1)
      pages++
      for (const m of older.messages) loaded.set(m.id, m)
      parent = loaded.get(id)
    }
    if (parent) parents.push(parent)
  }
  return { title, messages: [...inWindow, ...parents], pages }
}

// One row of search output, field by field: what /scrape and the app read from this tool.
const emitted = (r: Result): Result => ({
  id: r.id,
  title: r.title,
  role: r.role,
  company: r.company,
  location: r.location,
  date: r.date,
  url: r.url,
  post: r.post,
  missing: r.missing,
  picture: r.picture,
})

export async function searchChannels(opts: SearchOpts, read: Read = readPage, follow: (url: string) => Promise<string> = unshorten, now = new Date()) {
  const since = new Date(now.getTime() - opts.jobage * 86_400_000)
  const runs: ChannelRun[] = []
  let results: Result[] = []
  for (const channel of opts.channels) {
    try {
      const window = await readWindow(channel, since, read)
      const rows = toResults(window.messages, window.title)
      for (const row of rows.results) row.url = await follow(row.url)
      results.push(...rows.results)
      runs.push({ channel, status: "ok", pages: window.pages, messages: window.messages.length, results: rows.results.length, dropped: rows.dropped })
    } catch (e) {
      const zero = { service: 0, ping: 0, soon: 0, cross_channel: 0, empty: 0, repeat: 0 }
      runs.push({ channel, status: "error", error: e instanceof Error ? e.message : String(e), pages: 0, messages: 0, results: 0, dropped: zero })
    }
  }
  if (opts.query) {
    const words = opts.query.toLowerCase().split(/\s+/).filter(Boolean)
    results = results.filter((r) => words.every((w) => `${r.title} ${r.company ?? ""}`.toLowerCase().includes(w)))
  }
  if (opts.limit !== undefined) results = results.slice(0, opts.limit)
  return stripInvisible({ meta: { count: results.length, page: 1, channels: runs }, results: results.map(emitted) })
}

function table(results: Result[]): string {
  if (results.length === 0) return "No results."
  const header = `${"TITLE".padEnd(44)} ${"COMPANY".padEnd(24)} ${"DATE".padEnd(10)} URL`
  return [header, "-".repeat(header.length), ...results.map((r) => `${r.title.slice(0, 44).padEnd(44)} ${(r.company ?? "-").slice(0, 24).padEnd(24)} ${(r.date ?? "-").padEnd(10)} ${r.url}`)].join("\n")
}

export async function runSearch(opts: SearchOpts): Promise<number> {
  const out = await searchChannels(opts)
  const failed = out.meta.channels.filter((c) => c.status === "error")
  if (failed.length === opts.channels.length) {
    process.stderr.write(JSON.stringify({ error: failed.map((c) => `${c.channel}: ${c.error}`).join("; "), code: "SEARCH_FAILED" }) + "\n")
    return 1
  }
  if (opts.format === "table") process.stdout.write(table(out.results) + "\n")
  else if (opts.format === "plain") process.stdout.write(out.results.map((r) => `${r.title}\n  ${r.company ?? "-"}  ${r.date ?? "-"}\n  ${r.url}\n  post: ${r.post}`).join("\n\n") + "\n")
  else process.stdout.write(JSON.stringify(out, null, 2) + "\n")
  return 0
}
