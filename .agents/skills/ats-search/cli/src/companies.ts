import { existsSync, readFileSync } from "node:fs"
import { CliError } from "./helpers.js"

const DEFAULT_COMPANIES_FILE = "profile/followed_companies.json"

export interface FollowedCompany {
  name: string | null
  /** Other names the company goes by. Read for the file's shape; search does not use them. */
  aliases: string[]
  careers_url: string
}

function parseEntry(raw: unknown, file: string, index: number): FollowedCompany {
  const entry = (raw ?? {}) as Record<string, unknown>
  const where = `${file} entry ${index}`
  if (typeof entry.careers_url !== "string" || !entry.careers_url.trim()) {
    throw new CliError(`${where} needs a "careers_url" string`, "BAD_COMPANIES")
  }
  if (entry.name !== undefined && typeof entry.name !== "string") {
    throw new CliError(`${where}: "name" must be a string`, "BAD_COMPANIES")
  }
  const aliases = entry.aliases ?? []
  if (!Array.isArray(aliases) || !aliases.every((a) => typeof a === "string")) {
    throw new CliError(`${where}: "aliases" must be a list of strings`, "BAD_COMPANIES")
  }
  return { name: entry.name?.trim() || null, aliases, careers_url: entry.careers_url.trim() }
}

function readFile(file: string): FollowedCompany[] {
  let body: unknown
  try {
    body = JSON.parse(readFileSync(file, "utf8"))
  } catch (e) {
    throw new CliError(`${file} is not valid JSON: ${e instanceof Error ? e.message : e}`, "BAD_COMPANIES")
  }
  if (!Array.isArray(body)) {
    throw new CliError(`${file} must hold a JSON list of { "name", "careers_url" } objects`, "BAD_COMPANIES")
  }
  // A company followed on LinkedIn alone has no careers page ({ "name", "linkedin_only": true }), so it has no board to read.
  const linkedinOnly = (entry: unknown) =>
    typeof entry === "object" && entry !== null && !("careers_url" in entry) && (entry as Record<string, unknown>).linkedin_only === true
  return body.flatMap((entry, i) => (linkedinOnly(entry) ? [] : [parseEntry(entry, file, i)]))
}

/**
 * The companies to read: repeated --company URLs, else --companies <file>,
 * else profile/followed_companies.json under the current directory.
 */
export function loadCompanies(urls: string[], file: string | undefined): FollowedCompany[] {
  if (urls.length > 0 && file !== undefined) {
    throw new CliError("pass --company or --companies, not both", "CONFLICTING_FLAGS")
  }
  if (urls.length > 0) return urls.map((url) => ({ name: null, aliases: [], careers_url: url }))
  if (file !== undefined) {
    if (!existsSync(file)) throw new CliError(`--companies file not found: ${file}`, "FILE_NOT_FOUND")
    return readFile(file)
  }
  if (!existsSync(DEFAULT_COMPANIES_FILE)) {
    throw new CliError(
      `no companies to read: create ${DEFAULT_COMPANIES_FILE} as a JSON list of ` +
        `{ "name", "careers_url" } objects (copy .agents/skills/ats-search/cli/followed_companies.example.json), ` +
        `or pass --companies <file> or --company <careers_url>`,
      "NO_COMPANIES",
    )
  }
  return readFile(DEFAULT_COMPANIES_FILE)
}
