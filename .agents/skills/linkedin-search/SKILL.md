---
name: linkedin-search
version: 1.0.0
description: >
  Use this skill whenever the user wants to search for jobs in any location or
  market, find job listings, or look up a specific job posting — in any country,
  city, or remotely. Invoke for open positions, vacancies, and hiring across any
  sector or role (software, data, design, marketing, finance, legal, operations,
  etc.). The location is always supplied explicitly by the user. Trigger phrases:
  find a job, job search, search for jobs, job openings, vacancies, hiring,
  positions open, remote jobs, "are there any X jobs in <place>", look up this
  job posting, LinkedIn jobs in Riyadh, Jeddah or Dammam, وظائف لينكدإن,
  وظائف في الرياض, وظائف في جدة, وظائف في الدمام.
context: fork
enabled: false  # LinkedIn's terms forbid automated access - ships opt-in; read "Personal use only" below before setting true
allowed-tools: Bash(bun run .agents/skills/linkedin-search/cli/src/cli.ts *)
---

# LinkedIn Search Skill

Search live job listings from LinkedIn's public job board for **any country/region**
(and remote). No authentication, no API key, and **zero runtime dependencies** — it runs
with just `bun`. The location is always passed explicitly, so the same skill works for a
forker in any market out of the box.

> This is a country-agnostic worked example of the repo's job-portal-skill pattern.
> LinkedIn's `jobs-guest` endpoints are global and the HTML parsing is country-independent;
> only the `--location` you pass changes per market.

> This folder is a copy of [`portals/global/linkedin-search` in community-portals](https://github.com/ai-job-search-dev/community-portals/tree/main/portals/global/linkedin-search),
> kept in this repo so that the app can run it. The README's LinkedIn section says why and what differs.

## ⚠️ Personal use only

This uses LinkedIn's public job pages; automated access is against LinkedIn's Terms of
Service ([User Agreement § 8.2](https://www.linkedin.com/legal/user-agreement)), so **keep
volume low and don't use it commercially or for bulk data collection.**
LinkedIn's `robots.txt` also disallows `/jobs-guest/`, the path this skill reads, for
every crawler. Run it on your own responsibility.

It ships off in two places, and each needs your own opt-in:
- `/scrape` skips it while `enabled: false` stays in the frontmatter above.
- The Saudi edition's refresh (`bun run refresh` in `ui/`) runs it only when
  `profile/preferences.json` has `"linkedin": { "enabled": true }`. It then searches
  Riyadh, Jeddah and Dammam (`linkedin.locations`, with `linkedin.keywords` if set),
  10 cards a request and at most 5 pages a search, one request at a time. It also
  searches each followed company: by its LinkedIn id (`company`, then `search --company-id`)
  in Saudi Arabia when its `linkedin_url` is in `profile/followed_companies.json`, else by
  name, keeping only cards whose company matches the company's name or an alias there;
  set `"followedCompanies": false` to skip that.

## When to use this skill

- Search for job openings in a given location (any country/city) or remotely
- Filter by recency (posted today / last 7 / 14 / 30 days) or workplace type (remote/hybrid/onsite)
- Get the full description of a specific job listing

## Commands

### Search job listings

```bash
bun run .agents/skills/linkedin-search/cli/src/cli.ts search --location "<place>" [flags]
```

Query syntax: phrase quoting not honoured; OR not verified.

Key flags:
- `--location <text>` / `-l <text>` — **required.** A LinkedIn place string, e.g. `"Mumbai, Maharashtra, India"`, `"Berlin, Germany"`, `"London, United Kingdom"`, or `"Remote"`.
- `--query <text>` / `-q <text>` — keyword search (title, skill, role). Recommended.
- `--jobage <days>` — posted within N days: `1`, `7`, `14`, `30`. Omit for all postings.
- `--jobage-minutes <n>` — posted within N minutes (sub-day precision, e.g. `30`). Conflicts with `--jobage` — pass only one.
- `--remote <mode>` — `remote`, `hybrid`, or `onsite` (workplace-type filter).
- `--page <n>` — page number (1-indexed, 10 results per page).
- `--limit <n>` / `-n <n>` — cap total results emitted (client-side).
- `--format json|table|plain` — default `json`.

### Fetch full job detail

```bash
bun run .agents/skills/linkedin-search/cli/src/cli.ts detail <id|url> [--format json|plain]
```

`id` is the job ID from `search` results (e.g. `4426311357`). You may also pass a full
LinkedIn `jobs/view/...` URL or a `urn:li:jobPosting:...` URN. Returns the full description,
seniority, employment type, job function, and industries, and the top card's own words for
when it was posted (`posted`, "3 days ago") and how many applied (`applicants`). `workMode`
is set only when the page's criteria list states one; the guest page usually does not. The page
is requested in English whatever the visitor's country.

## Usage examples

```bash
# Data engineer roles in Bengaluru, last 30 days
bun run .agents/skills/linkedin-search/cli/src/cli.ts search -q "data engineer" -l "Bengaluru, Karnataka, India" --jobage 30 --format table

# Product manager roles in Berlin, remote
bun run .agents/skills/linkedin-search/cli/src/cli.ts search -q "product manager" -l "Berlin, Germany" --remote remote --format table

# Data analyst roles in Riyadh, last 7 days
bun run .agents/skills/linkedin-search/cli/src/cli.ts search -q "data analyst" -l "Riyadh, Saudi Arabia" --jobage 7 --format table

# Any role, fully remote
bun run .agents/skills/linkedin-search/cli/src/cli.ts search -q "paralegal" -l "Remote" --format table

# Engineer roles, remote, posted in the last 30 minutes
bun run .agents/skills/linkedin-search/cli/src/cli.ts search -q "engineer" -l "Remote" --jobage-minutes 30 --format table

# Full details for a specific job
bun run .agents/skills/linkedin-search/cli/src/cli.ts detail 4426311357 --format plain
```

## Output formats

| Format | Best for |
|--------|----------|
| `json` | Default — programmatic use, passing IDs to `detail` |
| `table` | Quick human-readable scanning |
| `plain` | Reading a single job's full detail (`detail` command) |

All errors are written to **stderr** as `{ "error": "...", "code": "..." }` and the process exits with code `1`.

## Notes

- Data is from LinkedIn's public `jobs-guest` endpoints — no credentials required.
- Page size is fixed at 10 results per page.
- LinkedIn may rate-limit; the CLI retries 429/5xx with exponential backoff. Keep volume low (see ToS note above).
- Job IDs are numeric (e.g. `4426311357`) — pass them as-is to `detail`.
