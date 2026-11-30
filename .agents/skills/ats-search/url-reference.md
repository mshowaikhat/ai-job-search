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

## Notes

- Greenhouse, Workable and Pinpoint return the whole board in one request;
  SmartRecruiters pages it. No server-side search, location or date parameter is in
  use. All filtering is client-side.
- 429 and 5xx are retried with exponential backoff and jitter, up to 6 times.
