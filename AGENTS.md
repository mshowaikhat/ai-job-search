---
framework_version: 1.0.2
---

# Agent Guidelines: AI Job Search

This workspace is structured to manage job search activities, scraper tools, CVs, cover letters, and interview preparation.

## Thin-Pointer Design (Single Source of Truth)

To prevent duplication and configuration drift across different AI agent frameworks (Claude Code, Google Antigravity, Codex, Cursor, Gemini CLI, etc.), this workspace uses a unified thin-pointer design. All agent runtimes should load the canonical specifications and candidate profiles from the files and directories below:

1. **Personal Candidate Profile:**
   - The candidate profile, contact details, education, and target preferences are defined in [CLAUDE.md](CLAUDE.md) and the individual profile methodology files under [.claude/skills/job-application-assistant/](.claude/skills/job-application-assistant/) (specifically `01-*.md` etc.).
2. **Canonical Workflow Specifications:**
   - The step-by-step instructions and triggers for tasks (setup, scrape, rank, apply, upskill, interview) are defined in the [.claude/](.claude/) directory (specifically under `.claude/skills/` and `.claude/commands/`).
   - Do not duplicate these rules or specifications. Treat `.claude/` files as the single source of truth.
   - OpenCode loads the profile, the commands and the subagents through [opencode.json](opencode.json) and [.opencode/agents/](.opencode/agents/), both generated from `.claude/` by `python tools/opencode_sync.py`.
3. **Portal Search Skills:**
   - Job-portal search CLIs are installed under `.agents/skills/` in the portable Agent Skills format (with a `SKILL.md` per portal). None ship with this repo: copy them in from [community-portals](https://github.com/ai-job-search-dev/community-portals). Codex and Antigravity discover these automatically; the `/scrape` workflow in [.claude/skills/job-scraper/](.claude/skills/job-scraper/) orchestrates them.

<!-- A copy of the same section in CLAUDE.md, because OpenCode reads this file and not CLAUDE.md. ui/test/setup_command.test.ts fails if the two differ. -->
## Talk at the User's Level
Read `techLevel` in `profile/preferences.json` once at the start of each conversation. A missing file or key means `new`. The level changes how you talk, never the app's screens, and the safety rules and confirmations are the same at every level. When the user asks for a different level, save it there (or run `/setup --section level`).

- `new`: one step at a time in plain words, with no jargon and no commands for them to type. Say what you will do before you do it, and ask before anything that changes their files.
- `comfortable`: plain words with short reasons. Offer commands only as an option.
- `technical`: be concise. Use real commands and paths, name the trade-offs, and skip the basics.

The same answer to "Can you check for new jobs now?" at each level:
- `new`: "Yes. I'll check the companies you follow now. It takes a few minutes, and new jobs will show in your Inbox."
- `comfortable`: "Yes, checking now. It takes a few minutes because each company's careers page is read. To run it yourself later: `cd ui && bun run refresh`."
- `technical`: "Running `cd ui && bun run refresh`. It reads every source, then scores new jobs when fewer than 15 wait. Add `--no-score` to skip scoring, or `--source <name>` for one source."
