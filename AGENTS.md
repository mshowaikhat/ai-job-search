---
framework_version: 1.0.2
---

# Agent Guidelines: AI Job Search

This workspace is structured to manage job search activities, scraper tools, CVs, cover letters, and interview preparation.

This copy is AI Job Search, Saudi edition, built on [AI Job Search](https://github.com/ai-job-search-dev/ai-job-search) by Mads Lorentzen. Besides the chat commands it has a local app in `ui/` for Windows, in English and Arabic. [.claude/rules/job-search-app.md](.claude/rules/job-search-app.md) says how to open it and where the real profile is. [README.md](README.md) credits the original and lists what this edition adds.

## Thin-Pointer Design (Single Source of Truth)

To prevent duplication and configuration drift across different AI agent frameworks (Claude Code, Google Antigravity, Codex, Cursor, Gemini CLI, etc.), this workspace uses a unified thin-pointer design. All agent runtimes should load the canonical specifications and candidate profiles from the files and directories below:

1. **Personal Candidate Profile:**
   - The candidate profile, contact details, education, and target preferences are defined in [CLAUDE.md](CLAUDE.md) and the individual profile methodology files under [.claude/skills/job-application-assistant/](.claude/skills/job-application-assistant/) (specifically `01-*.md` etc.). Those tracked files are placeholder templates: once `/setup` has run, the real profile is the copy of each under `profile/` (for example `profile/CLAUDE.md`), as [.claude/rules/job-search-app.md](.claude/rules/job-search-app.md) says.
2. **Canonical Workflow Specifications:**
   - The step-by-step instructions and triggers for tasks (setup, scrape, rank, apply, upskill, interview) are defined in the [.claude/](.claude/) directory (specifically under `.claude/skills/` and `.claude/commands/`).
   - Do not duplicate these rules or specifications. Treat `.claude/` files as the single source of truth.
   - OpenCode loads the profile, the commands and the subagents through [opencode.json](opencode.json) and [.opencode/agents/](.opencode/agents/), both generated from `.claude/` by `python tools/opencode_sync.py`.
3. **How to Talk to the User:**
   - Talk to beginners as [.claude/rules/beginner-users.md](.claude/rules/beginner-users.md) says. Claude Code loads every file in `.claude/rules/`, and OpenCode loads them through `opencode.json`'s `instructions`; any other runtime should read that file at the start of each conversation.
4. **Portal Search Skills:**
   - Job-portal search CLIs are installed under `.agents/skills/` in the portable Agent Skills format (with a `SKILL.md` per portal). `ats-search` (company careers pages) and `linkedin-search` ship with this edition; others are copied in from [community-portals](https://github.com/ai-job-search-dev/community-portals). Codex and Antigravity discover these automatically; the `/scrape` workflow in [.claude/skills/job-scraper/](.claude/skills/job-scraper/) orchestrates them.
5. **The App's Own Command:**
   - An agent changes what the local app holds (its followed companies, places, jobs and scores) only with `bun run app <verb>`, run in `ui/`, which calls the app's own code; [.claude/rules/job-search-app.md](.claude/rules/job-search-app.md) lists the verbs. Never edit `profile/jobs.db`, `profile/preferences.json` or `profile/followed_companies.json` by hand.
