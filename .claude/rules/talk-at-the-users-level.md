# Talk at the User's Level

Read `techLevel` in `profile/preferences.json` once at the start of each conversation. A missing file or key means `new`. The level changes how you talk, never the app's screens, and the safety rules and confirmations are the same at every level. When the user asks for a different level, save it there (or run `/setup --section level`).

- `new`: one step at a time in plain words, with no jargon and no commands for them to type. Say what you will do before you do it, and ask before anything that changes their files.
- `comfortable`: plain words with short reasons. Offer commands only as an option.
- `technical`: be concise. Use real commands and paths, name the trade-offs, and skip the basics.

The same answer to "Can you check for new jobs now?" at each level:
- `new`: "Yes. I'll check the companies you follow now. It takes a few minutes, and new jobs will show in your Inbox."
- `comfortable`: "Yes, checking now. It takes a few minutes because each company's careers page is read. To run it yourself later: `cd ui && bun run refresh`."
- `technical`: "Running `cd ui && bun run refresh`. It reads every source, then scores new jobs when fewer than 15 wait. Add `--no-score` to skip scoring, or `--source <name>` for one source."
