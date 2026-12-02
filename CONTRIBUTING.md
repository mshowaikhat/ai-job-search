# Contributing

Thanks for thinking about a contribution. This is AI Job Search, Saudi edition. It is built on [AI Job Search](https://github.com/ai-job-search-dev/ai-job-search) by Mads Lorentzen, so a change can belong here, in the original, or in community-portals. Read this first. It will save you effort.

## Where a change goes

| Your change | Send it to |
|---|---|
| The app in `ui/`, `install.ps1`, `/setup`, the privacy check, Arabic or right-to-left pages, Saudi employers and graduate programs, `ats-search`, `/add-ats` | This repository |
| A market-neutral improvement to a chat command that exists in the original (`/apply`, `/rank`, `/interview`, `/outcome`, the LaTeX templates, the posting guard) | The original first, at [ai-job-search-dev/ai-job-search](https://github.com/ai-job-search-dev/ai-job-search). Read its CONTRIBUTING.md before you open anything there. This edition keeps those files close to the original so that its fixes can be brought in. A fix that only matters here, for example a wording change for Saudi users, goes here |
| A job board for a market other than Saudi Arabia | [community-portals](https://github.com/ai-job-search-dev/community-portals) |
| A security problem | Privately, as [SECURITY.md](SECURITY.md) says |

[.github/SUPPORT.md](.github/SUPPORT.md) lists the same split for bug reports. If you cannot tell where something goes, open an issue here and ask.

## What gets merged here

- **Bug fixes with the failing case shown.** Say how to reproduce it, on the real path and not on an input you built by hand. A test that fails before your fix and passes after it is the best proof.
- **Improvements for people searching in Saudi Arabia.** Employers whose careers sites `ats-search` cannot read yet, graduate program and Tamheer handling, Arabic wording and right-to-left layout, and the setup questions.
- **Documentation that closes a real gap**, or corrects something that is no longer true.

## What does not get merged

- **Personal data.** Never commit your profile, CV, tracker, job database or application documents. A check refuses them (see below).
- **A second copy of the workflow for another AI runtime.** The markdown files under `.claude/` are the specs. OpenCode reads them through `opencode.json`, which `python tools/opencode_sync.py` generates from them. A hand-kept copy drifts.
- **Kitchen-sink changes.** One concern per pull request. A change that bundles unrelated things will be asked to split.
- **Code that reads a source whose terms forbid it, on by default.** `linkedin-search` is the example. It ships off and the user opts in. See the README's LinkedIn section.

## Before you open a pull request

Run these. The Python lines are what CI runs. CI does not run the app's tests yet, so run the last line yourself if you touch `ui/`.

```bash
python -m pip install pyyaml
python tools/lint_skills.py
python tools/security_guards.py
python -m pip install pytest openpyxl
python -m pytest tests -q
cd ui && bun install --frozen-lockfile --ignore-scripts && bun run lint && bun test
```

Put Python tool tests in `tests/` and app tests in `ui/test/`. Python tests may be written as pytest functions or as `unittest` classes, and CI runs both with pytest. Portal CLI tests live with the portal, under `.agents/skills/<name>/cli/tests`.

For a change to the app's screens, take the pictures again with the commands in the README's showcase section, and look at the Arabic page as well as the English one.

If you change a LaTeX template, both must compile (`lualatex` for the CV, `xelatex` for the cover letter) and keep their page counts. CI compiles the examples.

## Commits and the pull request title

Use [Conventional Commits](https://www.conventionalcommits.org/): `type(scope): subject`, for example `fix(setup): ask for the city before the job type`. CI checks the pull request title with commitizen (`.cz.toml`). Use `feat` for a new capability, `fix` for a bug, `docs`, `test`, `ci`, `refactor` and `chore` as they fit.

Keep your personal data out of the pull request, the commit messages and the screenshots. The pre-commit check that `install.ps1` installs refuses a commit that holds your profile files, the tracker, `profile/`, database files, generated CVs and cover letters, or a line with the name from your profile. If it stops you, read what it says. Do not turn it off.

## Credit

A change that includes your actual code gets a `Co-authored-by` trailer. A change written from your report or observation names you in the commit message. Both happen without being asked.

## A fork is public

A GitHub fork of this repository is always public. If you fork to contribute, work in the fork the way you would on any public repository, and never commit anything from your own job search. When you open a pull request, check the "base repository" dropdown so that it points at this repository, not at the original project.
