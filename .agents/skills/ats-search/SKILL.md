---
name: ats-search
version: 1.0.0
description: >
  Use this skill to read the careers pages of the companies the user follows, in
  Saudi Arabia (KSA) and the GCC, straight from their applicant tracking system
  (Greenhouse, Workable, SmartRecruiters, Pinpoint, Lever, Ashby, SAP SuccessFactors, Oracle Recruiting Cloud, Workday,
  Breezy HR, Recruitee, Teamtailor, Rippling, Eightfold, Elevatus). Invoke for open roles at a
  followed company, new postings on a company's own job board, or the full text
  of one of those postings. Trigger phrases: jobs at <company>, is <company> hiring, open roles
  at the companies I follow, company careers page, followed companies, Saudi
  jobs, Riyadh jobs, Jeddah jobs, وظائف, وظائف شاغرة, وظائف في الرياض, وظائف في
  السعودية, هل تقوم <الشركة> بالتوظيف, فرص عمل.
context: fork
allowed-tools: Bash(bun run .agents/skills/ats-search/cli/src/cli.ts *)
---

# ATS Search Skill

Reads the public job boards of the companies you follow, through each company's
applicant tracking system (ATS). One reader per ATS vendor lives in
`cli/src/readers/`; this version ships **Greenhouse**, **Workable**,
**SmartRecruiters**, **Pinpoint**, **Lever**, **Ashby**, **SAP SuccessFactors**, **Oracle Recruiting Cloud**, **Workday**,
**Breezy HR**, **Recruitee**, **Teamtailor**, **Rippling**, **Eightfold** and **Elevatus** career sites. No
authentication, no API key and **zero runtime dependencies**: it runs with `bun`.

Unlike a job-board search, this reads every posting a followed company publishes and
filters client-side, so a run costs one request per company, whatever the query
(SmartRecruiters: one per 100 postings; SuccessFactors: one per search results page;
Oracle: one per 200 postings; Workday: one per 20 postings, of the Saudi Arabia ones when the portal
has a country facet; Teamtailor: one per 100 postings; Eightfold: one per 10 postings; Elevatus: two for the portal, then one per 20 postings).

## ⚠️ SmartRecruiters: personal use only

SmartRecruiters documents its Posting API as public and it answers without credentials,
but `robots.txt` on `api.smartrecruiters.com` disallows every path for every crawler
except LinkedInBot. Read SmartRecruiters boards for your own job search only: follow a
few companies, keep runs occasional, and do not use this for bulk or commercial
collection. You are responsible for how you use it. To stop reading SmartRecruiters
entirely, remove its entries from `profile/followed_companies.json`.

## ⚠️ Breezy HR: personal use only

A Breezy career site serves its whole board as JSON at `/json`, and its `robots.txt` allows
that path, but Breezy documents only an embed widget, not this feed. Breezy's Terms of
Service bar scraping and access "by any means other than our publicly supported
interfaces" for its account holders; they say nothing about visitors of a public career
site. Read Breezy boards for your own job search only, under the same terms as
SmartRecruiters above: a few companies, occasional runs, no bulk or commercial collection.
You are responsible for how you use it. To stop reading Breezy entirely, remove its entries
from `profile/followed_companies.json`.

## Setup: the companies you follow

The CLI reads `profile/followed_companies.json`, relative to the directory it runs
from (the repo root, when `/scrape` runs it):

```json
[
  { "name": "Tamara", "aliases": ["تمارا"], "careers_url": "https://job-boards.eu.greenhouse.io/tamara" },
  { "name": "Foodics", "careers_url": "https://apply.workable.com/foodics/" },
  { "name": "Delivery Hero", "aliases": ["HungerStation", "هنقرستيشن"], "careers_url": "https://jobs.smartrecruiters.com/DeliveryHero" },
  { "name": "Tabby", "aliases": ["تابي"], "careers_url": "https://tabby.pinpointhq.com/" },
  { "name": "stc", "aliases": ["Saudi Telecom Company", "الاتصالات السعودية"], "careers_url": "https://careers.stc.com.sa/?company=stc" },
  { "name": "Mobily", "aliases": ["موبايلي"], "careers_url": "https://careers.mobily.com.sa/hcmUI/CandidateExperience/en/sites/CX_4002" },
  { "name": "Yokogawa", "careers_url": "https://wd3.myworkdaysite.com/recruiting/yokogawa/yokogawa-career-site" }
]
```

`careers_url` is the company's board on its ATS; the vendor and board are worked out
from it. A SuccessFactors career site sits on the company's own domain, so its URL
says which tenant it is with `?company=<id>`: the `ssoCompanyId` in the site's page
source (`stc` for stc, `saudibriti` for SAB). The CLI checks the id on every read and
names the right one when it is wrong. An Oracle Recruiting Cloud site's URL carries its
site number, `/hcmUI/CandidateExperience/en/sites/CX_<n>` (the `sitenumber` in the page
source). A Workday portal's URL is the page the company links, as it is: `<tenant>.wd<N>.myworkdayjobs.com/<site>`
or `wd<N>.myworkdaysite.com/recruiting/<tenant>/<site>`, with or without a language segment (`en-US`)
and a job path. Breezy HR, Recruitee and Teamtailor boards are the company's subdomain (`<company>.breezy.hr`,
`<company>.recruitee.com`, `<company>.teamtailor.com`), and a Rippling board is `ats.rippling.com/<board>/jobs`. Filters on the link (`?locationCountry=<id>`) are kept. `name` labels the company's postings; without it the vendor's own company
name is used. `aliases` is accepted and not used by the CLI yet. Copy
`cli/followed_companies.example.json` to start. `--companies <file>` reads another
file, and a repeated `--company <careers_url>` reads just those boards. An entry
`{ "name", "linkedin_only": true }` with no `careers_url` is a company the app follows on
LinkedIn alone; this CLI has no board for it and skips it.

## Commands

### Search the followed companies' postings

```bash
bun run .agents/skills/ats-search/cli/src/cli.ts search -q "<term>" [flags]
```

Query syntax: the term is one case-insensitive substring of the title, so word order counts with or without quotes; quotes are ignored; no OR.

Key flags:
- `--query <term>` / `-q <term>` — keep titles containing the term, in English or Arabic (Arabic diacritics, alef forms and ta marbuta are folded). Omit it, pass `""` or a bare `-q` to list every posting.
- `--location <text>` / `-l <text>` — keep postings whose location contains the text. **Default: postings in Saudi Arabia (or a Saudi city) or remote, and postings with no location.** `--location any` turns the filter off.
- `--jobage <days>` — posted within N days (client-side, on the posting's publish date; a posting with no date is kept).
- `--page <n>` — 1-indexed page of `--limit` results.
- `--limit <n>` / `-n <n>` — cap results emitted.
- `--format json|table|plain` — default `json`.
- `--companies <file>` / `--company <careers_url>` (repeatable) — see Setup.
- `--place <text>` (repeatable) — a place to ask the board itself for, the country among them. `meta.companies` then says per company how its board was read: `places: "asked"` (Workday: each place asked of the portal's place facets; every posting is in one of them), `"country"` (Oracle, SuccessFactors, Eightfold: the site's own location search asked for the places' country; it may answer jobs elsewhere, so judge each posting by its `location`) or `"whole"` (a reader that cannot filter, places that name no country, or a board that fits its first page). With `asked` or `country`, `board_total` is how many postings the whole board states, left out when the site states none: `count: 0` with a `board_total` above 0 is a board with none of its jobs in the places, not an empty one. A many-office posting (Oracle, Eightfold) keeps only the offices that name a place, all of them when none does. Without `--place` every reader behaves as before.

### Fetch one posting's full text

```bash
bun run .agents/skills/ats-search/cli/src/cli.ts detail <id> [--format json|plain]
```

`id` is the `id` field from `search` results, `<vendor>:<board>:<job_id>`, e.g.
`greenhouse:tamara:5047640101`; a SuccessFactors board is `<host>/<company id>`, as in
`successfactors:careers.stc.com.sa/stc:857465923`, and an Oracle board is `<host>/CX_<n>`, as in
`oracle:careers.mobily.com.sa/CX_4002:2105`; a Workday board is `<host>/<tenant>/<site>`, as in
`workday:wd3.myworkdaysite.com/yokogawa/yokogawa-career-site:R-100234`; an Eightfold board is `<host>/<tenant domain>`, as
in `eightfold:jobs.worley.com/worley.com:1133917376272`; an Elevatus board is `<host>/<company uuid>`, as in
`elevatus:careers.acme.example/0b8f6d2e-3c41-4a5b-9e7d-1f2a3b4c5d6e:senior-auditor-1784000002`. A URL is not accepted: a Workable job URL does not
always name its board.

## Usage examples

```bash
# Every open role at the followed companies, in Saudi Arabia or remote
bun run .agents/skills/ats-search/cli/src/cli.ts search --format table

# Engineering roles posted in the last 14 days
bun run .agents/skills/ats-search/cli/src/cli.ts search -q "engineer" --jobage 14 --format table

# Arabic title search
bun run .agents/skills/ats-search/cli/src/cli.ts search -q "محاسب" --format table

# Jeddah only
bun run .agents/skills/ats-search/cli/src/cli.ts search -q "sales" -l "Jeddah" --format table

# One company's board, every location
bun run .agents/skills/ats-search/cli/src/cli.ts search --company https://apply.workable.com/foodics/ --location any --format table

# HungerStation roles: they sit on Delivery Hero's SmartRecruiters board
bun run .agents/skills/ats-search/cli/src/cli.ts search --company https://jobs.smartrecruiters.com/DeliveryHero --format table

# stc's SuccessFactors career site
bun run .agents/skills/ats-search/cli/src/cli.ts search --company "https://careers.stc.com.sa/?company=stc" --format table

# Mobily's Oracle Recruiting Cloud site
bun run .agents/skills/ats-search/cli/src/cli.ts search --company "https://careers.mobily.com.sa/hcmUI/CandidateExperience/en/sites/CX_4002" --format table

# A Workday portal: its Saudi Arabia postings only, when the portal has a country facet
bun run .agents/skills/ats-search/cli/src/cli.ts search --company https://wd3.myworkdaysite.com/recruiting/yokogawa/yokogawa-career-site --format table

# Full text of one posting
bun run .agents/skills/ats-search/cli/src/cli.ts detail greenhouse:tamara:5047640101 --format plain
bun run .agents/skills/ats-search/cli/src/cli.ts detail successfactors:careers.stc.com.sa/stc:857465923 --format plain
```

## Output formats

| Format | Best for |
|--------|----------|
| `json` | Default — programmatic use, passing `id`s to `detail` |
| `table` | Quick human-readable scanning |
| `plain` | Reading a single posting's full text (`detail` command) |

Each search result has `id`, `title`, `company`, `location`, `date` (YYYY-MM-DD),
`url`, plus `vendor`, `job_id`, `remote`, `employment_type` (`full_time`,
`part_time`, `contract`, `freelance` or `null`) and `closing_date` (YYYY-MM-DD, the
last day to apply when the board states one, else `null`). `meta.companies` reports every
company read, with a `status`: `ok`, `no_reader` (no reader recognises its
`careers_url`), `board_not_found`, or `fetch_error`. A company is never dropped
silently; table and plain output list the non-`ok` ones as `!` lines.

All errors are written to **stderr** as `{ "error": "...", "code": "..." }` and the
process exits with code `1`. `detail` reports `NOT_FOUND` only when the
posting is not there (a 404, or the board no longer lists it); a refusal, a rate
limit or a redirect is `DETAIL_FAILED`, since the posting may still be open. A search exits 1 only when every board with a reader
failed to load.

## Notes

- Data comes from Greenhouse's public Job Board API, Workable's public careers widget,
  SmartRecruiters' public Posting API, Pinpoint's careers-site `postings.json` feed,
  Lever's public Postings API, Ashby's public job posting API, Breezy HR career sites' `/json` list
  and posting pages, Recruitee's public Careers Site API, Teamtailor career sites' jobs RSS feed,
  Rippling's public job board API, the
  REST resources behind Oracle Recruiting Cloud sites, the JSON search and job endpoints Workday's career
  pages call, and the HTML search and posting
  pages of SuccessFactors career sites (only paths their
  `robots.txt` allows); none needs credentials. See `url-reference.md`, and the
  SmartRecruiters warning above.
- Every followed company costs one request per search, except SmartRecruiters, which
  pages 100 postings per request (Delivery Hero: 9 requests for ~800 postings), and
  SuccessFactors, which pages its search results (stc: one request for 10 postings), and
  Oracle, which pages 200 postings per request (Oracle's own site: 15 requests and about a
  minute for ~2,900 postings, one of them in Saudi Arabia on 2026-11-30), and Workday, which pages
  20 postings per request with a quarter-second pause between requests, and Teamtailor, which pages its
  feed 100 postings per request (182 postings were 2 requests on 2026-12-05). Up
  to 4 boards are read at once. The CLI retries 429/5xx with exponential backoff.
- SuccessFactors search pages carry no description, company name or employment type:
  `detail` reads the posting page, `company` is the followed entry's `name`, and
  `employment_type` is `null`. A country code in the location's last part, in either case
  (`SA`, `Riyadh, SA`, `Manama, bh`), is printed as its name; a code before it is a state
  (`Adelaide, SA, AU` is South Australia). SAB's site (`careers.sab.com`) listed no open positions on
  2026-11-30, so it reads as `ok` with `count: 0`.
- Oracle Recruiting Cloud does not check the site number: an unknown one answers with the
  tenant's default postings, so copy `sitenumber` from the site's page source. The short
  public URL (`careers.mobily.com.sa/en/sites/opportunities`) names the site code, not the
  number, and is not detected. Oracle's own site lives on `careers.oracle.com`, but its
  REST resources answer only on `eeho.fa.us2.oraclecloud.com`, which its careers URL must
  name. List pages carry no description or employment type; `detail` reads both.
- Workday: a portal is read for its Saudi Arabia postings only. The first page is read as the portal
  lists it, its country facet is searched for a Saudi Arabia value (an Arabic descriptor too), and the
  read starts again with that value applied. A link that already picks a country
  (`?locationCountry=<id>`) is read as it is, so a followed Workday company outside Saudi Arabia can be
  followed through its own filtered link. A portal with no country facet is read whole, and the default
  location filter keeps the Saudi ones. A portal whose country facet has no Saudi Arabia value reads as
  `ok` with `count: 0`. Other filters on the link (`?jobFamilyGroup=<id>`, 32 hex digits) are kept;
  other query parameters are dropped. The list states each posting's age as text ("Posted 3 Days Ago"),
  which the reader turns into a date counted back from today ("Posted 30+ Days Ago" is read as 30 days);
  `detail` has the real date. A role in several places lists only "2 Locations" and `detail` names
  them. The list carries no description, company name or employment type: `detail` finds the job on the
  board by searching for its id (the requisition id, the part of the job's path after its last `_`),
  then reads the job's own endpoint, so it costs two requests, and more when the id search misses.
  This reader's tests run on hand-made responses in Workday's public shape, not on a live capture
  (see `url-reference.md`): read one real portal and check the count before relying on it.
  With `--place`, every value of the portal's place facets (location, country, city, state and the like, whatever the
  tenant labels them) that names one of the places is asked on its own, never two at once (two values together can
  answer nothing where each alone answers its jobs), and the answers are joined. A value adds up when its answer has
  the count its facet states, or, when it answers fewer, when the joined postings name it that often; when any value
  does not add up, the portal is read whole instead. A posting whose own place names none of the places ("2 Locations")
  takes the value it came back from as its place. A portal with no place facet, or one so small that asking each value
  costs more requests than reading it whole, is read whole.
- SmartRecruiters company identifiers are case-insensitive. An identifier that does not
  exist answers with an empty board, not a 404, so a typo shows as `ok` with `count: 0`.
  HungerStation has no SmartRecruiters company of its own: its Saudi postings are on
  Delivery Hero's board (`DeliveryHero`), which also carries every other Delivery Hero
  brand worldwide. The default location filter keeps the Saudi ones.
- SmartRecruiters' `location.remote` sets `remote` and appends `(remote)`, as Workable's
  `telecommuting` does. Its list pages carry no description, so `detail` calls the
  single-posting endpoint.
- Pinpoint's feed has no publish date: Pinpoint postings have `date: null`, sort after
  dated ones, and always pass `--jobage`. It has no company name either, so `company` is
  `null` unless the followed entry has a `name`. The feed lists a role once per location,
  so a role open in several remote countries shows as several postings.
- Greenhouse's `content` field is entity-escaped HTML; the reader decodes it once before
  stripping tags. Greenhouse has no employment type field, so it is always `null`.
- Workable's `telecommuting` flag sets `remote` and appends `(remote)` to the location.
  Remote postings pass the default location filter even when the office is outside
  Saudi Arabia (e.g. `Amman, Jordan (remote)`); check the posting for where remote
  applies.
- Lever and Ashby state each posting's work mode; the reader writes it after the place
  (`Riyadh, Saudi Arabia (on-site)`, `Dubai (hybrid)`, `Amman, Jordan (remote)`) and sets
  `remote` for remote ones. Neither API names the company, so `company` is `null` unless the
  followed entry has a `name`. Lever's `commitment` is free text the account writes
  ("Full-time", "Permanent", "Short Term"); only the clear ones become an `employment_type`.
  An EU Lever account (`jobs.eu.lever.co`) reads from the EU API, with `eu/<site>` as its board.
- Breezy HR, Recruitee and Teamtailor write the work mode after the place, as Lever and Ashby do
  (`Riyadh, Saudi Arabia (hybrid)`, `Karnataka, India (remote)`), and name the company. Breezy sets
  `is_remote` on hybrid places too; the reader reads the hybrid ones as hybrid, not remote. Breezy's list
  has no description, so `detail` reads the board and then the posting's page (two requests).
- Recruitee's list keeps offers published long ago (2024 dates on a live board); `--jobage` drops them by
  their publish date. A Recruitee or Teamtailor site on the company's own domain (`jobs.unifonic.com`,
  `careers.chalhoubgroup.com`) is not detected from its URL: follow the company's `<company>.recruitee.com`
  or `<company>.teamtailor.com` address instead.
- Teamtailor's feed holds 100 postings per request, and the reader pages on with `?offset=`. It has no
  employment type, so `employment_type` is `null`; `detail` finds the posting in the feed.
- Rippling's list lists a job once per place; the reader merges them into one posting with the places
  joined by `; `. The list has no date, company, employment type or description: Rippling postings in
  `search` have `date: null` (they sort last and always pass `--jobage`), and `detail` reads all four from
  the job endpoint.
- Eightfold career sites are read through the JSON their page calls (`/api/pcsx/search`, `/api/pcsx/position_details`).
  The careers URL must carry the tenant's `domain` parameter (`<host>/careers?domain=<tenant domain>`): a plain
  `/careers` page says nothing of its vendor. The search has no company name or employment type; `detail` reads the
  description. A site may write an office as `SA - Dammam - Plant 2`; the reader adds the country's name.
- Elevatus career portals are read through the JSON their page calls (`<region>-core-api.elevatus.io/api/v1/jobs`).
  The portal sits on the company's own host and its address says nothing of its vendor, so the careers URL carries the
  company's id from the page's data: `<host>/jobs?company_uuid=<uuid>` (the app finds it). Each read opens the portal's
  jobs page and its script first, for the API host; a page that names another company is a `fetch_error` naming the
  URL to follow. The list carries the whole text and no place filter; a job's place is its city, often with no country.
- Oracle, SuccessFactors and Eightfold with `--place`: the first page is read whole, which gives the board's total; a
  board that fits it is read whole, and a bigger one is searched again for the places' country (see `--place`).
- Adding a vendor: run `/add-ats`. It copies `cli/src/readers/_template.ts` to
  `cli/src/readers/<vendor>.ts` (a `Reader`: `vendor`, `detect`, `list`, optional `detail`,
  and `boardPattern` when its board ids are not plain slugs) and lists it in
  `cli/src/readers/index.ts`. Nothing else branches on vendor names.
- Not pre-approved for `/scrape`: this skill does not add itself to `.claude/settings.json`
  or `tools/security_guards.py` (both upstream files), so `/scrape` prompts on each call
  of this CLI. The `allowed-tools` line above covers turns that invoke this skill directly.
