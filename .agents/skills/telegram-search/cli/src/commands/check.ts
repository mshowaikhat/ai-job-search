// What a channel's recent posts give the app, before it is added: whether it can be read at all, and how its posts turn
// into jobs. Facts only; a channel that reads poorly is fixed by adding a format (results.ts FORMATS), not refused.
import { NotAChannel, readPage } from "../fetch.ts"
import { stripInvisible } from "../html.ts"
import type { ChannelMessage } from "../message.ts"
import { toResults, type Dropped } from "../results.ts"
import type { Read } from "./search.ts"

// About the last 60 posts: three preview pages of 20.
export const CHECK_PAGES = 3
// "Recent" is the last two weeks, a check's longest usual window.
export const RECENT_DAYS = 14
const SAMPLES = 5

export interface CheckReport {
  channel: string
  // "ok": read; "not_public": Telegram shows no public preview page for the name (a group, a private channel, a person),
  // so the app can never read it; "error": the read failed this time.
  status: "ok" | "not_public" | "error"
  error: string | null
  title: string | null
  posts: number
  // Posts from the last RECENT_DAYS days.
  recent: number
  // Posts with Arabic letters, and with Latin ones.
  languages: { arabic: number; english: number }
  jobs: number
  // Jobs with a link to apply, and jobs on the post's own link only.
  applyLink: number
  postLinkOnly: number
  withCompany: number
  // Jobs whose post names the role, and jobs titled only by the kind of offer or the post's first line.
  withRole: number
  kindOnly: number
  // Posts that are a picture with no words.
  pictureOnly: number
  dropped: Record<Dropped, number>
  samples: { title: string; company: string | null; host: string }[]
}

const empty = (channel: string, status: CheckReport["status"], error: string | null): CheckReport => ({
  channel, status, error, title: null, posts: 0, recent: 0, languages: { arabic: 0, english: 0 }, jobs: 0, applyLink: 0, postLinkOnly: 0,
  withCompany: 0, withRole: 0, kindOnly: 0, pictureOnly: 0, dropped: { service: 0, ping: 0, soon: 0, cross_channel: 0, empty: 0, repeat: 0 }, samples: [],
})

/** The report for one channel from its newest posts; it never throws. */
export async function checkChannel(channel: string, read: Read = readPage, now = new Date()): Promise<CheckReport> {
  const posts = new Map<number, ChannelMessage>()
  let title: string | null = null
  try {
    let page = await read(channel)
    title = page.title
    for (let n = 1; ; n++) {
      for (const m of page.messages) posts.set(m.id, m)
      if (n >= CHECK_PAGES || page.before === null) break
      page = await read(channel, page.before)
    }
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e)
    if (posts.size === 0) return empty(channel, e instanceof NotAChannel ? "not_public" : "error", message)
  }
  const all = [...posts.values()]
  const since = now.getTime() - RECENT_DAYS * 86_400_000
  const { results, dropped } = toResults(all, title)
  const count = <T>(list: T[], test: (x: T) => boolean) => list.filter(test).length
  const host = (url: string) => {
    try {
      return new URL(url).hostname.replace(/^www\./, "")
    } catch {
      return url
    }
  }
  return stripInvisible({
    channel, status: "ok", error: null, title,
    posts: all.length,
    recent: count(all, (m) => m.date !== null && new Date(m.date).getTime() >= since),
    languages: { arabic: count(all, (m) => /\p{Script=Arabic}/u.test(m.lines.join(" "))), english: count(all, (m) => /\p{Script=Latin}/u.test(m.lines.join(" "))) },
    jobs: results.length,
    applyLink: count(results, (r) => r.url !== r.post),
    postLinkOnly: count(results, (r) => r.url === r.post),
    withCompany: count(results, (r) => r.company !== null),
    withRole: count(results, (r) => r.role !== null),
    kindOnly: count(results, (r) => r.role === null && r.missing === null),
    pictureOnly: count(results, (r) => r.missing === "picture"),
    dropped,
    samples: results.slice(0, SAMPLES).map((r) => ({ title: r.title, company: r.company, host: host(r.url) })),
  } satisfies CheckReport)
}

/** The report as plain lines. */
export function reportLines(r: CheckReport): string[] {
  if (r.status !== "ok") return [`${r.channel}: ${r.status === "not_public" ? "cannot be read" : "could not be read this time"} (${r.error})`]
  const drops = Object.entries(r.dropped).filter(([, n]) => n).map(([k, n]) => `${n} ${k}`).join(", ")
  return [
    `${r.channel}${r.title ? ` (${r.title})` : ""}: ${r.posts} posts read, ${r.recent} in the last ${RECENT_DAYS} days`,
    `languages: ${r.languages.arabic} with Arabic, ${r.languages.english} with English`,
    `jobs: ${r.jobs} (${r.applyLink} with an apply link, ${r.postLinkOnly} on the post's own link)`,
    `read: ${r.withCompany} name a company, ${r.withRole} name a role, ${r.kindOnly} titled only by the kind of offer, ${r.pictureOnly} pictures with no words`,
    `no job: ${drops || "none"}`,
    ...r.samples.map((s) => `  ${s.title} | ${s.company ?? "-"} | ${s.host}`),
  ]
}

export async function runCheck(channel: string, format: "json" | "plain"): Promise<number> {
  const report = await checkChannel(channel)
  process.stdout.write(format === "plain" ? reportLines(report).join("\n") + "\n" : JSON.stringify(report, null, 2) + "\n")
  // A report is the answer whatever it says; the reader decides what to do with a channel that cannot be read.
  return 0
}
