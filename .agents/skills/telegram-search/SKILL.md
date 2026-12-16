---
name: telegram-search
version: 1.0.0
description: >
  Reads job offers that public Telegram channels post: internships, graduate
  development programmes (GDP), co-op, Tamheer and jobs, in Saudi Arabia or
  anywhere a channel covers. Use it when the user names a Telegram channel to
  read jobs from, or asks what a channel posted. Trigger phrases: jobs on
  Telegram, Telegram job channel, read this channel, what did the channel post,
  وظائف تيليجرام, قناة وظائف, فرص قناة التيليجرام, برامج الخريجين في تيليجرام.
context: fork
enabled: false  # the Saudi edition's refresh runs it for the channels in profile/preferences.json (telegram.channels); /scrape has no channel list to give it
allowed-tools: Bash(bun run .agents/skills/telegram-search/cli/src/cli.ts *)
---

# Telegram Search Skill

Reads the public preview page of a Telegram channel (`https://t.me/s/<channel>`) and turns its posts into job rows.
No login, no API key, **zero runtime dependencies**: it runs with just `bun`. It asks Telegram for one page a second
at most, and only the pages the window needs.

Only public **channels** have a preview page. A group, a private channel or a person's account has none: the CLI
names it as an error and reads the other channels.

## How a post becomes rows

- **One row per apply link.** A post that lists several roles, each with its own link, gives a row for each. The row's
  `url` is the apply link itself (tracking removed, a `lnkd.in` short link followed to where it leads), so a LinkedIn
  or job-board link gives the same job as the copy LinkedIn or the careers page lists. `id` is always `null` for the
  same reason.
- **Title and company** come from the caption's header line (`<kind> | <company>`) and the role line above each link:
  `Accounting - Internship Program`. "Career Opportunity" is left out of the title, since it says nothing.
- **No apply link** (apply by email, by a phone number): one row whose `url` is the post's own `t.me` link.
- **A picture with no words**: one row on the post's link with `missing: "picture"`; the picture is not read, only carried as `picture`.
- **Edited posts** are read as they read now, at every search inside the window.
- **"Updated" replies** give no row. The post they answer is read again, even when it is older than the window, and its
  row takes the reply's day.
- **Reposts and forwards** of the same link give one row, from the newest post.
- **Dropped, with a count in `meta.channels[].dropped`**: pinned-message rows (`service`), "Updated" replies (`ping`),
  offers whose registration is "SOON" with no way to apply (`soon`), bare links to another channel (`cross_channel`),
  empty posts (`empty`) and a link an earlier row already gave (`repeat`).

## Commands

### Search channels

```bash
bun run .agents/skills/telegram-search/cli/src/cli.ts search --channels <name[,name]> [flags]
```

Query syntax: `--query` keeps rows whose title or company holds every word; no phrases, no OR.

- `--channels <names>` / `-c` - **required.** Channel usernames, the part after `t.me/`, comma separated.
- `--jobage <days>` - posts from the last N days. Default `7`.
- `--query <words>` / `-q` - keep rows whose title or company holds every word.
- `--limit <n>` / `-n` - cap the rows printed.
- `--format json|table|plain` - default `json`.

There is no `--page`: the window decides how many pages are read (at most 10 a channel, 20 posts a page).

### Read one post

```bash
bun run .agents/skills/telegram-search/cli/src/cli.ts detail https://t.me/<channel>/<number> [--format json|plain]
```

Prints the post's words, links, date, whether it was edited, the post it answers or was forwarded from, and the rows
a search makes of it.

### Check a channel

```bash
bun run .agents/skills/telegram-search/cli/src/cli.ts check <channel> [--format json|plain]
```

Reads the newest posts (about 60) and reports facts: `status` (`not_public` for a group or a private channel, which
can never be read), posts read and how many are recent, languages, the jobs they give, how many have an apply link,
name a company or a role, pictures with no words, the posts that gave no job by reason, and 5 sample rows. The app's
`bun run app telegram add` and the Settings row run it before adding a channel.

## When a channel reads poorly

Channels write posts their own way. The caption is read in one place, `results.ts` `FORMATS`, tried in order; the
last one reads any post. To fit a new channel:

1. Run `check` and read the samples and the counts (many `kindOnly` rows, no company, few jobs for many posts).
2. Read the posts that gave no job or a poor title with `detail`.
3. Add a format (one function in `FORMATS`, before `plain`) or adjust one, without changing what the others read.
4. Save a made-up page shaped like the channel's own in `cli/tests/fixtures/` (no real names) and add a test.
5. Run `bun test` and `bun run typecheck` in `cli/`, then `check` again.

## Usage examples

```bash
# The last week of a channel
bun run .agents/skills/telegram-search/cli/src/cli.ts search --channels SampleGradJobs --format table

# Two channels, the last 30 days
bun run .agents/skills/telegram-search/cli/src/cli.ts search -c SampleGradJobs,SampleCoopJobs --jobage 30

# Only graduate programmes
bun run .agents/skills/telegram-search/cli/src/cli.ts search -c SampleGradJobs -q GDP --format plain

# One post
bun run .agents/skills/telegram-search/cli/src/cli.ts detail https://t.me/SampleGradJobs/2001 --format plain
```

## Output formats

| Format | Best for |
|--------|----------|
| `json` | Default: the app's refresh and other programs |
| `table` | Scanning the rows |
| `plain` | Reading rows with the post each came from |

JSON: `{ "meta": { "count", "page": 1, "channels": [{ "channel", "status", "error"?, "pages", "messages", "results", "dropped" }] }, "results": [{ "id": null, "title", "company", "location", "date", "url", "post", "missing", "picture" }] }`. `picture` is the post's first picture, `{ "url", "width", "height" }` (its shape as the page lays it out), or null. Its link expires within hours: save the file, never link to it.
`date` is the day posted (UTC), or the day of a later "Updated" reply. `location` is set only when the post has a
`Location:` line.

All errors go to **stderr** as `{ "error": "...", "code": "..." }` with exit code `1`. When every channel fails the
search exits `1`; when some fail, their `status` is `"error"` and the rest are printed.

## Notes

- The caption is the only text read. Captions are short, so rows carry no `description`: the app reads each apply
  link's page for the posting text, as for any job.
- Hidden markup and invisible characters are removed before any text is printed.
- See `url-reference.md` for the page's markup.
