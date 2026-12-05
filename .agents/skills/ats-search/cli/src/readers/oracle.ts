// Oracle Recruiting Cloud (ORC) candidate experience sites, read through the public REST
// resources their pages call. No authentication; see url-reference.md.
import { MAX_PAGES, dayOf, htmlToText, jsonFetch, morePages, saysRemote, text } from "../helpers.js"
import { postingId, type EmploymentType, type Posting, type Reader } from "../posting.js"

// A board is `<host>/<site number>`: the host is the site's own (`<pod>.fa.<region>.oraclecloud.com`
// or a company domain such as careers.mobily.com.sa) and the site number picks the site on
// that tenant. Hosts come from the careers URL, never from an https:// literal, so upstream's
// /apply host check does not read them as installed portal boards.
const BOARD = /^[a-z0-9-]+(?:\.[a-z0-9-]+)+\/CX_\d+$/
const JOB_ID = /^\d+$/
const SITE_PATH = /^\/hcmUI\/CandidateExperience\/[A-Za-z_-]+\/sites\/(CX_\d+)(?:\/|$)/
const RESOURCES = "/hcmRestApi/resources/latest"
// The most requisitions the list resource returns per request; a larger limit still gets 200.
const PAGE_SIZE = 200

function detect(url: URL): string | null {
  const site = SITE_PATH.exec(url.pathname)?.[1]
  const board = `${url.hostname.toLowerCase()}/${site}`
  return site && !url.port && BOARD.test(board) ? board : null
}

function splitBoard(board: string): { host: string; site: string } {
  const [host, site] = board.split("/")
  return { host, site }
}

const EMPLOYMENT: Record<string, EmploymentType> = {
  "full time": "full_time",
  "part time": "part_time",
}

// Public description sections, in the order the posting page shows them. The Internal* fields
// are for employees and are not read.
const SECTIONS = [
  "ExternalDescriptionStr",
  "ExternalResponsibilitiesStr",
  "ExternalQualificationsStr",
  "OrganizationDescriptionStr",
  "CorporateDescriptionStr",
]

/** The primary location, then each secondary one, repeats dropped and joined with `; `. */
function places(job: Record<string, unknown>): string | null {
  const secondary = Array.isArray(job.secondaryLocations) ? job.secondaryLocations : []
  const names = [job.PrimaryLocation, ...secondary.map((l) => (l as { Name?: unknown } | null)?.Name)]
  return [...new Set(names.map(text).filter((n): n is string => n !== null))].join("; ") || null
}

function description(job: Record<string, unknown>): string | null {
  const blocks = SECTIONS.flatMap((field) => {
    const html = job[field]
    const body = typeof html === "string" ? htmlToText(html) : null
    return body ? [body] : []
  })
  return blocks.length > 0 ? blocks.join("\n\n") : null
}

/**
 * One requisition from a list page or the details resource, or null when it lacks an id or
 * title. List entries carry no description; details entries do.
 */
export function parseOraclePosting(raw: unknown, board: string): Posting | null {
  if (raw === null || typeof raw !== "object") return null
  const job = raw as Record<string, unknown>
  const jobId = text(job.Id)
  const title = text(job.Title)
  if (!jobId || !JOB_ID.test(jobId) || !title) return null
  const { host, site } = splitBoard(board)
  const location = places(job)
  const posted = text(job.PostedDate) ?? text(job.ExternalPostedStartDate)
  return {
    id: postingId("oracle", board, jobId),
    title,
    company: null,
    location,
    date: posted?.slice(0, 10) ?? null,
    url: `https://${host}/hcmUI/CandidateExperience/en/sites/${site}/job/${jobId}`,
    vendor: "oracle",
    job_id: jobId,
    remote: job.WorkplaceTypeCode === "ORA_REMOTE" || (location !== null && saysRemote(location)),
    employment_type: EMPLOYMENT[text(job.JobSchedule)?.toLowerCase() ?? ""] ?? null,
    description: description(job),
    // The list states it as PostingEndDate, the details resource as ExternalPostedEndDate.
    closing_date: dayOf(job.ExternalPostedEndDate) ?? dayOf(job.PostingEndDate),
  }
}

/**
 * One list page: its postings, how many requisitions it held (the next offset step) and the
 * site's total. The resource wraps the page in a single search item.
 */
export function parseOraclePage(body: unknown, board: string) {
  const search = (body as { items?: unknown[] } | null)?.items?.[0] as
    | { requisitionList?: unknown; TotalJobsCount?: unknown }
    | undefined
  if (!Array.isArray(search?.requisitionList)) throw new Error(`Oracle site "${board}" returned no requisitionList`)
  return {
    postings: search.requisitionList.flatMap((job) => parseOraclePosting(job, board) ?? []),
    size: search.requisitionList.length,
    total: typeof search.TotalJobsCount === "number" ? search.TotalJobsCount : 0,
  }
}

export const oracle: Reader = {
  vendor: "oracle",
  boardPattern: BOARD,
  detect,
  async list(board) {
    const { host, site } = splitBoard(board)
    const postings: Posting[] = []
    const seen = new Set<string>()
    let offset = 0
    for (let n = 0; n < MAX_PAGES; n++) {
      const body = await jsonFetch(
        `https://${host}${RESOURCES}/recruitingCEJobRequisitions?onlyData=true&expand=requisitionList.secondaryLocations` +
          `&finder=findReqs;siteNumber=${site},limit=${PAGE_SIZE},offset=${offset},sortBy=POSTING_DATES_DESC`,
      )
      if (body === null) {
        if (offset === 0) return null
        throw new Error(`Oracle site "${board}" page at offset ${offset} returned 404`)
      }
      const page = parseOraclePage(body, board)
      const fresh = page.postings.filter((p) => !seen.has(p.id))
      for (const p of fresh) seen.add(p.id)
      postings.push(...fresh)
      offset += page.size
      if (!morePages(page, offset, fresh.length)) break
    }
    return postings
  },
  async detail(board, jobId) {
    const { host, site } = splitBoard(board)
    const body = (await jsonFetch(
      `https://${host}${RESOURCES}/recruitingCEJobRequisitionDetails?onlyData=true&expand=secondaryLocations` +
        `&finder=ById;Id=%22${jobId}%22,siteNumber=${site}`,
    )) as { items?: unknown[] } | null
    return parseOraclePosting(body?.items?.[0] ?? null, board)
  },
}
