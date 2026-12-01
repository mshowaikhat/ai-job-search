// The screenshot lever every UI PR runs: builds the UI, serves it with the Hono app, and drives headless
// agent-browser over every screen and scenario in src/screens.ts, in both languages, themes and widths.
// Each page gets the computed-style scan (scripts/shots_scan.ts), axe-core, and a console-error check.
//
//   bun scripts/shots.ts [--tag <pr>] [--skip-build]
//
// Screenshots land in ui/.shots/. Exits 1 on any problem; the last line printed is the summary.
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { systemRunner, type Runner } from "../server/fetch/ladder.ts";
import { readApplications } from "../server/tracker.ts";
import { ar } from "../src/messages/ar.ts";
import { en } from "../src/messages/en.ts";
import { formatDate, formatTime, pluralForm } from "../src/lib/format.ts";
import { FIXTURE_NEXT_RUN } from "./fixture_workspace.ts";
import { SCREENS } from "../src/screens.ts";
import { mediaEmulator, type MediaEmulator } from "./cdp_media.ts";
import { serveScenarios, type RefreshBreak } from "./scenarios.ts";
import { scanPage, type ScanProblem } from "./shots_scan.ts";
import { CONTENT } from "../src/components/NoiseArt.tsx";

const UI_DIR = join(import.meta.dir, "..");
export const SHOTS_DIR = join(UI_DIR, ".shots");
const LANGS = ["en", "ar"] as const;
const THEMES = ["light", "dark"] as const;
const VIEWPORTS = [
  { width: 1440, height: 900 },
  // A half-screen snapped window: the narrowest the desktop app is designed for.
  { width: 720, height: 900 },
] as const;
const TIMEOUT_MS = 60_000;
// The screen whose "Add a company" button opens the one sheet. Besides its scenarios it is shot with its suggestions
// listed, with a card's menu open, with the sheet open, and scrolled under the bars with long names; the Inbox is shot
// while a check runs, and Companies with that check's source popover open over its cards.
const SHEET_SCREEN = "companies";
const EXTRA_SHOTS = [
  "companies-normal-suggested", "flow-company-menu", "flow-sheet-companies", "companies-large-scrolled", "flow-refresh-inbox", "flow-refresh-popover",
  "inbox-large-scrolled", "flow-skip-sheet", "flow-scoring-running", "flow-scoring-not-chosen",
  // The job's posting translated, back to the original, translating, failed and with no AI chosen; a "Same job?" card
  // and the list after it was answered.
  "flow-translate-done", "flow-translate-original", "flow-translate-running", "flow-translate-failed", "flow-translate-not-chosen", "flow-same-job", "flow-same-job-answered",
  // Settings: a save under way, a save that failed, an update running and one that failed, and the models a runtime
  // lists with its free ones marked, and scoring with nothing chosen.
  "flow-settings-not-chosen", "flow-settings-saving", "flow-settings-save-failed", "flow-settings-update-running", "flow-settings-update-failed", "flow-settings-models",
  // Scheduled checks paused until a day, and resumed with a check looking further back started from Settings.
  "flow-settings-paused", "flow-settings-look-back",
  // Mark all seen in the Inbox, and every screen at the largest text size.
  "flow-inbox-marked", "flow-text-larger-inbox", "flow-text-larger-tracker", "flow-text-larger-companies", "flow-text-larger-less", "flow-text-larger-settings",
  // "Less of this": the turned-down rules opened, a rule being edited, the Inbox nudge, and the states before any rule
  // (skips waiting with an AI chosen or not, proposing under way, proposing failed).
  "less-normal-rejected", "flow-less-edit", "flow-less-nudge", "flow-less-ready", "flow-less-not-chosen", "flow-less-proposing", "flow-less-failed",
  "tracker-large-scrolled", "flow-tracker-drag", "flow-tracker-keyboard", "flow-tracker-end", "flow-tracker-end-picked", "flow-tracker-menu",
  // The Refresh list under stress (DESIGN: break it): one company, sixty with long names in both scripts, every read
  // failing, a second check started from the open list, and no network.
  "flow-refresh-one", "flow-refresh-sixty", "flow-refresh-failed", "flow-refresh-failed-jobs", "flow-refresh-restart", "flow-refresh-offline",
];
const SKIP_JS = `JSON.stringify({ submit: !!document.querySelector("[data-action=skip-submit]")?.matches("[data-disabled], :disabled"), presentation: document.querySelector("[data-slot=dialog-content]")?.dataset.presentation })`;
const SCORING_JS = `JSON.stringify({ state: document.querySelector("[data-slot=scoring-status]")?.dataset.state ?? null, text: document.querySelector("[data-slot=scoring-status]")?.textContent ?? "" })`;
// The Tracker board: the first card of a column, and the middle of a column's drop area, in viewport px.
const CARD_IN = (stage: string) => `[data-slot="board-column"][data-stage="${stage}"] [data-slot="board-card"]`;
const BOX_JS = (selector: string, scroll = true) => `JSON.stringify((() => { const e = document.querySelector('${selector}'); if (${scroll}) e.scrollIntoView({ block: "center" }); const r = e.getBoundingClientRect();
  return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), key: e.dataset.key ?? null, top: Math.round(r.top) }; })())`;
// A filled button just pressed, still under the pointer, beside the reason it gave: drawn at full strength in the
// accent or its deeper hover, never faded, so it never reads as disabled next to the reason (taste review).
const LIT_JS = (selector: string) => `JSON.stringify((() => { const b = document.querySelector('${selector}'); if (!b) return false; const cs = getComputedStyle(b);
  const probe = (v) => { const i = document.createElement("i"); i.style.color = "var(" + v + ")"; document.body.append(i); const c = getComputedStyle(i).color; i.remove(); return c; };
  return cs.opacity === "1" && [probe("--color-accent-solid"), probe("--color-accent-hover")].includes(cs.backgroundColor); })())`;
const SLEEP_JS = (ms: number) => `new Promise((r) => setTimeout(r, ${ms})).then(() => '1')`;
// Two frames first: a transition that an opening dialog is about to start is not in getAnimations() until then.
// A working refresh icon turns for as long as the check runs, so endless animations are not waited on.
const SETTLED_JS = "new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))).then(() => document.fonts.ready).then(() => Promise.all(document.getAnimations().filter((a) => a.effect?.getTiming().iterations !== Infinity).map((a) => a.finished.catch(() => 0)))).then(() => '1')";
// [horizontal centre offset, vertical centre offset, gap below] of the open dialog, in px.
const PLACED_JS = `JSON.stringify((() => { const d = document.querySelector("[data-slot=dialog-content]"); const r = d.getBoundingClientRect();
  return { presentation: d.dataset.presentation, width: Math.round(r.width), offset: [Math.round(r.left + r.width / 2 - innerWidth / 2), Math.round(r.top + r.height / 2 - innerHeight / 2), Math.round(innerHeight - r.bottom)] }; })())`;
// What is on top at the middle of the floating bar while the sheet is open: the scrim, or what shows through.
const SCRIM_JS = `JSON.stringify((() => { const r = document.querySelector("nav[data-surface=bar]").getBoundingClientRect();
  const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
  return top?.closest(".dialog-backdrop, [data-slot=dialog-content]") ? "scrim" : (top?.tagName.toLowerCase() ?? "nothing") + "." + String(top?.className ?? "").slice(0, 40); })())`;
// Section links only: a status fact that links somewhere (data-action) is not a section.
const LAYOUT_JS = `JSON.stringify(Object.fromEntries([["tabs", "nav"], ["top", "header"]].map(([k, root]) =>
  [k, [...document.querySelectorAll(root + " a[href]:not([data-action])")].filter((a) => a.getClientRects().length).map((a) => a.getAttribute("href"))])))`;
// The controls that name a language, by their label or by a language's own name. Only Settings may have any.
const LANGUAGE_JS = `JSON.stringify([...document.querySelectorAll("a[href], button, select, input, [role=radio], [role=radiogroup], [role=combobox], [role=tab], [role=menuitem]")]
  .filter((e) => e.getClientRects().length && /English|العربية|Language|اللغة/i.test((e.getAttribute("aria-label") ?? "") + " " + (e.textContent ?? "")))
  .map((e) => e.tagName.toLowerCase() + ' "' + ((e.getAttribute("aria-label") ?? e.textContent) || "").trim().slice(0, 30) + '"'))`;
// Refresh is one button in the bar on every screen, in every state, at every width (DESIGN, owner 2026-12-01). It
// keeps at least a 36px target (DESIGN: desktop controls 36 to 40px), never wears the selected tab's fill, and never names the next check: that lives in Settings.
const STATUS_JS = `JSON.stringify((() => {
  const shown = [...document.querySelectorAll("[data-slot=refresh-status]")].filter((e) => e.getClientRects().length);
  const b = document.querySelector('nav [data-action="refresh"]');
  const tab = document.querySelector("nav a[aria-current=page]");
  const r = b?.getBoundingClientRect();
  return { count: shown.length, inBar: shown.every((e) => e.closest("[data-surface=bar]") !== null), button: !!b, height: r ? Math.round(r.height) : 0,
    width: r ? Math.round(r.width) : 0, likeTab: !!b && !!tab && getComputedStyle(b).backgroundColor === getComputedStyle(tab).backgroundColor && getComputedStyle(b).backgroundColor !== "rgba(0, 0, 0, 0)",
    name: b?.getAttribute("aria-label") ?? "", nextInBar: document.querySelectorAll("nav [data-fact=next]").length, nextInPage: document.querySelectorAll("main [data-fact=next]").length,
    last: shown.some((e) => e.querySelector("[data-fact=last]")),
    remembered: (() => { try { return !!JSON.parse(localStorage.getItem("lastStatus") ?? "null")?.lastRun; } catch { return false; } })() }; })())`;
// The posting body's lines start on the pane's edge on their own start side, where the facts' box ends on that side:
// the page's start edge for a posting in the page's language, the other edge for one in the other language (taste
// reviews, 2026-12-01: never a gutter before an English posting in an Arabic pane). Only reading text keeps a
// measure, so the facts above it may run wider.
const POSTING_JS = `JSON.stringify((() => { const body = document.querySelector("[data-slot=posting-body]"); const facts = document.querySelector("[data-slot=job-detail] dl");
  if (!body || !body.getClientRects().length || !facts) return null; const b = body.getBoundingClientRect(); const f = facts.getBoundingClientRect();
  const rtl = getComputedStyle(body).direction === "rtl"; return { body: Math.round(rtl ? b.right : b.left), facts: Math.round(rtl ? f.right : f.left), wider: f.width > b.width + 1 }; })())`;
// At the one-pane width every row's band word sits on its title's first line, at that line's inline end, so the eye
// meets the band with the title it scores (taste review: on the third line it sat across the row from its title).
const BAND_JS = `JSON.stringify((() => { const rtl = document.documentElement.dir === "rtl"; const off = [];
  for (const row of document.querySelectorAll("li[data-job] [data-row-button]")) { const band = [...row.querySelectorAll("[data-band]")].find((e) => e.getClientRects().length); const title = row.querySelector("[data-slot=row-title]");
    if (!band || !title) continue; const b = band.getBoundingClientRect(); const first = title.getClientRects()[0]; const r = row.getBoundingClientRect(); const pad = parseFloat(getComputedStyle(row).paddingInlineEnd);
    const g = document.createRange(); g.selectNodeContents(title); const line = g.getClientRects()[0] ?? first;
    const end = Math.round(rtl ? b.left - (r.left + pad) : r.right - pad - b.right); const mid = (b.top + b.bottom) / 2;
    if (mid < line.top || mid > line.bottom || Math.abs(end) > 2) off.push(title.textContent.slice(0, 30) + " (" + Math.round(mid - (line.top + line.bottom) / 2) + "px off the title's first line, " + end + "px from the end)"); }
  return off; })())`;
// The Inbox's status line: what scoring and "Less of this" say share one line over the list, with text actions only (no
// outlined button), none of whose words the facts beside them already say (taste review: "2 rules to review" beside
// Review, and a lone Score 2 jobs button, stacked 130px tall). Null when there is nothing to say.
const INBOX_LINE_JS = `JSON.stringify((() => { const lines = [...document.querySelectorAll("[data-slot=inbox-line]")].filter((e) => e.getClientRects().length);
  if (!lines.length) return null; const line = lines[0]; const actions = [...line.querySelectorAll("a[href], button")].filter((e) => e.getClientRects().length);
  const PARTS = "[data-slot=new-line], [data-slot=scoring-status], [data-slot=less-line]";
  const fact = [...line.querySelectorAll(PARTS)].map((p) => [...p.childNodes].filter((n) => !actions.some((a) => a === n || a.contains(n))).map((n) => n.textContent).join(" ")).join(" ").toLowerCase();
  // The smallest gap between two facts on one row, in px: about three times the gap inside a fact, so each fact and its
  // action read as one pair (taste review: 33px between pairs and 16px inside ran them together). A fact never breaks
  // across rows: with three facts the line may take a second row, each fact whole on its own (tall: the tallest fact).
  const parts = [...line.querySelectorAll(PARTS)].map((p) => p.getBoundingClientRect()).filter((r) => r.width);
  const rtl = document.documentElement.dir === "rtl"; const gaps = parts.slice(1).map((p, i) => [parts[i], p]).filter(([a, b]) => Math.abs(a.top - b.top) < 4).map(([a, b]) => Math.round(rtl ? a.left - b.right : b.left - a.right));
  const between = gaps.length ? Math.min(...gaps) : null;
  // One layout always: facts inline in a row, a fact starting a new row only when it would not fit after the one before
  // (release review: stacked one a row in some shots, inline in others). early: facts that wrapped with room to spare.
  const cs = getComputedStyle(line); const box = line.getBoundingClientRect(); const inner = box.width - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
  const used = (p) => (rtl ? box.right - parseFloat(cs.paddingRight) - p.left : p.right - box.left - parseFloat(cs.paddingLeft));
  const early = parts.slice(1).filter((p, i) => p.top > parts[i].top + 4 && used(parts[i]) + 48 + p.width <= inner).length;
  return { lines: lines.length, parts: line.querySelectorAll(PARTS).length, inline: cs.flexDirection === "row", early, height: Math.round(line.getBoundingClientRect().height), tall: Math.round(Math.max(0, ...parts.map((p) => p.height))), between,
    outlined: actions.filter((a) => parseFloat(getComputedStyle(a).borderTopWidth) > 0 && getComputedStyle(a).borderTopStyle !== "none").map((a) => a.textContent.trim()),
    repeated: actions.map((a) => a.textContent.trim().toLowerCase()).filter((w) => w && fact.includes(w)) }; })())`;
type InboxLine = { lines: number; parts: number; inline: boolean; early: number; height: number; tall: number; between: number | null; outlined: string[]; repeated: string[] } | null;
// The posting body: no line keeps a plain-text list marker, and its line height follows the language it is written
// in, whatever the page's (DESIGN §7: Latin 1.5 to 1.6, Arabic 1.7 and up; taste review: an English posting in an
// Arabic page stepped 31px a line).
const POSTING_LOOK_JS = `JSON.stringify((() => { const body = document.querySelector("[data-slot=posting-body]"); if (!body || !body.getClientRects().length) return null;
  const marked = [...body.querySelectorAll("p, li")].flatMap((e) => e.textContent.split("\\n")).filter((l) => /^\\s*[-*\\u2022]\\s/.test(l)).length;
  const cs = getComputedStyle(body); return { lang: body.lang, ratio: Math.round((parseFloat(cs.lineHeight) / parseFloat(cs.fontSize)) * 100) / 100, marked, lists: body.querySelectorAll("ul li").length }; })())`;
type PostingLook = { lang: string; ratio: number; marked: number; lists: number } | null;
// Suggested companies: every name readable (whole, or when longer than two lines, both lines shown before its ellipsis,
// never one), sector and city on one line inside the card,
// and one height per row (taste review: "Kingdom Adva…", and sector and city wrapping in some cards only).
const SUGGEST_JS = `JSON.stringify((() => { const cards = [...document.querySelectorAll("[data-slot=suggestion]")].filter((e) => e.getClientRects().length); const rows = new Map(); const cut = []; const wrapped = [];
  for (const c of cards) { const r = c.getBoundingClientRect(); const k = Math.round(r.top); rows.set(k, [...(rows.get(k) ?? []), Math.round(r.height)]);
    const name = c.querySelector("[id$=-name]"); if (name && name.scrollHeight > name.clientHeight + 1 && name.clientHeight < 1.9 * parseFloat(getComputedStyle(name).lineHeight)) cut.push(name.textContent.slice(0, 30));
    const s = c.querySelector("[data-slot=sector]"); if (s) { const sr = s.getBoundingClientRect(); const lh = parseFloat(getComputedStyle(s).lineHeight); const inner = c.getBoundingClientRect();
      if (sr.height > lh * 1.5 || s.scrollWidth > s.clientWidth + 1 || sr.left < inner.left || sr.right > inner.right) wrapped.push(s.textContent.slice(0, 30)); } }
  // A clamped name runs in its own script's direction, so the ellipsis ends it and its first letters stay (taste review:
  // "…anufacturing" in an Arabic page).
  const turned = cards.map((c) => c.querySelector("[id$=-name]")).filter((n) => n && getComputedStyle(n).direction !== (/[\u0600-\u06FF]/.test(n.textContent) ? "rtl" : "ltr")).map((n) => n.textContent.slice(0, 30));
  return { cards: cards.length, across: Math.max(0, ...[...rows.values()].map((hs) => hs.length)), cut, wrapped, turned, ragged: [...rows].filter(([, hs]) => Math.max(...hs) - Math.min(...hs) > 1).map(([top, hs]) => top + ": " + hs.join("/")) }; })())`;
type Suggest = { cards: number; across: number; cut: string[]; wrapped: string[]; turned: string[]; ragged: string[] };
// The bar's Inbox count and the rows of the Inbox's "New" group: the count says the group (taste review: 480 beside 40).
const BADGE_JS = `JSON.stringify({ count: Number(document.querySelector("nav [data-slot=inbox-count]")?.textContent ?? 0), fresh: document.querySelectorAll('[data-job="group-fresh"] li[data-job]').length })`;
// The job pane's header: the title first, then the company, then the date (taste review: the date above the title).
// The job's header: the title, then the company and the date as two facts on one line, then the score close under them
// (taste review: company and date on two loose lines pushed the decision down); the posting's own sub-heads in the text
// colour at medium (taste review: muted like the body, they vanished).
const HEAD_JS = `JSON.stringify((() => { const h = document.querySelector("[data-slot=job-head]"); if (!h || !h.getClientRects().length) return null;
  const order = [...h.children].filter((e) => e.getClientRects().length).sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top).map((e) => e.tagName === "H2" ? "title" : e.dataset.slot);
  const facts = [...h.querySelectorAll("[data-slot=job-meta] > *")].map((e) => e.getBoundingClientRect());
  const score = document.querySelector("[data-slot=score-number]")?.getBoundingClientRect() ?? document.querySelector("[data-slot=not-scored-next]")?.getBoundingClientRect();
  const text = getComputedStyle(h.querySelector("h2")).color;
  return { order, facts: facts.length, oneLine: facts.every((r) => Math.abs(r.top - facts[0].top) < 2), gap: score ? Math.round(score.top - h.getBoundingClientRect().bottom) : null,
    heads: [...document.querySelectorAll("[data-slot=posting-head]")].filter((e) => getComputedStyle(e).color !== text || getComputedStyle(e).fontWeight !== "500").map((e) => e.textContent) }; })())`;
type Head = { order: string[]; facts: number; oneLine: boolean; gap: number | null; heads: string[] } | null;
// The Inbox's content against the bar, in px from each one's start edge: every state of the screen starts where its
// list does, under the bar's start edge (taste review: the error block sat 124px inside the list's edge).
const INBOX_EDGE_JS = `JSON.stringify((() => { const rtl = document.documentElement.dir === "rtl"; const bar = document.querySelector('nav[data-surface="bar"]').getBoundingClientRect();
  const body = [...document.querySelectorAll("main > *")].find((e) => e.tagName !== "HEADER" && e.getClientRects().length); if (!body) return null; const r = body.getBoundingClientRect();
  return Math.round(rtl ? bar.right - r.right : r.left - bar.left); })())`;
// An Inbox with no jobs, whatever the reason: one line and one next step, no list and job frame, no heading.
const NO_JOBS_JS = `JSON.stringify((() => { const box = document.querySelector("main [data-slot^=inbox-]:has(> [data-slot=no-jobs-line])"); if (!box) return null;
  return { lines: box.querySelectorAll("[data-slot=no-jobs-line]").length, actions: [...box.querySelectorAll("a[href], button")].filter((e) => e.getClientRects().length).length,
    split: !!document.querySelector("main [data-split]"), heading: !!document.querySelector("main h2") }; })())`;
// Dashed edges on the Tracker at rest: a dashed box means "drop here", so only a carried card may show one.
const DASHED_JS = `JSON.stringify([...document.querySelectorAll("[data-slot=board] *, [data-slot=board-outline] *")].filter((e) => getComputedStyle(e).borderTopStyle === "dashed" && e.getClientRects().length).length)`;
// Company health icons that are a lone dot: each status is a shape beside its word (taste review: Working's plain dot).
const HEALTH_JS = `JSON.stringify([...document.querySelectorAll("[data-slot=health] svg")].filter((s) => s.children.length === 1 && s.children[0].tagName === "circle").length)`;
// The job's posting section while translating: its state, the language and direction the body is shown in, which
// control heads it, whether it points to Settings, offers Try again or shows the red warning, whether the working icon
// turns, and how many of its actions are boxed (every one is a text action).
const TRANSLATE_JS = `JSON.stringify((() => { const s = document.querySelector("[data-slot=translate-status]"); const body = document.querySelector("[data-slot=posting-body]"); const sec = document.querySelector("[data-slot=posting]");
  const acts = [...sec.querySelectorAll("a[href], button")].filter((e) => e.getClientRects().length);
  return { state: s?.dataset.state ?? null, lang: body?.getAttribute("lang") ?? null, dir: body?.getAttribute("dir") ?? null, translated: !!body?.hasAttribute("data-translated"),
    control: sec.querySelector("[data-action=translate], [data-action=show-original]")?.dataset.action ?? null, settings: !!sec.querySelector('a[href="/settings"]'),
    retry: !!sec.querySelector("[data-action=translate-retry]"), red: !!sec.querySelector(".text-danger-text svg"), spinning: !!sec.querySelector("[data-state=working] [data-spin]"),
    boxed: acts.filter((e) => { const c = getComputedStyle(e); return (parseFloat(c.borderTopWidth) > 0 && c.borderTopStyle !== "none") || c.backgroundColor !== "rgba(0, 0, 0, 0)"; }).length,
    // A pane scrolled away from its top fades its top edge, so a cut line never shows as a stray mark.
    cut: (() => { const pane = document.querySelector("[data-slot=job-detail]"); const fade = pane?.querySelector("[data-slot=pane-fade]"); return !!pane && pane.scrollTop > 1 && (!fade || getComputedStyle(fade).opacity !== "1"); })(),
    // "Translated by AI" is the status line under the heading and Show original, no taller than its words (taste
    // reviews: beside Show original it read as a third, disabled action; in a 40px band it held one word); and a failed
    // translation says the text below is the original (taste review: the switch of language read as a bug).
    note: (() => { const n = sec.querySelector("[data-slot=translated-note]"); const c = sec.querySelector("[data-action=show-original]"); const s = n?.closest("[data-slot=translate-status]"); if (!n || !c || !s) return false;
      const a = n.getBoundingClientRect(); const b = c.getBoundingClientRect(); return a.top >= b.bottom - 2 && s.getBoundingClientRect().height < 36; })(),
    labelled: !!sec.querySelector("[data-slot=original-label]")?.getClientRects().length,
    // How far Translate or Show original sits from the end of its heading's words, in px (taste review: 400px away).
    far: (() => { const c = sec.querySelector("[data-action=translate], [data-action=show-original]"); const h = sec.querySelector("h3"); if (!c || !h) return 0;
      const r = document.createRange(); r.selectNodeContents(h); const w = r.getBoundingClientRect(); const b = c.getBoundingClientRect(); const rtl = document.documentElement.dir === "rtl";
      return Math.round(rtl ? w.left - b.right : b.left - w.right); })() }; })())`;
type TranslateLook = { state: string | null; lang: string | null; dir: string | null; translated: boolean; control: string | null; settings: boolean; retry: boolean; red: boolean; spinning: boolean; boxed: number; far: number; cut: boolean; note: boolean; labelled: boolean };
// "Same job?" questions: how many, its answers and any not 40px tall, the row it is folded into, whether its words and
// answers share one line, whether its words repeat that row's title, how many rows show the job's title (taste review:
// a card repeating the whole job above the same job's row), the job rows, the bar's count beside the New group's rows
// (taste review: 5 beside "New 4"), and what the toast says.
const SAME_JS = `JSON.stringify((() => { const cards = [...document.querySelectorAll("[data-slot=same-job]")]; const c = cards[0]; const buttons = c ? [...c.querySelectorAll("button")] : [];
  const row = c?.closest("li[data-job]"); const title = row?.querySelector("[data-slot=row-title]")?.textContent ?? null; const line = c?.querySelector("[data-slot=same-job-line]");
  const mids = c ? [line, ...buttons].filter(Boolean).map((e) => { const r = e.getBoundingClientRect(); return (r.top + r.bottom) / 2; }) : [];
  return { cards: cards.length, answers: buttons.map((b) => b.dataset.action), short: buttons.filter((b) => Math.round(b.getBoundingClientRect().height) !== 40).map((b) => b.textContent), title,
    oneLine: mids.length === 3 && Math.max(...mids) - Math.min(...mids) <= 4, repeats: !!title && !!line && line.textContent.includes(title),
    shown: title ? [...document.querySelectorAll("li[data-job] [data-slot=row-title]")].filter((t) => t.textContent === title).length : 0,
    solid: !!c && getComputedStyle(c).backdropFilter === "none", rows: document.querySelectorAll("li[data-job]").length,
    badge: Number(document.querySelector("nav [data-slot=inbox-count]")?.textContent ?? 0), fresh: document.querySelectorAll('[data-job="group-fresh"] li[data-job]').length,
    toast: [...document.querySelectorAll(".toast")].map((t) => t.textContent).join(" ") }; })())`;
type SameLook = { cards: number; answers: string[]; short: string[]; title: string | null; oneLine: boolean; repeats: boolean; shown: number; solid: boolean; rows: number; badge: number; fresh: number; toast: string };
// The Inbox's New group: the status line's words, its Mark all seen, the group's rows and heading, and the bar's count.
// A focus ring someone can see: focus-visible, an outline drawn, and no ancestor that clips overflow cutting the ring
// away (the release review: an unlayered offset pushed the row's ring outside its clipping list item, so a computed
// outline alone passed while nothing showed).
const RING_SEEN_JS = `const ringSeen = (el) => { if (!el || !el.matches(":focus-visible")) return false; const s = getComputedStyle(el);
  const w = parseFloat(s.outlineWidth); if (s.outlineStyle === "none" || !(w > 0)) return false; const out = parseFloat(s.outlineOffset) + w;
  const r = el.getBoundingClientRect(); for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
    if (getComputedStyle(p).overflow === "visible") continue; const q = p.getBoundingClientRect();
    if (r.left - out < q.left - 0.5 || r.right + out > q.right + 0.5 || r.top - out < q.top - 0.5 || r.bottom + out > q.bottom + 0.5) return false; }
  return true; };`;
const NEW_LINE_JS = `JSON.stringify((() => { ${RING_SEEN_JS} const line = document.querySelector("[data-slot=new-line]"); const head = document.querySelector("#group-fresh");
  return { line: line?.textContent ?? null, mark: !!line?.querySelector("[data-action=mark-seen]"), rows: document.querySelectorAll('[data-job="group-fresh"] li[data-job]').length,
    heading: head?.textContent ?? null, badge: Number(document.querySelector("nav [data-slot=inbox-count]")?.textContent ?? 0), focus: ringSeen(document.activeElement?.closest("[data-row-button]") === document.activeElement ? document.activeElement : null),
    toast: [...document.querySelectorAll(".toast")].map((t) => t.textContent).join(" ") }; })())`;
type NewLook = { line: string | null; mark: boolean; rows: number; heading: string | null; badge: number; focus: boolean; toast: string };
// Settings' automatic checks: the line where the next check shows, whether it says paused with Resume now, and the
// look further back row.
const CHECKS_JS = `JSON.stringify((() => { const next = document.querySelector("[data-fact=next]");
  return { next: next?.textContent ?? null, paused: !!next?.hasAttribute("data-paused"), resume: !!document.querySelector("[data-slot=checks] [data-action=resume]"),
    pause: document.querySelector("[data-slot=pause] input[type=date]")?.value ?? null, lookBack: !!document.querySelector("[data-slot=look-back] [data-action=look-back]"),
    working: !!document.querySelector('nav [data-action="refresh"][data-working]'),
    under: (() => { const b = document.querySelector("[data-slot=look-back] [data-action=look-back]")?.getBoundingClientRect(); const c = document.querySelector("[data-slot=look-back] [role=radiogroup]")?.getBoundingClientRect(); return !!b && !!c && b.top >= c.bottom - 1; })() }; })())`;
type ChecksLook = { next: string | null; paused: boolean; resume: boolean; pause: string | null; lookBack: boolean; working: boolean; under: boolean };
// The text size chosen in Settings at its largest: the root size, and an icon in the bar and the band icon beside a
// row's words, which grow with the words (24px and 16px at the standard size).
const TEXT_SIZE_JS = `JSON.stringify({ root: getComputedStyle(document.documentElement).fontSize, icon: Math.round(document.querySelector("nav a svg")?.getBoundingClientRect().width ?? 0) })`;
// Outside the bar's rounded ends the page colour covers rows scrolling up, down to the bar's lower edge (taste review:
// the New heading's dot showed past the bar's corner).
const MOAT_JS = `JSON.stringify((() => { const nav = document.querySelector('nav[data-surface="bar"]'); const s = getComputedStyle(nav, "::before"); const bg = getComputedStyle(document.documentElement).backgroundColor;
  const spread = Math.max(0, ...[...s.boxShadow.matchAll(/(-?[\\d.]+)px/g)].map((m) => parseFloat(m[1])));
  return { ring: s.content !== "none" && s.boxShadow.includes(bg) && spread >= innerWidth, cut: /^inset\\(-[\\d.]+px -[\\d.]+px 0px( -[\\d.]+px)?\\)$/.test(s.clipPath) }; })())`;
// Every empty state's next step, and each suggested company's Follow, is a button: an edge or a fill, 36 to 40px tall
// (DESIGN §5; taste review: "Follow more companies" and "Follow" as bare words read as links). Gives what fails.
const NEXT_JS = `JSON.stringify([...document.querySelectorAll("main section:has(> [data-slot=no-jobs-line]), main section[aria-labelledby=empty-title], main [data-slot=suggestion]")]
  .flatMap((s) => [...s.querySelectorAll("a[href], button")]).filter((e) => e.getClientRects().length).filter((e) => { const c = getComputedStyle(e); const h = e.getBoundingClientRect().height;
    const edged = (parseFloat(c.borderTopWidth) > 0 && c.borderTopStyle !== "none" && c.borderTopColor !== "rgba(0, 0, 0, 0)") || c.backgroundColor !== "rgba(0, 0, 0, 0)";
    return !edged || h < 35.5 || h > 40.5; }).map((e) => e.textContent.trim().slice(0, 30) + " (" + Math.round(e.getBoundingClientRect().height) + "px)"))`;
// The empty state's title leads and the suggestions' heading sits under it, smaller at the same medium weight (taste
// review, feat/qol: at one size "Suggested for you" outweighed "No companies yet", the next step).
const HEADS_JS = `JSON.stringify((() => { const look = (sel) => { const h = document.querySelector(sel); if (!h || !h.getClientRects().length) return null; const c = getComputedStyle(h); return { size: parseFloat(c.fontSize), weight: c.fontWeight }; };
  return { empty: look("main #empty-title"), suggested: look("main #suggested-title") }; })())`;
type Heads = { empty: { size: number; weight: string } | null; suggested: { size: number; weight: string } | null };
// A screen that could not load says so in a title at body size and medium, red, behind its icon (taste review: a 22px
// red title outweighed every section heading). Null when the screen shows no failure.
const ERROR_TITLE_JS = `JSON.stringify((() => { const h = document.querySelector("main [data-state=error] h2"); if (!h) return null; const c = getComputedStyle(h);
  return { body: c.fontSize === getComputedStyle(document.body).fontSize, weight: c.fontWeight, red: c.color !== getComputedStyle(document.body).color, icon: !!h.querySelector("svg") }; })())`;
// Where the bar's Settings gear sits, so a state that draws no Refresh keeps it in the same place.
const GEAR_JS = `JSON.stringify((() => { const r = document.querySelector('nav a[href="/settings"]')?.getBoundingClientRect(); return r ? [Math.round(r.left), Math.round(r.top)] : null; })())`;
// The Tracker board's inline edges against the bar's, in px: equal margins under it (taste review: 64px against 40).
const BOARD_EDGES_JS = `JSON.stringify((() => { const b = document.querySelector("[data-slot=board]")?.getBoundingClientRect(); const n = document.querySelector('nav[data-surface="bar"]')?.getBoundingClientRect();
  return b && n ? { start: Math.round(b.left - n.left), end: Math.round(n.right - b.right) } : null; })())`;
// The Companies count is regular weight: its size alone carries the hierarchy (taste review: it read as semibold).
const COUNT_WEIGHT_JS = `JSON.stringify(document.querySelector("[data-slot=companies-header] h2") ? getComputedStyle(document.querySelector("[data-slot=companies-header] h2")).fontWeight : null)`;
// The reading measure (DESIGN §3, 65 to 75 characters a line): the characters on the longest line the posting body
// actually renders, counted by laying out each character and grouping them by the line box they land in.
const MEASURE_JS = `JSON.stringify((() => { const body = document.querySelector("[data-slot=posting-body]"); if (!body || !body.getClientRects().length) return null;
  const lines = new Map(); const range = document.createRange(); const walk = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
  for (let n = walk.nextNode(); n; n = walk.nextNode()) for (let i = 0; i < n.length; i++) {
    if (n.data[i] === "\\n") continue; range.setStart(n, i); range.setEnd(n, i + 1); const r = range.getClientRects()[0]; if (!r || !r.width) continue;
    const top = Math.round(r.top + r.height / 2); const key = [...lines.keys()].find((k) => Math.abs(k - top) < 4) ?? top; lines.set(key, (lines.get(key) ?? 0) + 1); }
  return Math.max(0, ...lines.values()); })())`;
const MEASURE = { min: 60, max: 76 };
// An icon that encodes direction is mirrored in Arabic and only there (DESIGN §7): the arrow beside "Open posting".
const MIRROR_JS = `JSON.stringify((() => { const svg = document.querySelector("[data-slot=job-detail] a[target=_blank] svg"); if (!svg) return null;
  return new DOMMatrixReadOnly(getComputedStyle(svg).transform === "none" ? undefined : getComputedStyle(svg).transform).a < 0; })())`;
// A suggested company's name, in either script, starts at the page's start edge beside its tile (taste review: an
// Arabic name sat at the far end of an English card, leaving a gap after the tile).
const START_JS = `JSON.stringify([...document.querySelectorAll("[data-slot=suggestion] [id$=-name]")].filter((e) => {
  const range = document.createRange(); range.selectNodeContents(e); const t = range.getClientRects()[0]; const b = e.getBoundingClientRect(); if (!t) return false;
  return document.documentElement.dir === "rtl" ? b.right - t.right > 2 : t.left - b.left > 2; }).map((e) => e.textContent.slice(0, 30)))`;
// Rows marked as the job shown: one beside the detail pane, none where the list shows alone (a mark with no job
// beside it reads as a stuck hover).
const SELECTED_JS = `JSON.stringify({ marked: document.querySelectorAll("[data-row-button][aria-current]").length, detail: !!document.querySelector("[data-slot=job-detail]") })`;
// Followed company cards: in each row of the grid every card has the row's height, and every action sits at the same
// distance from its card's bottom edge.
const CARDS_JS = `JSON.stringify((() => { const rows = new Map();
  for (const c of document.querySelectorAll("[data-slot=company]")) { const r = c.getBoundingClientRect(); const k = Math.round(r.top); rows.set(k, [...(rows.get(k) ?? []), c]); }
  const ragged = []; const loose = [];
  for (const [top, cards] of rows) { const hs = cards.map((c) => Math.round(c.getBoundingClientRect().height)); if (Math.max(...hs) - Math.min(...hs) > 1) ragged.push(top + ": " + hs.join("/"));
    for (const c of cards) { const a = c.querySelector("[data-slot=card-action]"); if (a && Math.round(c.getBoundingClientRect().bottom - a.getBoundingClientRect().bottom) > 24) loose.push(c.textContent.trim().slice(0, 30)); } }
  // A card's status and facts sit right under its name (16px), and only its action keeps to the bottom edge (taste
  // review, feat/qol: a status pinned to the foot left 100px between it and its company); and a card that was never
  // checked says so once, with Check now, not a fact line saying "refresh" again.
  const bare = [...document.querySelectorAll("[data-slot=company]")].filter((c) => { const s = c.querySelector("[data-slot=card-status]"); const head = c.firstElementChild; return !s || !head || Math.round(s.getBoundingClientRect().top - head.getBoundingClientRect().bottom) > 17; }).map((c) => c.querySelector("h3")?.textContent ?? "");
  const said = [...document.querySelectorAll('[data-slot=company][data-health="unchecked"]')].filter((c) => c.querySelector("[data-slot=health] + p")).map((c) => c.querySelector("h3")?.textContent ?? "");
  return { ragged, loose, bare, said }; })())`;
// No date on a Tracker card spells out the current year.
const YEAR_JS = `JSON.stringify([...document.querySelectorAll("[data-slot=board-card]")].filter((c) => c.textContent.includes(String(new Date().getFullYear()))).map((c) => c.textContent.trim().slice(0, 40)))`;
// Every row of the Inbox's "New" group wears the new dot, and no row outside it does.
const NEW_DOT_JS = `JSON.stringify((() => { const rows = (k) => [...document.querySelectorAll('[data-job="group-' + k + '"] li[data-job]')];
  return { freshRows: rows("fresh").length, freshMissing: rows("fresh").filter((r) => !r.querySelector("[data-slot=new-dot]")).map((r) => r.textContent.slice(0, 40)),
    earlierDotted: rows("earlier").filter((r) => r.querySelector("[data-slot=new-dot]")).length }; })())`;
// While a check runs: the button reads the count at full opacity with its icon turning, its list is open, and the
// empty Inbox is what every Inbox with no jobs is: one line and one next step at the list's edge, with no list and job
// frame, no placeholder rows promising jobs on their way and no heading repeating the button's count, its words and
// its action clear of the open list (taste review: a blank job pane beside an empty list, and filler with no action).
const RUNNING_JS = `JSON.stringify((() => { const b = document.querySelector('nav [data-action="refresh"]'); const box = document.querySelector("main [data-slot=inbox-checking]");
  const el = box?.querySelector("[data-slot=no-jobs-line]"); const action = box?.querySelector("a[href], button"); const list = document.querySelector("[data-refresh-list]")?.getBoundingClientRect();
  const range = document.createRange(); if (el) range.selectNodeContents(el); const words = [...(el ? range.getClientRects() : []), ...(action ? [action.getBoundingClientRect()] : [])];
  return { opacity: b ? getComputedStyle(b).opacity : "none", working: b ? b.matches("[data-working]") : false, progress: !!b?.querySelector("[data-fact=progress]"),
    open: !!list, placeholders: !!document.querySelector("main [data-slot=skeleton-rows]"), line: !!el, action: !!action,
    covered: !!list && words.some((w) => w.left < list.right && list.left < w.right && w.top < list.bottom && list.top < w.bottom),
    count: b?.querySelector("[data-fact=progress]")?.textContent ?? "", states: [...document.querySelectorAll("[data-slot=refresh-sources] > li")].map((li) => li.dataset.state),
    split: !!document.querySelector("main [data-split]"), heading: !!document.querySelector("main h2") }; })())`;
// The open list: inside the window, its rows inside its width, scrolling inside itself when long, and what each row says.
const LIST_JS = `JSON.stringify((() => { const p = document.querySelector("[data-refresh-list]"); if (!p) return null; const r = p.getBoundingClientRect();
  const ul = p.querySelector("[data-slot=refresh-sources]"); const rows = [...p.querySelectorAll("[data-slot=refresh-sources] > li")];
  // Rows cut by the list's own edge, and whether its lower edge is drawn while more rows wait below.
  const box = ul?.getBoundingClientRect(); const cutRows = box ? rows.filter((li) => { const b = li.getBoundingClientRect(); return b.top < box.top - 1 || b.bottom > box.bottom + 1; }).length : 0;
  const edge = p.querySelector("[data-slot=scroll-edge]"); const cue = !!edge && getComputedStyle(edge).opacity === "1" && edge.getBoundingClientRect().height > 0;
  return { inside: r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight, rows: rows.length, cutRows, cue, moreBelow: !!ul?.hasAttribute("data-more-end"),
    overflowing: rows.filter((li) => li.scrollWidth > li.clientWidth + 1).length, scrolls: ul ? ul.scrollHeight > ul.clientHeight : false,
    states: rows.map((li) => li.dataset.state), reasons: rows.filter((li) => li.querySelector("p")).length,
    retries: p.querySelectorAll("[data-action=source-retry]").length, words: p.querySelectorAll("[data-slot=source-state]").length, fixes: p.querySelectorAll("[data-action=fix-link]").length,
    // Each row's Try again and Fix link are words, not outlined buttons (taste review: six rows of outlines).
    outlined: [...p.querySelectorAll("[data-action=source-retry], [data-action=fix-link]")].filter((e) => parseFloat(getComputedStyle(e).borderTopWidth) > 0 && getComputedStyle(e).borderTopStyle !== "none").length,
    offline: !!p.querySelector("[data-slot=refresh-offline]"), again: !!p.querySelector("[data-action=refresh-again]"),
    // How far the list's inline-end edge sits from its button's, in px, and how far the button overhangs the list's far
    // edge: the list hangs from the button's end and is never narrower than it (taste review: a failed check's wider
    // button ended 16px past the list in Arabic).
    edge: (() => { const t = document.querySelector('nav [data-action="refresh"]')?.getBoundingClientRect(); if (!t) return null; return Math.round(document.documentElement.dir === "rtl" ? r.left - t.left : t.right - r.right); })(),
    overhang: (() => { const t = document.querySelector('nav [data-action="refresh"]')?.getBoundingClientRect(); return t ? Math.max(0, Math.round(t.width - r.width)) : null; })(),
    // After a check, every failed row's reason wears the bar's warning icon; and Check all again shows once on the
    // whole page: the page's own where it offers one, otherwise the open list's (nothing said twice, never nowhere).
    iconed: rows.filter((li) => li.dataset.state === "failed" && li.querySelector("[data-slot=reason] svg")).length,
    checkAll: [...document.querySelectorAll("[data-action=refresh-again], [data-action=refresh-first]")].filter((e) => e.getClientRects().length && getComputedStyle(e).visibility !== "hidden").length,
    // The rhythm of a failed entry, from the words drawn (not the 40px targets): name to reason and reason to actions
    // at most 8px, and from one entry's last words to the next one's name at least 24px (taste review: 31, 36 and 54).
    rhythm: (() => { const words = (e) => { if (!e) return null; const g = document.createRange(); g.selectNodeContents(e); const rs = [...g.getClientRects()].filter((q) => q.height); return rs.length ? { top: Math.min(...rs.map((q) => q.top)), bottom: Math.max(...rs.map((q) => q.bottom)) } : null; };
      const failed = rows.filter((li) => li.querySelector("[data-slot=source-actions]")); let inside = 0, between = Infinity;
      failed.forEach((li, i) => { const n = words(li.querySelector("bdi")), r = words(li.querySelector("[data-slot=reason]")), a = words(li.querySelector("[data-slot=source-actions]"));
        if (n && r && a) inside = Math.max(inside, r.top - n.bottom, a.top - r.bottom);
        const next = failed[i + 1] && words(failed[i + 1].querySelector("bdi")); if (a && next) between = Math.min(between, next.top - a.bottom); });
      return failed.length ? { inside: Math.round(inside), between: between === Infinity ? null : Math.round(between) } : null; })() }; })())`;
// The Companies backdrop: how many fields, whether assistive technology skips it, whether anything was drawn in the
// top inline-end corner, where it is heaviest, and whether it kept clear of a top bar by the bar's height.
// The noise field, measured on what it drew, cell by cell (7 by 13 px, its grid): clear of the bar by the bar's height;
// no ink on any card, heading or button; none past 40% of the width from the inline-end edge or below 40% of the
// window's height; and thinning out from its corner, the top inline-end one just under the bar's clearance: the share
// of open cells inked within the inner half of its reach is more than in the outer half (taste review: a strip of
// ink well below the corner, with hard top and bottom edges, read as a band).
const NOISE_JS = `JSON.stringify((() => { const all = document.querySelectorAll("[data-slot=noise-art]"); const c = all[0];
  if (!c) return { count: 0 };
  const box = c.getBoundingClientRect(); const ratio = c.width / box.width; const px = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
  const rtl = document.documentElement.dir === "rtl"; const W = box.width;
  const bar = document.querySelector('nav[data-surface="bar"][data-edge="top"]')?.getBoundingClientRect();
  const need = bar ? bar.bottom + bar.height - box.top : 0; const low = 0.4 * innerHeight - box.top;
  const content = [...document.querySelectorAll(${JSON.stringify(CONTENT)})].map((e) => e.getBoundingClientRect()).filter((r) => r.width && r.height);
  const inked = (x0, y0) => { for (let y = Math.round(y0 * ratio); y < Math.min(c.height, Math.round((y0 + 13) * ratio)); y++) for (let x = Math.round(x0 * ratio); x < Math.min(c.width, Math.round((x0 + 7) * ratio)); x++) if (px[(y * c.width + x) * 4 + 3]) return true; return false; };
  let above = 0, onContent = 0, outside = 0; const ring = [[0, 0], [0, 0]];
  for (let y = 0; y < box.height; y += 13) for (let x = 0; x < W; x += 7) {
    const ink = inked(x, y); const cx = box.left + x + 3.5, cy = box.top + y + 6.5;
    const covered = content.some((r) => cx >= r.left && cx <= r.right && cy >= r.top && cy <= r.bottom);
    if (ink && y + 13 <= need) above++;
    if (ink && covered) onContent++;
    if (y < need) continue;
    const d = Math.hypot((rtl ? x : W - x) / (0.4 * W), (y - need) / Math.max(1, low - need));
    if (d >= 1) { if (ink) outside++; continue; }
    if (covered) continue;
    const k = d < 0.5 ? 0 : 1; ring[k][1]++; if (ink) ring[k][0]++;
  }
  const share = ring.map(([a, n]) => (n ? Math.round((a / n) * 100) / 100 : 0));
  return { count: all.length, hidden: c.getAttribute("aria-hidden") === "true", inked: ring[0][0] + ring[1][0], above, onContent, outside, share }; })())`;
type Noise = { count: number; hidden?: boolean; inked?: number; above?: number; onContent?: number; outside?: number; share?: number[] };
// Every element that draws words, with the weight and family it is drawn in, and the faces the page loaded. A theme
// changes colours only, so the light and dark shots of one page must give the same list (taste review, 2026-12-01:
// buttons read bold in light and regular in dark). Nothing heavier than medium but the job title and the score number
// is the scan's heavy-weight rule (shots_scan.ts), so it covers every shot, dialogs and drags included.
const WEIGHTS_JS = `document.fonts.ready.then(() => JSON.stringify((() => {
  const drawn = [...document.body.querySelectorAll("*")].filter((e) => e.getClientRects().length && [...e.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim()));
  return { text: drawn.map((e, i) => i + " " + e.textContent.trim().slice(0, 24) + ": " + getComputedStyle(e).fontWeight + " " + getComputedStyle(e).fontFamily.split(",")[0]),
    faces: [...document.fonts].filter((f) => f.status === "loaded").map((f) => f.family + " " + f.weight).sort() }; })()))`;
type Weights = { text: string[]; faces: string[] };
// The end dialog's Save: unavailable or not, and whether its fill is the text colour (the primary look).
const SAVE_JS = `JSON.stringify((() => { const b = document.querySelector("[data-action=end-save]");
  return { disabled: !!b?.matches("[data-disabled], :disabled"), filled: !!b && getComputedStyle(b).backgroundColor === getComputedStyle(document.documentElement).color }; })())`;
type SaveLook = { disabled: boolean; filled: boolean };
const MENU_ITEMS_JS =`JSON.stringify(document.querySelectorAll('[data-surface="menu"] [role="menuitem"]').length)`;
// "Less of this": which rule lists show, whether any words talk in points (DESIGN: a strength, never "Lower by N
// points"), the one line saying rules never hide a job, each approved rule's switch and three-step strength, and the
// buttons and links the page offers.
const LESS_JS = `JSON.stringify((() => { const main = document.querySelector("main"); const shown = (e) => e.getClientRects().length > 0;
  const approved = [...main.querySelectorAll("li[data-state=approved]")];
  return { lists: [...main.querySelectorAll("[data-rules]")].filter(shown).map((e) => e.dataset.rules), points: /\\bpoints?\\b|نقاط|نقطة/i.test(main.innerText),
    lead: main.querySelectorAll("[data-slot=less-lead]").length, approved: approved.length,
    // A rule that is on has its switch and three strengths; one that is off has its switch only, since a strength
    // there would change nothing (taste review: an off rule's strength still looked live).
    controls: approved.filter((li) => li.querySelector("[role=switch]") && li.querySelectorAll("[role=radiogroup] [role=radio]").length === (li.hasAttribute("data-enabled") ? 3 : 0)).length,
    off: approved.filter((li) => !li.hasAttribute("data-enabled")).length,
    actions: [...main.querySelectorAll("button, a[href]")].filter(shown).length, line: main.querySelector("[data-slot=less-line]")?.dataset.state ?? null }; })())`;
type LessLook = { lists: string[]; points: boolean; lead: number; approved: number; controls: number; off: number; actions: number; line: string | null };
const SOLID_JS = `JSON.stringify([...document.body.querySelectorAll("*")]
  .filter((e) => e.getClientRects().length && getComputedStyle(e).visibility !== "hidden")
  .flatMap((e) => {
    const what = e.tagName.toLowerCase() + (e.getAttribute("aria-label") ? ' "' + e.getAttribute("aria-label") + '"' : "");
    const bf = getComputedStyle(e).backdropFilter;
    return [...(bf && bf !== "none" ? [what + " keeps backdrop-filter " + bf] : []), ...("glassReady" in e.dataset ? [what + " draws WebGL glass"] : [])];
  }))`;

type Lang = (typeof LANGS)[number];

function postingLook(where: string, look: PostingLook): Problem[] {
  if (!look) return [];
  const [min, max] = look.lang === "ar" ? [1.7, 2] : [1.5, 1.65];
  if (look.marked === 0 && look.ratio >= min && look.ratio <= max) return [];
  return [{ where, rule: "posting-look", detail: `gave ${JSON.stringify(look)}; expected no list marker left in its lines and a line height of ${min} to ${max} for ${look.lang === "ar" ? "Arabic" : "Latin"} text` }];
}

// Four across at 1440 (owner pick F2), two in a half-screen window.
function suggestLook(where: string, look: Suggest, width: number): Problem[] {
  const across = Math.min(look.cards, width >= 1280 ? 4 : 2);
  if (look.cards && look.across === across && !look.cut.length && !look.wrapped.length && !look.turned.length && !look.ragged.length) return [];
  return [{ where, rule: "suggested-cards", detail: `gave ${JSON.stringify(look)}; expected ${across} across, every name whole or both lines shown, clamped in its own direction, sector and city on one line inside the card, and one height per row` }];
}
export type Problem = { where: string; rule: string; detail: string };
type AgentOut = { success?: boolean; error?: string | null; data?: Record<string, unknown> & { lifecycle?: { launched?: boolean } } };

// Every command is its own CLI process and loopback connection to the session's daemon. When one cannot connect (on
// Windows, os error 10048 once closed connections waiting out TIME_WAIT use up the ephemeral ports), agent-browser
// takes the daemon for dead and launches a new one on a blank tab, leaving the old browser running and the page, its
// media emulation and its state behind. So a command that launched a browser after the first means the session is lost.
export function browserSession(session: string, runner: Pick<Runner, "exec"> = systemRunner) {
  let opened = false;
  return async (...args: string[]): Promise<Record<string, unknown>> => {
    const proc = await runner.exec(["agent-browser", "--session", session, "--json", ...args], TIMEOUT_MS);
    let out: AgentOut;
    try {
      out = JSON.parse(proc.stdout);
    } catch {
      throw new Error(`agent-browser ${args[0]} exited ${proc.code}: ${(proc.stderr || proc.stdout).trim().slice(0, 300)}`);
    }
    if (opened && out.data?.lifecycle?.launched) {
      throw new Error(`agent-browser ${args[0]} launched a new browser for ${session}: the CLI lost its daemon, and the page and its media emulation with it`);
    }
    opened = true;
    if (!out.success) throw new Error(`agent-browser ${args.join(" ").slice(0, 80)}: ${out.error ?? "failed"}`);
    return out.data ?? {};
  };
}

export async function evalJson<T>(ab: ReturnType<typeof browserSession>, js: string): Promise<T> {
  const result = (await ab("eval", js)).result;
  return (typeof result === "string" ? JSON.parse(result) : result) as T;
}

// Rows label only the exception: where some row is scored, every row shows its band or "Not scored yet"; where none is,
// no row says "Not scored yet", since the status line says it once (taste review: the label on every row under it).
const UNMARKED_JS = `JSON.stringify((() => { const rows = [...document.querySelectorAll("li[data-job] [data-row-button]")].filter((r) => r.getClientRects().length); const shown = (r, s) => [...r.querySelectorAll(s)].some((e) => e.getClientRects().length);
  const title = (r) => r.querySelector("[data-slot=row-title]")?.textContent ?? "";
  return rows.some((r) => shown(r, "[data-band]")) ? rows.filter((r) => !shown(r, "[data-band], [data-slot=not-scored]")).map((r) => '"' + title(r) + '" shows neither its band nor "Not scored yet"')
    : rows.filter((r) => shown(r, "[data-slot=not-scored]")).map((r) => '"' + title(r) + '" says "Not scored yet" when no row is scored and the status line says so'); })())`;
export const SCAN_JS = `JSON.stringify((${scanPage.toString()})())`;

export async function checkPage(ab: ReturnType<typeof browserSession>, where: string): Promise<Problem[]> {
  const problems: Problem[] = [];
  for (const p of await evalJson<ScanProblem[]>(ab, SCAN_JS)) problems.push({ where, ...p });
  for (const name of await evalJson<string[]>(ab, START_JS)) {
    problems.push({ where, rule: "start-edge", detail: `suggested "${name}" does not start at the page's start edge beside its tile` });
  }
  // Every Inbox row shows its band or the muted "Not scored yet", in every list (taste review: one list said it, another
  // said nothing for the same job).
  for (const detail of await evalJson<string[]>(ab, UNMARKED_JS)) problems.push({ where, rule: "score-state", detail });
  const axe = await ab("a11y");
  for (const v of (axe.violations ?? []) as { id: string; help: string; nodes?: { target?: string[] }[] }[]) {
    const targets = (v.nodes ?? []).map((n) => (n.target ?? []).join(" ")).slice(0, 3).join(", ");
    problems.push({ where, rule: `axe:${v.id}`, detail: `${v.help} (${targets})` });
  }
  const consoleOut = await ab("console");
  for (const m of (consoleOut.messages ?? []) as { type?: string; text?: string }[]) {
    if (m.type === "error") problems.push({ where, rule: "console-error", detail: m.text ?? "" });
  }
  for (const e of ((await ab("errors")).errors ?? []) as unknown[]) {
    problems.push({ where, rule: "page-error", detail: typeof e === "string" ? e : JSON.stringify(e).slice(0, 300) });
  }
  await ab("console", "--clear");
  await ab("errors", "--clear");
  return problems;
}

type Servers = ReturnType<typeof serveScenarios>;

async function runSession(servers: Servers, tag: string, lang: Lang, viewport: (typeof VIEWPORTS)[number]) {
  const base = servers.base("normal", lang);
  const session = `shots-${tag}-${lang}-${viewport.width}`;
  const cli = browserSession(session);
  let media: MediaEmulator | undefined;
  // The page a driver failure happened on, for its report.
  let opened = "";
  // Scripts, console and page errors, most of a session's commands, go over the page's own CDP connection once it is
  // open, so the CLI is left the few thousand loopback connections a run can afford (cdp_media.ts).
  const ab: typeof cli = async (...args) => {
    const [command, arg] = args;
    if (command === "open") opened = arg ?? "";
    if (!media) return cli(...args);
    if (command === "eval") return { result: await media.evaluate(arg ?? "") };
    if (command === "console") return arg === "--clear" ? (media.clearConsole(), {}) : { messages: media.console() };
    if (command === "errors") return arg === "--clear" ? (media.clearErrors(), {}) : { errors: media.errors() };
    return cli(...args);
  };
  const problems: Problem[] = [];
  let shots = 0;
  try {
    await ab("open", `${base}/?lang=${lang}`);
    await ab("set", "viewport", String(viewport.width), String(viewport.height));
    media = await mediaEmulator(String((await ab("get", "cdp-url")).cdpUrl), base);

    // Every section, Settings included, sits in the top bar at every width; the language lives only in Settings.
    await ab("open", `${base}/?lang=${lang}`);
    const layout = await evalJson<{ tabs: string[]; top: string[] }>(ab, LAYOUT_JS);
    const want = { tabs: SCREENS.map((s) => s.path), top: [] };
    if (JSON.stringify(layout) !== JSON.stringify(want)) {
      problems.push({ where: `${lang} ${viewport.width}`, rule: "layout", detail: `nav and top bar gave ${JSON.stringify(layout)}; expected ${JSON.stringify(want)}` });
    }
    await ab("click", 'nav a[href="/settings"]');
    await ab("wait", 'main[data-screen="settings"]');

    const flip = lang === "en" ? { lang: "ar", dir: "rtl" } : { lang: "en", dir: "ltr" };
    await ab("eval", "window.__shotsMarker = 1");
    await ab("click", 'main [role="radio"][aria-checked="false"]');
    const after = await evalJson<{ lang: string; dir: string; kept: boolean }>(
      ab,
      "JSON.stringify({ lang: document.documentElement.lang, dir: document.documentElement.dir, kept: window.__shotsMarker === 1 })",
    );
    if (after.lang !== flip.lang || after.dir !== flip.dir || !after.kept) {
      problems.push({ where: `${lang} ${viewport.width}`, rule: "lang-switch", detail: `the Settings language tabs gave ${JSON.stringify(after)}; expected ${JSON.stringify(flip)} without a reload` });
    }

    await ab("click", 'nav a[href="/tracker"]');
    await ab("wait", 'main[data-screen="tracker"]');
    const nav = await evalJson<{ focus: string; kept: boolean; path: string }>(
      ab,
      "JSON.stringify({ focus: document.activeElement?.tagName ?? '', kept: window.__shotsMarker === 1, path: location.pathname })",
    );
    if (nav.focus !== "H1" || !nav.kept || nav.path !== "/tracker") {
      problems.push({ where: `${lang} ${viewport.width}`, rule: "navigation", detail: `the Tracker link gave ${JSON.stringify(nav)}; expected /tracker, focus on the h1, no reload` });
    }

    const lightWeights = new Map<string, Weights>();
    const gears = new Map<string, number[]>();
    for (const theme of THEMES) {
      await media.set(theme);
      for (const screen of SCREENS) {
        for (const scenario of screen.scenarios) {
          const name = `${screen.id}-${scenario}-${lang}-${theme}-${viewport.width}`;
          const at = servers.base(scenario, lang);
          await ab("open", `${at}${screen.path}?lang=${lang}&scenario=${scenario}`);
          await ab("wait", `main[data-screen="${screen.id}"]`);
          await ab("wait", "main h2, main ul, main [role=status], main [data-slot=no-jobs-line]");
          // With none followed, Companies lists its suggestions on its own.
          if (screen.id === SHEET_SCREEN && scenario === "empty") await ab("wait", '[data-slot="suggestions"] li');
          // Beside the list, the first job's posting arrives on its own request; the measure is taken on it.
          if (screen.id === "inbox" && scenario === "normal" && viewport.width === 1440) await ab("wait", "[data-slot=posting-body]");
          await evalJson(ab, SETTLED_JS);
          const state = await evalJson<{ theme?: string; dir: string }>(
            ab,
            "document.fonts.ready.then(() => JSON.stringify({ theme: document.documentElement.dataset.theme, dir: document.documentElement.dir }))",
          );
          if (state.theme !== theme) problems.push({ where: name, rule: "theme", detail: `data-theme is ${state.theme}, expected ${theme}` });
          if (state.dir !== (lang === "ar" ? "rtl" : "ltr")) problems.push({ where: name, rule: "dir", detail: `dir is ${state.dir}` });
          problems.push(...(await checkPage(ab, name)));
          for (const next of await evalJson<string[]>(ab, NEXT_JS)) problems.push({ where: name, rule: "next-step", detail: `"${next}" is an empty state's next step or a Follow, but not a 36 to 40px button with an edge or a fill` });
          if (scenario === "error") {
            const title = await evalJson<{ body: boolean; weight: string; red: boolean; icon: boolean } | null>(ab, ERROR_TITLE_JS);
            if (title && (!title.body || title.weight !== "500" || !title.red || !title.icon)) problems.push({ where: name, rule: "error-title", detail: `gave ${JSON.stringify(title)}; expected the failure's title at body size and medium, red, with its icon` });
          }
          if (screen.id === "companies") {
            const heads = await evalJson<Heads>(ab, HEADS_JS);
            if (heads.empty && heads.suggested && (heads.suggested.size >= heads.empty.size || heads.suggested.weight !== heads.empty.weight)) {
              problems.push({ where: name, rule: "heading-styles", detail: `gave ${JSON.stringify(heads)}; expected "Suggested for you" smaller than the empty state's title, at its weight` });
            }
          }
          // Latin letters are drawn in IBM Plex Sans in both languages (DESIGN §7), whatever face the Arabic around
          // them takes: taste review, a Latin title in an Arabic page fell back to the Arabic face's Latin glyphs.
          for (const node of await media.latinFonts()) {
            const arabic = /[\u0600-\u06FF]/.test(node.text);
            if (node.fonts.every((f) => f.startsWith("IBM Plex Sans") && (arabic || !f.startsWith("IBM Plex Sans Arabic"))) && node.fonts.some((f) => /^IBM Plex Sans(?! Arabic)/.test(f))) continue;
            problems.push({ where: name, rule: "latin-font", detail: `"${node.text.slice(0, 60)}" is drawn in ${node.fonts.join(", ")}; Latin letters take IBM Plex Sans` });
          }
          {
            const weights = await evalJson<Weights>(ab, WEIGHTS_JS);
            const twin = `${screen.id}-${scenario}`;
            const light = lightWeights.get(twin);
            if (theme === "light") lightWeights.set(twin, weights);
            else if (light) {
              const differ = weights.text.filter((line, i) => line !== light.text[i]);
              if (differ.length || light.text.length !== weights.text.length) problems.push({ where: name, rule: "weight-theme", detail: `dark draws ${differ.slice(0, 3).join("; ")} unlike light (${light.text.length} vs ${weights.text.length} lines)` });
              if (JSON.stringify(light.faces) !== JSON.stringify(weights.faces)) problems.push({ where: name, rule: "weight-theme", detail: `faces loaded differ: light ${light.faces.join(", ")}; dark ${weights.faces.join(", ")}` });
            }
          }
          const language =await evalJson<string[]>(ab, LANGUAGE_JS);
          if (screen.id === "settings" ? language.length === 0 : language.length > 0) {
            problems.push({ where: name, rule: "language-control", detail: screen.id === "settings" ? "Settings shows no language control" : `language is changed only in Settings, but this screen has ${language.join(", ")}` });
          }
          {
            const shown = await evalJson<{ count: number; inBar: boolean; button: boolean; height: number; likeTab: boolean; name: string; nextInBar: number; nextInPage: number; last: boolean; remembered: boolean }>(ab, STATUS_JS);
            // Only with nothing to check (no button to press), while the server is first asked, or when the app cannot
            // be reached is there no button: then the screen's Try again is the one retry, and the bar keeps only words.
            // Out of reach, those words are the remembered last check, and with none remembered the bar shows no status.
            const wantButton = scenario !== "empty" && scenario !== "loading" && scenario !== "error";
            const wantCount = scenario === "error" && !shown.remembered ? 0 : 1;
            if (shown.count !== wantCount || !shown.inBar || shown.button !== wantButton || (wantButton && (shown.height < 36 || shown.likeTab || !shown.name)) || (scenario === "error" && wantCount && !shown.last)) {
              problems.push({ where: name, rule: "refresh-button", detail: `gave ${JSON.stringify(shown)}; expected ${wantCount ? "one status in the bar" : "no status in the bar (no check remembered)"}${wantButton ? ", a named button at least 36px tall that does not look like the selected tab" : scenario === "error" && wantCount ? " saying the remembered last check, with no button" : ", with no button"}` });
            }
            // Settings names the next check once the server has answered (not while loading or unreachable).
            const wantNext = screen.id === "settings" && scenario === "normal" ? 1 : 0;
            if (shown.nextInBar !== 0 || shown.nextInPage !== wantNext) {
              problems.push({ where: name, rule: "next-check", detail: `next check shown ${shown.nextInBar} time(s) in the bar and ${shown.nextInPage} in the page; expected only once, in Settings` });
            }
          }
          if (screen.id === "inbox" && (scenario === "normal" || scenario === "large") && viewport.width === 720) {
            const off = await evalJson<string[]>(ab, BAND_JS);
            if (off.length) problems.push({ where: name, rule: "band-on-title-line", detail: `${off.length} row(s) put the band word elsewhere, e.g. ${off.slice(0, 3).join("; ")}; expected it on the title's first line at the row's inline end` });
          }
          if (screen.id === "inbox" && (scenario === "normal" || scenario === "large")) {
            const dots = await evalJson<{ freshRows: number; freshMissing: string[]; earlierDotted: number }>(ab, NEW_DOT_JS);
            if (!dots.freshRows || dots.freshMissing.length || dots.earlierDotted) {
              problems.push({ where: name, rule: "new-dot", detail: `gave ${JSON.stringify(dots)}; expected every New row with the dot and no other row` });
            }
          }
          if (screen.id === "inbox") {
            const inset = await evalJson<{ body: number; facts: number; wider: boolean } | null>(ab, POSTING_JS);
            if (inset && Math.abs(inset.body - inset.facts) > 1) {
              problems.push({ where: name, rule: "posting-inset", detail: `the posting starts at ${inset.body} and the facts above it at ${inset.facts}; expected one start edge` });
            }
            // Beside the list the facts use the pane's width, wider than the posting's reading measure (taste review:
            // every section stopped at the measure, leaving the pane's end empty).
            if (inset && viewport.width === 1440 && !inset.wider) {
              problems.push({ where: name, rule: "detail-width", detail: "the facts are no wider than the posting; expected them to use the pane's width" });
            }
            const longest = await evalJson<number | null>(ab, MEASURE_JS);
            if (longest !== null && (longest < MEASURE.min || longest > MEASURE.max)) {
              problems.push({ where: name, rule: "posting-measure", detail: `the posting's longest line holds ${longest} characters; expected ${MEASURE.min} to ${MEASURE.max}` });
            }
            const mirrored = await evalJson<boolean | null>(ab, MIRROR_JS);
            if (mirrored !== null && mirrored !== (lang === "ar")) {
              problems.push({ where: name, rule: "mirror", detail: `the external-link arrow beside Open posting is ${mirrored ? "" : "not "}mirrored; expected mirrored in Arabic only` });
            }
            if (scenario === "normal" || scenario === "large") {
              const sel = await evalJson<{ marked: number; detail: boolean }>(ab, SELECTED_JS);
              if (sel.marked !== (sel.detail ? 1 : 0)) problems.push({ where: name, rule: "selection", detail: `${sel.marked} row(s) marked as shown with${sel.detail ? "" : " no"} job beside the list; expected ${sel.detail ? 1 : 0}` });
            }
            if (scenario === "normal" && viewport.width === 1440 && (longest === null || mirrored === null)) {
              problems.push({ where: name, rule: "posting-measure", detail: "the first job's posting or its Open posting link did not render, so the measure and the mirror went unchecked" });
            }
          }
          if (screen.id === "companies") {
            const dots = await evalJson<number>(ab, HEALTH_JS);
            if (dots) problems.push({ where: name, rule: "health-shape", detail: `${dots} company status icon(s) are a plain dot; expected a shape for every status` });
          }
          if (screen.id === "tracker") {
            const dashed = await evalJson<number>(ab, DASHED_JS);
            if (dashed) problems.push({ where: name, rule: "board-at-rest", detail: `${dashed} dashed box(es) on the board with no card carried; expected an empty column to be its muted words alone` });
            const centred = await evalJson<number>(ab, `JSON.stringify([...document.querySelectorAll("[data-slot=column-none]")].filter((e) => !["start", document.documentElement.dir === "rtl" ? "right" : "left"].includes(getComputedStyle(e).textAlign) || getComputedStyle(e).justifyContent === "center").length)`);
            if (centred) problems.push({ where: name, rule: "board-at-rest", detail: `${centred} empty column(s) centre their words; expected them at the start edge like every column's first words` });
          }
          if (screen.id === "inbox") {
            const edge = await evalJson<number | null>(ab, INBOX_EDGE_JS);
            if (edge === null || Math.abs(edge) > 4) problems.push({ where: name, rule: "inbox-edge", detail: `the Inbox's content starts ${edge}px from the bar's start edge; expected the list's edge in every state` });
            const none = await evalJson<{ lines: number; actions: number; split: boolean; heading: boolean } | null>(ab, NO_JOBS_JS);
            if (scenario === "empty" && (!none || none.lines !== 1 || none.actions !== 1 || none.split || none.heading)) {
              problems.push({ where: name, rule: "no-jobs", detail: `the empty Inbox gave ${JSON.stringify(none)}; expected one line and one action, with no list and job frame and no heading` });
            }
          }
          if (screen.id === "inbox" && (scenario === "normal" || scenario === "large")) {
            const head = await evalJson<Head>(ab, HEAD_JS);
            if (head && (head.order.join() !== "title,job-meta" || head.facts !== 2 || !head.oneLine || head.gap === null || head.gap > 16 || head.heads.length)) {
              problems.push({ where: name, rule: "detail-head", detail: `the job's header gave ${JSON.stringify(head)}; expected the title, then the company and the date on one line, the score at most 16px under them, and the posting's sub-heads in the text colour at medium` });
            }
            const badge = await evalJson<{ count: number; fresh: number }>(ab, BADGE_JS);
            if (!badge.fresh || badge.count !== badge.fresh) problems.push({ where: name, rule: "inbox-badge", detail: `the bar's Inbox count says ${badge.count} and the New group lists ${badge.fresh}; expected the count to say the New group` });
            const line = await evalJson<InboxLine>(ab, INBOX_LINE_JS);
            if (!line || line.lines !== 1 || line.parts < 2 || !line.inline || line.early || line.tall > 44 || line.height > (line.parts > 2 ? 100 : 44) || line.between === null || line.between < 46 || line.outlined.length || line.repeated.length) {
              problems.push({ where: name, rule: "inbox-line", detail: `gave ${JSON.stringify(line)}; expected what is new, scoring and the suggested rules inline, at least 48px apart, a fact moving to the next row only when it does not fit, each fact whole and at most 44px tall, with text actions that repeat none of its words` });
            }
          }
          if (screen.id === "inbox") problems.push(...postingLook(name, await evalJson<PostingLook>(ab, POSTING_LOOK_JS)));
          {
            // A state that draws no Refresh keeps the gear where every other state has it.
            const gear = await evalJson<number[] | null>(ab, GEAR_JS);
            const key = `${screen.id}-${theme}`;
            if (scenario === "normal" && gear) gears.set(key, gear);
            const at = gears.get(key);
            if (scenario === "error" && (!gear || !at || Math.abs(gear[0]! - at[0]!) > 1 || Math.abs(gear[1]! - at[1]!) > 1)) {
              problems.push({ where: name, rule: "bar-steady", detail: `the Settings gear is at ${JSON.stringify(gear)}, against ${JSON.stringify(at)} with the server answering; expected the same place` });
            }
          }
          if (screen.id === "tracker" && viewport.width === 1440 && (scenario === "normal" || scenario === "large")) {
            const edges = await evalJson<{ start: number; end: number } | null>(ab, BOARD_EDGES_JS);
            if (!edges || Math.abs(edges.start) > 1 || Math.abs(edges.end) > 1) {
              problems.push({ where: name, rule: "board-margins", detail: `the board sits ${JSON.stringify(edges)} px in from the bar's edges; expected flush with both` });
            }
          }
          if (screen.id === SHEET_SCREEN && scenario === "empty") problems.push(...suggestLook(name, await evalJson<Suggest>(ab, SUGGEST_JS), viewport.width));
          if (screen.id === SHEET_SCREEN) {
            const cards = await evalJson<{ ragged: string[]; loose: string[]; bare: string[]; said: string[] }>(ab, CARDS_JS);
            if (cards.ragged.length || cards.loose.length || cards.bare.length || cards.said.length) problems.push({ where: name, rule: "card-grid", detail: `rows of unequal cards ${JSON.stringify(cards.ragged)}, actions off the bottom edge ${JSON.stringify(cards.loose)}, status not right under the name ${JSON.stringify(cards.bare)}, not-checked cards with a fact line ${JSON.stringify(cards.said)}; expected one height per row, status and facts under the name, the action at the bottom, and no fact under "Not checked yet"` });
            const weight = await evalJson<string | null>(ab, COUNT_WEIGHT_JS);
            if (weight !== null && weight !== "400") problems.push({ where: name, rule: "count-weight", detail: `the companies count is weight ${weight}; expected 400, with size carrying the hierarchy` });
            if ((scenario === "normal" || scenario === "large") && weight === null) problems.push({ where: name, rule: "count-weight", detail: "no companies count rendered, so its weight went unchecked" });
          }
          if (screen.id === "tracker") {
            const dated = await evalJson<string[]>(ab, YEAR_JS);
            if (dated.length) problems.push({ where: name, rule: "current-year", detail: `${dated.length} card(s) spell out this year, e.g. "${dated[0]}"; a date in the current year drops it` });
            // A closing date is a muted line behind the clock, like "No reply": no fill, no capsule (taste review: the
            // only filled chip on the board read as a badge).
            const chips = await evalJson<string[]>(ab, `JSON.stringify([...document.querySelectorAll("[data-slot=closes]")].filter((e) => getComputedStyle(e).backgroundColor !== "rgba(0, 0, 0, 0)" || !e.querySelector("svg")).map((e) => e.textContent.trim()))`);
            if (chips.length) problems.push({ where: name, rule: "closes-line", detail: `${JSON.stringify(chips)} drawn as a chip or with no clock; expected a muted line with the clock icon` });
          }
          if (screen.id === "settings" && scenario === "normal") {
            const m = lang === "ar" ? ar : en;
            const next = await evalJson<string>(ab, `JSON.stringify(document.querySelector("main [data-fact=next]")?.textContent ?? "")`);
            // The next check agrees with the schedule's own time below it (release review: "today 11:21 pm" over 6:00 PM).
            const at = new Date();
            at.setHours(18, 0, 0, 0);
            if (![m["status.today"], m["status.tomorrow"], formatDate(new Date(FIXTURE_NEXT_RUN), lang)].some((d) => next.includes(d)) || !next.includes(formatTime(at, lang))) {
              problems.push({ where: name, rule: "next-check-day", detail: `the next check reads "${next}"; expected its day named and the schedule's time, ${formatTime(at, lang)}` });
            }
          }
          {
            // Companies has the noise art in every state (DESIGN §5), hidden from assistive technology; at 1440 its open
            // margin beside the cards always has room for ink, at 720 the content may take it all.
            const art = await evalJson<Noise>(ab, NOISE_JS);
            const want = screen.id === "companies";
            const drawn = viewport.width < 1440 || (art.inked ?? 0) > 20;
            // A few stray cells where the content leaves no room (720) have no corner to thin out from.
            const falls = (art.inked ?? 0) <= 20 || (art.share![0]! > art.share![1]! && art.share![0]! > 0);
            if (want ? art.count !== 1 || !art.hidden || !drawn || art.above || art.onContent || art.outside || !falls : art.count !== 0) {
              problems.push({ where: name, rule: "noise-art", detail: `gave ${JSON.stringify(art)}; expected ${want ? "one drawn, aria-hidden field, clear of the bar by its height and of every card, heading and button, gone by 40% of the width and of the window's height, and thinning out from its top inline-end corner" : "none"}` });
            }
          }
          await ab("screenshot", join(SHOTS_DIR, `${name}.png`));
          shots++;
          if (screen.id === SHEET_SCREEN && scenario === "normal") {
            // Its suggestions are shot as a list, and stay under the sheet so the glass has rows behind it.
            const suggested = `${screen.id}-normal-suggested-${lang}-${theme}-${viewport.width}`;
            await ab("click", 'main [data-action="suggest"]');
            await ab("wait", '[data-slot="suggestions"] li');
            await evalJson(ab, SETTLED_JS);
            problems.push(...(await checkPage(ab, suggested)), ...suggestLook(suggested, await evalJson<Suggest>(ab, SUGGEST_JS), viewport.width));
            await ab("screenshot", join(SHOTS_DIR, `${suggested}.png`));
            shots++;
            // A card's own menu: change its link or unfollow it.
            const menu = `flow-company-menu-${lang}-${theme}-${viewport.width}`;
            await ab("scroll", "up", "2000");
            await ab("click", 'main [data-action="company-menu"]');
            await ab("wait", '[data-surface="menu"] [role="menuitem"]');
            await evalJson(ab, SETTLED_JS);
            const items = await evalJson<number>(ab, MENU_ITEMS_JS);
            if (items !== 2) problems.push({ where: menu, rule: "company-menu", detail: `the menu lists ${items} items; expected Change link and Unfollow` });
            problems.push(...(await checkPage(ab, menu)));
            await ab("screenshot", join(SHOTS_DIR, `${menu}.png`));
            shots++;
            await ab("press", "Escape");
            const sheet = `flow-sheet-${screen.id}-${lang}-${theme}-${viewport.width}`;
            await ab("click", 'main [data-action="add-company"]');
            await ab("wait", '[data-surface="sheet"]');
            await evalJson(ab, SETTLED_JS);
            const shown = await evalJson<{ presentation?: string; width: number; offset: number[] }>(ab, PLACED_JS);
            if (shown.presentation !== "dialog") problems.push({ where: sheet, rule: "sheet", detail: `presented as ${shown.presentation}` });
            // Wide enough for a careers link to show whole (taste review: 415px cut them).
            if (shown.width < 478) problems.push({ where: sheet, rule: "sheet-width", detail: `the dialog is ${shown.width}px wide; expected about 480px` });
            // A dialog sits in the middle of the window.
            if ([shown.offset[0], shown.offset[1]].some((d) => Math.abs(d!) > 2)) problems.push({ where: sheet, rule: "sheet-placement", detail: `off by ${JSON.stringify(shown.offset)} px` });
            // Nothing typed yet: the field shows an example in the page's direction (an Arabic example holding a Latin
            // link scrambles in a left-to-right field), and Add is pressable (taste review: grey on grey read as broken).
            // Add keeps its natural width at the sheet's inline end, so the waiting button is not the dialog's largest
            // shape; the sheet has the hairline edge (taste review: no edge over the cards in dark).
            const form = await evalJson<{ placeholder: string; dir: string; disabled: boolean; title: string; natural: boolean; atEnd: boolean; edge: boolean }>(
              ab,
              `JSON.stringify((() => { const f = document.querySelector("[data-surface=sheet] form"); const b = f?.querySelector("button[type=submit]"); const fr = f?.getBoundingClientRect(); const br = b?.getBoundingClientRect();
                const s = document.querySelector("[data-surface=sheet]"); const probe = document.createElement("i"); probe.style.color = "var(--color-sheet-rim)"; document.body.append(probe); const want = getComputedStyle(probe).color; probe.remove();
                const title = document.querySelector("[data-surface=sheet] h2"); const ts = title && getComputedStyle(title);
                return { placeholder: f?.querySelector("input")?.placeholder ?? "", dir: f?.querySelector("input")?.dir ?? "", disabled: !!b?.matches("[data-disabled], :disabled"),
                  title: ts ? ts.fontWeight + " " + ts.fontSize : "",
                  natural: !!br && !!fr && br.width < fr.width * 0.6, atEnd: !!br && !!fr && Math.abs(document.documentElement.dir === "rtl" ? br.left - fr.left : fr.right - br.right) <= 1,
                  edge: !!s && getComputedStyle(s).borderTopColor === want }; })())`,
            );
            if (!form.placeholder || form.dir !== (lang === "ar" ? "rtl" : "ltr") || form.disabled || !form.title.startsWith("500 ") || parseFloat(form.title.split(" ")[1]!) > 20 || !form.natural || !form.atEnd || !form.edge) {
              problems.push({ where: sheet, rule: "sheet-form", detail: `empty field gave ${JSON.stringify(form)}; expected an example in the page's direction, a pressable Add at its natural width at the sheet's inline end, the title at medium and row size, and the hairline edge` });
            }
            // Pressed with nothing typed, the field says what it needs, in red beside its icon, tied to the field.
            await ab("click", "[data-surface=sheet] [data-action=add-submit]");
            await ab("wait", "[data-slot=field-why]");
            await evalJson(ab, SETTLED_JS);
            const why = await evalJson<{ invalid: boolean; tied: boolean; open: boolean }>(ab, `JSON.stringify((() => { const i = document.querySelector("[data-surface=sheet] input"); const w = document.querySelector("[data-slot=field-why]");
              return { invalid: i?.getAttribute("aria-invalid") === "true", tied: !!w && i?.getAttribute("aria-describedby") === w.id, open: !!document.querySelector("[data-surface=sheet]") }; })())`);
            const lit = await evalJson<boolean>(ab, LIT_JS("[data-surface=sheet] [data-action=add-submit]"));
            if (!why.invalid || !why.tied || !why.open || !lit) problems.push({ where: sheet, rule: "sheet-form", detail: `Add pressed with nothing typed gave ${JSON.stringify({ ...why, lit })}; expected the dialog open, the field marked invalid and its reason tied to it, and Add drawn at full strength under the pointer` });
            // The scrim dims the floating bar too, so nothing behind the sheet looks live while it is open.
            const scrim = await evalJson<string>(ab, SCRIM_JS);
            if (scrim !== "scrim") problems.push({ where: sheet, rule: "sheet-scrim", detail: `the bar's middle shows ${scrim}; expected the scrim over it` });
            // The scrim blurs what it dims, so the cards behind the dialog cannot be read (taste review: they could).
            const blur = await evalJson<string>(ab, `JSON.stringify(getComputedStyle(document.querySelector(".dialog-backdrop")).backdropFilter)`);
            if (!/blur\(([4-9]|[1-9]\d)/.test(blur)) problems.push({ where: sheet, rule: "sheet-scrim", detail: `the scrim's backdrop-filter is ${blur}; expected a blur of at least 4px` });
            problems.push(...(await checkPage(ab, sheet)));
            await ab("screenshot", join(SHOTS_DIR, `${sheet}.png`));
            shots++;
          }
          if (screen.id === "inbox" && scenario === "large") {
            // Hundreds of jobs, long titles in both scripts, scrolled so rows pass under the floating bars.
            const scrolled = `inbox-large-scrolled-${lang}-${theme}-${viewport.width}`;
            await ab("eval", "window.scrollTo(0, Math.round(document.documentElement.scrollHeight / 3))");
            await evalJson(ab, SETTLED_JS);
            problems.push(...(await checkPage(ab, scrolled)));
            const moat = await evalJson<{ ring: boolean; cut: boolean }>(ab, MOAT_JS);
            if (!moat.ring || !moat.cut) problems.push({ where: scrolled, rule: "bar-corners", detail: `gave ${JSON.stringify(moat)}; expected a ring of page colour outside the bar's rounded shape, wider than the window and cut at the bar's lower edge, so no row peeks past its corners` });
            await ab("screenshot", join(SHOTS_DIR, `${scrolled}.png`));
            shots++;
          }
          if (screen.id === "inbox" && scenario === "normal") {
            // Skip asks why: the reasons, a note, and a Skip button that waits for a reason.
            const skip = `flow-skip-sheet-${lang}-${theme}-${viewport.width}`;
            // Triage keys act only while focus is in the Inbox, so focus the first row first.
            await ab("eval", "document.querySelector('[data-row-button]').focus({ preventScroll: true })");
            await ab("press", "x");
            await ab("wait", "[data-slot=skip-sheet]");
            await evalJson(ab, SETTLED_JS);
            const before = await evalJson<{ submit: boolean; presentation?: string }>(ab, SKIP_JS);
            await ab("click", "[data-slot=skip-sheet] [data-slot=checkbox]");
            // Skip turns from waiting to filled with a colour fade; axe measures once it has landed, not halfway.
            await evalJson(ab, SETTLED_JS);
            const after = await evalJson<{ submit: boolean }>(ab, SKIP_JS);
            if (!before.submit || after.submit || before.presentation !== "dialog") {
              problems.push({ where: skip, rule: "skip-sheet", detail: `gave ${JSON.stringify({ before, after })}; expected Skip unavailable until a reason is picked, as a dialog` });
            }
            problems.push(...(await checkPage(ab, skip)));
            await ab("screenshot", join(SHOTS_DIR, `${skip}.png`));
            shots++;
            await ab("press", "Escape");
            await evalJson(ab, SETTLED_JS);
          }
          if (screen.id === SHEET_SCREEN && scenario === "large") {
            // Long names listed and suggested, scrolled so rows pass under the floating bars and their blur.
            const scrolled = `${screen.id}-large-scrolled-${lang}-${theme}-${viewport.width}`;
            await ab("click", 'main [data-action="suggest"]');
            await ab("wait", '[data-slot="suggestions"] li');
            await ab("eval", "window.scrollTo(0, Math.round(document.documentElement.scrollHeight / 3))");
            await evalJson(ab, SETTLED_JS);
            problems.push(...(await checkPage(ab, scrolled)), ...suggestLook(scrolled, await evalJson<Suggest>(ab, SUGGEST_JS), viewport.width));
            await ab("screenshot", join(SHOTS_DIR, `${scrolled}.png`));
            shots++;
          }
          if (screen.id === "less" && scenario !== "loading" && scenario !== "error") {
            const look = await evalJson<LessLook>(ab, LESS_JS);
            const listed = scenario !== "empty";
            // Turned-down rules start folded away; to review comes first, then the rules in use.
            const want = listed
              // With rules already waiting to review, no line above them offers to suggest more (nothing said twice).
              ? JSON.stringify(look.lists) === '["proposed","approved"]' && look.lead === 1 && look.approved > 0 && look.controls === look.approved && look.line !== "nudge"
              : look.actions > 0 && look.lists.length === 0;
            if (!want || look.points) {
              problems.push({ where: name, rule: "less", detail: `gave ${JSON.stringify(look)}; expected ${listed ? "to review then your rules, one lead line, no Suggest rules line above rules to review, a switch on every rule and three strengths on each one that is on" : "a next step as a button"}, and no points` });
            }
            // Each rule in use keeps Edit right after its words, on their first line, within 24px of the words' end, and
            // nearer its words than the switch (reviews: at the far end of the strength row it was detached; beside the
            // switch it read as the switch's label).
            const apart = await evalJson<string[]>(ab, `JSON.stringify([...document.querySelectorAll("li[data-state=approved]")].filter((li) => { const e = li.querySelector("[data-action=edit-rule]"); const s = li.querySelector("[data-action=rule-switch]");
              const said = li.querySelector("[data-slot=rule-text] > [data-row]"); const phrase = li.querySelector("[id^=rule-]"); if (!e || !s || !said || !phrase) return true; const rtl = document.documentElement.dir === "rtl";
              const a = e.getBoundingClientRect(); const b = s.getBoundingClientRect(); const w = said.getBoundingClientRect();
              const toWords = rtl ? w.left - a.right : a.left - w.right; const toSwitch = rtl ? a.left - b.right : b.left - a.right;
              const first = phrase.getBoundingClientRect(); const mid = (a.top + a.bottom) / 2;
              return toWords < 0 || toWords > 24 || toSwitch <= toWords || mid < first.top - 8 || mid > first.bottom + 8; }).map((li) => li.dataset.rule))`);
            if (apart.length) problems.push({ where: name, rule: "less-edit", detail: `rule(s) ${JSON.stringify(apart)} keep Edit away from their words or beside the switch` });
            if (scenario === "normal") {
              const opened = `less-normal-rejected-${lang}-${theme}-${viewport.width}`;
              await ab("click", 'main [data-action="show-rejected"]');
              await ab("wait", '[data-rules="rejected"] li');
              await evalJson(ab, SETTLED_JS);
              const after = await evalJson<LessLook>(ab, LESS_JS);
              if (JSON.stringify(after.lists) !== '["proposed","approved","rejected"]') problems.push({ where: opened, rule: "less", detail: `opened the turned-down rules and gave ${JSON.stringify(after.lists)}` });
              problems.push(...(await checkPage(ab, opened)));
              await ab("screenshot", join(SHOTS_DIR, `${opened}.png`));
              shots++;
              // Editing a rule to review: its phrase and what it matches, in plain words.
              const edit = `flow-less-edit-${lang}-${theme}-${viewport.width}`;
              await ab("scroll", "up", "2000");
              await ab("click", '[data-rules="proposed"] [data-action="edit-rule"]');
              await ab("wait", '[data-surface="sheet"] input');
              await evalJson(ab, SETTLED_JS);
              const fields = await evalJson<number>(ab, `JSON.stringify(document.querySelectorAll('[data-surface="sheet"] input').length)`);
              if (fields !== 4) problems.push({ where: edit, rule: "less-edit", detail: `the edit sheet has ${fields} fields; expected the phrase, title words, companies and places` });
              problems.push(...(await checkPage(ab, edit)));
              await ab("screenshot", join(SHOTS_DIR, `${edit}.png`));
              shots++;
              await ab("press", "Escape");
              await evalJson(ab, SETTLED_JS);
            }
          }
          if (screen.id === "tracker" && scenario === "large") {
            // Long names in every column, scrolled so cards pass under the floating bars and their blur.
            const scrolled = `tracker-large-scrolled-${lang}-${theme}-${viewport.width}`;
            await ab("eval", "window.scrollTo(0, Math.round(document.documentElement.scrollHeight / 3))");
            await evalJson(ab, SETTLED_JS);
            problems.push(...(await checkPage(ab, scrolled)));
            await ab("screenshot", join(SHOTS_DIR, `${scrolled}.png`));
            shots++;
          }
        }
      }

      // A check in progress, started from the bar: one company read, the other still being read, its list open.
      const refreshing = `flow-refresh-inbox-${lang}-${theme}-${viewport.width}`;
      await ab("open", `${servers.refreshing}/?lang=${lang}`);
      // Empty, or already checking when another session pressed first (the server is shared).
      await ab("wait", "main [data-slot^=inbox-]");
      await ab("click", 'nav [data-action="refresh"]');
      await ab("wait", '[data-slot="refresh-sources"] [data-state="working"]');
      await evalJson(ab, SETTLED_JS);
      problems.push(...(await checkPage(ab, refreshing)));
      const running = await evalJson<{ opacity: string; working: boolean; progress: boolean; open: boolean; placeholders: boolean; line: boolean; action: boolean; covered: boolean; split: boolean; heading: boolean; count: string; states: string[] }>(ab, RUNNING_JS);
      const clear = !running.covered;
      for (const next of await evalJson<string[]>(ab, NEXT_JS)) problems.push({ where: refreshing, rule: "next-step", detail: `"${next}" is the checking Inbox's next step, but not a 36 to 40px button with an edge or a fill` });
      // "Checking N of M" counts the company being checked: finished ones plus the one under way.
      const at = Math.min(running.states.length, running.states.filter((s) => s === "done" || s === "failed").length + 1);
      const reading = (lang === "ar" ? ar : en)["refresh.running"].replace("{at}", String(at)).replace("{total}", String(running.states.length));
      if (running.opacity !== "1" || !running.working || !running.progress || !running.open || running.placeholders || !running.line || !running.action || !clear || running.split || running.heading || running.count !== reading) {
        problems.push({ where: refreshing, rule: "refresh-running", detail: `gave ${JSON.stringify(running)}; expected a working button at full opacity reading "${reading}", with its list open, and the empty Inbox's one line and one action, clear of the list, with no list and job frame, no placeholder rows and no heading` });
      }
      await ab("screenshot", join(SHOTS_DIR, `${refreshing}.png`));
      shots++;

      // Scoring with no AI chosen says so and offers the way to choose; never a default model.
      const notChosen = `flow-scoring-not-chosen-${lang}-${theme}-${viewport.width}`;
      await ab("open", `${servers.notChosen}/?lang=${lang}`);
      // Beside the list (1440) the open job's own "Not scored yet" carries Set up scoring; alone (720) the list's line
      // does. Either way it shows once (taste review: nothing said twice), and it leads to Settings.
      const besideJob = viewport.width === 1440;
      await ab("wait", besideJob ? "[data-slot=job-detail] [data-action=choose-ai]" : "[data-slot=scoring-status]");
      await evalJson(ab, SETTLED_JS);
      const unchosen = await evalJson<{ state: string | null }>(ab, SCORING_JS);
      const setUp = await evalJson<{ shown: number; inDetail: number; href: string | null; boxed: number }>(ab, `JSON.stringify((() => { const all = [...document.querySelectorAll("[data-action=choose-ai]")].filter((e) => e.getClientRects().length);
        return { shown: all.length, inDetail: all.filter((e) => e.closest("[data-slot=not-scored-next]")).length, href: all[0]?.getAttribute("href") ?? null,
          boxed: all.filter((e) => { const c = getComputedStyle(e); return (parseFloat(c.borderTopWidth) > 0 && c.borderTopStyle !== "none") || c.backgroundColor !== "rgba(0, 0, 0, 0)"; }).length }; })())`);
      // A text action, never a box beside Save (taste review: an outlined Set up scoring competed with Save).
      if (setUp.shown !== 1 || setUp.inDetail !== (besideJob ? 1 : 0) || setUp.href !== "/settings" || setUp.boxed || unchosen.state !== (besideJob ? null : "not_chosen")) {
        problems.push({ where: notChosen, rule: "scoring-not-chosen", detail: `gave ${JSON.stringify({ ...setUp, ...unchosen })}; expected one Set up scoring linking to Settings as a text action, ${besideJob ? "beside the job's Not scored yet" : "in the list's line"}` });
      }
      // An English posting in an Arabic page keeps the reading measure too (taste review counted about 85 a line).
      if (viewport.width === 1440) {
        await ab("wait", "[data-slot=posting-body]");
        const longest = await evalJson<number | null>(ab, MEASURE_JS);
        if (longest === null || longest < MEASURE.min || longest > MEASURE.max) {
          problems.push({ where: notChosen, rule: "posting-measure", detail: `the posting's longest line holds ${longest} characters; expected ${MEASURE.min} to ${MEASURE.max}` });
        }
        // An English posting in an Arabic page reads at Latin spacing, with its list drawn as a list.
        problems.push(...postingLook(notChosen, await evalJson<PostingLook>(ab, POSTING_LOOK_JS)));
      }
      problems.push(...(await checkPage(ab, notChosen)));
      await ab("screenshot", join(SHOTS_DIR, `${notChosen}.png`));
      shots++;

      // Scoring under way, started from its button, streams how far it got as a line of text.
      const scoringShot = `flow-scoring-running-${lang}-${theme}-${viewport.width}`;
      await ab("open", `${servers.scoring}/?lang=${lang}`);
      await ab("wait", "[data-slot=scoring-status]");
      if ((await evalJson<{ state: string | null }>(ab, SCORING_JS)).state === "waiting") await ab("click", "[data-slot=scoring-status] [data-action=score]");
      await ab("wait", "[data-slot=scoring-status][data-state=running]");
      await evalJson(ab, SETTLED_JS);
      const scoringNow = await evalJson<{ state: string | null; text: string }>(ab, SCORING_JS);
      if (!/2/.test(scoringNow.text)) problems.push({ where: scoringShot, rule: "scoring-running", detail: `said "${scoringNow.text}"; expected the postings read so far` });
      problems.push(...(await checkPage(ab, scoringShot)));
      await ab("screenshot", join(SHOTS_DIR, `${scoringShot}.png`));
      shots++;

      // Translate in each state: done (then back to the original), running, failed, and with no AI chosen. The posting
      // to translate is the one in the other language: the second job's (Arabic) in English, the first's in Arabic.
      {
        const row = `[data-job="group-fresh"] li[data-job]:nth-child(${lang === "en" ? 2 : 1}) [data-row-button]`;
        const openJob = async (at: string) => {
          await ab("open", `${at}/?lang=${lang}`);
          await ab("wait", row);
          await ab("click", row);
          await ab("wait", "[data-slot=posting-body]");
        };
        const source = lang === "en" ? "ar" : "en";
        const shoot = async (kind: string, want: (l: TranslateLook) => boolean, expect: string) => {
          const shot = `flow-translate-${kind}-${lang}-${theme}-${viewport.width}`;
          // The posting section in the middle of the view, clear of the bar, so the shot shows the state it is in.
          await evalJson(ab, `(document.querySelector("[data-slot=posting]").scrollIntoView({ block: "center" }), "1")`);
          await evalJson(ab, SETTLED_JS);
          const look = await evalJson<TranslateLook>(ab, TRANSLATE_JS);
          if (look.boxed || look.dir !== "auto" || look.far > 32 || look.cut || !want(look)) {
            problems.push({ where: shot, rule: "translate", detail: `gave ${JSON.stringify(look)}; expected ${expect}, with text actions only, the action at most 32px after its heading, the scrolled pane's top edge faded, and the posting at dir=auto` });
          }
          // Its line height and list markers follow the language it is shown in, translated or not.
          problems.push(...postingLook(shot, await evalJson<PostingLook>(ab, POSTING_LOOK_JS)));
          problems.push(...(await checkPage(ab, shot)));
          await ab("screenshot", join(SHOTS_DIR, `${shot}.png`));
          shots++;
        };
        await openJob(servers.translate("done", lang));
        await ab("click", "[data-action=translate]");
        await ab("wait", "[data-slot=posting-body][data-translated]");
        await shoot("done", (l) => l.state === "translated" && l.translated && l.lang === lang && l.control === "show-original" && l.note, `the posting in ${lang}, with Show original and "Translated by AI" as the status line under it`);
        await ab("click", "[data-action=show-original]");
        await ab("wait", "[data-action=translate]");
        await shoot("original", (l) => l.state === "original" && !l.translated && l.lang === source && l.control === "translate", `the posting back in ${source} with Translate offered again`);
        await openJob(servers.translate("running", lang));
        await ab("click", "[data-action=translate]");
        await ab("wait", "[data-slot=translate-status][data-state=running]");
        await shoot("running", (l) => l.spinning && !l.translated && l.lang === source && l.control === null, "the original still shown under a turning icon and words saying it is being translated");
        await openJob(servers.translate("failed", lang));
        await ab("click", "[data-action=translate]");
        await ab("wait", "[data-slot=translate-status][data-state=failed]");
        await shoot("failed", (l) => l.red && l.retry && !l.translated && l.lang === source && l.labelled, "the original under the warning icon, red words, Try again and a line saying it is the original");
        await openJob(servers.translate("notChosen", lang));
        await ab("click", "[data-action=translate]");
        await ab("wait", "[data-slot=translate-status][data-state=not_chosen]");
        await shoot("not-chosen", (l) => l.settings && !l.translated && l.lang === source, "the original with one line pointing to Settings to choose an AI (never a model picked)");
      }

      // "Same job?": one card just above the first of its two jobs, naming both, with one press for each answer; "Same
      // job" takes the other job out of the list and says so.
      {
        const shot = `flow-same-job-${lang}-${theme}-${viewport.width}`;
        await ab("open", `${servers.sameJob(lang)}/?lang=${lang}`);
        await ab("wait", "[data-slot=same-job]");
        await evalJson(ab, SETTLED_JS);
        const before = await evalJson<SameLook>(ab, SAME_JS);
        // The two answers are the standard outline button, the hairline edge like Not for me, wherever their row is
        // (release review: a near-white edge made them the loudest thing in the row).
        const edged = await evalJson<string[]>(ab, `JSON.stringify((() => { const i = document.createElement("i"); i.style.color = "var(--color-border)"; document.body.append(i); const line = getComputedStyle(i).color; i.remove();
          return [...document.querySelectorAll("[data-slot=same-job] button")].filter((b) => getComputedStyle(b).borderTopColor !== line).map((b) => b.textContent.trim()); })())`);
        if (edged.length) problems.push({ where: shot, rule: "same-job-edge", detail: `${JSON.stringify(edged)} lack the standard hairline edge` });
        if (before.cards !== 1|| JSON.stringify(before.answers) !== '["same-job","different-jobs"]' || before.short.length || !before.solid || !before.title || !before.oneLine || before.repeats || before.shown !== 1 || before.badge !== before.fresh) {
          problems.push({ where: shot, rule: "same-job", detail: `gave ${JSON.stringify(before)}; expected one solid line folded into the first job's row, its words and Same job and Different jobs (40px) on one line, not repeating the row's title, the other job not listed as a row, and the bar's count equal to the New group's rows` });
        }
        problems.push(...(await checkPage(ab, shot)));
        await ab("screenshot", join(SHOTS_DIR, `${shot}.png`));
        shots++;
        const answered = `flow-same-job-answered-${lang}-${theme}-${viewport.width}`;
        await ab("click", "[data-slot=same-job] [data-action=same-job]");
        // The question gone and the toast drawn (it can land a frame after the list).
        await evalJson(ab, `new Promise((r) => { const gone = () => (document.querySelector("[data-slot=same-job]") || !document.querySelector(".toast") ? setTimeout(gone, 50) : r("1")); gone(); })`);
        await evalJson(ab, SETTLED_JS);
        const after = await evalJson<SameLook>(ab, SAME_JS);
        const said = (lang === "ar" ? ar : en)["same.merged"];
        if (after.cards !== 0 || after.rows !== before.rows || !after.toast.includes(said)) {
          problems.push({ where: answered, rule: "same-job", detail: `after Same job gave ${JSON.stringify(after)}; expected no card, the ${before.rows} rows it was asked beside, and a toast saying "${said}"` });
        }
        problems.push(...(await checkPage(ab, answered)));
        await ab("screenshot", join(SHOTS_DIR, `${answered}.png`));
        shots++;
      }

      // Mark all seen: the status line says how many are new and since when (yesterday's mark), and the New group's
      // heading does not say the count again. Pressed, the group and the bar's count empty, focus goes to the first row,
      // and a toast offers Undo.
      {
        const shot = `flow-inbox-marked-${lang}-${theme}-${viewport.width}`;
        const m = lang === "ar" ? ar : en;
        const marking = servers.own("normal", lang);
        await ab("open", `${marking.base}/?lang=${lang}`);
        await ab("wait", "[data-slot=new-line] [data-action=mark-seen]");
        await evalJson(ab, SETTLED_JS);
        const before = await evalJson<NewLook>(ab, NEW_LINE_JS);
        // The words for this count's plural form (Arabic: "4 وظائف", "11 وظيفة").
        // One phrasing for what is new, in both languages, before and after a mark (taste review: "since yesterday" and
        // "from the last check" for the same group).
        const said = m[`inbox.new.${pluralForm(before.rows, lang)}`].replace("{n}", String(before.rows));
        if (!before.mark || !before.rows || before.badge !== before.rows || !before.line?.startsWith(said) || /\d/.test(before.heading ?? "")) {
          problems.push({ where: shot, rule: "new-line", detail: `before Mark all as read gave ${JSON.stringify(before)}; expected "${said}" with Mark all as read in the status line, the bar's count equal to the New rows, and no count in the New heading` });
        }
        await ab("click", "[data-slot=new-line] [data-action=mark-seen]");
        await evalJson(ab, `new Promise((r) => { const gone = () => (document.querySelector("[data-slot=new-line]") ? setTimeout(gone, 50) : r("1")); gone(); })`);
        await evalJson(ab, SETTLED_JS);
        const after = await evalJson<NewLook>(ab, NEW_LINE_JS);
        if (after.line !== null || after.rows || after.badge || !after.focus || !after.toast.includes(m["inbox.markedSeen"]) || !after.toast.includes(m["inbox.undo"])) {
          problems.push({ where: shot, rule: "new-line", detail: `after Mark all seen gave ${JSON.stringify(after)}; expected no line, no New group, no count in the bar, focus on a row with its focus ring showing and a toast saying "${m["inbox.markedSeen"]}" with Undo` });
        }
        problems.push(...(await checkPage(ab, shot)));
        await ab("screenshot", join(SHOTS_DIR, `${shot}.png`));
        shots++;
        // Scrolled to the end with the toast up, the last row clears it (taste review: at 720 the toast covered the
        // last row's band word).
        const clear = await evalJson<{ row: number; toast: number; across: boolean } | null>(ab, `JSON.stringify((() => { scrollTo(0, document.documentElement.scrollHeight); const t = document.querySelector(".toast"); const rows = [...document.querySelectorAll("main li[data-job]")];
          const last = rows[rows.length - 1]; if (!t || !last) return null; const r = last.getBoundingClientRect(); const b = t.getBoundingClientRect();
          return { row: Math.round(r.bottom), toast: Math.round(b.top), across: r.left < b.right && b.left < r.right }; })())`);
        if (!clear || (clear.across && clear.row > clear.toast)) problems.push({ where: shot, rule: "toast-clear", detail: `scrolled to the end gave ${JSON.stringify(clear)}; expected the last row to end above the toast` });
      }

      // Text size at its largest: every screen scales words, icons and controls together, with nothing spilling out of
      // the bar, no sideways scroll and no word cut off (scan rules bar-spill, horizontal-scroll, hard-clip, and
      // tall-control measured at this size).
      {
        const normal = servers.base("normal", lang);
        await ab("open", `${normal}/settings?lang=${lang}`);
        await evalJson(ab, `(localStorage.setItem("textSize", "larger"), "1")`);
        for (const screen of SCREENS) {
          const shot = `flow-text-larger-${screen.id}-${lang}-${theme}-${viewport.width}`;
          await ab("open", `${normal}${screen.path}?lang=${lang}&scenario=normal`);
          await ab("wait", `main[data-screen="${screen.id}"]`);
          await ab("wait", "main h2, main ul, main [role=status], main [data-slot=no-jobs-line]");
          await evalJson(ab, SETTLED_JS);
          const size = await evalJson<{ root: string; icon: number }>(ab, TEXT_SIZE_JS);
          if (size.root !== "20px" || size.icon !== 30) problems.push({ where: shot, rule: "text-size", detail: `gave ${JSON.stringify(size)}; expected a 20px root and the bar's 24px icons drawn at 30px` });
          problems.push(...(await checkPage(ab, shot)));
          await ab("screenshot", join(SHOTS_DIR, `${shot}.png`));
          shots++;
        }
        await evalJson(ab, `(localStorage.removeItem("textSize"), "1")`);
      }

      // Settings states, each from its own made-up user: a save that never answers, a save that fails, an update
      // printing its first lines and still running, an update that cannot reach the remote, and OpenCode's models.
      {
        const m = lang === "ar" ? ar : en;
        const settingsShot = async (name: string, at: string, act: () => Promise<void>, check: () => Promise<string | null>) => {
          const shot = `flow-settings-${name}-${lang}-${theme}-${viewport.width}`;
          await ab("open", `${at}/settings?lang=${lang}`);
          await ab("wait", "[data-slot=settings-browser] [role=radio]");
          await act();
          await evalJson(ab, SETTLED_JS);
          // A GlassTabs lens slides on WebGL, outside getAnimations(): wait until it has landed on the new choice.
          await evalJson(ab, `new Promise((r) => { const still = () => (document.querySelector("[data-glass-moving]") ? setTimeout(still, 50) : r("1")); still(); })`);
          const wrong = await check();
          if (wrong) problems.push({ where: shot, rule: "settings-state", detail: wrong });
          problems.push(...(await checkPage(ab, shot)));
          await ab("screenshot", join(SHOTS_DIR, `${shot}.png`));
          shots++;
        };
        const saveState = `JSON.stringify(document.querySelector("[data-slot=settings-browser] [data-slot=save-state]")?.dataset.state ?? null)`;
        const pickWindow = async () => void (await ab("click", '[data-slot=settings-browser] [role=radio][aria-checked="false"]'));
        await settingsShot("saving", servers.settings("saving"), async () => {
          await pickWindow();
          await ab("wait", "[data-slot=settings-browser] [data-slot=save-state][data-state=saving]");
        }, async () => {
          const state = await evalJson<string | null>(ab, saveState);
          const kept = await evalJson<boolean>(ab, `JSON.stringify(document.querySelector('[data-slot=settings-browser] [role=radio][aria-checked="true"]')?.textContent === ${JSON.stringify(m["settings.browser.visible"])})`);
          return state === "saving" && kept ? null : `gave ${state}, choice shown ${kept}; expected saving with the new choice shown at once`;
        });
        await settingsShot("save-failed", servers.settings("saveFailed"), async () => {
          await pickWindow();
          await ab("wait", "[data-slot=settings-browser] [data-action=save-retry]");
        }, async () => {
          const state = await evalJson<string | null>(ab, saveState);
          return state === "failed" ? null : `gave ${state}; expected failed with Try again`;
        });
        await settingsShot("update-running", servers.settings("updating"), async () => {
          await ab("click", "[data-slot=settings-update] [data-action=update]");
          await ab("wait", "[data-slot=update][data-state=running] [data-slot=update-output] li");
        }, async () => {
          const lines = await evalJson<number>(ab, `JSON.stringify(document.querySelectorAll("[data-slot=update-output] li").length)`);
          return lines >= 3 ? null : `the output shows ${lines} lines; expected the first lines streamed while it runs`;
        });
        await settingsShot("update-failed", servers.settings("updateFailed"), async () => {
          await ab("click", "[data-slot=settings-update] [data-action=update]");
          await ab("wait", "[data-slot=update][data-state=failed]");
        }, async () => {
          const out = await evalJson<{ lines: number; retry: boolean }>(ab, `JSON.stringify({ lines: document.querySelectorAll("[data-slot=update-output] li").length, retry: !!document.querySelector("[data-slot=update] [data-action=update]") })`);
          return out.lines && out.retry ? null : `gave ${JSON.stringify(out)}; expected the printed words kept and Try again`;
        });
        // Paused until a day: the line where the next check shows says until when, with Resume now, and the date is in
        // the pause field.
        const checksInView = async () => void (await evalJson(ab, `(document.querySelector("[data-slot=settings-checks]").scrollIntoView({ block: "center" }), "1")`));
        await settingsShot("paused", servers.paused(lang), checksInView, async () => {
          const out = await evalJson<ChecksLook>(ab, CHECKS_JS);
          const word = m["status.paused"].split("{day}")[0]!.trim();
          return out.paused && out.resume && out.next?.includes(word) && out.pause && out.lookBack ? null : `gave ${JSON.stringify(out)}; expected "${word} …" with Resume now where the next check shows, the day in the pause field, and the look further back row`;
        });
        // Resumed, then a check looking back 7 days started from Settings: the line is the next check again and the bar's
        // button counts the companies.
        await settingsShot("look-back", servers.paused(lang), async () => {
          await checksInView();
          await ab("click", "[data-slot=checks] [data-action=resume]");
          await ab("wait", "[data-fact=next]:not([data-paused])");
          await ab("click", '[data-slot=look-back] [role=radio][aria-checked="false"]');
          await ab("click", "[data-slot=look-back] [data-action=look-back]");
          await ab("wait", 'nav [data-action="refresh"][data-working]');
        }, async () => {
          const out = await evalJson<ChecksLook>(ab, CHECKS_JS);
          // Check now sits under the 7/14/30 choice, not beside it (release review); the next check keeps the schedule's
          // time, since a one-off look-back runs now and does not move the scheduled one.
          const at = new Date();
          at.setHours(18, 0, 0, 0);
          return !out.paused && !out.resume && !out.pause && out.working && out.under && out.next?.includes(formatTime(at, lang)) ? null : `gave ${JSON.stringify(out)}; expected the pause gone with no Resume now, the bar's button checking, Check now under the choice, and the next check at the schedule's ${formatTime(at, lang)}`;
        });
        // With no AI chosen, nothing is picked for the user: no runtime, no model, and a plain line saying jobs wait.
        await settingsShot("not-chosen", servers.notChosen, async () => {}, async () => {
          const out = await evalJson<{ line: boolean; picked: number; models: boolean }>(ab, `JSON.stringify({ line: !!document.querySelector("[data-slot=not-chosen]"), picked: document.querySelectorAll('[data-slot=runtime] [role=radio][aria-checked="true"]').length, models: !!document.querySelector("[data-slot=models]") })`);
          return out.line && out.picked === 0 && !out.models ? null : `gave ${JSON.stringify(out)}; expected the not-chosen line with no runtime picked and no model list`;
        });
        await settingsShot("models", servers.settings("saving"), async () => {
          await ab("click", '[data-slot=runtime] [role=radio][aria-checked="false"]');
          await ab("wait", "[data-slot=models] [data-model]");
        }, async () => {
          const out = await evalJson<{ models: number; free: number; note: boolean; picked: number; save: boolean; ids: string[]; why: boolean }>(ab, `JSON.stringify({ models: document.querySelectorAll("[data-slot=models] [data-model]").length, free: document.querySelectorAll("[data-slot=models] [data-slot=free]").length, note: !!document.querySelector("[data-slot=free-note]"), picked: document.querySelectorAll('[data-slot=models] [role=radio][aria-checked="true"]').length, save: !!document.querySelector("[data-action=scoring-save]")?.matches("[data-disabled], :disabled"),
            ids: [...document.querySelectorAll("[data-slot=models] [data-model]")].map((l) => l.innerText).filter((t) => /[/@]/.test(t)), why: !!document.querySelector("[data-action=scoring-save]")?.getAttribute("aria-describedby") && !!document.querySelector("[data-slot=save-why]")?.getClientRects().length })`);
          // Models by the names people read, never a raw id (DESIGN: no IDs); Save stays pressable and says nothing
          // until pressed (taste review: a reason beside a disabled Save said it twice).
          if (out.models !== 3 || out.free !== 2 || !out.note || out.picked !== 0 || out.save || out.ids.length || out.why) return `gave ${JSON.stringify(out)}; expected OpenCode's 3 models by name with no raw id, 2 marked free with the note, none picked, and Save pressable with no reason shown yet`;
          await ab("click", "[data-action=scoring-save]");
          await ab("wait", "[data-slot=save-why]");
          await evalJson(ab, SETTLED_JS);
          const pressed = await evalJson<{ why: boolean; alert: boolean }>(ab, `JSON.stringify({ why: !!document.querySelector("[data-action=scoring-save]")?.getAttribute("aria-describedby"), alert: document.querySelector("[data-slot=save-why]")?.getAttribute("role") === "alert" })`);
          const lit = await evalJson<boolean>(ab, LIT_JS("[data-action=scoring-save]"));
          return pressed.why && pressed.alert && lit ? null : `pressed with no model, gave ${JSON.stringify({ ...pressed, lit })}; expected the reason said once, beside Save and tied to it, and Save drawn at full strength under the pointer`;
        });
      }

      // "Less of this" before any rule. Each shot checks what the line or empty state offers.
      const lessShot = async (shot: string, url: string, ready: string, want: (l: LessLook) => boolean, expect: string, click?: string) => {
        const where = `flow-less-${shot}-${lang}-${theme}-${viewport.width}`;
        await ab("open", url);
        if (click) {
          await ab("wait", click);
          await ab("click", click);
        }
        await ab("wait", ready);
        await evalJson(ab, SETTLED_JS);
        const look = await evalJson<LessLook>(ab, LESS_JS);
        if (!want(look) || look.points) problems.push({ where, rule: "less", detail: `gave ${JSON.stringify(look)}; expected ${expect}` });
        problems.push(...(await checkPage(ab, where)));
        await ab("screenshot", join(SHOTS_DIR, `${where}.png`));
        shots++;
      };
      // The nudge sits in the Inbox, where the skips are, as one line with its one button.
      await lessShot("nudge", `${servers.less.ready(lang)}/?lang=${lang}`, '[data-slot="less-line"][data-state="nudge"] [data-action="propose"]', (l) => l.line === "nudge", "the nudge line in the Inbox");
      const propose = 'main [data-action="propose"]';
      await lessShot("ready", `${servers.less.ready(lang)}/less?lang=${lang}`, propose, (l) => l.actions === 1, "no rules yet, with Suggest rules as its one button");
      await lessShot("not-chosen", `${servers.less.notChosen}/less?lang=${lang}`, 'main [data-action="choose-ai"]', (l) => l.actions === 1, "no rules yet, with Set up scoring and no model chosen for the user");
      await lessShot("proposing", `${servers.less.hang}/less?lang=${lang}`, '[data-slot="less-running"]', (l) => l.actions === 0, "the AI at work, with nothing to press", propose);
      await lessShot("failed", `${servers.less.fail}/less?lang=${lang}`, 'main [data-state="error"] [data-action="propose"]', (l) => l.actions === 1, "a failure in words with Try again", propose);

      // On Companies the card being read says so, and Refresh opens the list of sources over the cards: the one
      // read is done, the other still being read.
      const sources = `flow-refresh-popover-${lang}-${theme}-${viewport.width}`;
      await ab("open", `${servers.refreshing}/companies?lang=${lang}`);
      await ab("wait", '[data-health="checking"]');
      await ab("click", 'nav [data-action="refresh"]');
      await ab("wait", '[data-slot="refresh-sources"] li');
      await evalJson(ab, SETTLED_JS);
      const listed = await evalJson<{ states: string[] } | null>(ab, LIST_JS);
      if (JSON.stringify(listed?.states) !== JSON.stringify(["done", "working"])) problems.push({ where: sources, rule: "refresh-sources", detail: `listed ${JSON.stringify(listed)}; expected ["done","working"], the companies in their own order, the first read and the second being read` });
      problems.push(...(await checkPage(ab, sources)));
      await ab("screenshot", join(SHOTS_DIR, `${sources}.png`));
      shots++;

      // The list under stress. Each made-up user is its own server, so this session's clicks start its own check.
      type Listed = { inside: boolean; rows: number; cutRows: number; cue: boolean; moreBelow: boolean; overflowing: number; scrolls: boolean; states: string[]; reasons: number; retries: number; words: number; fixes: number; offline: boolean; again: boolean; iconed: number; checkAll: number; outlined: number; edge: number | null; overhang: number | null; rhythm: { inside: number; between: number | null } | null };
      const stress = async (kind: RefreshBreak, waitFor: string, want: (l: Listed) => boolean, expect: string, then?: () => Promise<void>) => {
        const shot = `flow-refresh-${kind === "failed" && then ? "restart" : kind}-${lang}-${theme}-${viewport.width}`;
        if (then) await then();
        await ab("wait", waitFor);
        // Twice: the list's more-below mark can clear a frame after the first settle gathered its transitions, and the
        // edge's fade-out then reads its first frame, fully drawn (offline list, release runs 7 to 9).
        await evalJson(ab, SETTLED_JS);
        await evalJson(ab, SETTLED_JS);
        const l = await evalJson<Listed | null>(ab, LIST_JS);
        // A row cut by the list's edge always comes with the drawn lower edge saying more waits below.
        const rhythm = !l?.rhythm || (l.rhythm.inside <= 8 && (l.rhythm.between === null || l.rhythm.between >= 24));
        if (!l || !l.inside || l.edge === null || Math.abs(l.edge) > 2 || l.overhang !== 0 || l.overflowing || (l.moreBelow !== l.cue) || !rhythm || !want(l)) problems.push({ where: shot, rule: "refresh-break", detail: `gave ${JSON.stringify(l)}; expected ${expect}, inside the window with its inline-end edge on its button's and no narrower than it, no row overflowing, its lower edge drawn exactly while more rows wait below, and each failed entry's words at most 8px apart with 24px or more to the next entry` });
        problems.push(...(await checkPage(ab, shot)));
        await ab("screenshot", join(SHOTS_DIR, `${shot}.png`));
        shots++;
      };
      const begin = async (kind: RefreshBreak) => {
        await ab("open", `${servers.refreshBreak(kind).base}/?lang=${lang}`);
        await ab("wait", 'nav [data-action="refresh"]');
        await ab("click", 'nav [data-action="refresh"]');
      };
      await begin("one");
      await stress("one", '[data-slot="refresh-sources"] [data-state="working"]', (l) => l.rows === 1 && l.states[0] === "working", "one company being checked");
      await begin("sixty");
      await stress("sixty", '[data-slot="refresh-sources"] [data-state="working"]', (l) => l.rows === 60 && l.scrolls && l.cue && l.states.includes("failed"), "sixty rows scrolling inside the list with its lower edge drawn");
      await begin("failed");
      // The page's own Check all again comes with the status that says the check failed, a moment after the list's rows.
      await stress("failed", 'main [data-action="refresh-first"]', (l) => l.rows === 6 && l.cutRows === 0 && l.states.every((s) => s === "failed") && l.reasons === 6 && l.retries === 6 && l.fixes === 2 && !l.again && l.words === 0 && l.iconed === 6 && l.checkAll === 1 && l.outlined === 0, "six failed rows, each with its reason behind the warning icon and Try again and Fix link (for the two gone pages) as text actions, and Check all again once, the page's own, with none in the list and no status word repeated on every row");
      {
        // Under the list, the empty Inbox owns up to the failed check and offers to check again, not to follow more.
        const inbox = await evalJson<{ failed: boolean; again: boolean; follow: boolean; red: number }>(ab, `JSON.stringify({ failed: !!document.querySelector("main [data-state=error]"), again: !!document.querySelector("main [data-action=refresh-first]")?.getClientRects().length, follow: !!document.querySelector('main a[href="/companies"]'), red: [...document.querySelectorAll("main h2, main .text-danger-text")].filter((e) => e.getClientRects().length).length })`);
        if (!inbox.failed || !inbox.again || inbox.follow || inbox.red) problems.push({ where: `flow-refresh-failed-${lang}-${theme}-${viewport.width}`, rule: "inbox-missed", detail: `the empty Inbox gave ${JSON.stringify(inbox)}; expected one muted line with Check all again shown while the list is open, no second red heading (the bar says the failure), and no Follow more companies` });
      }
      // With jobs already in the Inbox the list stays, and the failure is the status line over it with the page's one
      // Check all again inline; the bar's list has none (owner: one retry-all, owned by the page).
      await begin("failed-jobs");
      await stress("failed-jobs", 'main [data-slot=missed-line] [data-action="refresh-first"]', (l) => l.rows === 6 && l.states.every((s) => s === "failed") && !l.again && l.checkAll === 1, "six failed rows and Check all again once, the page's own, with none in the list");
      {
        const kept = await evalJson<{ rows: number; line: string; boxed: boolean }>(ab, `JSON.stringify({ rows: document.querySelectorAll("main li[data-job]").length, line: document.querySelector("main [data-slot=inbox-line] > [data-slot=missed-line]") ? "status" : "none",
          boxed: (() => { const b = document.querySelector("main [data-slot=missed-line] [data-action=refresh-first]"); const c = b && getComputedStyle(b); return !!c && ((parseFloat(c.borderTopWidth) > 0 && c.borderTopStyle !== "none") || c.backgroundColor !== "rgba(0, 0, 0, 0)"); })() })`);
        if (!kept.rows || kept.line !== "status" || kept.boxed) problems.push({ where: `flow-refresh-failed-jobs-${lang}-${theme}-${viewport.width}`, rule: "inbox-missed", detail: `the Inbox with jobs gave ${JSON.stringify(kept)}; expected its jobs still listed under the status line saying the check failed, with Check all again as a text action` });
      }
      // Started again while the list is open: the same list turns to the new run without closing.
      await stress("failed", '[data-slot="refresh-sources"] [data-state="working"]', (l) => l.states.includes("working") && !l.again, "the open list showing the new run", () => ab("click", '[data-refresh-list] [data-action="source-retry"]').then(() => undefined));
      await begin("offline");
      await stress("offline", '[data-slot="refresh-offline"]', (l) => l.offline && l.states.every((s) => s === "failed"), "every read failed, with one line about the connection");
      await ab("press", "Escape");

      // Tracker moves, each written to its own made-up user's CSV: a card dragged from Ready to send to Applied (shot
      // mid-drag), one carried by keyboard from Applied to Interviewing (shot while picked up), and the menu a click
      // opens taking one to Ended, which asks how it ended.
      const own = servers.own("normal");
      const stageOf = (key: string | null) => readApplications(own.ws.repo).find((a) => a.key === key)?.stage ?? "missing";
      await ab("open", `${own.base}/tracker?lang=${lang}`);
      await ab("wait", '[data-slot="board-card"]');
      await evalJson(ab, SETTLED_JS);

      const drag = `flow-tracker-drag-${lang}-${theme}-${viewport.width}`;
      await ab("wait", CARD_IN("drafted"));
      const from = await evalJson<{ x: number; y: number; key: string; top: number }>(ab, BOX_JS(CARD_IN("drafted")));
      await ab("mouse", "move", String(from.x), String(from.y));
      await ab("mouse", "down");
      const to = await evalJson<{ x: number; top: number }>(ab, BOX_JS('[data-slot="board-column"][data-stage="applied"]', false));
      // Held where the copy's top sits just inside the column, as a person aims a card at a column, so the copy shows
      // over the cards it joins and not over the heading (taste review: the copy covered "Applied 4").
      for (const step of [0.2, 0.5, 0.8, 1]) {
        await ab("mouse", "move", String(Math.round(from.x + (to.x - from.x) * step)), String(Math.round(from.y + (to.top + (from.y - from.top) + 4 - from.y) * step)));
      }
      await evalJson(ab, SETTLED_JS);
      const over = await evalJson<string | null>(ab, `JSON.stringify(document.querySelector('[data-slot="board-column"][data-over]')?.dataset.stage ?? null)`);
      // The lifted copy is lighter than a resting card where the theme has a lighter fill (dark), and its facts speak
      // for the column under it, not the one it left (taste review: "Send by" over Applied).
      const lifted = await evalJson<{ facts: string; fill: string; resting: string; raised: string; same: boolean } | null>(ab, `JSON.stringify((() => { const p = document.querySelector("[data-drag-preview]"); const c = document.querySelector('[data-slot="board-card"]:not([data-dragging])');
        if (!p || !c) return null; const probe = document.createElement("i"); probe.style.color = "var(--color-surface-raised)"; document.body.append(probe); const raised = getComputedStyle(probe).color; probe.remove();
        // The copy keeps a resting card's size and title size, so its words do not change and it stays in its gutter.
        const title = (e) => getComputedStyle(e.querySelector(".line-clamp-2")).fontSize; const w = (e) => Math.round(e.getBoundingClientRect().width);
        return { facts: p.querySelector("[data-slot=card-facts]")?.textContent ?? "", fill: getComputedStyle(p).backgroundColor, resting: getComputedStyle(c).backgroundColor, raised,
          same: title(p) === title(c) && w(p) === w(c) && ["none", "1"].includes(getComputedStyle(p).scale) }; })())`);
      {
        const m = lang === "ar" ? ar : en;
        const says = (words: string) => lifted?.facts.includes(words.split(/\{date\}|\{n\}/)[0]!.trim()) ?? false;
        if (!lifted || !lifted.same || lifted.fill !== lifted.raised || (theme === "dark" && lifted.fill === lifted.resting) || says(m["tracker.closes.other"]) || !says(m["tracker.applied"])) {
          problems.push({ where: drag, rule: "tracker-lifted", detail: `the lifted card gave ${JSON.stringify(lifted)}; expected the raised fill, the Applied column's fact, and the resting card's size and title size` });
        }
      }
      await ab("screenshot", join(SHOTS_DIR, `${drag}.png`));
      shots++;
      await ab("mouse", "up");
      await ab("wait", `${CARD_IN("applied")}[data-key="${from.key}"]`);
      await evalJson(ab, SLEEP_JS(300));
      if (over !== "applied" || stageOf(from.key) !== "applied") {
        problems.push({ where: drag, rule: "tracker-drag", detail: `mid-drag the column over was ${over}, and the CSV row is ${stageOf(from.key)}; expected applied for both` });
      }
      problems.push(...(await checkPage(ab, drag)));

      const keys = `flow-tracker-keyboard-${lang}-${theme}-${viewport.width}`;
      await ab("wait", CARD_IN("applied"));
      const card = await evalJson<{ key: string }>(ab, BOX_JS(CARD_IN("applied")));
      await ab("focus", `[data-slot="board-card"][data-key="${card.key}"]`);
      await ab("press", " ");
      // Toward the next column visually: right in English, left in Arabic.
      await ab("press", lang === "ar" ? "ArrowLeft" : "ArrowRight");
      await evalJson(ab, SETTLED_JS);
      await ab("screenshot", join(SHOTS_DIR, `${keys}.png`));
      shots++;
      // ui-sdk writes the announcement a moment after the move; keyboard moves do not animate, so nothing above waited.
      await evalJson(ab, SLEEP_JS(400));
      const said = await evalJson<string>(ab, `JSON.stringify([...document.querySelectorAll("[aria-live]")].map((e) => e.textContent).join(" "))`);
      await ab("press", " ");
      await evalJson(ab, SLEEP_JS(400));
      const focused = await evalJson<string | null>(ab, "JSON.stringify(document.activeElement?.dataset.key ?? null)");
      const interview = (lang === "ar" ? ar : en)["tracker.stage.interview"];
      if (stageOf(card.key) !== "interview" || focused !== card.key || !said.includes(interview)) {
        problems.push({ where: keys, rule: "tracker-keyboard", detail: `the CSV row is ${stageOf(card.key)}, focus on ${focused}, announced "${said}"; expected interview, the card focused and "${interview}" announced` });
      }
      problems.push(...(await checkPage(ab, keys)));

      const end = `flow-tracker-end-${lang}-${theme}-${viewport.width}`;
      await ab("wait", CARD_IN("interview"));
      const ending = await evalJson<{ key: string }>(ab, BOX_JS(CARD_IN("interview")));
      // The card's menu from the keyboard (Shift+F10, as the menu key does), shot open: every other stage as "Move to".
      const menuShot = `flow-tracker-menu-${lang}-${theme}-${viewport.width}`;
      await ab("focus", `[data-slot="board-card"][data-key="${ending.key}"]`);
      await ab("press", "Shift+F10");
      await ab("wait", '[data-surface="menu"] [role="menuitem"][data-stage="ended"]');
      await evalJson(ab, SETTLED_JS);
      const items = await evalJson<number>(ab, MENU_ITEMS_JS);
      if (items !== 4) problems.push({ where: menuShot, rule: "tracker-menu", detail: `the menu lists ${items} stages; expected the four other stages` });
      problems.push(...(await checkPage(ab, menuShot)));
      await ab("screenshot", join(SHOTS_DIR, `${menuShot}.png`));
      shots++;
      await ab("click", '[data-surface="menu"] [role="menuitem"][data-stage="ended"]');
      await ab("wait", '[data-surface="sheet"] [role="radio"]');
      await evalJson(ab, SETTLED_JS);
      const radios = await evalJson<number>(ab, `JSON.stringify(document.querySelectorAll('[data-surface="sheet"] [role="radio"][aria-checked="false"]').length)`);
      // Save is the dialog's filled button: waiting (unavailable) until an ending is picked, then filled in the text colour.
      const before = await evalJson<SaveLook>(ab, SAVE_JS);
      if (radios !== 5 || !before.disabled) problems.push({ where: end, rule: "tracker-end", detail: `${radios} unpicked endings, Save ${JSON.stringify(before)}; expected all five unpicked and Save unavailable` });
      problems.push(...(await checkPage(ab, end)));
      await ab("screenshot", join(SHOTS_DIR, `${end}.png`));
      shots++;
      const picked = `flow-tracker-end-picked-${lang}-${theme}-${viewport.width}`;
      await ab("click", '[data-surface="sheet"] [role="radio"]');
      await evalJson(ab, SETTLED_JS);
      const after = await evalJson<SaveLook>(ab, SAVE_JS);
      if (after.disabled || !after.filled) problems.push({ where: picked, rule: "tracker-end", detail: `Save ${JSON.stringify(after)} once an ending is picked; expected available and filled in the text colour` });
      problems.push(...(await checkPage(ab, picked)));
      await ab("screenshot", join(SHOTS_DIR, `${picked}.png`));
      shots++;
      await ab("press", "Escape");
    }

    // Reduced transparency: every glass surface and Liquid Glass control must turn solid.
    await media.set("light", [{ name: "prefers-reduced-transparency", value: "reduce" }]);
    for (const path of ["/settings", "/companies"]) {
      await ab("open", `${base}${path}?lang=${lang}&scenario=normal`);
      await evalJson(ab, SETTLED_JS);
      for (const left of await evalJson<string[]>(ab, SOLID_JS)) {
        problems.push({ where: `${path} ${lang} ${viewport.width} reduced-transparency`, rule: "glass-not-solid", detail: left });
      }
    }
  } catch (e) {
    problems.push({ where: session, rule: "driver", detail: `${e instanceof Error ? e.message : String(e)} (last opened ${opened})` });
  } finally {
    media?.close();
    await systemRunner.exec(["agent-browser", "--session", session, "close"], TIMEOUT_MS);
  }
  return { shots, problems };
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const tag = args.includes("--tag") ? args[args.indexOf("--tag") + 1] ?? "local" : "local";
  if (!args.includes("--skip-build")) {
    const build = Bun.spawnSync([process.execPath, "run", "build"], { cwd: UI_DIR, stdout: "inherit", stderr: "inherit", windowsHide: true });
    if (build.exitCode !== 0) process.exit(1);
  }
  rmSync(SHOTS_DIR, { recursive: true, force: true });
  mkdirSync(SHOTS_DIR, { recursive: true });
  // Made-up users, one per scenario (scripts/scenarios.ts).
  const servers = serveScenarios();
  const results = await Promise.all(LANGS.flatMap((lang) => VIEWPORTS.map((vp) => runSession(servers, tag, lang, vp))));
  await servers.stop();

  const shots = results.reduce((n, r) => n + r.shots, 0);
  const problems = results.flatMap((r) => r.problems);
  const scenarios = SCREENS.reduce((n, s) => n + s.scenarios.length, 0);
  const expected = (scenarios + EXTRA_SHOTS.length) * LANGS.length * THEMES.length * VIEWPORTS.length;
  if (shots !== expected) problems.push({ where: "run", rule: "coverage", detail: `${shots} of ${expected} screenshots taken` });
  const summary =
    `shots: ${problems.length ? "FAIL" : "pass"}, ${shots}/${expected} screenshots, ${problems.length} problems ` +
    `(${SCREENS.length} screens, ${scenarios} screen-scenarios, ${LANGS.join("+")}, ${THEMES.join("+")}, ${VIEWPORTS.map((v) => v.width).join("+")})`;
  const report = [...problems.map((p) => `${p.where}  ${p.rule}  ${p.detail}`), summary].join("\n");
  writeFileSync(join(SHOTS_DIR, "summary.txt"), report + "\n");
  console.log(report);
  process.exit(problems.length ? 1 : 0);
}
