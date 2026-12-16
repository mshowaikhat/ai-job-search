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

## Lever and Ashby (JSON, hand-made)

Written by hand on 2026-12-02 in the shape of live responses from both APIs, for a made-up
company (`acme`, "Acme Sample"). No real company's postings are kept. Each carries one
Saudi on-site posting, one remote and one outside Saudi Arabia, plus hidden markup the
reader must drop; the Ashby board adds an unlisted job the reader must skip.

| File | Served for | What it covers |
|------|------------|----------------|
| `lever-acme.json` | `GET https://api.lever.co/v0/postings/acme?mode=json` (and the EU host) | 3 postings: Riyadh on-site, remote from Amman, Dubai + Jeddah hybrid |
| `lever-acme-job.json` | `GET https://api.lever.co/v0/postings/acme/<id>?mode=json` | the Riyadh posting alone |
| `ashby-acme.json` | `GET https://api.ashbyhq.com/posting-api/job-board/acme` | 4 jobs: Riyadh + Jeddah on-site, remote Middle East, Dubai hybrid intern, one unlisted |

## Breezy HR, Recruitee, Teamtailor and Rippling

Captured on 2026-12-05 between 17:47 and 17:48 UTC with `curl` and this CLI's User-Agent, then
trimmed by a script; JSON is re-serialised as indented JSON. Postings are otherwise unmodified; only
whole postings were left out, except where the table says so. None of the vendors puts a recruiter or
hiring manager in these responses, and the kept text has no personal email address or phone number
(checked with a scan before saving; the only addresses were Recruitee's per-offer reply inboxes,
blanked).

| File | Request | Kept |
|------|---------|------|
| `breezy-csi-global.json` | `GET https://csi-global.breezy.hr/json` | 3 of 23 postings: Riyadh, Makkah + Riyadh, Cairo |
| `breezy-faac-group.json` | `GET https://faac-group.breezy.hr/json` | 3 of 43 postings: Riyadh, remote in Karnataka, hybrid in France |
| `breezy-csi-global-job.html` | `GET https://csi-global.breezy.hr/p/da36110ddcec` | the page's `<title>`, both JSON-LD blocks (`WebSite`, `JobPosting`) and its `div.description`; the rest of the page dropped |
| `recruitee-azmtalent.json` | `GET https://azmtalent.recruitee.com/api/offers/` | 3 of 23 offers: Riyadh hybrid, Riyadh on-site, Amman; in each, `mailbox_email` blanked, `open_questions` and `translations` emptied |
| `recruitee-unifonic.json` | `GET https://unifonic.recruitee.com/api/offers/` | 2 of 12 offers: remote (Cairo + Amman), Riyadh part-time; the same fields changed |
| `recruitee-azmtalent-job.json` | `GET https://azmtalent.recruitee.com/api/offers/2805583` | the whole offer, the same fields changed |
| `teamtailor-supersub.rss` | `GET https://supersub.teamtailor.com/jobs.rss?offset=0` | 4 of 28 items: Jeddah + Riyadh hybrid, remote from Beirut, Riyadh, Dubai on-site |
| `rippling-fluidai-medical-careers.json` | `GET https://api.rippling.com/platform/api/ats/v1/board/fluidai-medical-careers/jobs` | 3 of 11 entries: two in Riyadh, one in Kitchener |
| `rippling-rippling.json` | `GET https://api.rippling.com/platform/api/ats/v1/board/rippling/jobs` | 3 of 734 entries: one job listed for two places, and one remote job |
| `rippling-fluidai-medical-careers-job.json` | `GET https://api.rippling.com/platform/api/ats/v1/board/fluidai-medical-careers/jobs/83033c4a-5bbe-4dec-b82f-7d49a50d88f6` | the whole job; the board's signed logo URL and its legal notice blanked |

SHA-256 of the untrimmed captures:

- Breezy CSI Global list: `d281b2054538a8e677c286473d28d111894f0aeddbabf0be417f0598cc975f81`
- Breezy FAAC list: `2db71dcc2492149b5f74ef7a71936bb61477444113c786637247e1c4a3dc4655`
- Breezy CSI Global posting page: `d604e15a18bce6daeef9e05cf8f606f9e5e0778ba8b70e8559b5abbb57222452`
- Recruitee Saudi AZM list: `4c1d703a0d72678902afdef9026736dc62137f422702af2ac86deac1551b1e61`
- Recruitee Unifonic list: `3d87098c7f5b420375dba95b0f44e92e5e0e936082b807ff275dac2912792b1b`
- Recruitee Saudi AZM offer: `a2adadeb5c31c758ddd10df4deff47ee851e161aef93d9c2ed4267f04f37ad9c`
- Teamtailor Supersub feed: `86ca4b13d80928e34b25c4b678b976ad125efeac311dbd748d75213060fa4206`
- Rippling FluidAI list: `343f9b0c92131cdd584d054bafb0f9ceea0520b596d4dd8a2732d9f7853fe48e`
- Rippling's own list: `df6ad048d771b509fb0c5bac97d5884adeebebfab61b1e03a67b0c38b4b0f3b5`
- Rippling FluidAI job: `e6260c826910041d7cbe8a0d6b8ee279d7a046577ea351ecc65d0ed73c728808`

`teamtailor-acme-page1.rss` (100 items) and `teamtailor-acme-page2.rss` (2 items) are hand-made, for a
made-up company (`acme`, "Acme Sample"), in the shape of the live feed. A real 100-item page is too large to
keep, and paging needs a full one. The first item carries hidden markup and escaped markup the reader must
handle. The tests also serve page 1 for `stuck.teamtailor.com` at both offsets, standing for a feed that
ignores the offset.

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

## Oracle Recruiting Cloud sites (JSON)

Captured on 2026-11-30 at 04:15 UTC with `curl` and this CLI's User-Agent, then trimmed by
a script and re-serialised as indented JSON. Requisitions are otherwise unmodified; only
whole requisitions were left out, and the Oracle pages' facet lists were emptied. The
captures name no recruiter or hiring manager (`ExternalContactName`, `ExternalContactEmail`
and `HiringManager` are `null`) and the kept text has no email address or phone number
(checked with a scan before saving).

| File | Request (`/hcmRestApi/resources/latest/...`) | Kept |
|------|---------|------|
| `oracle-mobily-search.json` | `GET https://careers.mobily.com.sa/.../recruitingCEJobRequisitions?onlyData=true&expand=requisitionList.secondaryLocations&finder=findReqs;siteNumber=CX_4002,limit=200,offset=0,sortBy=POSTING_DATES_DESC` | whole response: both postings (Riyadh, Saudi Arabia) and their facets |
| `oracle-mobily-job.json` | `GET https://careers.mobily.com.sa/.../recruitingCEJobRequisitionDetails?onlyData=true&expand=secondaryLocations&finder=ById;Id=%222105%22,siteNumber=CX_4002` | whole response |
| `oracle-oracle-search-page1.json` | `GET https://eeho.fa.us2.oraclecloud.com/.../recruitingCEJobRequisitions?...siteNumber=CX_45001,limit=200,offset=0,...` | 3 of 200: India, Seattle with a San Francisco secondary location, Dubai; `TotalJobsCount` set to 5 |
| `oracle-oracle-search-page2.json` | the same with `offset=200` | 2 of 200: Riyadh, United Arab Emirates; `TotalJobsCount` set to 5 and `Offset` to 3, and served for `offset=3`, so the two pages read as one 5-posting site |

SHA-256 of the untrimmed Oracle Recruiting Cloud captures:

- Mobily list: `f8fd57e6a37eb0fa33ca191da1fdd8ba559fcea8a7a456bbcb092c47cd5b335b`
- Mobily posting: `264f4467d3831bd9b2df12c4f068a948c86a97c1cec7a839d336ed9892171f81`
- Oracle page at offset 0: `4300d9d164bcdc3e949922bc91c135a341164e3712a0cfd0c9874748dcaa420c`
- Oracle page at offset 200: `9ab54708327b43f4e80ab1eab4b6a2162e0f6f04ddab704062927347e1dc1e13`

`tests/helpers.ts` serves these files over loopback. Its child-process fetch preload
accepts only the endpoint URLs it lists and throws on any other request, so the tests
make no network calls and never regenerate the fixtures.

## SuccessFactors without a stated total (derived)

`successfactors-nototal-page1.html`, `-page2.html` and `-page3.html` are the stc search pages above with the
`of <b>5</b>` part of the results label removed, and a third page with no result rows. They stand for a site whose label
the reader cannot read, served from `careers.nototal.example` in the tests.

## Workday career sites (JSON, hand-made)

Written by hand on 2026-12-04 in the shape of the public search and job responses (`jobPostings`,
`total`, a `facets` tree with a country facet under a group, `jobPostingInfo`). They were not captured
live: the sandbox refused a POST to the search endpoint. Every title, place, id and employer name is
made up, including under the Yokogawa tenant name, which only gives the URLs a realistic shape. The ids
in `facets` are invented 32-digit hex values. Replace these with captures once a live read is possible.

The Yokogawa board has 5 jobs, 3 of them in Saudi Arabia (Riyadh, Al Khobar plus another place, Jubail).
Its unfiltered read is 3 + 2 postings and the Saudi one 2 + 1. A later page states `total: 0`, as Workday
is expected to.

| File | Served for (`POST .../wday/cxs/<tenant>/<site>/jobs`, body `appliedFacets` / `offset` / `searchText`) | What it covers |
|------|---------|------|
| `workday-yokogawa-page1.json` | `{}` / 0 / `""`, and `{jobFamilyGroup}` / 0 | 3 of 5 jobs, total 5; facets with the country facet (Japan, Saudi Arabia, the Arabic Saudi Arabia value, Singapore) under `locationMainGroup` |
| `workday-yokogawa-page2.json` | `{}` / 3 | the other 2 jobs (Tokyo, Jubail), `total: 0` |
| `workday-yokogawa-saudi-page1.json` | the two Saudi ids / 0, and with `jobFamilyGroup` | 2 Saudi jobs, total 3; one of them lists "2 Locations" |
| `workday-yokogawa-saudi-page2.json` | the Saudi ids / 2 | the third Saudi job, `total: 0` |
| `workday-yokogawa-id-search.json`, `workday-yokogawa-id-search-none.json` | `searchText` `R-100234`, `R-999999` | the search `detail` makes for an id: one hit, none |
| `workday-yokogawa-job.json` | `GET .../wday/cxs/yokogawa/yokogawa-career-site/job/Riyadh/Instrumentation-Engineer_R-100234` | a job's detail: two places, `startDate`, `timeType`, an `externalUrl`, and a hidden paragraph the reader must drop |
| `workday-acme-page1.json` | tenant `acme`, no filter | 3 jobs (Dubai, Riyadh, Cairo) and a facet tree with no country facet |
| `workday-acme-uae-page1.json` | tenant `acme`, a UAE country id | 1 job (Dubai) |
| `workday-globex-page1.json` | tenant `globex`, no filter | 2 jobs (Tokyo, Singapore) and a country facet with no Saudi Arabia value |

## Eightfold (Worley)

Captured on 2026-12-10 with `curl` and this CLI's User-Agent, trimmed and re-serialised as indented JSON. Each
position's `locations` list was cut to its first entries plus one Saudi entry where it had one, and
`standardizedLocations` to three; the search pages' `filterDef`, `debug` and `savedSearchMetadata` were dropped and
`count` set to the positions kept. The job's description was cut to its first 1,500 characters. No email addresses
or phone numbers (scanned).

| File | Request | Kept |
|------|---------|------|
| `eightfold-worley-search-all.json` | `GET https://jobs.worley.com/api/pcsx/search?domain=worley.com&query=&start=0&sort_by=timestamp` | 3 of 1,126: Lima (Peru), Bogotá (Colombia), and a role whose places include a Saudi site |
| `eightfold-worley-search.json` | `GET https://jobs.worley.com/api/pcsx/search?domain=worley.com&query=&location=Saudi%20Arabia&start=0&sort_by=timestamp` | 2 of 90, both listing Saudi sites |
| `eightfold-worley-job.json` | `GET https://jobs.worley.com/api/pcsx/position_details?position_id=1133917376272&domain=worley.com` | the position's own fields only (`positionExtraDetails` and per-user fields dropped) |

SHA-256 of the untrimmed Eightfold captures:

- `eightfold-worley-search-all.json`: `a4a553ae5836782c2b2bd6a97e6c6bbf606ed41c85e8fc045c1a60ce005e9531`
- `eightfold-worley-search.json`: `31260dea6cf3db0ae93a4061b66ba1571d354bb00d5e26f2c397fa1ce4fd9efb`
- `eightfold-worley-job.json`: `cc567094c9cbfa90743f921ed031deb15533c6b198d3d76850525beddd493fab`

## Elevatus (made-up Acme Bank)

The shape of one live portal's responses (2026-12-16), with a made-up company, host, ids and job text; no live text
is kept. The page keeps the `__NEXT_DATA__` fields the reader reads and the script tags it looks through; the script
keeps the constants that name the API host, beside another Elevatus host it must not take. The jobs pages state a
`total` of 3 with 2 and 1 jobs, so one board is read across two pages.

| File | Request | Kept |
|------|---------|------|
| `elevatus-acme-portal.html` | `GET https://careers.acmebank.example/jobs` | the company id and name in `portalLayout.company_uuid`, four script tags |
| `elevatus-acme-app.js` | `GET https://careers.acmebank.example/_next/static/chunks/pages/_app-<hash>.js` | the API constants module |
| `elevatus-acme-jobs-page0.json` | `GET https://dammam-core-api.elevatus.io/api/v1/jobs?category_uuid=&limit=20&page=0` | 2 jobs: Jeddah (`location.name`), Riyadh (`location.city`, `job_type`) |
| `elevatus-acme-jobs-page1.json` | the same at `page=1` | 1 job with no place |
| `elevatus-acme-job.json` | `GET https://dammam-core-api.elevatus.io/api/v1/jobs/uri?uri=senior-auditor-1784000002` | the job's own response, with its extra per-candidate fields |
