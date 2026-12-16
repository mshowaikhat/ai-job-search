# telegram-cli

Reads job offers from public Telegram channels through their preview pages (`https://t.me/s/<channel>`).

**Authentication**: none. **Dependencies**: none (plain `bun` + `fetch`); `bun install` only pulls dev types.

| Command | Description |
|---------|-------------|
| `search --channels <names>` | Rows for the posts of the last `--jobage` days (default 7) |
| `detail <post link>` | One post's words, links and rows |

See `../SKILL.md` for the flags and the output, `../url-reference.md` for the markup.

## Layout

- `src/message.ts` - a preview page as `ChannelMessage`s (parsing only).
- `src/results.ts` - messages to result rows, with no network.
- `src/fetch.ts` - the requests: one a second at most, backoff on 429 and 5xx, short links followed.
- `src/commands/` - `search` (the window, and the older posts its "Updated" replies answer) and `detail`.

## Tests

`bun test` runs offline on made-up pages in `tests/fixtures/`. `bun run typecheck` checks the types.
