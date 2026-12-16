import { readPage, unshorten } from "../fetch.ts"
import { stripInvisible } from "../html.ts"
import { toResults, postUrl } from "../results.ts"
import type { Read } from "./search.ts"

/** `https://t.me/<channel>/<id>`, `t.me/s/<channel>/<id>` or `<channel>/<id>` as its parts; null for anything else. */
export function postRef(input: string): { channel: string; id: number } | null {
  const m = /^(?:https?:\/\/)?(?:t\.me\/(?:s\/)?)?([A-Za-z][A-Za-z0-9_]{4,31})\/(\d+)\/?$/.exec(input.trim())
  return m && m[1] && m[2] ? { channel: m[1], id: Number(m[2]) } : null
}

/** One post: its words, links and the rows a search makes of it. Null when the channel shows no such post. */
export async function readPost(channel: string, id: number, read: Read = readPage, follow = unshorten) {
  const page = await read(channel, id + 1)
  const post = page.messages.find((m) => m.id === id)
  if (!post) return null
  const rows = toResults([post], page.title)
  for (const row of rows.results) row.url = await follow(row.url)
  return stripInvisible({
    url: postUrl(post), channel: post.channel, date: post.date, edited: post.edited, text: post.lines.join("\n"), links: post.links.map(({ label, url }) => ({ label, url })),
    photos: post.photos, replyTo: post.replyTo === null ? null : postUrl({ channel: post.channel, id: post.replyTo }), forwardedFrom: post.forwardedFrom, results: rows.results,
  })
}

export async function runDetail(input: string, format: "json" | "plain"): Promise<number> {
  const ref = postRef(input)
  if (!ref) {
    process.stderr.write(JSON.stringify({ error: `not a channel post: ${input} (give https://t.me/<channel>/<number>)`, code: "BAD_ARG" }) + "\n")
    return 1
  }
  try {
    const post = await readPost(ref.channel, ref.id)
    if (!post) {
      process.stderr.write(JSON.stringify({ error: `${ref.channel} shows no post ${ref.id}`, code: "NOT_FOUND" }) + "\n")
      return 1
    }
    process.stdout.write(format === "plain" ? `${post.url}  ${post.date ?? ""}${post.edited ? "  (edited)" : ""}\n\n${post.text}\n` : JSON.stringify(post, null, 2) + "\n")
    return 0
  } catch (e) {
    process.stderr.write(JSON.stringify({ error: e instanceof Error ? e.message : String(e), code: "DETAIL_FAILED" }) + "\n")
    return 1
  }
}
