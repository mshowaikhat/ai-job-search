# The AI Job Search app

This copy is AI Job Search, the Saudi edition. Besides the chat commands it has a local app that finds, filters and scores jobs. Its screens are Inbox, Tracker, Companies, Preferences and Settings, and its button that looks for jobs is "Find new jobs". On the Arabic page they are الوارد، المتابعة، الشركات، التفضيلات and الإعدادات, and the button is «ابحث عن وظائف جديدة». Name them as the user's page does.
Failure example: answering in Arabic "افتح Preferences" for a user whose page is in Arabic. Right: «افتح التفضيلات».

1. When the user asks to open or start AI Job Search, or "the app", run this from the repo root and pass on the address it prints:
   `powershell -NoProfile -ExecutionPolicy Bypass -File ui/scripts/start.ps1`
   It starts the app if it is not running and opens it in the browser. Off Windows, run `cd ui && bun run serve` and give the address it prints. If `profile/setup.json` is missing or has no `completedAt`, say that `/setup` comes first.
   Failure example: answering "open AI Job Search" by running `/scrape`, or by searching the web for a site of that name, is wrong. The app is on this computer.

2. The app reads `profile/preferences.json` and `profile/followed_companies.json`. To change what they hold, run `/setup --section <name>` or point the user to the app's Preferences, Settings or Companies screen. Never edit them by hand.
   Failure example: the user says "also look in Jeddah" and you edit `profile/preferences.json` with a text edit. Right: `/setup --section places`, which checks the answer with the app's own rules.

3. The user's real profile is the copy under `profile/`: `profile/CLAUDE.md`, `profile/.claude/skills/job-application-assistant/01-candidate-profile.md` and so on for every path in `ui/scripts/profile_overlay.json`. The files at those paths outside `profile/` are placeholder templates. Claude Code swaps the copy in by a hook when you read or edit one of those paths. A runtime without that hook, such as OpenCode, must read and edit the copy under `profile/` itself whenever it exists.
   Failure example: in OpenCode, reading `CLAUDE.md` and addressing the user as `[YOUR_NAME]`, or writing their details into the tracked `CLAUDE.md`. Right: read `profile/CLAUDE.md`.
