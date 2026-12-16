# ATS Search URL Reference

Public, unauthenticated endpoints used by the readers in `cli/src/readers/`. Checked
2026-11-30 with the CLI's User-Agent, `Mozilla/5.0 (compatible; ats-search-cli/1.0)`.

## Greenhouse (`readers/greenhouse.ts`)

```
GET https://boards-api.greenhouse.io/v1/boards/<board>/jobs?content=true
GET https://boards-api.greenhouse.io/v1/boards/<board>/jobs/<job_id>
```

- Documented Job Board API (`https://docs.greenhouse.io/job-board.html`, formerly
  developers.greenhouse.io): only application submission needs Basic Auth; listing jobs
  needs none. The docs say requests "may be rate limited" with no figure.
- `robots.txt` on `boards-api.greenhouse.io` disallows only `/embed/`.
- EU-hosted boards (`job-boards.eu.greenhouse.io/<board>`) answer on the same API host.
- A board that does not exist returns 404.

Careers URLs `detect` accepts: `boards.greenhouse.io/<board>`, `job-boards.greenhouse.io/<board>`,
their `.eu.` forms, `boards.greenhouse.io/embed/job_board?for=<board>`, and the API URL itself.

List response: `{ "jobs": [...], "meta": { "total": n } }`. The single-job response is one
job object of the same shape.

| Field | Used as |
|-------|---------|
| `id` | `job_id` |
| `title` | `title` (trailing spaces are common; collapsed) |
| `company_name` | `company` when the followed entry has no `name` |
| `location.name` | `location`, free text (`Riyadh`, `Riyadh Saudi Arabia, Dubai United Arab Emirates`); `remote` when it says remote |
| `first_published` (else `updated_at`) | `date`, first 10 characters |
| `absolute_url` | `url` |
| `content` | `description`; HTML that is itself entity-escaped (`&lt;p&gt;`), decoded once, then cleaned |

## Workable (`readers/workable.ts`)

```
GET https://apply.workable.com/api/v1/widget/accounts/<account>?details=true
```

- Workable's help centre documents `https://www.workable.com/api/accounts/<account>?details=true`
  as the public endpoint for a careers page's published jobs (help article 115012771647).
  That URL now answers 302 to the widget URL above, which the reader calls directly.
  Without `details=true` the response has no descriptions.
- `robots.txt` on `apply.workable.com` disallows nothing and sets
  `Content-Signal: search=yes, ai-input=yes, ai-train=no`.
- There is no single-job endpoint in use: `detail` reads the account and picks the job.
- An account that does not exist returns 404.

Careers URLs `detect` accepts: `apply.workable.com/<account>[/...]`,
`<account>.workable.com`, and both API URLs. `apply.workable.com/j/<shortcode>` names no
account and is not detected.

Response: `{ "name", "description", "jobs": [...] }`.

| Field | Used as |
|-------|---------|
| `name` (account) | `company` when the followed entry has no `name` |
| `shortcode` | `job_id` |
| `title` | `title` |
| `locations[]` (`city`, `country`, `hidden`) | `location`, `City, Country` joined with `; `; hidden ones skipped; falls back to top-level `city`/`country` |
| `telecommuting` | `remote`, and ` (remote)` appended to `location` |
| `published_on` | `date` |
| `employment_type` | `employment_type` (`Full-time` → `full_time`, `Part-time` → `part_time`, `Contract`/`Temporary` → `contract`, `Freelance` → `freelance`) |
| `description` | `description`, cleaned HTML |

`url` is built as `https://apply.workable.com/<account>/j/<shortcode>/`, the posting's page
on the account's careers site.

## SmartRecruiters (`readers/smartrecruiters.ts`)

```
GET https://api.smartrecruiters.com/v1/companies/<company>/postings?limit=100&offset=<n>
GET https://api.smartrecruiters.com/v1/companies/<company>/postings/<posting_id>
```

- The Posting API (`https://developers.smartrecruiters.com/docs/posting-api`) is built for
  customers' own career sites. Its reference lists an empty security option for these
  two calls, and both answered without credentials on 2026-11-30.
- **`robots.txt` on `api.smartrecruiters.com` is `User-agent: LinkedInBot` / `Allow: /v1/companies/`,
  then `User-agent: *` / `Disallow: /`.** The API host disallows every other crawler.
  SKILL.md carries a personal-use warning for this reason. `jobs.smartrecruiters.com`
  (the posting pages the `url` field links to) has no `robots.txt` (404).
- Paging: `limit` is at most 100. The reader steps `offset` by the number of postings
  each page returned and stops at `totalFound` or an empty page. Delivery Hero had 803.
  The API also takes `country=<iso2>`, which the reader does not use, because
  `--location any` needs the whole board.
- Identifiers are case-insensitive (`deliveryhero` works). An unknown identifier answers
  200 with `totalFound: 0`, not 404. An unknown posting id answers 404.
- HungerStation has no company of its own (`HungerStation` returns an empty board). Its
  postings are on `DeliveryHero`, tagged with the custom field `Brands` = `HungerStation`;
  on 2026-11-30 all 30 Saudi postings there carried that brand.

Careers URLs `detect` accepts: `jobs.smartrecruiters.com/<company>[/...]`,
`careers.smartrecruiters.com/<company>` and the API URL. `www.smartrecruiters.com` is
not detected: it also serves SmartRecruiters' own product pages.

List response: `{ "offset", "limit", "totalFound", "content": [...] }`. The single-posting
response is one posting of the same shape plus `postingUrl`, `applyUrl` and `jobAd`.

| Field | Used as |
|-------|---------|
| `id` | `job_id` |
| `name` | `title` |
| `company.name` | `company` when the followed entry has no `name` |
| `location.fullLocation` | `location`, empty and repeated parts dropped (`Riyadh, , Saudi Arabia` → `Riyadh, Saudi Arabia`) |
| `location.remote` | `remote`, and ` (remote)` appended to `location` |
| `releasedDate` | `date` |
| `typeOfEmployment.label` | `employment_type`, same labels as Workable |
| `postingUrl` (single posting) | `url`; list pages have none, so it is built as `https://jobs.smartrecruiters.com/<company>/<id>`, which serves the same page |
| `jobAd.sections.*` (`title`, `text`) | `description` (single posting), each section's title then its cleaned HTML |

## Pinpoint (`readers/pinpoint.ts`)

```
GET https://<tenant>.pinpointhq.com/postings.json
```

- Pinpoint publishes no documentation for this feed; it is the JSON its careers sites
  serve. `/jobs.json` also answers, with one entry per job instead of per posting and
  without the city; the reader uses `/postings.json`. `/api/v1/postings` is 404.
- `robots.txt` on `tabby.pinpointhq.com` disallows `/mydata`, `/admin`, `/companies` and
  twelve individual `/postings/<uuid>` pages, none of them in the feed on 2026-11-30.
  `/postings.json` is not disallowed.
- The feed is the whole board in one response; `?page=2` returns the same postings.
- An unknown tenant returns 404.

Careers URLs `detect` accepts: `<tenant>.pinpointhq.com[/...]`. A tenant on its own
domain is not detected; use its `pinpointhq.com` address.

Response: `{ "data": [...] }`, one entry per posting (a job open in several locations
appears once per location).

| Field | Used as |
|-------|---------|
| `id` | `job_id` |
| `title` | `title` |
| `location.city`, `location.name` | `location`, `City, Name` (`Riyadh, KSA`, `Belgrade, Remote`); parts without a letter (`/`, `-`) dropped |
| `workplace_type` | `remote` when `remote`; ` (remote)` appended unless the location already says remote |
| `employment_type` | `employment_type` (`full_time`, `part_time`, `contract`/`temporary` → `contract`; only `full_time` seen live, `freelance`) |
| `url` | `url` |
| `description`, `key_responsibilities`, `skills_knowledge_expertise`, `benefits` (with their `*_header` fields) | `description`, in that order |

There is no publish date or company name in the feed: `date` and `company` are `null`.
`reporting_to` names the hiring manager and is not read.

## Lever (`readers/lever.ts`)

```
GET https://api.lever.co/v0/postings/<site>?mode=json
GET https://api.lever.co/v0/postings/<site>/<posting id>?mode=json
```

- Lever's documented public Postings API. An EU account answers on `api.eu.lever.co`
  instead; the reader's board for it is `eu/<site>`.
- `robots.txt` on `api.lever.co` and `api.eu.lever.co` allows everything with a crawl
  delay of 1 second (checked 2026-12-02). One request reads the whole site.
- An unknown site returns 404 (`{"ok":false,"error":"Document not found"}`).

Careers URLs `detect` accepts: `jobs.lever.co/<site>[/...]`, `jobs.eu.lever.co/<site>[/...]`
and the API URLs above.

Response: an array of postings.

| Field | Used as |
|-------|---------|
| `id` | `job_id` |
| `text` | `title` (already clean; the hosted page adds team and place around it) |
| `categories.allLocations`, `categories.location`, `country` | `location`: the places joined with `; `, and with one place the country code's English name added when the place lacks it (`Riyadh, Saudi Arabia`) |
| `workplaceType` | ` (on-site)`, ` (hybrid)` or ` (remote)` appended; `remote` when `remote`; `unspecified` adds nothing |
| `categories.commitment` | `employment_type` from free text: full-time or permanent, part-time, contract, temporary, fixed or short term, freelance; anything else `null` |
| `createdAt` (ms) | `date` |
| `hostedUrl` | `url` |
| `description`, `lists[].text` + `lists[].content`, `additional` | `description`, in that order |

## Ashby (`readers/ashby.ts`)

```
GET https://api.ashbyhq.com/posting-api/job-board/<board>
```

- Ashby's documented public job posting API. `api.ashbyhq.com` serves no `robots.txt`
  (it answers `Unauthorized`); `jobs.ashbyhq.com`'s disallows `/api/`, `/b/` and
  `/meeting/`, none of which the reader calls (checked 2026-12-02).
- One request reads the whole board, descriptions included; there is no single-job
  endpoint, so `detail` finds the job in the board.
- An unknown board returns 404.

Careers URLs `detect` accepts: `jobs.ashbyhq.com/<board>[/...]` and the API URL above.

Response: `{ "jobs": [...] }`.

| Field | Used as |
|-------|---------|
| `id` | `job_id` |
| `title` | `title` |
| `location` + `address.postalAddress.addressCountry`, and each of `secondaryLocations` | `location`: each place with its country added when the name lacks it, joined with `; ` |
| `workplaceType` (`OnSite`, `Hybrid`, `Remote`), else `isRemote` | ` (on-site)`, ` (hybrid)` or ` (remote)` appended; `remote` when remote |
| `employmentType` | `FullTime`, `PartTime`, `Contract`, `Temporary` (→ `contract`); `Intern` is `null`, read from the title instead |
| `publishedAt` | `date` |
| `jobUrl` | `url` |
| `descriptionHtml`, else `descriptionPlain` | `description` |
| `isListed: false` | skipped |

## SAP SuccessFactors (`readers/successfactors.ts`)

```
GET https://<rmk host>/search/?q=&locationsearch=<country, or empty>&locale=en_US&startrow=<n>
GET https://<rmk host>/job/-/<job_id>/
```

- These are the HTML pages of a SuccessFactors Recruiting Marketing (RMK) career site, the
  company-branded site on the company's own domain. SAP documents no public API for them;
  the reader parses the server-rendered HTML, which needs no JavaScript.
- **`robots.txt`** (identical on `careers.stc.com.sa` and `careers.sab.com`) disallows
  `/applybutton/`, `/talentcommunity/`, `/mobile/talentcommunity/`, `/emailsubscribe/`,
  `/email/image/`, `/services/`, `/preapply/`, `/error`, `/unsubscribe/` and `/reset/`.
  `/search/` and `/job/` are allowed. The RSS feed at `/services/rss/job/` is disallowed
  and not used. `/sitemal.xml` (an allowed RSS-shaped feed with descriptions) is not used
  either: it has no publish date and suffixes each title with its location.
- SuccessFactors' own career-site hosts (`career<N>.sapsf.com/career?company=<id>`,
  `career-sa20.hr.cloud.sap/...`, `career<N>.successfactors.com`/`.eu`) answer
  `Disallow: /` in `robots.txt` and are not read.
- Paging: the reader steps `startrow` by the number of rows each page held and stops at
  the total in the `Results 1 – 10 of N` label or an empty page. `locale=en_US` pins the
  date format and the postings: stc's `ar_SA` search page lists none of its English postings.
- With `--place`, a board bigger than its first page is searched again with `locationsearch=<country>`, the country
  among the places by its English name. The site matches it as text, so the answer may hold jobs elsewhere: the
  company's report says `places: "country"`, and the first page's `Results ... of N` is its `board_total`.
- Every RMK page carries the tenant in its `j2w.init({ "ssoCompanyId" : '<id>' })`
  settings. The reader checks it against the board's company on every read, so a wrong
  company id or a site that is not RMK is a `fetch_error` naming the right id, not an
  empty board. A `/search/` page that answers 404 is `board_not_found`. Other unknown
  paths answer 200 with the site's shell.
- An unknown or closed job id answers 302 to `/errorpage/?errortype=Exception`, under the
  disallowed `/error`. The reader never follows a redirect on these sites: a 3xx reads like
  a 404, so `detail` reports `NOT_FOUND`. The job URL needs a title slug but ignores its
  value; the reader sends `-`.

Careers URLs `detect` accepts: any `https://<host>/...?company=<id>` on a multi-label host
with no port, where `<host>` is the RMK site and `<id>` is its `ssoCompanyId` (view the
page source of the site's search page). The board is `<host>/<id>`, e.g.
`careers.stc.com.sa/stc`, because job ids are per tenant. A bare RMK URL without `company`
is not detected: nothing in the URL says it is SuccessFactors. The reader is tried after
every other reader, so a vendor host wins over a stray `company` parameter.

| Site | Careers URL | On 2026-11-30 |
|------|-------------|---------------|
| stc | `https://careers.stc.com.sa/?company=stc` | 10 postings |
| SAB (Saudi Awwal Bank) | `https://careers.sab.com/?company=saudibriti` | 0 postings ("There are currently no open positions") |

Search page: one `tr.data-row` per posting, each parsed on its own after hidden markup is
dropped from the page.

| Field | Used as |
|-------|---------|
| `a.jobTitle-link` `href` (`/job/<slug>/<id>/`, or `/<brand>/job/<slug>/<id>/` on a multi-brand site) | `job_id` (the last path part, digits only) and `url` |
| `a.jobTitle-link` text | `title` |
| `span.jobLocation` | `location`; an ISO country code in the last comma part, in either case (`Riyadh, SA`, `Manama, bh`), becomes its English name; a code before it is a state (`Adelaide, SA, AU` is South Australia); repeated parts dropped; `remote` when it says remote |
| `span.jobDate` (`Nov 28, 2026`) | `date` |

Posting page: the `schema.org/JobPosting` block.

| Field | Used as |
|-------|---------|
| `itemprop="title"` | `title` |
| `meta itemprop="hiringOrganization"` | `company` when the followed entry has no `name` (`detail` only) |
| `meta itemprop="streetAddress"` | `location`, as on the search page |
| `meta itemprop="datePosted"` (`Sat Nov 28 00:00:00 UTC 2026`) | `date` |
| `itemprop="description"` | `description`, cleaned HTML |
| `link rel="canonical"` | `url`, when it is on the board's host; else `https://<host>/job/-/<id>/` |

The search page has no company name, employment type or description: `company` is `null`
unless the followed entry has a `name`, and `employment_type` is always `null`.

## Oracle Recruiting Cloud (`readers/oracle.ts`)

```
GET https://<host>/hcmRestApi/resources/latest/recruitingCEJobRequisitions?onlyData=true&expand=requisitionList.secondaryLocations&finder=findReqs;siteNumber=<site>,limit=200,offset=<n>,sortBy=POSTING_DATES_DESC[,location=<country>]
GET https://<host>/hcmRestApi/resources/latest/recruitingCEJobRequisitionDetails?onlyData=true&expand=secondaryLocations&finder=ById;Id="<job_id>",siteNumber=<site>
```

- These are the REST resources an ORC candidate experience site's own page calls. The
  page names them in its `apiBaseUrl` attribute and its site number in `sitenumber`
  (`CX_4002` for Mobily, `CX_45001` for Oracle). Both answered without credentials on
  2026-11-30.
- `<host>` is the site's host: Oracle's `<pod>.fa.<region>.oraclecloud.com`, or a company
  domain that fronts it. `careers.mobily.com.sa` serves both the site and the REST
  resources (its pages name `fa-evkz-saasfaprod1.fa.ocs.oraclecloud.com` as the pod).
  `careers.oracle.com` serves Oracle's site but answers 302 for `/hcmRestApi/`; its
  `apiBaseUrl` is `eeho.fa.us2.oraclecloud.com`, which the careers URL must name.
- **`robots.txt`**: `careers.mobily.com.sa` is `User-agent: *` / `Allow: /`. The pods
  (`fa-evkz-saasfaprod1.fa.ocs.oraclecloud.com`, `eeho.fa.us2.oraclecloud.com`) answer 404,
  and `careers.oracle.com/robots.txt` redirects to its 404 page. Oracle's careers terms
  point to the Oracle.com Terms of Use, which limit site materials to "personal,
  informational, noncommercial purposes" and name no rule on automated access. Mobily's
  site links no terms of its own.
- Paging: `limit` is capped at 200 (a larger value returns 200). The search item's
  `TotalJobsCount` is the site total; `hasMore` on the outer response is always false and is
  not read. The reader steps `offset` by the number of requisitions each page held and
  stops at the total or an empty page. Mobily had 2 postings (one request); Oracle had
  2,879 (15 requests, about a minute).
- With `--place`, a board bigger than its first page is searched again with the finder's `location=<country>`, the
  country among the places by its English name, as the site's own search box sends it. One global site answered 105
  jobs for its country instead of 3,923, but another let 7 jobs in the UK and the US through: the company's report
  says `places: "country"`, and the first page's `TotalJobsCount` is its `board_total`.
- **The site number is not checked by the server**: an unknown one (`CX_9999`, or a site
  code such as `opportunities`) answers 200 with the tenant's default postings. `detect`
  accepts only `CX_<digits>`, so a site code in the URL reads as `no_reader` instead of
  the wrong site.
- An unknown job id answers 200 with `"items": []`, which `detail` reports as `NOT_FOUND`.
  A host that serves no ORC site answers 404 or does not resolve.

Careers URLs `detect` accepts: `https://<host>/hcmUI/CandidateExperience/<lang>/sites/CX_<n>[/...]`
on any multi-label host with no port. The public short form (`/en/sites/opportunities`) is
not detected: it carries the site code, not the number. The board is `<host>/CX_<n>`,
e.g. `careers.mobily.com.sa/CX_4002`.

| Site | Careers URL | On 2026-11-30 |
|------|-------------|---------------|
| Mobily | `https://careers.mobily.com.sa/hcmUI/CandidateExperience/en/sites/CX_4002` | 2 postings, both in Saudi Arabia |
| Oracle | `https://eeho.fa.us2.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_45001` | 2,877 read, 1 in Saudi Arabia |

List page: `{ "items": [ { "TotalJobsCount", "Offset", "requisitionList": [...], ...facets } ] }`.
The details response is `{ "items": [ <one requisition> ] }`.

| Field | Used as |
|-------|---------|
| `Id` | `job_id` (digits) |
| `Title` | `title` |
| `PrimaryLocation`, `secondaryLocations[].Name` | `location`, joined with `; `, repeats dropped; with `--place`, only the ones that name a place (all when none does) |
| `PostedDate` (list), `ExternalPostedStartDate` (details) | `date` |
| `WorkplaceTypeCode` | `remote` when `ORA_REMOTE`; every live posting had `null` (Oracle's facet shows only `ORA_ON_SITE`), so `ORA_REMOTE` is inferred from that code's pattern and was not seen live; a location that says remote also sets it |
| `JobSchedule` (details) | `employment_type` (`Full time` → `full_time`, `Part time` → `part_time`); `null` on list pages |
| `ExternalDescriptionStr`, `ExternalResponsibilitiesStr`, `ExternalQualificationsStr`, `OrganizationDescriptionStr`, `CorporateDescriptionStr` | `description` (details), each cleaned HTML, in that order; the `Internal*` fields are not read |

`url` is built as `https://<host>/hcmUI/CandidateExperience/en/sites/<site>/job/<id>`,
which served the posting page on both hosts. The resources carry no company name:
`company` is `null` unless the followed entry has a `name`. `ExternalContactName`,
`ExternalContactEmail` and `HiringManager` are never read.

## Workday (`readers/workday.ts`)

```
POST https://<host>/wday/cxs/<tenant>/<site>/jobs
     {"appliedFacets":{"<facet>":["<id>"]},"limit":20,"offset":<n>,"searchText":""}
GET  https://<host>/wday/cxs/<tenant>/<site><externalPath>
```

- These are the endpoints a Workday career site's own page calls. The search is a POST with a JSON body;
  `limit` is 20 per page (the page size the sites use). **Status of these notes: the `robots.txt` findings
  below were measured on 2026-12-04 with two plain GET requests; the response shapes (search and detail)
  and the facet layout are written from the public search's known shape and the task's description, and
  were not captured live, because the sandbox refused the POST to the search endpoint. The fixtures are
  hand-made in that shape. Run `/add-ats`'s live check on a real portal before trusting a field.**
- **`robots.txt`**: `wd3.myworkdaysite.com/robots.txt` answers 422 with a JSON error, so the site domain
  publishes none. On a tenant host (`nvidia.wd5.myworkdayjobs.com`, one tenant sampled) it names the
  tenant's own site with `Allow`, and disallows other sites, `/talentcommunity/` and `/refreshFacet/`;
  `/wday/` is not listed. A tenant may differ, so `/add-ats` Step 2.4 applies to a new tenant host.
- Hosts: `<tenant>.wd<N>.myworkdayjobs.com` carries the tenant in its first label and the site as the first
  path segment after an optional language (`en-US`). `wd<N>.myworkdaysite.com` carries
  `/recruiting/<tenant>/<site>`. The API is on the same host, under `/wday/cxs/<tenant>/<site>`.
- Facets: the search response's `facets` is a tree. The country facet's `facetParameter` holds "country"
  (`locationCountry` is what a tenant is expected to use); it may sit at the top or under a group such as
  `locationMainGroup`, so the reader searches every level. Its values are `{descriptor, id, count}`. The
  reader applies the ids whose descriptor says Saudi Arabia (English, `KSA` or Arabic) as
  `appliedFacets.<facet> = [ids]`. A career link's filters (`?<facet>=<id>`) are the same parameters, and a
  value is kept only as 32 hex digits.
- Paging: the first page states `total`; later pages are expected to state 0, so the reader keeps the first
  page's total and steps `offset` by the number of postings each page held, to the total or an empty page.
  `MAX_PAGES` (200 pages, 4,000 postings) caps a board. A pause of 250 ms goes before every request after
  the first of a read.
- A 404 on the first page is `board_not_found`. How a mistyped tenant or site answers (404 or 422) is not
  measured; any other failure is `fetch_error`.

Careers URLs `detect` accepts: `<tenant>.wd<N>.myworkdayjobs.com/[<lang>/]<site>[/job/...]` and
`wd<N>.myworkdaysite.com/[<lang>/]recruiting/<tenant>/<site>[/job/...]`, with no port. A bare host, a host
with no `wd<N>`, a language segment alone and a tenant host with no site are not detected. The board is
`<host>/<tenant>/<site>` (`wd3.myworkdaysite.com/yokogawa/yokogawa-career-site`), followed by `?<facet>=<id>&...`
for the link's filters. The ids `search` prints leave the filters out, and `detail` accepts only a board on a
Workday host.

Search response: `{ "total", "jobPostings": [...], "facets": [...] }`. Detail response:
`{ "jobPostingInfo": {...}, "hiringOrganization": {...} }`.

| Field | Used as |
|-------|---------|
| `externalPath` | the job's path; the part of its last segment after the last `_` is `job_id` (the requisition id, e.g. `R-100234`); a segment with no `_` is the id whole |
| `title` | `title` |
| `locationsText` | `location`; a role in several places shows only a count, "2 Locations" |
| `postedOn` | `date`: "Posted Today", "Posted Yesterday", "Posted N Days Ago" and "Posted 30+ Days Ago" counted back from the day of the read (UTC); null for any other text |
| `jobPostingInfo.startDate` (detail) | `date`, the real posting date |
| `jobPostingInfo.location`, `additionalLocations` (detail) | `location`, joined with `; ` |
| `jobPostingInfo.remoteType` (detail) | `remote` when it says remote; `(remote)` is added to the place |
| `jobPostingInfo.timeType` (detail) | `employment_type` (`Full time` becomes `full_time`, `Part time` becomes `part_time`) |
| `jobPostingInfo.jobDescription` (detail) | `description`, cleaned HTML |
| `jobPostingInfo.externalUrl` (detail) | `url` when it is on the portal's own host |
| `hiringOrganization.name` (detail) | `company` |

`url` on a search result is built: `https://<host>/<site><externalPath>` on a tenant host and
`https://<host>/recruiting/<tenant>/<site><externalPath>` on the site domain (inferred: the portal redirects
the path without a language segment). The detail endpoint needs the `externalPath`, which carries a place the
id does not: `detail` searches for the id (`searchText`), then reads the whole board if that finds nothing,
before it calls the job's endpoint.

## Breezy HR (`readers/breezy.ts`)

```
GET https://<company>.breezy.hr/json
GET https://<company>.breezy.hr/p/<posting id>
```

- The list is the JSON a Breezy career site serves at `/json`, the whole board in one request, with no
  description. Breezy's help pages document an embed widget, not this feed, so treat it as the career
  site's public data rather than a documented API.
- **Access (checked 2026-12-05):** `robots.txt` on a company host (`csi-global.breezy.hr`) disallows only
  `/css`, `/fonts`, `/stylesheets` and `/javascripts` for every agent. The career site links no terms of
  its own. Breezy's Terms of Service (`breezy.hr/policies/terms`) bar scraping, and access "by any means
  other than our publicly supported interfaces", for account holders and their users; they say nothing
  about visitors of a company's public career site.
- `detail` reads the board to find the posting (the list's fields), then its page, `/p/<id>` (the id
  alone is enough; the slug after it is optional). The description is the `description` of the page's
  `schema.org/JobPosting` JSON-LD block, else its `div.description`.
- An unknown company host answers 404. An unknown posting page redirects (302) to the board, which the
  reader reads as not found and never follows.

Careers URLs `detect` accepts: `<company>.breezy.hr[/...]`, with no port. Breezy's own hosts (`www`,
`app`, `api`, `help` and the like) and the bare domain are not detected. A company host on its own domain
is not detected.

Response: an array of postings.

| Field | Used as |
|-------|---------|
| `id` (hex) | `job_id` |
| `name` | `title` |
| `locations[]` (else `location`): `city` + `country.id` | `location`: each place as `City, Country` with the country's English name, joined with `; ` |
| `locations[].is_remote` + `remote_details.value` | ` (hybrid)` when every remote place says `hybrid`, else ` (remote)` and `remote`; `is_remote` is set for hybrid places too |
| `type.id` | `employment_type`: `fullTime`, `partTime`, `contract`, `temporary` (becomes `contract`), `freelance`; anything else `null` |
| `published_date` | `date` (the list's date; the page's JSON-LD `datePosted` can be older, from the first posting) |
| `url` | `url` |
| `company.name` | `company` |
| JobPosting JSON-LD `description` (page) | `description` |

## Recruitee (`readers/recruitee.ts`)

```
GET https://<company>.recruitee.com/api/offers/
GET https://<company>.recruitee.com/api/offers/<offer id>
```

- Recruitee's documented public Careers Site API: the whole site in one request, descriptions included.
- **Access (checked 2026-12-05):** `robots.txt` on a company host (`azmtalent.recruitee.com`) disallows only
  `/v/`. The career site links no terms of its own; Recruitee's terms (`recruitee.com/terms`) bind the
  subscribing company and say nothing about automated reading of a public career site.
- The list keeps offers published long ago (Saudi AZM's carried 2024 dates on 2026-12-05). The reader
  keeps `published_at` as the date, so `--jobage` drops them.
- A renamed company host redirects (302) to the new one; JSON requests follow it. An unknown host and an
  unknown offer answer 404 (`{"error":"Not Found"}`).
- A site on the company's own domain (`jobs.unifonic.com`, `careers.esportsfoundation.com`) serves the same
  API, and its offers' `careers_url` stay on that domain. The URL alone does not say it is Recruitee, so
  such a site is not detected; follow the company with its `<company>.recruitee.com` address.

Careers URLs `detect` accepts: `<company>.recruitee.com[/...]`, with no port. Recruitee's own hosts and
the bare domain are not detected.

Response: `{ "offers": [...] }`; the single offer is `{ "offer": {...} }`.

| Field | Used as |
|-------|---------|
| `id` (number) | `job_id` |
| `title` | `title` |
| `locations[]`: `city` + `country_code` (else `city` + `country_code`, else `location`) | `location`: each place as `City, Country` with the country's English name, joined with `; ` |
| `hybrid`, `remote`, `on_site` | ` (hybrid)`, ` (remote)` or ` (on-site)` appended, in that order of precedence; `remote` when remote |
| `employment_type_code` | `employment_type`: `fulltime_*` becomes `full_time`, `parttime_*` `part_time`, `freelance`, `contract` and `temporary` `contract`; anything else (`internship`) `null` |
| `published_at` | `date` |
| `careers_url` | `url` |
| `company_name` | `company` |
| `description` + `requirements` | `description`, in that order |
| `status` other than `published` | skipped |

`mailbox_email` (the offer's reply inbox) is never read.

## Teamtailor (`readers/teamtailor.ts`)

```
GET https://<company>.teamtailor.com/jobs.rss?offset=<n>
```

- The career site's public RSS feed, with each posting's text. A page holds at most **100** items. The
  feed ignores `page` but honours `offset`, so the reader reads `offset=0`, `100`, ... until a page holds
  fewer than 100 items, or brings none it has not seen (a feed that ignored the offset), capped at
  `MAX_PAGES`. Chalhoub Group's site read as 100 + 82 = 182 postings on 2026-12-05. The feed also takes
  `per_page`, and the site's `/jobs.json` (a JSON Feed with `next_url` paging and a `JobPosting` block per
  item) carries the employment type, but it has no hybrid or on-site mode; the RSS is read.
- **Access (checked 2026-12-05):** `robots.txt` on a company host (`samirgroup.teamtailor.com`) disallows
  `/app/`, `/messages/`, `/messenger/`, `/facebook/tab/` and `/jobs/internal/` for every agent, and states
  `Content-Signal: search=yes, ai-train=no, ai-input=yes`. Teamtailor's terms bind the subscribing company
  and its users; they say nothing about visitors reading a public career site.
- There is no single-posting feed: `detail` finds the posting in the feed.
- An unknown company host answers 404 with an HTML page.
- A site on the company's own domain (`careers.chalhoubgroup.com`, `jobs.qureos.com`) serves the same
  feed. The URL alone does not say it is Teamtailor, so such a site is not detected; follow the company with
  its `<company>.teamtailor.com` address where it has one (Chalhoub's does).

Careers URLs `detect` accepts: `<company>.teamtailor.com[/...]`, with no port. Teamtailor's own hosts and
the bare domain are not detected.

Response: RSS 2.0 with a `tt:` namespace for places.

| Field | Used as |
|-------|---------|
| `<link>`: the number in `/jobs/<number>-<slug>` | `job_id` |
| `<title>` | `title` |
| `<tt:location>`: `<tt:city>` + `<tt:country>` (else `<tt:name>`) | `location`, joined with `; ` |
| `<remoteStatus>` | `fully` appends ` (remote)` and sets `remote`; `hybrid` appends ` (hybrid)`; `onsite` appends ` (on-site)`; `none` and `temporary` add nothing |
| `<pubDate>` | `date`, the calendar date the RFC 822 value states |
| `<link>` | `url` |
| channel `<title>` | `company` |
| `<description>` (escaped HTML) | `description` |

There is no employment type in the feed: `employment_type` is `null`.

## Rippling (`readers/rippling.ts`)

```
GET https://api.rippling.com/platform/api/ats/v1/board/<board>/jobs
GET https://api.rippling.com/platform/api/ats/v1/board/<board>/jobs/<job uuid>
```

- The public board API behind Rippling's hosted job boards (`ats.rippling.com/<board>/jobs`). The list is
  the whole board in one request (Rippling's own board: 734 entries, 420 jobs on 2026-12-05) with no
  date, description, company or employment type; the job endpoint has them all.
- **Access (checked 2026-12-05):** `api.rippling.com` serves no `robots.txt` (404). `ats.rippling.com`'s
  disallows only `/internal/`; the reader never calls that host. The board page links Rippling's user terms
  (`app.rippling.com/legal/user`), which did not load for a plain fetch; no restriction on reading public
  boards was found.
- The list has one entry per job and place: the reader merges entries with one `uuid` into one posting.
- An unknown board answers 404 (`RESOURCE_NOT_FOUND`), and an unknown job 404.
- Rippling postings in `search` have `date: null`: they sort after dated ones and always pass `--jobage`.
  `detail` has the date.

Careers URLs `detect` accepts: `ats.rippling.com/[<lang>/]<board>[/jobs[/<uuid>]]` (a language is
`en-GB` and the like) and the list URL above, with no port.

| Field | Used as |
|-------|---------|
| `uuid` | `job_id` |
| `name` | `title` |
| `workLocation.label` (list), `workLocations[]` (job) | `location`, joined with `; `; Rippling writes the mode into it (`Remote (United Arab Emirates)`, `Hybrid (Singapore)`) |
| the places | `remote` when every place says remote |
| `employmentType.label` (job) | `employment_type`: `SALARIED_FT` and `HOURLY_FT` become `full_time`, `SALARIED_PT` and `HOURLY_PT` `part_time`, `CONTRACTOR` and `TEMPORARY` `contract` |
| `createdOn` (job) | `date` |
| `url` | `url` |
| `companyName` (job) | `company` |
| `description.company` + `description.role` (job) | `description`, in that order |

## Eightfold (`readers/eightfold.ts`)

```
GET https://<careers host>/api/pcsx/search?domain=<tenant domain>&query=[&location=<country>]&start=<n>&sort_by=timestamp
GET https://<careers host>/api/pcsx/position_details?position_id=<job_id>&domain=<tenant domain>
```

- The public JSON an Eightfold "PCS" career site's own page calls; no sign-in. The search pages 10 positions at a
  time, `data.count` is the total and `data.positions[]` the page. The older `/api/apply/v2/jobs` answered 403 ("Not
  authorized for PCSX") on the site checked.
- **`robots.txt`** on the site checked (2026-12-10) is `Disallow: /` with `Allow: /careers` and `Allow: /api/pcsx`,
  so both endpoints are allowed.
- With `--place`, a board bigger than its first page is searched again with `location=<country>`, the country among
  the places by its English name (one site: 90 roles instead of 1,126). A role open in many countries comes back when
  one of its offices is there: the company's report says `places: "country"`, and the first page's `data.count` is
  its `board_total`.

Careers URLs `detect` accepts: `https://<host>/careers[/...]?domain=<tenant domain>` with no port. A plain `/careers`
page says nothing of its vendor, so the `domain` parameter is required; a careers link without it is not detected
(the domain is in the page's own API calls; discovery does not read it yet). The board is `<host>/<tenant domain>`.

| Field | Used as |
|-------|---------|
| `id` | `job_id` (digits) |
| `name` | `title` |
| `locations[]` (or `location`) | `location`, joined with `; `; a leading country code (`SA - Dammam - Plant 2`, `IN Kolkata`) gets the country's name added; with `--place`, only the offices that name a place (all when none does) |
| `postedTs`, else `creationTs` (Unix seconds) | `date` |
| `workLocationOption` | `remote` when `remote`; a location that says remote also sets it |
| `jobDescription` (`position_details`) | `description`, cleaned HTML |

`url` is `https://<host>/careers/job/<id>`. The search carries no company name or employment type: `company` is `null`
unless the followed entry has a `name`, and `employment_type` is always `null`.

## Elevatus (`readers/elevatus.ts`)

```
GET https://<portal host>/jobs
GET https://<portal host>/_next/static/chunks/pages/_app-<hash>.js
GET https://<region>-core-api.elevatus.io/api/v1/jobs?category_uuid=&limit=20&page=<n>     (Accept-Company: <company uuid>)
GET https://<region>-core-api.elevatus.io/api/v1/jobs/uri?uri=<job_id>                     (Accept-Company: <company uuid>)
```

- The public JSON an Elevatus career portal's own page calls; no sign-in. The portal is a Next.js app whose jobs are
  cards with buttons and no links, so a page read finds no job on it. The API answers 406 "Accept-Company not found"
  without the company's id, which the page carries as `portalLayout.company_uuid.id` in its `__NEXT_DATA__`.
- The API host is per Elevatus region (`dammam-core-api.elevatus.io` on the portal checked, 2026-12-16); only the
  portal's `_app` script names it, so each read opens the jobs page (which also checks the company id) and that
  script, as a visitor's browser does. `core-api.elevatus.io` without a region does not resolve.
- Pages count from 0 (`page=0` answers `"page": 1`); `results.total` is the total and `results.jobs[]` the page. The
  reader steps `page` until it has read the total or a page brings nothing new.
- **`robots.txt`** (2026-12-16): the API host's is `User-agent: *` with an empty `Disallow`, and the portal host serves its
  404 page, not a robots file, which RFC 9309 reads as allowing.
- A closed job's `jobs/uri` answers 404 ("the job is no longer available").

Careers URLs `detect` accepts: `https://<host>/<any path>?company_uuid=<uuid>` with no port. The app's discovery
(ui/server/discover/ats.ts `matchPage`) builds it from a page that loads Elevatus's files and names its company. The
board is `<host>/<company uuid>`.

| Field | Used as |
|-------|---------|
| `uri` | `job_id`, and `url` (`https://<host>/jobs/<uri>`, the address the API's own `url` gives) |
| `title` | `title` |
| `location.name.en`, else `location.city`; `location.country` when it is text | `location` (none of the 6 live jobs had a country; 1 had no place at all) |
| `posted_at` (`2026-06-10 12:32:35`) | `date` |
| `end_schedule_date` | `closing_date`, when it starts with a date (all were `null` live) |
| `job_type[]` (`Full Time`) | `employment_type` |
| `description` + `requirements` | `description`, cleaned HTML, in that order |
| `portalLayout.company_uuid.name` (page) | `company` |

## Notes

- Greenhouse, Workable, Pinpoint, Lever, Ashby, Breezy, Recruitee and Rippling return the whole board in one
  request; SmartRecruiters, SuccessFactors, Oracle, Workday, Eightfold, Elevatus and Teamtailor page it. Without `--place` no
  server-side search, location or date parameter is in use and all filtering is client-side. With `--place`, Workday
  asks its place facets, and Oracle, SuccessFactors and Eightfold ask their location search for the places' country;
  the app still judges each posting by its place.
- 429 and 5xx are retried with exponential backoff and jitter, up to 6 times.
