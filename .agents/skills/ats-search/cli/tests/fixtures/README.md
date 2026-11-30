# ATS board fixtures

Real responses captured on 2026-11-30 (02:11 UTC) with `curl` and this CLI's
User-Agent, then trimmed to a few jobs each and re-serialised as indented JSON. Job
objects are otherwise unmodified; only whole jobs were left out. The captures carried no recruiter email addresses or phone
numbers (checked with an email and phone-number scan before saving).

| File | Request | Kept |
|------|---------|------|
| `greenhouse-tamara-jobs.json` | `GET https://boards-api.greenhouse.io/v1/boards/tamara/jobs?content=true` | 4 of 35 jobs: Riyadh, Riyadh + Dubai, Dubai, Cairo; `meta.total` set to 4 |
| `greenhouse-tamara-job.json` | `GET https://boards-api.greenhouse.io/v1/boards/tamara/jobs/5047640101` | whole response |
| `workable-foodics.json` | `GET https://apply.workable.com/api/v1/widget/accounts/foodics?details=true` | 3 of 31 jobs: Riyadh, remote from Amman, Abu Dhabi; account `name` and `description` kept |

SHA-256 of the untrimmed captures:

- Greenhouse list: `3904c7c786092759b45c16ea4658da00b579f138ad3853308c4fed32b6a59ca5`
- Greenhouse job: `cc46012ed184baaec9e2f5c91a02ee290543206e027f94ba408e7da8bf60c9ab`
- Workable account: `ed97d967d9718e7a68c4cd4b84354be60c73ccc7779d9ee6fbcc7967eb7b6c8d`

`tests/helpers.ts` serves these files over loopback. Its child-process fetch preload
accepts only the exact endpoint URLs above and throws on any other request, so the
tests make no network calls and never regenerate the fixtures.
