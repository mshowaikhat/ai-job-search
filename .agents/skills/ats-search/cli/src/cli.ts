#!/usr/bin/env bun
// Reads the public job boards of the companies you follow, one reader per ATS
// vendor (src/readers/). Zero runtime dependencies: plain bun + fetch.

import { runSearch } from "./commands/search.js"
import { runDetail } from "./commands/detail.js"
import { loadCompanies } from "./companies.js"
import { CliError, writeError } from "./helpers.js"

type FlagValue = string | true
interface Flags {
  _: string[]
  values: Map<string, FlagValue[]>
}

const ALIAS: Record<string, string> = { q: "query", l: "location", n: "limit" }

/** Every occurrence of every flag is kept, so a repeated --company accumulates. */
function parseFlags(argv: string[]): Flags {
  const flags: Flags = { _: [], values: new Map() }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (!a.startsWith("-")) {
      flags._.push(a)
      continue
    }
    const name = a.replace(/^-+/, "")
    const key = ALIAS[name] ?? name
    const next = argv[i + 1]
    let value: FlagValue = true
    if (next !== undefined && !next.startsWith("-")) {
      value = next
      i++
    }
    flags.values.set(key, [...(flags.values.get(key) ?? []), value])
  }
  return flags
}

const HELP = `ats-search — read the job boards of the companies you follow (Greenhouse, Workable)

USAGE
  bun run src/cli.ts search [-q <term>] [flags]
  bun run src/cli.ts detail <id> [--format json|plain]

COMPANIES (default: profile/followed_companies.json under the current directory)
  --companies <file>      A JSON list of { "name", "aliases"?, "careers_url" } to read instead.
  --company <careers_url> Read this board instead; repeat for several.

SEARCH FLAGS
  --query, -q <term>      Keep titles containing the term (case-insensitive, Arabic or English).
                          Omit it or pass "" to list every posting.
  --location, -l <text>   Keep locations containing the text. Default: Saudi Arabia or remote.
                          "any" turns the filter off.
  --jobage <days>         Posted within N days.
  --page <n>              1-indexed page of --limit results. Default 1.
  --limit, -n <n>         Cap results emitted.
  --format <fmt>          json (default) | table | plain.
  --with-description      JSON only: keep each posting's description where the board's list carries it
                          (Greenhouse, Workable, Pinpoint); null elsewhere, where detail fetches it.
  --place <text>          A place to ask the board for, repeatable (the country too). A board that can filter
                          (Workday) is asked for these only; meta.companies says "asked" or "whole".

EXAMPLES
  bun run src/cli.ts search -q "engineer" --format table
  bun run src/cli.ts search -q "محاسب" --jobage 14
  bun run src/cli.ts search --companies my_companies.json --location any --format table
  bun run src/cli.ts detail greenhouse:tamara:4969403101 --format plain
`

const KNOWN_FLAGS: Record<string, Set<string>> = {
  search: new Set(["query", "location", "jobage", "page", "limit", "format", "companies", "company", "with-description", "place", "help", "h"]),
  detail: new Set(["format", "help", "h"]),
}

const REPEATABLE = new Set(["company", "place"])

function one(flags: Flags, name: string): FlagValue | undefined {
  return flags.values.get(name)?.[0]
}

function stringFlag(flags: Flags, name: string): string | undefined {
  const value = one(flags, name)
  if (value === undefined) return undefined
  if (value === true || !value.trim()) {
    throw new CliError(`--${name} requires a value`, "BAD_ARG")
  }
  return value
}

function intFlag(flags: Flags, name: string): number | undefined {
  const raw = one(flags, name)
  if (raw === undefined) return undefined
  // Number(), not parseInt(): parseInt truncates "0.5" to 0 and the filter vanishes.
  const val = typeof raw === "string" ? Number(raw.trim()) : NaN
  if (!Number.isInteger(val) || val < 1) {
    throw new CliError(`--${name} must be a whole number of at least 1, got "${raw}"`, "BAD_ARG")
  }
  return val
}

function formatFlag<F extends string>(flags: Flags, allowed: F[]): F {
  const fmt = stringFlag(flags, "format") ?? "json"
  if (!allowed.includes(fmt as F)) {
    throw new CliError(`--format must be one of ${allowed.join("|")}, got "${fmt}"`, "BAD_ARG")
  }
  return fmt as F
}

async function main(): Promise<number> {
  const flags = parseFlags(process.argv.slice(2))
  const cmd = flags._[0]

  if (!cmd || flags.values.has("help") || flags.values.has("h")) {
    process.stdout.write(HELP)
    return cmd ? 0 : 1
  }

  const known = KNOWN_FLAGS[cmd]
  if (!known) throw new CliError(`Unknown command "${cmd}"`, "BAD_CMD")
  // A discarded filter changes what the search returns with no error, so unknown flags fail.
  for (const [key, values] of flags.values) {
    if (!known.has(key)) {
      throw new CliError(`unknown flag --${key} for '${cmd}'; see --help for the supported flags`, "UNKNOWN_FLAG")
    }
    if (values.length > 1 && !REPEATABLE.has(key)) {
      throw new CliError(`--${key} was given ${values.length} times; pass it once`, "BAD_ARG")
    }
  }

  if (cmd === "search") {
    const urls = (flags.values.get("company") ?? []).map((v) => {
      if (v === true || !v.trim()) throw new CliError("--company requires a careers URL", "BAD_ARG")
      return v.trim()
    })
    const places = (flags.values.get("place") ?? []).map((v) => {
      if (v === true || !v.trim()) throw new CliError("--place requires a place", "BAD_ARG")
      return v.trim()
    })
    // A bare -q means the same as -q "": Windows PowerShell 5.1 drops "" arguments before bun sees them.
    const query = one(flags, "query")
    return runSearch({
      query: query === undefined || query === true ? "" : query,
      location: stringFlag(flags, "location"),
      jobage: intFlag(flags, "jobage"),
      page: intFlag(flags, "page") ?? 1,
      limit: intFlag(flags, "limit"),
      format: formatFlag(flags, ["json", "table", "plain"]),
      companies: loadCompanies(urls, stringFlag(flags, "companies")),
      withDescription: flags.values.has("with-description"),
      places,
    })
  }

  const id = flags._[1]
  if (!id) throw new CliError("detail requires an <id> from search results", "NO_ID")
  return runDetail({ id, format: formatFlag(flags, ["json", "plain"]) })
}

main()
  .then((code) => process.exit(code))
  .catch((e) => {
    if (e instanceof CliError) writeError(e.message, e.code)
    else writeError(e instanceof Error ? e.message : String(e), "INTERNAL_ERROR")
    process.exit(1)
  })
