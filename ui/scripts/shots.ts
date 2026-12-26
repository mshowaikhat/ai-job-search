// Screenshots of every screen and state of the app, from made-up data, into ui/.shots/<state>/<viewport>-<theme>-<mode>-<lang>.png,
// so a person (or the next worker) can look at the whole app in one folder.
//
//   bun scripts/shots.ts --changed <base> --lang en,ar   the states this branch's change reaches since <base>, minus
//                                                         those already passed (the way to shoot a change)
//   bun scripts/shots.ts --failed                         again, the shots that failed last time
//   bun scripts/shots.ts --changed <base> --plan          only say which states the change needs, and why
//   bun scripts/shots.ts --state inbox,inbox-menu --viewport 1707 --theme neutral --mode light --lang en
//   bun scripts/shots.ts                                  every state in every viewport, theme, mode and language
//   bun scripts/shots.ts --list                           the state names
//
// Flags (each a comma list): --state, --viewport (by width), --theme, --mode, --lang. Also --jobs N (browsers at once,
// default 3) and --no-build (use the page already built into .shots/dist, if it was built from the files as they are).
// --plan takes --head <ref> to plan a commit instead of the working tree.
//
// --changed works the states out from the code (scripts/shots_needed.ts says how). It and --failed skip every shot that
// passed before and that the code has not changed for since (ui/.shots/record.json, scripts/shots_record.ts). --state
// and a run of everything shoot what they name. Each run ends with a summary, also
// in ui/.shots/summary.txt: copy it into the branch's shots.txt.
//
// Every state is a real server state (scripts/scenarios.ts serves one made-up user per kind, no network, no AI), never a
// switch inside the UI. The page is built into ui/.shots/dist, so a rebuild of ui/dist cannot change a run. The browser
// is the agent-browser CLI, headless; each browser has its own session, named ksa-shots-<checkout>, then -2 and so on.
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { LANGS, type Lang } from "../server/scoring/score.ts";
import { screenForPath, type ScreenId } from "../src/screens.ts";
import { FIT_JS, OVERFLOW_JS } from "./overflow.ts";
import { serveShot, SEVERAL_LOOKS, type ShotKind } from "./scenarios.ts";
import { SHIFT_ACTED_JS, SHIFT_BAR, SHIFT_INIT_JS, SHIFT_READ_JS, type ShiftRead } from "./shift.ts";
import { commitOf, EVERY_PAGE, gitTree, mergeBase, needed, repoRoot, workingTree, type Reached, type StateInfo, type Tree } from "./shots_needed.ts";
import { failedStates, readRecord, toShoot, writeRecord } from "./shots_record.ts";

const UI = resolve(import.meta.dir, "..");
const OUT = join(UI, ".shots");
const DIST = join(OUT, "dist");
// Each shot's last result (scripts/shots_record.ts).
const RECORD = join(OUT, "record.json");
// The layout-shift observer (scripts/shift.ts), written here so the browser can load it as an init script.
const SHIFT_INIT = join(OUT, "shift-observer.js").replaceAll("\\", "/");
// Sessions are named after this checkout, so runs in two worktrees at once never drive each other's browsers (seen:
// one run's shots held another run's screen).
const SESSION = `ksa-shots-${Bun.hash(UI).toString(36).slice(0, 6)}`;
// A step that never comes (a wait for a state the page never reaches) ends in this long, not the CLI's default 25 s.
const STEP_TIMEOUT_MS = 10_000;

const VIEWPORTS = { 600: 720, 700: 720, 800: 720, 900: 700, 1024: 768, 1280: 720, 1366: 768, 1536: 864, 1707: 960, 1920: 1080 } as const;
const THEMES = ["neutral", "linen"] as const;
const MODES = ["light", "dark"] as const;

type Item = string[];

// The servers log their runs ("scoring ... stopped") with console.log, silenced while shooting; this script's own lines
// go through `say`.
const say = console.log.bind(console);

// What a page must show before a shot is taken: its fonts loaded, its scenery painted, and no animation that ends still
// running (a spinner or shimmer that repeats for ever does not count).
const STILL = "document.getAnimations().every(a=>a.playState!=='running'||a.effect.getComputedTiming().iterations===Infinity)";
const SETTLED =
  "document.fonts.status==='loaded'&&(!document.querySelector('canvas.art')||document.querySelector('canvas.art').classList.contains('art-on'))" +
  `&&${STILL}`;
const SETTLED_NO_ART = `document.fonts.status==='loaded'&&${STILL}`;

// `!!`: the CLI cannot return a DOM element from a wait, only a value.
const waitFor = (js: string): Item => ["wait", "--fn", `!!(${js})`];
const pause = (ms: number): Item => ["wait", String(ms)];
const click = (selector: string): Item => ["click", selector];
const run = (js: string): Item => ["eval", js];
// A click made from script, as a person's click on it: the shift check gives it the browser's window for input.
const act = (js: string): Item => run(`${SHIFT_ACTED_JS};${js}`);
// The CLI's steps that are a person's input (clicks, keys, typing, Tab to a control); each is marked for the shift check as
// it is taken. A hover is not input to the browser either, and what it moves counts.
const INPUT = new Set(["click", "dblclick", "fill", "type", "press", "focus", "check", "uncheck", "select"]);
const asInput = (steps: Item[]): Item[] => steps.flatMap((step) => (INPUT.has(step[0]!) ? [run(SHIFT_ACTED_JS), step] : [step]));
// The list row whose text has `text` in it, opened as a click on it does.
const rowWith = (text: string) => `[...document.querySelectorAll('li.row')].find(r=>r.textContent.includes(${JSON.stringify(text)}))`;
const openRow = (text: string): Item => act(`${rowWith(text)}.querySelector('.row-btn').click()`);

// Rows by the job they show: the English posting first in the list, an Arabic one, and a scored job of middling fit.
const ENGLISH_JOB = "Senior Data Analyst";
const ARABIC_JOB = "محلل بيانات أول";
const GOOD_JOB = "Business Intelligence Developer";

type Def = {
  kind: ShotKind;
  path?: string;
  // The screens its steps go on to, past the one its path opens. A shot that ends on a screen not named fails.
  opens?: ScreenId[];
  // A shot that changes the server (a click that writes, a job opened and so read) gets a fresh server each time.
  fresh?: boolean;
  // Shot in a browser of its own that asks for reduced motion.
  motion?: boolean;
  // Every request to the server hangs, and the browser's six connections to it are all taken by them. So the art's
  // worker script never loads (the shot waits for everything else), and the last shot's page is left for a blank one
  // first, or the next page could not get a connection to load on.
  hangs?: boolean;
  // Runs once on each server before the page opens.
  before?: (base: string, lang: Lang) => Promise<void>;
  // True in the page once it holds what the state is about.
  ready: string;
  steps?: (lang: Lang) => Item[];
};

const post = async (base: string, path: string, body: unknown) => {
  const res = await fetch(`${base}${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  if (!res.ok) throw new Error(`POST ${path} answered ${res.status}`);
};

const ROWS = "document.querySelector('li.row')";
const SOLO = "document.querySelector('.inbox-solo')";
const RECHECK = "document.querySelector('.recheck')";
const TRACKED = "document.querySelector('.tracker li.row')";
const TOAST = "document.querySelector('.toast')";
// The toast's question once answered: its "Noted" layer is the one showing.
const NOTED = "document.querySelector('.toast-noted:not([data-off])')";
// A narrow window shows the list alone until a job is opened (src/lib/onePane.ts): the open one is opened as a click on
// its row does, so its pane's buttons can be pressed. A wide window has it open already.
const SHOW_OPEN = run(`matchMedia('(width < 1000px)').matches&&(${SHIFT_ACTED_JS},document.querySelector('li.row[data-selected] .row-btn').click())`);
const removeThenOther = (): Item[] => [
  SHOW_OPEN,
  click('footer.actions [data-action="not-for-me"]'),
  waitFor("document.querySelector('.toast-choice[data-quiet]')"),
  click(".toast-choice[data-quiet]"),
  waitFor("document.activeElement?.classList.contains('toast-field')"),
];
// A Tracker state: the normal user's Tracker, after these steps.
const tracked = (steps: (lang: Lang) => Item[] = () => [], fresh = false): Def => ({ kind: "normal", path: "/tracker", fresh, ready: TRACKED, steps });
// A group opens, the list scrolls it to the top (a timer, then a smooth scroll), and one of its jobs opens.
const scrolled = (key: string) =>
  `(()=>{const y=document.querySelector('button.group-head[data-group="${key}"]').getBoundingClientRect().top;const still=window.__y===y;window.__y=y;return still})()`;
const group = (key: "lower" | "setAside" | "ended"): Item[] => [
  click(`button.group-head[data-group="${key}"]`),
  pause(350),
  waitFor(scrolled(key)),
  act(`document.querySelector('button.group-head[data-group="${key}"] + .group-body li.row .row-btn').click()`),
];

// ---------------------------------------------------------------- Preferences and Settings

// Preferences once its counts, its choices and its rules (or the words that say there are none) are on the page.
const PREFS = "document.querySelector('.prefs .choice')&&document.querySelector('.prefs .counts dd span:not(.skeleton)')&&document.querySelector('.prefs .item, .prefs .rules-empty')";
// Settings once "How often" shows what is chosen, which waits for this computer's schedule to be read.
const SETTINGS = "document.querySelector('.settings [data-row=schedule] [aria-checked=true]')";
// Preferences once the app's own proposal is listed.
const LEARNED = `${PREFS}&&document.querySelector('.item[data-proposal]')`;
// The schedule row once its Pause can be pressed.
// Pause sits in the "on" note, which is laid out but hidden until the schedule has been read.
const PAUSABLE = "document.querySelector('.settings [data-row=schedule] [data-note=on]:not([aria-hidden]) [data-action=pause]')";
const SHEET_FAILED = "document.querySelector('.sheet-solo .state')";
const SHEET_LOADING = "document.querySelector('.sheet-skeleton')";
// A row low on the sheet, brought into a short window before the shot.
const show = (row: string): Item[] => [run(`document.querySelector('[data-row=${row}]').scrollIntoView({block:'center'})`), pause(150)];
const mark = (row: string, state: string) => waitFor(`document.querySelector('[data-row=${row}] .save-mark[data-state=${state}]')`);
// The ways a person reaches Preferences from a job: "Fewer like this" in a row's menu, and "Change what gets set
// aside" in a set-aside job. The rows and the menu rise into place, and a pointer aimed at one still moving can land on
// its neighbour, so each waits for them to stop.
const fewerLikeThis = (title: string, ready = ".for .item"): Item[] => [
  waitFor(SETTLED),
  run(`(()=>{const r=${rowWith(title)};r.id='shot-row';r.scrollIntoView({block:'center'})})()`),
  ["hover", "#shot-row"],
  click("#shot-row [data-menu-trigger]"),
  waitFor(`document.querySelector('.menu-item[data-action=fewer]')&&${STILL}`),
  click('.menu-item[data-action="fewer"]'),
  waitFor(`document.querySelector('${ready}')`),
];
const whySetAside = (title: string, ready: string): Item[] => [
  click('button.group-head[data-group="setAside"]'),
  pause(350),
  waitFor(scrolled("setAside")),
  // The jobs the user removed head the group; one of them may have this title too, so the last such row is the one
  // the app set aside.
  act(`[...document.querySelectorAll('li.row')].filter(r=>r.textContent.includes(${JSON.stringify(title)})).at(-1).querySelector('.row-btn').click()`),
  waitFor("document.querySelector('.score-status .link')"),
  // A link that wraps over two lines (a narrow pane) has its centre between them, so a click aimed there misses it.
  act("document.querySelector('.score-status .link').click()"),
  waitFor(`document.querySelector('${ready}')`),
];
// A job in the made-up person's list, one set aside by a preference, and one only the AI's reading set aside.
const LISTED_JOB = "Data Engineer";
const REMOTE_JOB = "Business Intelligence Developer";
const POOR_JOB = "Data Entry Clerk";
// A job the made-up person removed ("Not for me"): it heads Set aside.
const REMOVED_JOB = "Head of Analytics";

const PREFERENCES_STATES: Record<string, Def> = {
  preferences: { kind: "prefs", path: "/preferences", ready: PREFS },
  "preferences-places": { kind: "prefs", path: "/preferences", ready: `${PREFS}&&document.querySelector('[data-row=places]')`, steps: () => [run(`document.querySelector('[data-row=places]').scrollIntoView({block:'center'})`), pause(250)] },
  "preferences-fewer": { opens: ["preferences"], kind: "prefs", ready: ROWS, steps: () => fewerLikeThis(LISTED_JOB) },
  "preferences-fewer-done": {
    opens: ["preferences"], kind: "prefs", fresh: true, ready: ROWS,
    steps: () => [...fewerLikeThis(LISTED_JOB), click('.for .item:first-child [data-action="apply"]'), waitFor("document.querySelector('.for [data-action=undo]')&&document.querySelector('.toast')")],
  },
  "preferences-fewer-removed": {
    opens: ["preferences"], kind: "prefs", ready: ROWS,
    // Its company is followed and its city is where most of the list is, so nothing is offered and the page says so.
    steps: () => [click('button.group-head[data-group="setAside"]'), pause(350), waitFor(scrolled("setAside")), ...fewerLikeThis(REMOVED_JOB, ".for .for-note[data-quiet]")],
  },
  "preferences-why": { opens: ["preferences"], kind: "prefs", fresh: true, ready: ROWS, steps: () => whySetAside(REMOTE_JOB, ".for .item") },
  "preferences-why-done": {
    opens: ["preferences"], kind: "prefs", fresh: true, ready: ROWS,
    steps: () => [...whySetAside(REMOTE_JOB, ".for .item"), click('.for [data-action="apply"]'), waitFor("document.querySelector('.for [data-action=undo]')&&document.querySelector('.toast')")],
  },
  "preferences-why-fixed": { opens: ["preferences"], kind: "prefs", fresh: true, ready: ROWS, steps: () => whySetAside(POOR_JOB, ".for .for-note[data-quiet]") },
  // A title the AI read as another kind of role: the one way back is to keep that title from now on.
  "preferences-why-ai": { opens: ["preferences"], kind: "asideReasons", fresh: true, ready: ROWS, steps: () => whySetAside("Data Entry Analyst", ".for .item") },
  // A scored posting that asks for more years than the person allows: the way back is the limit that keeps it.
  "preferences-why-years": { opens: ["preferences"], kind: "asideReasons", fresh: true, ready: ROWS, steps: () => whySetAside("Lead Data Analyst", ".for .item") },
  "preferences-gone": { kind: "prefs", path: "/preferences?job=gone", ready: "document.querySelector('[data-for=gone]')" },
  "preferences-changed": {
    kind: "prefs", fresh: true, path: "/preferences", ready: PREFS,
    steps: () => [click('[data-row="workModes"] .choice[data-value="remote"]'), mark("workModes", "saved"), waitFor("document.querySelector('.toast')")],
  },
  "preferences-keep-one": {
    kind: "prefs", fresh: true, path: "/preferences", ready: PREFS,
    steps: () => [click('[data-row="workModes"] .choice[data-value="hybrid"]'), mark("workModes", "saved"), click('[data-row="workModes"] .choice[data-value="onsite"]'), waitFor("document.querySelector('[data-row=workModes] [role=alert]')")],
  },
  "preferences-rule-off": { kind: "prefs", fresh: true, path: "/preferences", ready: PREFS, steps: () => [click(".item[data-rule] .switch"), waitFor("document.querySelector('.toast')")] },
  "preferences-rule-deleted": {
    kind: "prefs", fresh: true, path: "/preferences", ready: PREFS,
    steps: () => [click('.item[data-rule] [data-action="delete-rule"]'), waitFor("document.querySelector('.toast')&&document.querySelectorAll('.item[data-rule] .switch').length===1")],
  },
  "preferences-suggesting": {
    kind: "prefsSuggesting", fresh: true, path: "/preferences", ready: PREFS,
    steps: () => [click('[data-action="suggest"]'), waitFor("document.querySelector('.suggest [data-busy]')")],
  },
  "preferences-suggest-failed": {
    kind: "prefsSuggestFailed", fresh: true, path: "/preferences", ready: PREFS,
    steps: () => [click('[data-action="suggest"]'), waitFor("document.querySelector('.suggest .for-note')")],
  },
  "preferences-suggest-nothing": {
    kind: "prefs", fresh: true, path: "/preferences", ready: PREFS,
    steps: () => [click('[data-action="suggest"]'), waitFor("document.querySelector('.suggest .for-note')")],
  },
  // Learned from you: the app's own proposal from four removed Presales jobs, new on this visit; its jobs shown; and
  // accepted, with the toast that says what it set aside.
  "preferences-learned": { kind: "prefsLearned", fresh: true, path: "/preferences", ready: LEARNED },
  "preferences-learned-jobs": {
    kind: "prefsLearned", fresh: true, path: "/preferences", ready: LEARNED,
    steps: () => [click('.item[data-proposal] [data-action="see-evidence"]'), waitFor("document.querySelector('.item-jobs')")],
  },
  // One of the jobs was removed with a reason typed in the person's own words: it shows under the job.
  "preferences-learned-note": {
    kind: "prefsLearned", fresh: true, path: "/preferences", ready: LEARNED,
    steps: () => [click('.item[data-proposal] [data-action="see-evidence"]'), waitFor("document.querySelector('.item-note')")],
  },
  "preferences-learned-accepted": {
    kind: "prefsLearned", fresh: true, path: "/preferences", ready: LEARNED,
    steps: () => [click('.item[data-proposal] [data-action="add-rule"]'), waitFor("document.querySelector('.toast')")],
  },
  "preferences-bare": { kind: "prefsBare", path: "/preferences", ready: PREFS },
  "preferences-large": { kind: "large", path: "/preferences", ready: PREFS },
  "preferences-loading": { kind: "loading", path: "/preferences", ready: SHEET_LOADING },
  "preferences-error": { kind: "settingsFailed", path: "/preferences", ready: SHEET_FAILED },
};

const SETTINGS_STATES: Record<string, Def> = {
  settings: { kind: "prefs", path: "/settings", ready: SETTINGS },
  "settings-saved": { kind: "prefs", fresh: true, path: "/settings", ready: SETTINGS, steps: () => [click('[data-row="browser"] [data-value="visible"]'), mark("browser", "saved")] },
  "settings-robots": { kind: "prefs", fresh: true, path: "/settings", ready: SETTINGS, steps: () => [click('[data-row="robots"] [role="switch"]'), mark("robots", "saved"), ...show("robots")] },
  "settings-time": { kind: "prefs", path: "/settings", ready: SETTINGS, steps: () => [click('[data-row="schedule"] .select'), waitFor("document.querySelector('.select-item')")] },
  "settings-saving": { kind: "settingsSaving", fresh: true, path: "/settings", ready: SETTINGS, steps: () => [click('[data-row="browser"] [data-value="visible"]'), mark("browser", "saving")] },
  "settings-save-failed": { kind: "settingsSaveFailed", fresh: true, path: "/settings", ready: SETTINGS, steps: () => [click('[data-row="browser"] [data-value="visible"]'), mark("browser", "failed")] },
  // Telegram channels: the list, a channel added with what its posts gave, and a group refused.
  "settings-telegram": { kind: "telegram", path: "/settings", ready: `${SETTINGS}&&document.querySelector('[data-row=telegram] .tg-item')`, steps: () => show("telegram") },
  "settings-telegram-added": {
    kind: "telegram", fresh: true, path: "/settings", ready: SETTINGS,
    steps: () => [...show("telegram"), ["fill", "[data-row=telegram] .input", "t.me/SampleQuietJobs"], click('[data-action="add-channel"]'), waitFor("document.querySelectorAll('[data-row=telegram] .tg-item').length===3"), mark("telegram", "idle")],
  },
  "settings-telegram-refused": {
    kind: "telegram", fresh: true, path: "/settings", ready: SETTINGS,
    steps: () => [...show("telegram"), ["fill", "[data-row=telegram] .input", "SampleGroupChat"], click('[data-action="add-channel"]'), waitFor("document.querySelector('[data-row=telegram] .sheet-note[data-tone=error]')")],
  },
  "settings-off": { kind: "settingsOff", path: "/settings", ready: "document.querySelector('.settings [data-row=schedule] [data-value=off][aria-checked=true]')" },
  "settings-paused": { kind: "settingsPaused", path: "/settings", ready: "document.querySelector('.settings [data-action=resume]')" },
  "settings-pause-menu": { kind: "prefs", path: "/settings", ready: PAUSABLE, steps: () => [click('[data-row="schedule"] [data-action="pause"]'), waitFor("document.querySelector('.calendar.pause')"), pause(350)] },
  "settings-pause-saved": {
    kind: "prefs", fresh: true, path: "/settings", ready: PAUSABLE,
    steps: () => [click('[data-row="schedule"] [data-action="pause"]'), waitFor("document.querySelector('.calendar.pause')"), click('[data-pause="twoWeeks"]'), mark("schedule", "saved"),
      // The Pause pressed is hidden now, so focus is on Resume, the control that undoes it.
      waitFor("document.activeElement?.dataset.action==='resume'"), pause(350)],
  },
  "settings-pause-ended": { kind: "settingsPauseEnded", path: "/settings", ready: `${SETTINGS}&&document.querySelector('[data-row=schedule] [data-note=on]:not([aria-hidden])')` },
  "settings-schedule-failed": {
    kind: "settingsTaskFailing", fresh: true, path: "/settings", ready: SETTINGS,
    steps: () => [click('[data-row="schedule"] [data-value="daily"]'), waitFor("document.querySelector('[data-row=schedule] .sheet-note[data-tone=error] [data-note=failed]:not([aria-hidden])')&&document.querySelector('[data-row=schedule] .save-mark[data-state=idle]')")],
  },
  "settings-models": { kind: "prefs", path: "/settings", ready: SETTINGS, steps: () => [click('[data-row="ai"] .select'), waitFor("document.querySelector('.select-item')")] },
  "settings-switching": { kind: "prefs", path: "/settings", ready: SETTINGS, steps: () => [click('[data-row="ai"] [data-value="opencode"]'), waitFor("document.querySelector('[data-row=ai] .select-value[data-placeholder]')")] },
  "settings-opencode": { kind: "settingsOpencode", path: "/settings", ready: SETTINGS, steps: () => show("ai") },
  "settings-no-ai": { kind: "settingsNoAi", path: "/settings", ready: SETTINGS, steps: () => show("ai") },
  "settings-not-installed": {
    kind: "settingsNotInstalled", path: "/settings", ready: `${SETTINGS}&&document.querySelector('[data-row=ai] [data-note=missing]:not([aria-hidden])')`,
    steps: () => show("ai"),
  },
  "settings-updating": { kind: "settingsUpdating", fresh: true, path: "/settings", ready: SETTINGS, steps: () => [click('[data-action="update"]'), waitFor("document.querySelector('[data-action=update][data-busy]')")] },
  "settings-update-failed": {
    kind: "settingsUpdateFailed", fresh: true, path: "/settings", ready: SETTINGS,
    steps: () => [click('[data-action="update"]'), waitFor("document.querySelector('[data-row=update] .sheet-note[data-tone=error]')")],
  },
  // Check for updates: nothing newer (the made-up copy is up to date), a newer version with the sentence for the AI agent and
  // a note that local changes are kept, and the same without local changes.
  "settings-update-current": {
    kind: "settingsUpdateCurrent", fresh: true, path: "/settings", ready: SETTINGS,
    steps: () => [click('[data-action="update"]'), waitFor("document.querySelector('[data-row=update] [data-note=current]:not([aria-hidden])')"), ...show("update")],
  },
  "settings-update-newer": {
    kind: "settingsUpdateNewer", fresh: true, path: "/settings", ready: SETTINGS,
    steps: () => [click('[data-action="update"]'), waitFor("document.querySelector('[data-update=newer] [data-say]')"), ...show("update")],
  },
  "settings-update-newer-clean": {
    kind: "settingsUpdateNewerClean", fresh: true, path: "/settings", ready: SETTINGS,
    steps: () => [click('[data-action="update"]'), waitFor("document.querySelector('[data-update=newer] [data-say]')"), ...show("update")],
  },
  // A newer release the app's own look found and the toast already said: the Updates row shows it as Settings opens, its
  // button checks again, and Settings carries a dot.
  "settings-update-known": {
    kind: "settingsUpdateKnown", path: "/settings", ready: `${SETTINGS}&&document.querySelector('[data-update=newer] [data-say]')&&document.querySelector('.nav-dot[data-on]')`,
    steps: () => show("update"),
  },
  // What scoring cost in the last 7 days, as one line beside "Score after each look".
  "settings-cost": { kind: "settingsCost", path: "/settings", ready: `${SETTINGS}&&document.querySelector('[data-cost]')`, steps: () => show("auto") },
  "settings-loading": { kind: "loading", path: "/settings", ready: SHEET_LOADING },
  "settings-error": { kind: "settingsFailed", path: "/settings", ready: SHEET_FAILED },
};

// The Companies screen (src/companies). A followed company is a row; a follow or a search started before the page
// opens is a background task the page finds already going, as a person who came back to the screen would.
const CO = "document.querySelector('.co-row[data-company]')";
// Every followed company's row is the same height, whatever it says.
const ONE_HEIGHT = "new Set([...document.querySelectorAll('.co-row[data-company]')].map(r=>r.getBoundingClientRect().height)).size===1";
// Each letter sits on the line of its rule: the letter's text and the rule share their vertical span.
const LETTER_ON_RULE =
  "[...document.querySelectorAll('.co-letter')].every(h=>{const r=document.createRange();r.selectNodeContents(h.firstChild);const t=r.getBoundingClientRect(),l=h.querySelector('.co-rule').getBoundingClientRect();return l.width>40&&l.top>=t.top&&l.bottom<=t.bottom})";
// The rail stands clear of every row's "..." button, and every letter on it has the same box.
const RAIL_CLEAR =
  "(()=>{const rail=document.querySelector('.co-rail');if(!rail)return true;const a=rail.getBoundingClientRect();const boxes=[...rail.querySelectorAll('button')].map(b=>b.getBoundingClientRect());" +
  "return [...document.querySelectorAll('.co-row [data-menu-trigger]')].every(m=>{const b=m.getBoundingClientRect();return a.right<=b.left||b.right<=a.left||a.bottom<=b.top||b.bottom<=a.top})" +
  "&&new Set(boxes.map(b=>b.height)).size===1&&new Set(boxes.map(b=>b.width)).size===1})()";
const AZ = `${LETTER_ON_RULE}&&${RAIL_CLEAR}`;
// Line two of every row says its parts whole or cuts them at their end, in the language's reading order. (1) A text of more
// than one part (a node or an element each) is a flex row, so each part is a box of its own: parts left in one inline run
// share letter shapes across the gap (an Arabic "ن" and the "م" after it join and both come out cut) and have nothing
// that keeps them apart; the parts a row names `[data-parts]` also stand 8px or more apart and never overlap. (2) In a box
// whose text is cut, the characters still shown are the first ones in reading order: a box cut at its start, or inside a
// name set in the other direction ("...dh Digital Payments"), shows a character after one that is hidden.
const LINE_TWO =
  "[...document.querySelectorAll('.co-row[data-company] .co-line')].every(line=>{" +
  "const text=line.querySelector('.co-text');if(!text)return true;" +
  "const parts=[...text.childNodes].filter(n=>n.nodeType===1||n.textContent.trim());" +
  "if(parts.length>1&&!getComputedStyle(text).display.includes('flex'))return false;" +
  "const rect=n=>{if(n.nodeType===1)return n.getBoundingClientRect();const r=document.createRange();r.selectNodeContents(n);return r.getBoundingClientRect()};" +
  "const apart=[...document.querySelectorAll('[data-parts]')].filter(g=>line.contains(g)).every(g=>{const k=[...g.childNodes].filter(n=>n.nodeType===1||n.textContent.trim()).map(rect);" +
  "return k.every((b,i)=>i===0||Math.max(b.left-k[i-1].right,k[i-1].left-b.right)>=8)});if(!apart)return false;" +
  "return [text,...text.querySelectorAll('*')].every(box=>{if(getComputedStyle(box).overflowX!=='hidden'||box.scrollWidth<=box.clientWidth+1)return true;" +
  "const b=box.getBoundingClientRect(),w=document.createTreeWalker(box,NodeFilter.SHOW_TEXT);let hidden=false,n;" +
  "while((n=w.nextNode())){for(let i=0;i<n.length;i++){if(!n.data[i].trim())continue;const r=document.createRange();r.setStart(n,i);r.setEnd(n,i+1);const c=r.getBoundingClientRect();" +
  "const shown=c.left>=b.left-0.5&&c.right<=b.right+0.5;if(shown&&hidden)return false;if(!shown)hidden=true}}return true})})";
const has = (selector: string) => `document.querySelector(${JSON.stringify(selector)})`;
const task = (body: unknown) => (base: string) => post(base, "/api/tasks", body);
// The rows rise into place on the first paint; a click aimed at one that is still moving can miss it.
const coMenu = (action?: string, name = "Example Co"): Item[] => [
  waitFor(SETTLED),
  click(`.co-row[data-company="${name}"] [data-menu-trigger]`),
  waitFor(has(".menu-item")),
  ...(action ? [click(`.menu-item[data-action="${action}"]`)] : []),
];
const NEW_COMPANY = "Gulf Example Foods";
// The register-interest section starts open; this waits for the rows to settle: a click on a row that moves under the
// pointer lands on its neighbour.
const openInterest = (): Item[] => [waitFor(has(".co-fold-body[data-open]")), waitFor(SETTLED)];
const DESCRIPTION = "fintech companies";
const co = (def: Omit<Def, "path">): Def => ({ ...def, path: "/companies" });
const COMPANIES: Record<string, Def> = {
  companies: co({ kind: "companies", ready: `${CO}&&${has(".sug-row")}&&${AZ}&&${LINE_TWO}` }),
  "companies-new": co({ kind: "companiesNew", ready: `${CO}&&${has(".sug-intro")}` }),
  "companies-problems": co({ kind: "companiesProblems", ready: has(".co-row[data-state=problem]") }),
  "companies-kinds": co({ kind: "lastFailedKinds", ready: `${has(".co-row[data-state=problem]")}&&${has("[data-detail]")}` }),
  "companies-window": co({ kind: "companiesWindow", ready: `${has("[data-company=\"Example Airlines\"][data-state=problem]")}&&${has("[data-company=\"Example Airlines\"] [data-action=open-settings]")}`, steps: () => [run(`document.querySelector('[data-company="Example Airlines"]').scrollIntoView({block:'center'})`), pause(250)] }),
  "companies-robots": co({ kind: "companiesRobots", ready: `${has(".co-row[data-state=problem]")}&&${has("[data-robots-ask]")}` }),
  // A look that held companies back: one read once a day after failing, two left for a later look.
  "companies-held": co({ kind: "companiesHeld", ready: `${has("[data-held=failing]")}&&${LINE_TWO}` }),
  // Names under one letter that each ask for something: a held page, one that did not answer, one from another site. Every
  // row is one height whatever its second line says: the wait never ends otherwise, and the shot fails.
  "companies-cluster": co({
    kind: "companiesCluster",
    ready: `${has("[data-page=held]")}&&${has("[data-page=unsure]")}&&${ONE_HEIGHT}&&${AZ}&&${LINE_TWO}`,
    steps: () => [run(`document.querySelector('[data-company="Sample Logistics"]').scrollIntoView({block:'center'})`), pause(250)],
  }),
  // Keyboard focus in a row: what sits behind its second line shows under it, and the row keeps its height.
  "companies-row-focus": co({
    kind: "companiesCluster",
    ready: has('[data-company="Sample Logistics"] [data-action=retry]'),
    steps: () => [
      waitFor(SETTLED), run(`document.querySelector('[data-company="Sample Logistics"]').scrollIntoView({block:'center'})`), ["focus", '[data-company="Sample Logistics"] [data-action=retry]'], waitFor(`getComputedStyle(${has('[data-company="Sample Logistics"] .co-behind')}).display==='grid'&&${ONE_HEIGHT}`), pause(200)],
  }),
  // "N need your attention" pressed: only those rows, with no letters and no rail.
  "companies-attention": co({
    kind: "companiesCluster",
    ready: has("[data-action=attention]"),
    steps: () => [waitFor(SETTLED), click('[data-action="attention"]'), waitFor(`${has('[data-action="attention"][aria-pressed="true"]')}&&!${has(".co-rail")}&&${ONE_HEIGHT}`), pause(250)],
  }),
  // Look now pressed on four companies: one answered, one failed, two still being read, in one look.
  "companies-looking-several": co({
    kind: "companiesLookingSeveral",
    before: async (base, lang) => {
      for (const company of SEVERAL_LOOKS) await post(base, "/api/refresh", { company, lang });
    },
    ready: [
      has('[data-company="Riyadh Digital Payments"][data-state=looking]'), has('[data-company="Sample Retail Group"][data-state=looking]'),
      has('[data-company="Example Co"]:not([data-state=looking])'), has('[data-company="Sample Health"]:not([data-state=looking])'), ONE_HEIGHT,
    ].join("&&"),
  }),
  // The pointer on a suggestion: Skip and Follow over the row's end.
  "companies-suggest-hover": co({ kind: "companies", ready: has(".sug-row"), steps: () => [waitFor(SETTLED), ["hover", ".sug-row"], pause(250)] }),
  "companies-empty-list": co({ kind: "companiesEmpty", ready: has("[data-company=\"Sample Retail Group\"] [data-read]"), steps: () => [run(`document.querySelector('[data-company="Sample Retail Group"]').scrollIntoView({block:'center'})`), pause(250)] }),
  // The register-interest section: open (the way it starts), folded by the person, with one task marked done and the done
  // ones shown, and among eight companies.
  "companies-interest": co({ kind: "companiesInterest", ready: has("[data-interest]"), steps: () => [...openInterest()] }),
  "companies-interest-folded": co({ kind: "companiesInterest", ready: has("[data-interest]"), steps: () => [...openInterest(), click('[data-action="interest-fold"]'), waitFor(`!${has(".co-fold-body[data-open]")}`), pause(450)] }),
  "companies-interest-done": co({
    kind: "companiesInterest",
    fresh: true,
    ready: has("[data-interest]"),
    steps: () => [
      ...openInterest(),
      click('[data-task="Sample Retail Group"] [data-action=interest-done]'),
      waitFor(has('[data-action="interest-show-done"]')),
      pause(450),
      click('[data-action="interest-show-done"]'),
      waitFor(has('[data-task="Sample Retail Group"][data-done]')),
      pause(450),
    ],
  }),
  // Six doors under one followed name, told apart by their kind and where they lead; the done and skipped ones shown; one
  // skipped with its toast; and the suggestions' own skip, with its toast and the skipped list opened.
  "companies-interest-doors": co({ kind: "companiesInterestDoors", ready: has("[data-interest]"), steps: () => [...openInterest()] }),
  "companies-interest-skipped": co({
    kind: "companiesInterestDoors",
    ready: has("[data-interest]"),
    steps: () => [...openInterest(), click('[data-action="interest-show-done"]'), waitFor(has('.co-task[data-state="skipped"]')), pause(250)],
  }),
  "companies-interest-skip": co({
    kind: "companiesInterestDoors",
    fresh: true,
    ready: has("[data-interest]"),
    steps: () => [...openInterest(), click('.co-task[data-state="todo"] [data-action="interest-skip"]'), waitFor(has(".toast"))],
  }),
  "companies-suggest-skip": co({ kind: "companies", fresh: true, ready: has(".sug-row"), steps: () => [click(".sug-row [data-action=skip-suggestion]"), waitFor(has(".toast"))] }),
  "companies-suggest-skipped": co({ kind: "companiesInterestDoors", ready: has(".sug-row"), steps: () => [click('[data-action="show-skipped"]'), waitFor(has("[data-skipped]"))] }),
  "companies-interest-many": co({ kind: "companiesInterestMany", ready: has("[data-interest]"), steps: () => [...openInterest()] }),
  // Companies with no careers page, read on LinkedIn alone: with LinkedIn on, and with it off.
  "companies-linkedin-only": co({ kind: "companiesLinkedinOnly", ready: has("[data-company=\"Example Studio\"] [data-read]"), steps: () => [run(`document.querySelector('[data-company="Example Studio"]').scrollIntoView({block:'center'})`), pause(250)] }),
  "companies-linkedin-off": co({ kind: "companiesLinkedinOff", ready: has("[data-company=\"Example Studio\"][data-state=problem]"), steps: () => [run(`document.querySelector('[data-company="Example Studio"]').scrollIntoView({block:'center'})`), pause(250)] }),
  "companies-places": co({ kind: "companies", ready: has("[data-company=\"Riyadh Digital Payments\"] [data-read]"), steps: () => [run(`document.querySelector('[data-company="Riyadh Digital Payments"]').scrollIntoView({block:'center'})`), pause(250)] }),
  "companies-robots-read": co({ kind: "companiesRobots", ready: has("[data-company=\"Sample Health\"] [data-read]"), steps: () => [run(`document.querySelector('[data-company="Sample Health"]').scrollIntoView({block:'center'})`), pause(250)] }),
  "companies-looking": co({ kind: "companiesLooking", before: (base, lang) => post(base, "/api/refresh", { lang }), ready: has(".co-row[data-state=looking]") }),
  "companies-menu": co({ kind: "companies", ready: CO, steps: () => coMenu() }),
  // The row menu of a company read on LinkedIn too ("Don't read on LinkedIn", above) and of one the person turned it off for
  // ("Read on LinkedIn too").
  "companies-menu-optout": co({ kind: "companiesLinkedinOnly", ready: CO, steps: () => coMenu(undefined, "Sample Health") }),
  "companies-linkedin-switched": co({
    kind: "companies",
    fresh: true,
    ready: CO,
    steps: () => [...coMenu("linkedin-off"), waitFor(has('.co-row[data-company="Example Co"][data-state]')), pause(300)],
  }),
  // "Read on LinkedIn only" chosen from the row menu: the careers link goes, the row says LinkedIn only, and Undo is offered.
  "companies-linkedin-only-chosen": co({
    kind: "companies",
    fresh: true,
    ready: CO,
    steps: () => [...coMenu("linkedin-only"), waitFor(has(".toast")), pause(300)],
  }),
  "companies-relink": co({ kind: "companies", ready: CO, steps: () => [...coMenu("relink"), waitFor(has(".dialog"))] }),
  "companies-rename": co({ kind: "companies", ready: CO, steps: () => [...coMenu("rename"), waitFor(has(".dialog"))] }),
  "companies-unfollowed": co({ kind: "companies", fresh: true, ready: CO, steps: () => [...coMenu("unfollow"), waitFor(has(".toast"))] }),
  "companies-followed": co({
    kind: "companies",
    fresh: true,
    ready: CO,
    steps: () => [["fill", ".co-add input", NEW_COMPANY], click('[data-action="follow"]'), waitFor(`${has(`.co-row[data-company="${NEW_COMPANY}"]`)}&&${has(".toast")}`)],
  }),
  "companies-following": co({ kind: "companiesFollowing", before: task({ kind: "follow", query: NEW_COMPANY }), ready: has("[data-pending=working]") }),
  "companies-follow-failed": co({ kind: "companiesNotFound", before: task({ kind: "follow", query: NEW_COMPANY }), ready: has("[data-pending=failed]") }),
  "companies-search-refused": co({ kind: "companiesSearchRefused", before: task({ kind: "follow", query: NEW_COMPANY }), ready: has("[data-pending=failed]") }),
  // A careers page the finder was not sure of: the quiet mark on one tied to the company, a held one with its jobs
  // waiting, and one judged after it was followed that the check doubts, its jobs still in the Inbox.
  "companies-pages": co({
    kind: "companiesPages",
    ready: `${has("[data-page=unsure]")}&&${has("[data-page=held]")}&&${has("[data-page=unsure] [data-action=open]")}&&${LINE_TWO}`,
    steps: () => [run(`document.querySelector('[data-page=held]').scrollIntoView({block:'center'})`), pause(250)],
  }),
  "companies-pages-menu": co({ kind: "companiesPages", ready: has("[data-page=held]"), steps: () => coMenu(undefined, "Riyadh Digital Payments") }),
  "companies-pages-doubt-menu": co({ kind: "companiesPages", ready: has("[data-page=unsure] [data-action=open]"), steps: () => coMenu() }),
  // A description typed to follow: the AI reading it, then the companies it found, to tick and follow; and the field's
  // word that a description needs an AI, before one is chosen.
  "companies-describing": co({ kind: "companiesDescribing", before: task({ kind: "follow", query: DESCRIPTION }), ready: has("[data-pending=working]") }),
  "companies-choices": co({ kind: "companiesChoices", before: task({ kind: "follow", query: DESCRIPTION }), ready: has("[data-pending=choices]") }),
  "companies-choices-ticked": co({
    kind: "companiesChoices",
    fresh: true,
    before: task({ kind: "follow", query: DESCRIPTION }),
    ready: has("[data-pending=choices]"),
    steps: () => [waitFor(SETTLED), click('[data-pick="Sample Pay"]'), click('[data-pick="Example Lending"]'), pause(200)],
  }),
  // A description whose search the web turned away: Try again, or give a page, which puts the words back in the field
  // and asks for the page's link under it.
  "companies-describe-refused": co({ kind: "companiesDescribeRefused", before: task({ kind: "follow", query: DESCRIPTION }), ready: has("[data-pending=failed]") }),
  "companies-give-page": co({
    kind: "companiesDescribeRefused",
    fresh: true,
    before: task({ kind: "follow", query: DESCRIPTION }),
    ready: has("[data-pending=failed]"),
    steps: () => [waitFor(SETTLED), click("[data-action=give-page]"), waitFor(has("[data-hint=give-page]")), pause(250)],
  }),
  "companies-no-ai": co({ kind: "companiesNoAi", ready: `${CO}&&${has("[data-hint=needs-ai]")}` }),
  // A name whose careers page only links to LinkedIn: the follow offers LinkedIn.
  "companies-follow-only-linkedin": co({ kind: "companiesOnlyLinkedin", before: task({ kind: "follow", query: NEW_COMPANY }), ready: has("[data-pending=failed]") }),
  // Every source line at once: careers page and LinkedIn, careers page only, LinkedIn only, and a LinkedIn that did not answer.
  "companies-sources": co({ kind: "companiesLinkedinOnly", ready: has("[data-company=\"Example Studio\"] [data-read]"), steps: () => [waitFor(SETTLED), pause(250)] }),
  "companies-searching": co({ kind: "companiesSearching", before: task({ kind: "suggest" }), ready: has(".sug-working") }),
  "companies-search-failed": co({ kind: "companiesSearchFailed", before: task({ kind: "suggest" }), ready: has(".sug-problem") }),
  "companies-none-found": co({ kind: "companiesNoneFound", ready: has(".sug-none") }),
  "companies-suggest-following": co({ kind: "companiesFollowing", fresh: true, ready: has(".sug-row"), steps: () => [click(".sug-row [data-action=follow-suggestion]"), waitFor(has(".sug-row .spin"))] }),
  "companies-suggest-failed": co({
    kind: "companiesNotFound",
    fresh: true,
    ready: has(".sug-row"),
    steps: () => [click('.sug-row[data-suggestion="Example Logistics"] [data-action=follow-suggestion]'), waitFor(has(".sug-failed"))],
  }),
  "companies-empty": co({ kind: "noSources", ready: has(".co-empty") }),
  "companies-loading": co({ kind: "loading", ready: has(".co-skeleton") }),
  "companies-error": co({ kind: "companiesFailed", ready: has(".co-solo") }),
  "companies-large": co({ kind: "companiesLarge", ready: `${CO}&&${AZ}&&${LINE_TWO}` }),
};

// The made-up job search behind the README pictures: the screens it fills, checked with every other state.
const SHOWCASE_STATES: Record<string, Def> = {
  "showcase-inbox": { kind: "showcase", ready: ROWS, steps: () => [openRow("AI Engineer, Applied LLMs")] },
  "showcase-tracker": { kind: "showcase", path: "/tracker", ready: TRACKED, steps: () => [openRow("Python Developer")] },
  "showcase-companies": { kind: "showcase", path: "/companies", ready: `${CO}&&${has(".sug-row")}` },
  "showcase-preferences": { kind: "showcase", path: "/preferences", ready: PREFS },
  "showcase-settings": { kind: "showcase", path: "/settings", ready: SETTINGS },
};

// In the order they are listed and shot.
const STATES: Record<string, Def> = {
  inbox: { kind: "normal", ready: ROWS },
  "inbox-scored": { kind: "normal", fresh: true, ready: ROWS, steps: () => [openRow(GOOD_JOB)] },
  "inbox-lower-open": { kind: "normal", ready: ROWS, steps: () => group("lower") },
  // Set aside says why for each job in plain words: for a person who is not a student, a posting for current students, a
  // title that is none of their roles, one in another field and one the AI read as another kind of role. The group opens and
  // its last jobs are brought into view.
  "inbox-aside-reasons": {
    kind: "asideReasons", ready: ROWS,
    steps: () => [
      click('button.group-head[data-group="setAside"]'), pause(350),
      run("document.querySelector('button.group-head[data-group=setAside] + .group-body li.row:last-child').scrollIntoView({block:'end'})"), pause(250),
    ],
  },
  "inbox-aside-open": { kind: "normal", ready: ROWS, steps: () => group("setAside") },
  "inbox-menu": { kind: "normal", ready: ROWS, steps: () => [["hover", "li.row:nth-child(2)"], click("li.row:nth-child(2) [data-menu-trigger]"), waitFor("document.querySelector('.menu-item')")] },
  "inbox-saved": { kind: "normal", fresh: true, ready: ROWS, steps: () => [SHOW_OPEN, click('footer.actions [data-action="save"]'), waitFor("document.querySelector('.toast')")] },
  // "Not for me": the toast asks why, with reasons drawn from the job; one press answers it.
  "inbox-removed-why": { kind: "normal", fresh: true, ready: ROWS, steps: () => [SHOW_OPEN, click('footer.actions [data-action="not-for-me"]'), waitFor("document.querySelector('.toast-ask')")] },
  "inbox-removed-noted": {
    kind: "normal", fresh: true, ready: ROWS,
    steps: () => [SHOW_OPEN, click('footer.actions [data-action="not-for-me"]'), waitFor("document.querySelector('.toast-choice')"), click(".toast-choice"), waitFor(NOTED)],
  },
  // "Other": the reasons give way to one short field in the same place, and the toast keeps its size.
  "inbox-removed-other": {
    kind: "normal", fresh: true, ready: ROWS,
    steps: (lang) => [...removeThenOther(), ["fill", ".toast-field", lang === "ar" ? "الدوام ليلي" : "Night shifts"]],
  },
  "inbox-removed-typed": {
    kind: "normal", fresh: true, ready: ROWS,
    steps: (lang) => [...removeThenOther(), ["fill", ".toast-field", lang === "ar" ? "الدوام ليلي" : "Night shifts"], ["press", "Enter"], waitFor(NOTED)],
  },
  // The app has learned something from what was removed: a dot on Preferences, and nothing else in the Inbox.
  "inbox-learned": { kind: "prefsLearned", ready: `${ROWS}&&document.querySelector('.nav-dot[data-on]')` },
  "inbox-search": { kind: "normal", ready: ROWS, steps: (lang) => [["fill", ".search input", lang === "ar" ? "بيانات" : "data"]] },
  "inbox-search-none": { kind: "normal", ready: ROWS, steps: (lang) => [["fill", ".search input", lang === "ar" ? "كيمياء" : "zzzz"], waitFor("document.querySelector('.list-empty')")] },
  "inbox-last-failed": { kind: "lastFailed", ready: ROWS },
  // "Last look failed" opens what failed: each company or portal with what it said and what to do, and a button to look again.
  "inbox-problems": {
    kind: "lastFailed", ready: `${ROWS}&&document.querySelector('[data-action=problems]')`,
    steps: () => [click('[data-action="problems"]'), waitFor("document.querySelector('.problems .problem')"), pause(350)],
  },
  // The same with a company whose page has no job list, one that answered with an error and one that took longer than a
  // check gives a company: each in a plain sentence, never in the engine's own words.
  "inbox-problems-kinds": {
    kind: "lastFailedKinds", ready: `${ROWS}&&document.querySelector('[data-action=problems]')`,
    steps: () => [click('[data-action="problems"]'), waitFor("document.querySelectorAll('.problems .problem').length>=1"), pause(350)],
  },
  // A Telegram job: its post's picture above the posting text; and a post that is only a picture.
  // "Check again" after an update: the card as it first shows, only the jobs that came back, each group under way, one
  // that stopped half way, the companies done, put off, and with nothing listed below it.
  "inbox-recheck": { kind: "recheck", ready: `${ROWS}&&${RECHECK}` },
  "inbox-recheck-back": { kind: "recheck", ready: `${ROWS}&&${RECHECK}`, steps: () => [click('[data-action="recheck-show"]'), waitFor("document.querySelectorAll('li.row').length===2")] },
  "inbox-recheck-running": {
    kind: "recheck", fresh: true, ready: `${ROWS}&&${RECHECK}`,
    steps: () => [click('.recheck-group[data-group="moved"] input'), click('.recheck-group[data-group="cities"] input'), click('[data-action="recheck-run"]'), waitFor("document.querySelector('.recheck-group[data-state=running]')")],
  },
  "inbox-recheck-stopped": {
    kind: "recheckStopped", fresh: true, before: (base, lang) => post(base, "/api/recheck/run", { groups: ["moved"], lang }),
    ready: `${ROWS}&&document.querySelector('.recheck-group[data-state=stopped]')`,
  },
  "inbox-recheck-done": {
    kind: "recheckCities", fresh: true, ready: `${ROWS}&&${RECHECK}`,
    steps: () => [click('[data-action="recheck-run"]'), waitFor("document.querySelector('.recheck[data-stage=over]')&&document.querySelector('[data-action=find]:not([data-busy])')")],
  },
  "inbox-recheck-later": { kind: "recheck", fresh: true, ready: `${ROWS}&&${RECHECK}`, steps: () => [click('[data-action="recheck-later"]'), waitFor(`${TOAST}&&!${RECHECK}`)] },
  "inbox-recheck-empty": { kind: "recheckEmpty", ready: `${SOLO}&&${RECHECK}` },
  "settings-recheck": { kind: "recheck", fresh: true, path: "/settings", before: (base) => post(base, "/api/recheck/answer", { answer: "later" }), ready: `${SETTINGS}&&document.querySelector('[data-row=recheck]')`, steps: () => show("recheck") },
  "inbox-telegram": { kind: "telegram", ready: ROWS, steps: () => [openRow("Data Analyst - Graduate Program"), waitFor("document.querySelector('.post-picture img')?.complete"), pause(250)] },
  "inbox-telegram-picture-only": { kind: "telegram", ready: ROWS, steps: () => [openRow("Sample Graduate Jobs"), waitFor("document.querySelector('.post-picture img')?.complete"), pause(250)] },
  // A post whose apply link is on LinkedIn while LinkedIn is off: the pane says so and offers to turn it on.
  "inbox-telegram-linkedin-off": { kind: "telegram", ready: ROWS, steps: () => [openRow("Accounting - Internship Program"), waitFor("document.querySelector('.post-picture img')?.complete&&document.querySelector('[data-action=open-settings]')"), pause(250)] },
  "inbox-empty": { kind: "firstRun", ready: "document.querySelector('[data-empty=first]')" },
  "inbox-done": { kind: "done", ready: "document.querySelector('[data-empty=done]')" },
  "inbox-no-sources": { kind: "noSources", ready: "document.querySelector('[data-empty=no-sources]')" },
  // A newer release is out: the app's toast says so once per server, so each shot gets a fresh one, with "How" to open the Updates row.
  "update-toast": { kind: "updateNotice", fresh: true, ready: `${ROWS}&&${has(".toast")}` },
  // "How" in that notice: Settings at its Updates row, lit with a fading tint and its button focused. With reduced motion the
  // tint holds still, so the shot can catch it.
  "update-how": {
    opens: ["settings"], kind: "updateNotice", fresh: true, motion: true, ready: `${ROWS}&&${has(".toast .toast-action")}`,
    steps: () => [click(".toast .toast-action"), waitFor("document.querySelector('[data-row=update][data-flash]')")],
  },
  "inbox-loading": { kind: "loading", hangs: true, ready: "document.querySelector('.list-skeleton')" },
  "inbox-error": { kind: "inboxFailed", ready: SOLO },
  "load-failed": { kind: "loadFailed", ready: "document.querySelector('main.solo')" },
  "inbox-looking": {
    kind: "looking",
    before: (base, lang) => post(base, "/api/refresh", { lang }),
    ready: `${ROWS}&&/LinkedIn/.test(document.querySelector('p.status')?.textContent??'')`,
  },
  "inbox-scoring": {
    kind: "scoring",
    fresh: true,
    before: (base, lang) => post(base, "/api/score", { lang }),
    ready: `${ROWS}&&document.querySelector('li.row .spin')`,
    steps: () => [act("document.querySelector('li.row .spin').closest('li.row').querySelector('.row-btn').click()")],
  },
  // Scoring asked to stop: the batch in flight is still being read, so the run is stopping.
  "inbox-scoring-stopping": {
    kind: "scoring",
    fresh: true,
    before: (base, lang) => post(base, "/api/score", { lang }),
    ready: `${ROWS}&&document.querySelector('[data-action=stop-scoring]')`,
    steps: () => [click("p.status ~ [data-action=stop-scoring]"), waitFor("document.querySelector('[data-action=stop-scoring][data-busy]')")],
  },
  // Stopped: the two read are kept, the bar says how many remain, and "Score" works again.
  "inbox-scoring-stopped": {
    kind: "scoringStops",
    fresh: true,
    before: (base, lang) => post(base, "/api/score", { lang }),
    ready: `${ROWS}&&document.querySelector('[data-action=stop-scoring]')`,
    steps: () => [click("p.status ~ [data-action=stop-scoring]"), waitFor("!document.querySelector('[data-action=stop-scoring]')&&document.querySelector('p.status[data-tone]')")],
  },
  // The AI program is not signed in: the bar, the list and the job say so, with what the program said.
  "inbox-score-signed-out": {
    kind: "scoringSignedOut",
    fresh: true,
    before: (base, lang) => post(base, "/api/score", { lang }),
    ready: `${ROWS}&&document.querySelector('.list-note[data-tone=error]')`,
    steps: () => [openRow("Business Intelligence Developer"), waitFor("document.querySelector('.score-said')")],
  },
  // A check that found three jobs: the bar says how many reached the list, and where the others went.
  "inbox-found": {
    kind: "found",
    fresh: true,
    before: (base, lang) => post(base, "/api/refresh", { lang }),
    ready: `${ROWS}&&document.querySelector("[data-action=find]:not([data-busy])")&&document.querySelector("p.status .status-text")`,
  },
  // The same check, whose scoring stopped at its per-check limit: the list says how many more wait to be scored.
  "inbox-found-limit": {
    kind: "foundLimit",
    fresh: true,
    before: (base, lang) => post(base, "/api/refresh", { lang }),
    ready: `${ROWS}&&document.querySelector("[data-action=find]:not([data-busy])")&&!document.querySelector("[data-action=stop-scoring]")&&document.querySelector("[data-action=score-more]:not([data-busy])")`,
  },
  // The same check within the hour of the last: LinkedIn was left out, and "Read LinkedIn again" sits beside the button.
  "inbox-read-again": {
    kind: "readAgain",
    fresh: true,
    before: (base, lang) => post(base, "/api/refresh", { lang }),
    ready: `${ROWS}&&document.querySelector("[data-action=find]:not([data-busy])")&&document.querySelector("[data-action=read-again]")`,
  },
  "inbox-translated": {
    kind: "translate",
    fresh: true,
    ready: ROWS,
    steps: (lang) => [openRow(lang === "ar" ? ENGLISH_JOB : ARABIC_JOB), waitFor("document.querySelector('[data-action=translate]')"), click('[data-action="translate"]'), waitFor("document.querySelector('.posting-note')")],
  },
  // A new graduate who asked for graduate programs and Tamheer: the marks, the closing dates, the filter and its choice,
  // the list filtered, a program open, and the same person's Tracker and Preferences.
  "inbox-programs": { kind: "programs", ready: ROWS },
  "inbox-programs-menu": { kind: "programs", ready: ROWS, steps: () => [click('[data-action="programs"]'), waitFor("document.querySelector('.menu-item')"), pause(250)] },
  "inbox-programs-only": { kind: "programs", path: "/?only=graduate", ready: ROWS, steps: () => [openRow("Graduate Development Program 2027")] },
  "inbox-programs-tamheer": { kind: "programs", path: "/?only=tamheer", ready: ROWS, steps: () => [openRow("Tamheer")] },
  // A program whose board's closing date has passed before its text was read: the pane says why there is no text.
  "inbox-programs-closed": { kind: "programs", ready: ROWS, steps: () => [openRow("Summer Internship Program 2026")] },
  "inbox-programs-none": { kind: "normal", path: "/?only=tamheer", ready: "document.querySelector('.list-empty')" },
  "tracker-programs": { kind: "programs", path: "/tracker", ready: TRACKED, steps: () => [openRow("Leadership Development Program")] },
  "preferences-programs": { kind: "programs", path: "/preferences", ready: PREFS, steps: () => show("tamheer") },
  "setup-needed": { kind: "setupNeeded", ready: "document.querySelector('.solo-panel')" },
  // The Tracker: a saved job open, then a job at each later stage, the tools a stage has, and what a change says.
  tracker: tracked(),
  "tracker-applying": tracked(() => [openRow("Senior Data Analyst")]),
  "tracker-nudge": tracked(() => [openRow("Accountant")]),
  "tracker-interview-day": tracked(() => [openRow("Operations Data Lead"), click('[data-action="pick-day"]'), waitFor("document.querySelector('.calendar')")]),
  "tracker-offer": tracked(() => [openRow("Senior BI Analyst")]),
  "tracker-closed": tracked(() => group("ended")),
  "tracker-close-menu": tracked(() => [openRow("Product Designer"), click('footer.actions [data-action="close"]'), waitFor("document.querySelector('.menu-item')")]),
  "tracker-menu": tracked(() => [["hover", "li.row:nth-child(2)"], click("li.row:nth-child(2) [data-menu-trigger]"), waitFor("document.querySelector('.menu-item')")]),
  "tracker-moved": tracked(() => [SHOW_OPEN, click('footer.actions [data-action="main"]'), waitFor(TOAST)], true),
  "tracker-removed": tracked(() => [SHOW_OPEN, click('footer.actions [data-action="remove"]'), waitFor(TOAST)], true),
  "tracker-empty": { kind: "trackerEmpty", path: "/tracker", ready: "document.querySelector('[data-empty=picks] .picks li')" },
  "tracker-empty-none": { kind: "done", path: "/tracker", ready: "document.querySelector('[data-empty=no-jobs]')" },
  "tracker-no-sources": { kind: "noSources", path: "/tracker", ready: "document.querySelector('[data-empty=no-sources]')" },
  "tracker-loading": { kind: "loading", path: "/tracker", ready: "document.querySelector('.list-skeleton')" },
  "tracker-error": { kind: "trackerFailed", path: "/tracker", ready: SOLO },
  "tracker-large": { kind: "large", path: "/tracker", ready: TRACKED },
  ...COMPANIES,
  ...PREFERENCES_STATES,
  ...SETTINGS_STATES,
  ...SHOWCASE_STATES,
  "inbox-large": { kind: "large", ready: ROWS },
  "reduced-motion": { kind: "normal", motion: true, ready: ROWS },
};
const STATE_NAMES = Object.keys(STATES);

// The screens a state shows: the one its path opens, then any its steps go on to.
const screensOf = (def: Def): string[] => [screenForPath(def.path?.split("?")[0] ?? "/").id, ...(def.opens ?? [])];
export const STATE_INFO: StateInfo[] = STATE_NAMES.map((name) => ({ name, kind: STATES[name]!.kind, screens: screensOf(STATES[name]!) }));

// States whose movement the person asked for, so a layout shift above SHIFT_BAR does not fail them. One line each: why.
const SHIFT_ALLOWED: Record<string, string> = {};

// ---------------------------------------------------------------- flags

function flags() {
  const raw = process.argv.slice(2);
  const known = new Set(["--state", "--viewport", "--theme", "--mode", "--lang", "--jobs", "--changed", "--head"]);
  const given = new Map<string, string>();
  let list = false;
  let build = true;
  let failed = false;
  let plan = false;
  for (let i = 0; i < raw.length; i++) {
    const flag = raw[i]!;
    if (flag === "--list") list = true;
    else if (flag === "--no-build") build = false;
    else if (flag === "--failed") failed = true;
    else if (flag === "--plan") plan = true;
    else if (known.has(flag) && raw[i + 1] !== undefined) given.set(flag, raw[++i]!);
    else fail(`unknown or incomplete flag ${flag}`);
  }
  const changed = given.get("--changed");
  if ([given.has("--state"), failed, changed !== undefined].filter(Boolean).length > 1) fail("--state, --changed and --failed each choose the states; give one");
  if (plan && changed === undefined) fail("--plan says what --changed <base> needs; give --changed");
  if (given.has("--head") && !plan) fail("--head plans a commit; it goes with --plan");
  const pick = <T extends string | number>(flag: string, all: readonly T[]): T[] => {
    const value = given.get(flag);
    if (value === undefined) return [...all];
    const chosen = value.split(",").map((v) => v.trim()).filter(Boolean);
    const unknown = chosen.filter((c) => !all.some((a) => String(a) === c));
    if (unknown.length || !chosen.length) fail(`${flag} takes ${all.join(", ")}; got ${unknown.join(", ") || "nothing"}`);
    return all.filter((a) => chosen.includes(String(a)));
  };
  const jobs = Number(given.get("--jobs") ?? 3);
  if (!Number.isInteger(jobs) || jobs < 1 || jobs > 8) fail("--jobs takes a whole number from 1 to 8");
  return {
    list,
    build,
    jobs,
    failed,
    plan,
    changed,
    head: given.get("--head"),
    named: given.has("--state"),
    states: pick("--state", STATE_NAMES),
    viewports: pick("--viewport", Object.keys(VIEWPORTS).map(Number)),
    themes: pick("--theme", THEMES),
    modes: pick("--mode", MODES),
    langs: pick("--lang", LANGS),
  };
}

function fail(message: string): never {
  console.error(message);
  process.exit(2);
}

// ---------------------------------------------------------------- build

async function build() {
  const proc = Bun.spawn([process.execPath, join(UI, "node_modules", "vite", "bin", "vite.js"), "build", "--outDir", DIST, "--logLevel", "warn"], {
    cwd: UI, stdout: "pipe", stderr: "pipe", windowsHide: true,
  });
  const [out, err] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
  if ((await proc.exited) !== 0) {
    console.error(`building the page into ${DIST} failed:\n${out}${err}`);
    process.exit(1);
  }
}

// ---------------------------------------------------------------- browser

type Outcome = { ok: true; errors: string[]; overflow: string[]; shift: ShiftRead | null; at: string } | { ok: false; why: string };
// Where the page ended, so a state's screens (what --changed counts on) are checked on every shot.
const WHERE_JS = "location.pathname";

// One batch = one shot: size the window, open the page, wait for it, act, wait for it to settle, check that nothing sticks
// out sideways (scripts/overflow.ts), shoot, read its errors.
async function batch(session: string, items: Item[]): Promise<{ outcome: Outcome }> {
  // The observer goes in when the session's browser starts, so every call carries it; one already running keeps its own.
  const proc = Bun.spawn(["agent-browser", "--session", session, "--init-script", SHIFT_INIT, "batch", "--bail", "--json"], {
    stdin: "pipe", stdout: "pipe", stderr: "pipe", windowsHide: true, env: { ...process.env, AGENT_BROWSER_DEFAULT_TIMEOUT: String(STEP_TIMEOUT_MS) },
  });
  proc.stdin.write(JSON.stringify(items));
  await proc.stdin.end();
  const [out, err] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
  await proc.exited;
  let results: { command: string[]; success: boolean; error: string | null; result: { errors?: unknown[]; result?: unknown } | null }[];
  try {
    results = JSON.parse(out);
  } catch {
    return { outcome: { ok: false, why: `agent-browser gave no JSON: ${(out + err).trim().slice(0, 200)}` } };
  }
  // A browser that could not start answers with one error object, not a list of steps.
  if (!Array.isArray(results)) return { outcome: { ok: false, why: `agent-browser: ${JSON.stringify(results).slice(0, 200)}` } };
  const bad = results.find((r) => !r.success);
  if (bad) return { outcome: { ok: false, why: `${bad.command.slice(0, 3).join(" ").slice(0, 90)}: ${bad.error ?? "failed"}`.slice(0, 260) } };
  const read = results.at(-1)?.result?.errors ?? [];
  const errors = read.map((e) => (typeof e === "string" ? e : JSON.stringify(e)).split("\n")[0]!.slice(0, 160));
  const overflow = [OVERFLOW_JS, FIT_JS].flatMap((js) => {
    const said = results.find((r) => r.command[0] === "eval" && r.command[1] === js)?.result;
    return Array.isArray(said?.result) ? said.result.map(String) : ["a fit check gave no answer"];
  });
  const shift = (results.find((r) => r.command[0] === "eval" && r.command[1] === SHIFT_READ_JS)?.result?.result ?? null) as ShiftRead | null;
  const at = String(results.find((r) => r.command[0] === "eval" && r.command[1] === WHERE_JS)?.result?.result ?? "");
  return { outcome: { ok: true, errors, overflow, shift, at } };
}

// ---------------------------------------------------------------- run

// shift: the highest summed layout-shift score of the state's shots, the shot it came from and what moved in it; shifted:
// the shots above SHIFT_BAR.
type Tally = {
  shots: number; failed: number; errors: number; sideways: number; notes: string[];
  shift: number; shifted: number; over: Set<number>; worst?: { file: string; moved: ShiftRead["moved"] };
};

// Shoots `name` in the variants `only` names (all of them when it is undefined), telling `onShot` whether each passed.
async function shootState(name: string, session: string, opts: ReturnType<typeof flags>, only: string[] | undefined, onShot: (file: string, ok: boolean) => void): Promise<Tally> {
  const def = STATES[name]!;
  const tally: Tally = { shots: 0, failed: 0, errors: 0, sideways: 0, notes: [], shift: 0, shifted: 0, over: new Set() };
  const dir = join(OUT, name);
  mkdirSync(dir, { recursive: true });
  const servers = new Map<Lang, ReturnType<typeof serveShot>>();
  const start = async (lang: Lang) => {
    const server = serveShot(def.kind, lang, DIST);
    await def.before?.(server.base, lang);
    return server;
  };
  try {
    for (const lang of opts.langs) {
      if (only && !only.some((f) => f.endsWith(`-${lang}`))) continue;
      if (!def.fresh) servers.set(lang, await start(lang));
      for (const width of opts.viewports) {
        for (const theme of opts.themes) {
          for (const mode of opts.modes) {
            const file = `${width}x${VIEWPORTS[width as keyof typeof VIEWPORTS]}-${theme}-${mode}-${lang}`;
            if (only && !only.includes(file)) continue;
            const png = join(dir, `${file}.png`);
            const before = tally.failed + tally.errors;
            // A busy machine can make a step miss its moment (a page slow to load, a click before a button exists): once more
            // on a fresh page before it counts as failed. A page error is never retried; it is the finding.
            let outcome: Outcome = { ok: false, why: "not run" };
            let saved = false;
            for (let attempt = 1; attempt <= 2 && !(outcome.ok && saved); attempt++) {
              rmSync(png, { force: true });
              const server = def.fresh ? await start(lang) : servers.get(lang)!;
              const path = def.path ?? "/";
              const url = `${server.base}${path}${path.includes("?") ? "&" : "?"}lang=${lang}&theme=${theme}&mode=${mode}`;
              const items: Item[] = [
                ["set", "viewport", String(width), String(VIEWPORTS[width as keyof typeof VIEWPORTS])],
                ...(def.motion ? [["set", "media", "reduced-motion"]] : []),
                ["errors", "--clear"],
                ...(def.hangs ? [["open", "about:blank"]] : []),
                ["open", url],
                waitFor(def.ready),
                ...asInput(def.steps?.(lang) ?? []),
                pause(120),
                waitFor(def.hangs ? SETTLED_NO_ART : SETTLED),
                run(OVERFLOW_JS),
                run(FIT_JS),
                run(SHIFT_READ_JS),
                run(WHERE_JS),
                ["screenshot", png.replaceAll("\\", "/")],
                ["errors"],
              ];
              ({ outcome } = await batch(session, items));
              if (def.fresh) await server.stop();
              saved = existsSync(png) && statSync(png).size > 0;
            }
            tally.shots++;
            if (!outcome.ok || !saved) {
              tally.failed++;
              tally.notes.push(`FAILED ${name}/${file}: ${outcome.ok ? "no PNG was written" : outcome.why}`);
            } else {
              // A page that scrolls sideways, or has something past its edge, fails the shot: the layout does not fit the window.
              if (outcome.overflow.length) {
                tally.failed++;
                tally.sideways++;
                tally.notes.push(`SIDEWAYS ${name}/${file}: ${outcome.overflow.join("; ")}`);
              }
              // A page that moved on its own fails the shot, unless the person asked for that movement (SHIFT_ALLOWED).
              const shift = outcome.shift;
              if (!shift?.early) {
                tally.failed++;
                tally.notes.push(`SHIFT ${name}/${file}: the layout-shift observer did not run before the page's scripts`);
              } else {
                if (shift.score > tally.shift) tally.worst = { file, moved: shift.moved };
                tally.shift = Math.max(tally.shift, shift.score);
                if (shift.score > SHIFT_BAR) {
                  tally.shifted++;
                  tally.over.add(width);
                  if (!SHIFT_ALLOWED[name]) tally.failed++;
                }
              }
              if (outcome.errors.length) {
                tally.errors += outcome.errors.length;
                for (const e of outcome.errors) tally.notes.push(`PAGE ERROR ${name}/${file}: ${e}`);
              }
              // --changed shoots a state for the screens it shows; one that ends on another screen would be missed.
              const ended = screenForPath(outcome.at).id;
              if (!screensOf(def).includes(ended)) {
                tally.failed++;
                tally.notes.push(`OPENS ${name}/${file}: the shot ended on ${ended}; add it to the state's opens`);
              }
            }
            onShot(file, tally.failed + tally.errors === before);
          }
        }
      }
      const kept = servers.get(lang);
      if (kept) await kept.stop();
    }
  } finally {
    for (const s of servers.values()) await s.stop().catch(() => {});
  }
  return tally;
}

function line(t: Tally) {
  return `${String(t.shots).padStart(4)} shots  ${t.failed} failed (${t.sideways} sideways, ${t.shifted} shifted)  ${t.errors} page errors  shift ${t.shift.toFixed(4)}`;
}

// The names of the shots one state takes with these flags.
const variantsOf = (opts: ReturnType<typeof flags>) =>
  opts.langs.flatMap((lang) => opts.viewports.flatMap((width) => opts.themes.flatMap((theme) => opts.modes.map((mode) => `${width}x${VIEWPORTS[width as keyof typeof VIEWPORTS]}-${theme}-${mode}-${lang}`))));

// What --changed needs, as lines a person and .dev's gate both read: `needed:`, `every-state:` and `exempt:` are what it parses.
function planLines(base: string, mergeCommit: string, head: string, r: Reached) {
  const names = STATE_NAMES.filter((s) => r.states.has(s));
  const byFile = new Map<string, string[]>();
  for (const e of r.exempt ?? []) {
    const [, path, unit] = /^(\S+)(?: \((.*)\))?$/.exec(e)!;
    byFile.set(path!, [...(byFile.get(path!) ?? []), ...(unit ? [unit] : [])]);
  }
  const exempt = byFile.size
    ? `yes, the screenshot tool's machinery, which changes no screen: ${[...byFile].map(([path, units]) => (units.length ? `${path} (${units.join("; ")})` : path)).join("; ")}`
    : "no";
  const lines = [`base: ${base} (merge base ${mergeCommit.slice(0, 10)})`, `head: ${head}`, `needed: ${names.join(",")}`, `every-state: ${r.all ? `yes, ${r.all}` : "no"}`, `exempt: ${exempt}`];
  if (!r.all) for (const s of names) lines.push(`  ${s.padEnd(30)} ${r.states.get(s)}`);
  lines.push(`total-states: ${STATE_NAMES.length}`);
  return lines;
}

async function main() {
  const opts = flags();
  if (opts.list) {
    say(STATE_NAMES.join("\n"));
    return;
  }
  const root = repoRoot(UI);
  const record = readRecord(RECORD);
  const variants = variantsOf(opts);
  const head: Tree = opts.head ? gitTree(root, opts.head) : workingTree(root);
  const summary: string[] = [];
  let candidates: string[];
  if (opts.changed !== undefined) {
    const at = mergeBase(root, commitOf(root, opts.changed), opts.head ? commitOf(root, opts.head) : "HEAD");
    const r = needed(gitTree(root, at), head, STATE_INFO);
    summary.push(`shots: what changed since ${opts.changed}`, ...planLines(opts.changed, at, opts.head ? `${opts.head} (tree ${head.id.slice(0, 10)})` : `working tree (tree ${head.id.slice(0, 10)})`, r));
    if (opts.plan) {
      say(summary.join("\n"));
      return;
    }
    candidates = STATE_NAMES.filter((s) => r.states.has(s));
  } else if (opts.failed) {
    const failed = new Set(failedStates(record, variants));
    candidates = STATE_NAMES.filter((s) => failed.has(s));
    summary.push("shots: the shots that failed last time");
  } else {
    candidates = opts.states;
    summary.push(opts.named ? "shots: the states named with --state" : "shots: every state");
  }
  // --state and a run of everything shoot what they name; the others skip what passed and has not changed since.
  const changedSince = (tree: string): ReadonlySet<string> => {
    if (tree === head.id) return new Set();
    try {
      return new Set(needed(gitTree(root, tree), head, STATE_INFO).states.keys());
    } catch {
      return new Set(STATE_NAMES);
    }
  };
  const { shoot, passed } = opts.changed !== undefined || opts.failed
    ? toShoot(record, candidates, variants, changedSince)
    : { shoot: new Map(candidates.map((s) => [s, variants])), passed: [] as string[] };

  const finish = (shot: string[], failed: string[], result: string) => {
    summary.push(`shot: ${shot.join(",")}`, `passed-before: ${passed.join(",")}`, `failed: ${failed.join(",")}`, `variants: ${variants.length} (${opts.viewports.join(",")} / ${opts.themes.join(",")} / ${opts.modes.join(",")} / ${opts.langs.join(",")})`, `result: ${result}`);
    mkdirSync(OUT, { recursive: true });
    writeFileSync(join(OUT, "summary.txt"), `${summary.join("\n")}\n`);
    say(`\n${summary.join("\n")}`);
  };
  if (!shoot.size) return finish([], [], "nothing to shoot");

  // --no-build keeps the page built before only when it was built from the page's files as they are: a shot of an older
  // page must never be recorded as this tree's.
  const built = join(DIST, "tree.txt");
  const page = (t: Tree) => [...t.blobs].filter(([p]) => p.startsWith("ui/src/") || EVERY_PAGE(p)).map(([p, b]) => `${p} ${b}`).join("\n");
  const stale = () => {
    try {
      return page(gitTree(root, readFileSync(built, "utf8").trim())) !== page(head);
    } catch {
      return true;
    }
  };
  if (opts.build || !existsSync(join(DIST, "index.html")) || stale()) {
    await build();
    writeFileSync(built, head.id);
  }
  mkdirSync(OUT, { recursive: true });
  await Bun.write(SHIFT_INIT, SHIFT_INIT_JS);
  const loud = console.log;
  console.log = () => {};

  // Reduced motion lasts as long as its browser does, so it keeps a browser of its own; the others share a pool.
  const sessions = (n: number) => (n === 1 ? SESSION : `${SESSION}-${n}`);
  const motion = `${SESSION}-motion`;
  const everySession = [...Array.from({ length: opts.jobs }, (_, i) => sessions(i + 1)), motion];
  // A browser left over from an earlier run keeps its viewport and media emulation: start every session clean.
  await Promise.all(everySession.map((s) => Bun.spawn(["agent-browser", "--session", s, "close"], { stdout: "ignore", stderr: "ignore", windowsHide: true }).exited));

  const began = Date.now();
  const tallies = new Map<string, Tally>();
  const states = [...shoot.keys()];
  const one = async (name: string, session: string) => {
    const only = shoot.get(name)!;
    const tally = await shootState(name, session, opts, only.length === variants.length ? undefined : only, (file, ok) => {
      (record[name] ??= {})[file] = { ok, tree: head.id, at: new Date().toISOString() };
    });
    writeRecord(RECORD, record);
    tallies.set(name, tally);
    say(`done ${name}: ${line(tally)}`);
  };
  const queue = states.filter((s) => !STATES[s]!.motion);
  const worker = async (n: number) => {
    for (let name = queue.shift(); name; name = queue.shift()) await one(name, sessions(n));
  };
  const motionStates = async () => {
    for (const name of states.filter((s) => STATES[s]!.motion)) await one(name, motion);
  };
  await Promise.all([...Array.from({ length: opts.jobs }, (_, i) => worker(i + 1)), motionStates()]);
  await Promise.all(everySession.map((s) => Bun.spawn(["agent-browser", "--session", s, "close"], { stdout: "ignore", stderr: "ignore", windowsHide: true }).exited));
  console.log = loud;

  const failed: string[] = [];
  say("");
  for (const name of states) {
    const t = tallies.get(name)!;
    say(`${name.padEnd(20)} ${line(t)}`);
    for (const note of t.notes) say(`  ${note}`);
    if (t.shift > 0 && t.worst) {
      const moved = t.worst.moved.map((m) => `${m.what} (${m.score.toFixed(4)}, dx ${m.dx} dy ${m.dy})`).join("; ");
      const verdict = t.shifted === 0 ? "under the bar" : SHIFT_ALLOWED[name] ? `allowed: ${SHIFT_ALLOWED[name]}` : `${t.shifted} over ${SHIFT_BAR} at ${[...t.over].sort((a, b) => a - b).join(", ")} px`;
      say(`  SHIFT ${name}/${t.worst.file}: ${t.shift.toFixed(4)}, ${verdict}; moved: ${moved}`);
    }
    if (t.failed || t.errors) failed.push(name);
  }
  const total = [...tallies.values()].reduce((n, t) => n + t.shots, 0);
  finish(states, failed, `${total} shots in ${((Date.now() - began) / 1000).toFixed(0)} s, ${failed.length} states failed, in ${OUT}`);
  if (failed.length) process.exitCode = 1;
}

if (import.meta.main) {
  await main();
  process.exit(process.exitCode ?? 0);
}
