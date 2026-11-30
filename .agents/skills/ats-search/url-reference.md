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

## Notes

- Both vendors return the whole board in one request; there is no server-side search,
  location or date parameter in use. All filtering is client-side.
- 429 and 5xx are retried with exponential backoff and jitter, up to 6 times.
