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

## SuccessFactors career sites (HTML)

Captured on 2026-11-30 at 02:53 UTC with `curl` and this CLI's User-Agent, then trimmed
by a script that keeps verbatim slices of each page inside a minimal
`<html><head>…</head><body>…</body></html>` shell: the `<title>`, the canonical link
(posting page), the `j2w.init({...})` settings block that carries `ssoCompanyId`, and the
parts listed below. Everything else (navigation, cookie banner, footer, scripts, styles)
was left out. The kept slices were scanned for email addresses and phone numbers (none
outside the site's own `emailRegEx` setting) and carry no recruiter names.

| File | Request | Kept |
|------|---------|------|
| `successfactors-stc-search-page1.html` | `GET https://careers.stc.com.sa/search/?q=&locationsearch=&locale=en_US&startrow=0` | rows 1-3 of 10 `tr.data-row`; the pagination label rewritten to `Results 1 – 3 of 5` |
| `successfactors-stc-search-page2.html` | the same request | rows 4-5 of 10; label rewritten to `Results 4 – 5 of 5`, and served for `startrow=3`, so the two pages read as one 5-posting board |
| `successfactors-stc-job.html` | `GET https://careers.stc.com.sa/job/-/857465923/` | the whole `div.jobDisplayShell` (the `schema.org/JobPosting` block) |
| `successfactors-sab-search.html` | `GET https://careers.sab.com/search/?q=&locationsearch=&locale=en_US&startrow=0` | the whole `div#content`, which says there are no open positions |

SHA-256 of the untrimmed SuccessFactors captures:

- stc search page: `ad878328303f5c0816f3e79dd5e2abdfc9edf2156674576a17ac7f506b7fa45a`
- stc posting page: `afe4b78aef445ce6084d98d42afe7299b820bc2fbdc0cf4632391ea107b7d066`
- SAB search page: `ed253d5a4ce85ed47e07b067b6c885b311c787e4642900be687c35dc4359ab51`

SHA-256 of the untrimmed JSON captures:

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
