import { CliError, stripInvisible } from "../helpers.js"
import { readerFor } from "../readers/index.js"

// Board and job id go into the vendor's URL, so only slug characters are accepted, unless the
// reader names its own board shape (one that still cannot hold a path).
const PART = /^[A-Za-z0-9_-]+$/

export interface DetailOpts {
  id: string
  format: "json" | "plain"
}

export async function runDetail(opts: DetailOpts): Promise<number> {
  const [vendor, board, jobId, ...rest] = opts.id.trim().split(":")
  const reader = vendor ? readerFor(vendor) : undefined
  if (!reader || !(reader.boardPattern ?? PART).test(board ?? "") || !PART.test(jobId ?? "") || rest.length > 0) {
    throw new CliError(
      `"${opts.id}" is not a search result id; pass the <vendor>:<board>:<job_id> id that search prints`,
      "BAD_ID",
    )
  }
  let raw
  try {
    raw = reader.detail
      ? await reader.detail(board, jobId)
      : ((await reader.list(board)) ?? []).find((p) => p.job_id === jobId) ?? null
  } catch (e) {
    throw new CliError(e instanceof Error ? e.message : String(e), "DETAIL_FAILED")
  }
  if (!raw) throw new CliError(`no posting ${opts.id}; it may have closed`, "NOT_FOUND")
  const job = stripInvisible(raw)

  if (opts.format === "plain") {
    const lines = [
      job.title,
      `${job.company || "—"} · ${job.location || "—"} · ${job.date || "—"}`,
      job.employment_type ? `Employment: ${job.employment_type}` : "",
      "",
      job.description || "(no description)",
      "",
      `URL: ${job.url}`,
    ]
    process.stdout.write(lines.join("\n").replace(/\n{3,}/g, "\n\n") + "\n")
  } else {
    process.stdout.write(JSON.stringify(job, null, 2) + "\n")
  }
  return 0
}
