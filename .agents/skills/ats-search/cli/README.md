# ats-search-cli

Reads the public job boards of the companies you follow, one reader per applicant
tracking system: Greenhouse, Workable, SmartRecruiters, Pinpoint, Lever, Ashby, SAP SuccessFactors, Oracle Recruiting
Cloud, Workday, Breezy HR, Recruitee, Teamtailor, Rippling, Eightfold and Elevatus. Zero runtime
dependencies; `bun install` only pulls dev types for `typecheck`.

```bash
bun install
bun run src/cli.ts search -q "engineer" --company https://job-boards.eu.greenhouse.io/tamara --format table
bun run src/cli.ts detail greenhouse:tamara:5047640101 --format plain
bun run test        # offline: saved responses in tests/fixtures, no network
bun run typecheck
```

Flags, output and the followed-companies file are documented in `../SKILL.md`;
endpoints and field mappings in `../url-reference.md`.

## Layout

- `src/cli.ts` — flag parsing and validation, command dispatch.
- `src/posting.ts` — the `Posting` record and the `Reader` interface every vendor implements.
- `src/readers/<vendor>.ts` — one reader per ATS: `detect(url)`, `list(board)`, optional `detail(board, id)`.
- `src/readers/index.ts` — the registry; the only place vendors are listed.
- `src/readers/_template.ts` — the commented skeleton `/add-ats` starts a new reader from; never registered.
- `src/companies.ts` — loads `profile/followed_companies.json`, `--companies` or `--company`.
- `src/commands/` — `search` (read every board, filter, render) and `detail`.
- `src/helpers.ts` — fetch with backoff, HTML hygiene copied from linkedin-search, Arabic-aware text folding.
