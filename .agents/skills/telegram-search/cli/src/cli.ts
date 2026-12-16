#!/usr/bin/env bun
// Reads job offers from public Telegram channels through their preview pages (https://t.me/s/<channel>). No login, no
// API key, zero runtime dependencies. One request a second at most.

import { runCheck } from "./commands/check.ts"
import { runDetail } from "./commands/detail.ts"
import { runSearch, type SearchOpts } from "./commands/search.ts"

type Flags = { _: string[]; [k: string]: string | boolean | string[] }

function parseFlags(argv: string[]): Flags {
  const flags: Flags = { _: [] }
  const alias: Record<string, string> = { q: "query", n: "limit", c: "channels" }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!
    if (a.startsWith("-")) {
      const key = alias[a.replace(/^-+/, "")] ?? a.replace(/^-+/, "")
      const next = argv[i + 1]
      if (next === undefined || next.startsWith("-")) flags[key] = true
      else {
        flags[key] = next
        i++
      }
    } else (flags._ as string[]).push(a)
  }
  return flags
}

const HELP = `telegram-search - job offers posted in public Telegram channels

USAGE
  bun run src/cli.ts search --channels <name[,name]> [flags]
  bun run src/cli.ts detail <https://t.me/<channel>/<number>> [--format json|plain]
  bun run src/cli.ts check <channel> [--format json|plain]

CHECK
  Reads a channel's newest posts (about 60) and reports what they give: whether the channel has a public preview page
  (status "not_public": a group or a private channel, never readable), the jobs its posts become, how many name a
  company and a role, pictures with no words, the posts that gave no job and why, and up to 5 sample rows.

SEARCH FLAGS
  --channels, -c <names>  Channel usernames, comma separated (the part after t.me/). REQUIRED.
  --jobage <days>         Posts from the last N days. Default 7.
  --query, -q <words>     Keep rows whose title or company holds every word.
  --limit, -n <n>         Cap results emitted.
  --format <fmt>          json (default) | table | plain.

One row per apply link in a post; a post with no apply link gives one row with the post's own link. A reply that
only says "Updated" gives no row: the post it answers is read again, even when it is older than the window.
`

const KNOWN: Record<string, Set<string>> = {
  search: new Set(["channels", "jobage", "query", "limit", "format", "help", "h"]),
  detail: new Set(["format", "help", "h"]),
  check: new Set(["format", "help", "h"]),
}

const fail = (error: string, code: string) => {
  process.stderr.write(JSON.stringify({ error, code }) + "\n")
  return 1
}

const CHANNEL = /^[A-Za-z][A-Za-z0-9_]{4,31}$/

async function main(): Promise<number> {
  const flags = parseFlags(process.argv.slice(2))
  const cmd = flags._[0]
  if (!cmd || flags.help || flags.h) {
    process.stdout.write(HELP)
    return cmd ? 0 : 1
  }
  const known = KNOWN[cmd]
  if (!known) return fail(`Unknown command "${cmd}"`, "BAD_CMD")
  for (const key of Object.keys(flags)) {
    if (key !== "_" && !known.has(key)) return fail(`unknown flag --${key} for '${cmd}'; see --help for the supported flags`, "UNKNOWN_FLAG")
  }
  const format = flags.format === undefined ? "json" : String(flags.format)

  if (cmd === "check") {
    if (format !== "json" && format !== "plain") return fail(`--format must be one of json|plain, got "${format}"`, "BAD_ARG")
    const name = (flags._[1] ?? "").trim().replace(/^@|^https?:\/\/t\.me\/(s\/)?/i, "").replace(/\/.*$/, "")
    if (!CHANNEL.test(name)) return fail(`not a channel username: ${flags._[1] ?? "(none)"}`, "BAD_ARG")
    return runCheck(name, format)
  }

  if (cmd === "detail") {
    if (format !== "json" && format !== "plain") return fail(`--format must be one of json|plain, got "${format}"`, "BAD_ARG")
    const input = flags._[1]
    if (!input) return fail("detail requires a post link: https://t.me/<channel>/<number>", "NO_ID")
    return runDetail(input, format)
  }

  if (typeof flags.channels !== "string" || !flags.channels.trim()) return fail("--channels is required: one or more channel usernames, comma separated", "NO_CHANNELS")
  const channels = [...new Set(flags.channels.split(",").map((c) => c.trim().replace(/^@|^https?:\/\/t\.me\/(s\/)?/i, "")).filter(Boolean))]
  const bad = channels.filter((c) => !CHANNEL.test(c))
  if (bad.length || channels.length === 0) return fail(`not a channel username: ${bad.join(", ") || flags.channels}`, "BAD_ARG")
  if (!["json", "table", "plain"].includes(format)) return fail(`--format must be one of json|table|plain, got "${format}"`, "BAD_ARG")
  if (flags.query !== undefined && (typeof flags.query !== "string" || !flags.query.trim())) return fail("--query requires a non-empty value", "BAD_ARG")
  const whole = (name: string): number | null | undefined => {
    const raw = flags[name]
    if (raw === undefined) return undefined
    const n = typeof raw === "string" ? Number(raw.trim()) : NaN
    return Number.isInteger(n) && n >= 1 ? n : null
  }
  const jobage = whole("jobage")
  const limit = whole("limit")
  if (jobage === null) return fail(`--jobage must be a whole number of at least 1, got "${String(flags.jobage)}"`, "BAD_ARG")
  if (limit === null) return fail(`--limit must be a whole number of at least 1, got "${String(flags.limit)}"`, "BAD_ARG")
  const opts: SearchOpts = {
    channels, jobage: jobage ?? 7, format: format as SearchOpts["format"],
    ...(typeof flags.query === "string" && { query: flags.query }), ...(limit !== undefined && { limit }),
  }
  return runSearch(opts)
}

main()
  .then((code) => process.exit(code))
  .catch((e) => {
    process.stderr.write(JSON.stringify({ error: e instanceof Error ? e.message : String(e), code: "INTERNAL_ERROR" }) + "\n")
    process.exit(1)
  })
