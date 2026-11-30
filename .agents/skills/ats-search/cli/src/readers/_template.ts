// Starting point for a new ATS reader; /add-ats copies it to `<vendor>.ts`. The registry in
// index.ts never imports this file (a test checks), so it ships no reader. Every comment below
// records a pattern an existing reader had to learn; delete each one once the new reader
// either follows it or has no use for it. Keep the first line: `<Vendor> <what is read>. No
// authentication; see url-reference.md.`
import { htmlToText, jsonFetch, saysRemote, text } from "../helpers.js"
import { postingId, type EmploymentType, type Posting, type Reader } from "../posting.js"

// Hosts. Never write a vendor host as an `https://` literal anywhere in this file, comments
// included: tests/test_apply_host_check.py reads every such literal under `*-search/cli/src`
// as an installed portal board, and ATS postings belong in /apply's official-ATS tier. Build
// URLs from a host constant (workable.ts, smartrecruiters.ts) or from the board itself, when
// the site sits on the company's own domain (successfactors.ts, oracle.ts).
const VENDOR = "template"
const HOST = "jobs.vendor.invalid"
const API = `https://${HOST}/api`

// Board ids. A board is whatever names one company's listing on the vendor: a slug
// (`tamara`), or, when the listing lives on the company's own domain, `<host>/<tenant>`
// (`careers.stc.com.sa/stc`), because job ids are per tenant and the host is where to send
// the request. A board that is not a plain slug needs `boardPattern` below, or `detail`
// rejects its ids as BAD_ID. The pattern must not admit `..` or a second `/`, since the board
// goes into a URL.
const BOARD = /^[A-Za-z0-9_-]+$/
const JOB_ID = /^[A-Za-z0-9_-]+$/

/**
 * The board a careers URL names, or null when the URL is not this vendor's. Match the host
 * exactly or by a dotted suffix, never by `includes` (`vendor.io.evil.example` must fail).
 * When nothing in the host says which vendor it is, match a path or parameter only this vendor
 * uses, reject URLs with a port, and add the reader before successfactors.ts in index.ts,
 * which takes any URL with `?company=`.
 */
function detect(url: URL): string | null {
  const board = url.hostname.toLowerCase() === HOST ? url.pathname.split("/").filter(Boolean)[0] : undefined
  return board && BOARD.test(board) ? board : null
}

const EMPLOYMENT: Record<string, EmploymentType> = {
  "full-time": "full_time",
  "part-time": "part_time",
  contract: "contract",
  freelance: "freelance",
}

/**
 * One posting from the vendor's response, or null when it lacks an id or title: a malformed
 * entry is skipped, never fatal. Exported so tests/parsing.test.ts can run it on a fixture.
 * Every field the Posting contract has is set, `null` when the vendor has no value; say in
 * url-reference.md which vendor field fills which one. Return the whole posting, description
 * included: `toResult()` in commands/search.ts picks the search output fields and drops the
 * description, so a reader never trims its own output, and a field added to Posting reaches
 * search only once `toResult()` copies it.
 *
 * HTML responses: run the page through `visibleHtml` before splitting it into one chunk per
 * posting, and parse each chunk on its own (successfactors.ts `parseSuccessFactorsPage`), so
 * hidden markup never becomes text and one broken card cannot break the rest. Descriptions go
 * through `htmlToText`, one-line fields through `clean`. JSON fields that hold HTML need the
 * same treatment. `stripInvisible` runs at the CLI's output boundary in commands/, not here.
 */
export function parseTemplatePosting(raw: unknown, board: string): Posting | null {
  if (raw === null || typeof raw !== "object") return null
  const job = raw as Record<string, unknown>
  const jobId = text(job.id)
  const title = text(job.title)
  if (!jobId || !JOB_ID.test(jobId) || !title) return null
  const location = text(job.location)
  const body = text(job.description)
  return {
    id: postingId(VENDOR, board, jobId),
    title,
    company: null,
    location,
    date: text(job.published)?.slice(0, 10) ?? null,
    url: `https://${HOST}/${board}/${jobId}`,
    vendor: VENDOR,
    job_id: jobId,
    remote: location !== null && saysRemote(location),
    employment_type: EMPLOYMENT[text(job.type)?.toLowerCase() ?? ""] ?? null,
    description: body ? htmlToText(body) : null,
  }
}

/**
 * Paged vendors: parse one page into its postings, how many entries it held (the next
 * offset step) and the board's total, as smartrecruiters.ts does, and stop on an empty page
 * so a wrong total cannot loop. A response without the expected list is an error (the board
 * reads as fetch_error); an empty list is an empty board.
 */
export function parseTemplatePage(body: unknown, board: string) {
  const page = body as { jobs?: unknown; total?: unknown } | null
  if (!Array.isArray(page?.jobs)) throw new Error(`${VENDOR} board "${board}" returned no jobs array`)
  return {
    postings: page.jobs.flatMap((job) => parseTemplatePosting(job, board) ?? []),
    size: page.jobs.length,
    total: typeof page.total === "number" ? page.total : 0,
  }
}

export const template: Reader = {
  vendor: VENDOR,
  // Only when BOARD is not a plain slug; remove otherwise.
  boardPattern: BOARD,
  detect,
  // `null` when the board does not exist (jsonFetch and htmlFetch return null on a 404);
  // search reports it as board_not_found. A thrown error is fetch_error. A 404 on a later
  // page is an error, not a missing board.
  async list(board) {
    const postings: Posting[] = []
    for (let offset = 0; ; ) {
      const body = await jsonFetch(`${API}/${board}/jobs?offset=${offset}`)
      if (body === null) {
        if (offset === 0) return null
        throw new Error(`${VENDOR} board "${board}" page at offset ${offset} returned 404`)
      }
      const page = parseTemplatePage(body, board)
      postings.push(...page.postings)
      offset += page.size
      if (page.size === 0 || offset >= page.total) return postings
    }
  },
  // Only when `list` carries no description; without it `detail` reads the board and picks
  // the job. HTML sites: use htmlFetch, which sends `redirect: "manual"` and reads a 3xx as
  // not found. A career site sends a closed job to an error page that robots.txt may
  // disallow, so a redirect is never followed.
  async detail(board, jobId) {
    const body = await jsonFetch(`${API}/${board}/jobs/${encodeURIComponent(jobId)}`)
    return body === null ? null : parseTemplatePosting(body, board)
  },
}
