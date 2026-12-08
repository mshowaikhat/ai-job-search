import { htmlFetch, isSignInPage, writeError } from "../helpers.js"

export interface CompanyOpts {
  /** A LinkedIn company page (any linkedin.com host, any page under it) or its bare slug. */
  page: string
  /** true with --print-sent: the moment each request is sent is printed on stderr. */
  printSent?: boolean
}

const LINKEDIN_HOST = /(^|\.)linkedin\.com$/i

/** The company page's address on www.linkedin.com, or null for anything that is not a company page or a slug. */
export function companyPage(input: string): string | null {
  const trimmed = input.trim()
  let slug: string | undefined
  if (/^[^\s/?#:]+$/.test(trimmed)) slug = trimmed
  else {
    let url: URL
    try {
      url = new URL(/^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`)
    } catch {
      return null
    }
    if (!LINKEDIN_HOST.test(url.hostname)) return null
    slug = /^\/company\/([^/?#]+)/i.exec(url.pathname)?.[1]
  }
  if (!slug) return null
  try {
    return `https://www.linkedin.com/company/${encodeURIComponent(decodeURIComponent(slug))}/`
  } catch {
    return null
  }
}

/**
 * Reads a company page and prints its own LinkedIn id, the one a search takes as --company-id: the first
 * `urn:li:organization:<id>` on the page. The page's "see all jobs" link lists the company with its affiliates, often
 * another company first, so it is not read. A page that is gone prints `"id": null`; a sign-in page with no id adds
 * `"signin": true`.
 */
export async function runCompany(opts: CompanyOpts): Promise<number> {
  const page = companyPage(opts.page)
  if (!page) {
    writeError(`"${opts.page}" is not a LinkedIn company page such as https://www.linkedin.com/company/acme`, "BAD_PAGE")
    return 1
  }
  try {
    const html = await htmlFetch(page, opts.printSent === true)
    const id = /urn:li:organization:(\d+)/.exec(html)?.[1] ?? null
    const signin = id === null && html !== "" && isSignInPage(html)
    process.stdout.write(JSON.stringify({ page, id, ...(signin && { signin: true }) }) + "\n")
    return 0
  } catch (e) {
    writeError(e instanceof Error ? e.message : String(e), "COMPANY_FAILED")
    return 1
  }
}
