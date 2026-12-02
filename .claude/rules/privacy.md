# Profile files and git

The files listed in `ui/scripts/profile_paths.json` (CLAUDE.md, the job-application-assistant 01-07 files, `cv/main_example.tex`, the job-scraper `search-queries.md`) hold the user's personal data. Git is set to skip them, and a pre-commit check refuses any commit that includes them. The same check also refuses `profile/`, the job-search tracker and `seen_jobs.json`, database files, generated CVs and cover letters, and any added line holding the name from CLAUDE.md.

1. When `git pull`, `git merge` or a branch switch aborts with "commit your changes or stash them" and names a profile file, run `python ui/scripts/privacy.py update` instead.
   Failure example: `git pull upstream master` stops with "Your local changes to the following files would be overwritten by merge: CLAUDE.md". Committing CLAUDE.md or stashing it to get past the error is wrong. Running `python ui/scripts/privacy.py update` is right. It backs up the file, merges the new template into it, and protects it again.

2. Never run `git update-index --no-skip-worktree`, `git stash`, or `git checkout`/`git restore` over a profile file by hand.
   Failure example: running `git update-index --no-skip-worktree CLAUDE.md` to "fix" a hidden change, then `git checkout -- CLAUDE.md`, replaces the user's profile with the blank template. If `python ui/scripts/privacy.py check` reports a problem, run `python ui/scripts/privacy.py protect` and nothing else.
