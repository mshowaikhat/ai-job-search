# ATS board fixtures

Real responses captured on 2026-11-30 with `curl` and this CLI's User-Agent
(Greenhouse and Workable at 02:11 UTC, SmartRecruiters and Pinpoint at 02:34 UTC), then
trimmed to a few jobs each and re-serialised as indented JSON. Job objects are otherwise
unmodified; only whole jobs were left out, except where the table says so. The captures
carried no recruiter email addresses or phone numbers (checked with an email and
phone-number scan before saving).

| File | Request | Kept |
|------|---------|------|
| `greenhouse-tamara-jobs.json` | `GET https://boards-api.greenhouse.io/v1/boards/tamara/jobs?content=true` | 4 of 35 jobs: Riyadh, Riyadh + Dubai, Dubai, Cairo; `meta.total` set to 4 |
| `greenhouse-tamara-job.json` | `GET https://boards-api.greenhouse.io/v1/boards/tamara/jobs/5047640101` | whole response |
| `workable-foodics.json` | `GET https://apply.workable.com/api/v1/widget/accounts/foodics?details=true` | 3 of 31 jobs: Riyadh, remote from Amman, Abu Dhabi; account `name` and `description` kept |
| `smartrecruiters-deliveryhero-page1.json` | `GET https://api.smartrecruiters.com/v1/companies/DeliveryHero/postings?limit=100&offset=0` | 3 of 100 postings: Barcelona, Riyadh, remote from Vienna; `totalFound` set to 5 |
| `smartrecruiters-deliveryhero-page2.json` | `GET https://api.smartrecruiters.com/v1/companies/DeliveryHero/postings?limit=100&offset=100` | 2 of 100 postings: Singapore, Jeddah; `totalFound` set to 5 and `offset` to 3, and served for `offset=3`, so the two pages read as one 5-posting board |
| `smartrecruiters-deliveryhero-job.json` | `GET https://api.smartrecruiters.com/v1/companies/DeliveryHero/postings/744000163825005` | whole response (its `creator` is already blank) |
| `pinpoint-tabby.json` | `GET https://tabby.pinpointhq.com/postings.json` | 3 of 57 postings: Riyadh, remote from Belgrade, Dubai; `reporting_to` (the hiring manager's name) blanked |

SHA-256 of the untrimmed captures:

- Greenhouse list: `3904c7c786092759b45c16ea4658da00b579f138ad3853308c4fed32b6a59ca5`
- Greenhouse job: `cc46012ed184baaec9e2f5c91a02ee290543206e027f94ba408e7da8bf60c9ab`
- Workable account: `ed97d967d9718e7a68c4cd4b84354be60c73ccc7779d9ee6fbcc7967eb7b6c8d`
- SmartRecruiters page at offset 0: `f10fca54ae540935f7061c8497def9a3de601558311de51855842fbc3e7d524b`
- SmartRecruiters page at offset 100: `88838d9a1bbf83adc519994c80bea32bf120a177b9e23417e9d107e1bba75f00`
- SmartRecruiters posting: `95f737201477c349e50b63e644de2196653684b4324159870cf224fd8bce0140`
- Pinpoint feed: `b783f3c8eb73dfd3443d13f4f64058f01ed235bf8b9b097c734494a49d730926`

`tests/helpers.ts` serves these files over loopback. Its child-process fetch preload
accepts only the endpoint URLs it lists and throws on any other request, so the tests
make no network calls and never regenerate the fixtures.
