# UI foundation notes

For anyone building a screen in `ui/src`. The Inbox (`src/inbox/`) is the worked example: read it before starting.
Run `bun run shots -- --state inbox --viewport 1707` to see it, and `bun run lint` before you commit.

## The look in one paragraph

Desktop only. Plain paper with solid panels on it, a still dithered landscape behind them, and almost no colour:
text in three tones, one accent for "unread", ink for the selected thing and the one main action of a view, and a small green or slate fit mark beside a scored
job. Hierarchy comes from size and tight tracking, never from bold: weights are 400 and 500 only. Words are plain
and short. No separator dots between facts, no visible keyboard hints, no monospace.

## Theme

`<html data-theme="neutral|linen" data-mode="light|dark" dir lang>`. `src/lib/theme.ts` owns it: `useLook()`,
`setTheme()`, `setMode()`; both are kept in localStorage, and `?theme=`, `?mode=`, `?lang=` in the address win for
one visit. `index.html` sets the attributes before first paint. The light/dark button is in the bar; the theme,
light or dark, and the language are rows of the Settings screen (`src/settings/Settings.tsx`, `LookRows`).

## Tokens (`src/styles/tokens.css`)

Every colour, duration and curve is a token. A literal anywhere else fails stylelint or `scripts/lint_ui.ts`.

| Kind | Names |
|---|---|
| Surfaces | `--bg` (page), `--card` (panels), `--popover` (menus, dialogs) |
| Text | `--fg`, `--fg-2` (reading text), `--muted` (secondary), `--faint` (icons and marks only, 3:1) |
| Lines and fills | `--line`, `--line-strong`, `--edge` (a control's boundary, 3:1), `--fill` (hover), `--fill-2` (highlight) |
| Ink | `--primary` with `--on-primary` (selected row, primary button, toast, tooltip), `--fill-on-primary` |
| Meaning | `--accent` (unread dot), `--accent-text` (accent as words), `--danger` (errors, always with words), `--fit-strong`, `--fit-good`, `--fit-moderate` (fit marks only; each has an `-on-primary` twin for the selected row) |
| Type | `--text-label` 12.5, `-meta` 13, `-small` 13.5, `-ui` 14, `-reason` 14.5, `-body` 15, `-prose` 16, `-lead` 17, `-heading` 22, `-head` 30, `-title` 46, `-score` 60; `--track-*` |
| Space | `--bar-h` 56, `--frame-pad` 20, `--frame-gap` 16, `--panel-pad` 40 (32 on a laptop), `--row-inset` 20 |
| Shape | `--radius-small` 4, `--radius-control` 6, `--radius-panel` 8; controls are 36 tall, small ones 32 |
| Motion | `--ease-out` (enter, exit), `--ease-in-out` (travel), `--ease-hover` (colour); `--dur-press` 120, `--dur-fast` 150, `--dur-base` 200, `--dur-slide` 260, `--dur-slow` 280; `--shift`, `--stagger`, `--press-scale`, `--pop-scale` (menus, tooltips, dialogs start this small) |

Sizes are `calc(px * var(--fs))`: Arabic runs 7% larger on a taller line, so use the tokens, not raw px, for text.
The same roles exist as Tailwind utilities (`bg-card`, `text-muted`, `border-line`, `rounded-panel`,
`shadow-panel`, `text-meta`); Tailwind's own palette is switched off. `bun scripts/contrast.ts --all` prints the
contrast of every pair; add a pair there when you put two tokens together in a new way.

Reduced motion is handled in the tokens: `--shift`, the press scales and the pop scales go to nothing, so keyframes written with
`var(--shift)` become fades. Write movement with those tokens and you get it for free. Spinners and skeleton pulses
stop.

## Frame, panels, scrolling (`src/ui/Frame.tsx`, `Scroll.tsx`)

Every screen is `<Frame scene="..." cols="...">` holding `<Panel>`s: the same 20px margins and 16px gaps under the
bar on every screen. The window never scrolls; put long content in `<Scroll>` inside a panel (thin themed bar, shown
on hover or while moving, never chained to another pane). All text sits on a panel or in the bar. To show scenery,
leave a grid column empty and put `<OpenSpace />` in it; if text must sit on the bare page, mark its box
`data-art-clear`.

## Art (`src/art/`)

`<Art scene="inbox|tracker|companies|preferences" />` is drawn by `Frame` from the screen's `scene` in
`src/screens.ts` (Settings has none). One still frame, rendered in a worker, cached, re-drawn on resize or a theme
change, mirrored in Arabic; its sun or moon sits inside the `<OpenSpace />`. Inks are tokens in
`src/styles/art.css`. Preview all four at `/art-preview.html` under `bun run dev`. The canvas is at `z-index: -1`,
so never give `body` or a full-page wrapper a background.

## Primitives (`src/ui/`, classes in `src/styles/ui.css`)

| Need | Use |
|---|---|
| Button | `<Button variant="primary|outline" size="md|sm" icon busy busyLabel>`; `busyLabel` keeps the width fixed while it works |
| Icon alone | `<IconButton icon label>` (label is the accessible name and the tooltip) |
| Link as a button | `<TextLink href icon>`; inline link: `className="link"` |
| "..." menu | `<ActionMenu label actions>` (ui-sdk Menu) |
| Button that asks one more thing | `<MenuButton actions>`: words and a caret, opens a short list of choices ("Close", then how it ended) |
| A day | `<DayPicker value label onChange>` (`src/tracker/DayPicker.tsx`, ui-sdk calendar, styled by `.calendar` in `tracker.css`); for a popover with more in it, `<Month />` and `useCalendarLocale()` from the same file (Settings' Pause). Never a native date input |
| List beside its open item | `useListKeys(order, selected, onPick)` for the arrow keys; `glide(box, change)` (`src/tracker/motion.ts`) so rows a change moved travel to their new place; `leaveRow` for one that leaves |
| Motion from script | Durations through `ms("--dur-...")` in `src/inbox/motion.ts`, never `parseFloat` on a token: the built page writes `150ms` as `.15s` |
| Tooltip | `<Tip label>` |
| Toast | `toast({ title, what, icon, actions })`: one at a time, 9 s, pauses on hover; put `<ToastSlot />` in a panel to show it there. Every action that removes or moves something offers Undo here |
| Dialog | `<Modal open onOpenChange title closeLabel>` |
| Form | `<Field label htmlFor hint error>` around an `<input className="input">`; `<Switch>`; `<Segmented>` (one of a few); `<Select>` (one of many, with `search` for a long list); `<Choices>` (any number of a few); `<Words>` (a list a person adds to and removes from) |
| Settings | `<Section title>` of `<Row label hint save>` (`src/ui/Sheet.tsx`, `styles/sheet.css`): name, control, and a place of its own for the Saved mark. `const [save, run] = useSave()` and `run(promise)` drive the mark. A sentence that changes with the choice is a `<Note shown options>`, which keeps the room of its longest sentence, and the word beside a switch is `<OnOff on>`, as wide as the wider word. Nothing on a row may move when it saves |
| Empty, error, loading | `<State title body tone>` with the next step as its buttons; `<Skeleton>`. An empty state must offer an action that changes it, never a pointer to another empty screen |
| Icons | `<Icon name>` (Phosphor light). Add a name to `scripts/icons.ts`, then `bun run icons`. Directional icons flip in Arabic through the `MIRRORED` set in `Icon.tsx` |
| Fit | `<FitMark fit>` with its word (`fit.*` messages): five bands, each its own shape, and a quiet colour on the mark for the top three (green, softer green, slate). Never colour a row, a word or the score number with them |

`ui-sdk` supplies behaviour (menu, tooltip, dialog, switch, segmented, select); its parts are styled by the classes above
through `data-highlighted`, `data-checked`, `data-starting-style` and `data-ending-style`.

## Words (`src/messages/`)

One file per screen and language: `en/<screen>.ts` and `ar/<screen>.ts`, merged in `index.ts`. The Arabic file is
typed by the English one, so a missing key fails the type check. Add your words to your screen's two files only;
shared words (Undo, Try again, errors) are in `shell.ts`. `const { t, count, lang } = useLang()`: `t(key, vars)`
fills `{name}`; `count(key, n)` picks a plural form from one string split by `|` (English `one|other`, Arabic
`zero|one|two|few|many|other`). ESLint refuses text written straight into JSX.

Numbers and dates go through `src/lib/format.ts` (Western digits and the Gregorian calendar in both languages).
Layout uses logical properties only. Posting and user text gets `dir="auto"`, names inside sentences `<bdi>`, and a
Latin string on the Arabic page `lang="en"` so it keeps Latin spacing (`langOf` in `inbox/List.tsx`).

## Data (`src/lib/api.ts`)

Reads are TanStack queries; one event stream (`connectLive`) refetches what changed, so nothing polls. For an
instant action, patch the query cache first, then call the server, and on failure toast and invalidate (see
`moveOut` in `inbox/Inbox.tsx`). Settings and preferences go through `useSettings()` (`src/lib/settings.ts`), which
lays a change over the stored settings until its save answers, so a refetch in between cannot put a control back. `useNow()` ticks relative times. `navigate()` and `onLinkClick()` in
`src/lib/nav.ts` move between screens without a reload and keep `?lang`, `?theme`, `?mode`.

Work that takes longer than a moment is a background task (`POST /api/tasks`). `begin(client, start)` and
`useTasks()` in `src/lib/tasks.ts` start one and read them all; show it in place from the task, not from
local state, so it is still there when the person comes back to the screen. A failed task says what happened and
what to do next, and stays until it is dismissed (`dismiss`, `useDismissed`). See `src/companies/model.ts`.

## Checks

`bun run lint` (types, ESLint, stylelint, `lint_ui`, contrast), `bun test`, and `bun run shots -- --changed <base>`,
which shoots only the states your change reaches and skips what already passed (into `ui/.shots/`; `--plan` says
which and why first; see the flags at the top of `scripts/shots.ts`). Never run the whole set to confirm a fix. A
change to the screenshot tool's own machinery (how a shot is taken, planned or recorded) reaches no state: its tests
prove it, and the summary's `exempt:` line names what was left out that way. Add your screen's states to `STATES` in
`scripts/shots.ts` and its made-up data to `scripts/scenarios.ts`.
