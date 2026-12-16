// The README pictures and the walkthrough, from the made-up job search in showcase_data.ts (no network, no AI, no real data).
//
//   bun scripts/showcase.ts stills [name,...]    one PNG per picture, 1440x900 at 2x, into ui/.shots/showcase/
//   bun scripts/showcase.ts walkthrough [en|ar] [1|2]
//                                                the recorded film, in English and in Arabic, each in two parts
//                                                (ui/.shots/showcase/walkthrough-<lang>-1.mp4 and -2.mp4), with its beat times and
//                                                event timeline in walkthrough-<lang>.json (python ui/scripts/showcase_assets.py joins
//                                                the parts, adds the sounds and cuts the GIF and the poster)
//
// Add --no-build to use the page already built into .shots/showcase-dist.
import { existsSync, mkdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Lang } from "../server/scoring/score.ts";
import { serveFixture } from "./fixture_workspace.ts";
import { CV_JOB_ID, CV_SAID, SHOWCASE, showcaseCv, showcaseFirstRun, showcaseManyJobs } from "./showcase_data.ts";

const UI = resolve(import.meta.dir, "..");
const OUT = join(UI, ".shots", "showcase");
const DIST = join(UI, ".shots", "showcase-dist");
const SESSION = process.env.SHOWCASE_SESSION ?? "showcase";
const STEP_TIMEOUT_MS = 20_000;
const say = console.log.bind(console);
console.log = () => {};

type Item = string[];
const waitFor = (js: string): Item => ["wait", "--fn", `!!(${js})`];
const pause = (ms: number): Item => ["wait", String(ms)];
const click = (selector: string): Item => ["click", selector];
const run = (js: string): Item => ["eval", js];
const rowWith = (text: string) => `[...document.querySelectorAll('li.row')].find(r=>r.textContent.includes(${JSON.stringify(text)}))`;
const openRow = (text: string): Item => run(`${rowWith(text)}.querySelector('.row-btn').click()`);
// What a page must show before a picture is taken: its fonts loaded, its scenery painted, and no animation that ends still running.
const SETTLED =
  "document.fonts.status==='loaded'&&(!document.querySelector('canvas.art')||document.querySelector('canvas.art').classList.contains('art-on'))" +
  "&&document.getAnimations().every(a=>a.playState!=='running'||a.effect.getComputedTiming().iterations===Infinity)";
const ROWS = "document.querySelector('li.row')";

type Outcome = { command: string[]; success: boolean; error: string | null; result?: { result?: unknown } | null };

// Runs the items in one agent-browser call, stopping at the first that fails. `problem` is null when all passed; `values`
// holds what each `eval` item returned, in order.
async function run_(items: Item[]): Promise<{ problem: string | null; values: unknown[] }> {
  const proc = Bun.spawn(["agent-browser", "--session", SESSION, "batch", "--bail", "--json"], {
    stdin: "pipe", stdout: "pipe", stderr: "pipe", windowsHide: true, env: { ...process.env, AGENT_BROWSER_DEFAULT_TIMEOUT: String(STEP_TIMEOUT_MS) },
  });
  proc.stdin.write(JSON.stringify(items));
  await proc.stdin.end();
  const [out, err] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
  await proc.exited;
  try {
    const results = JSON.parse(out) as Outcome[];
    if (!Array.isArray(results)) return { problem: `agent-browser: ${out.slice(0, 200)}`, values: [] };
    const bad = results.find((r) => !r.success);
    return { problem: bad ? `${bad.command.slice(0, 3).join(" ")}: ${bad.error}` : null, values: results.filter((r) => r.command[0] === "eval").map((r) => r.result?.result) };
  } catch {
    return { problem: `agent-browser gave no JSON: ${(out + err).slice(0, 200)}`, values: [] };
  }
}
const batch = async (items: Item[]) => (await run_(items)).problem;

async function build() {
  const proc = Bun.spawn([process.execPath, join(UI, "node_modules", "vite", "bin", "vite.js"), "build", "--outDir", DIST, "--logLevel", "warn"], { cwd: UI, stdout: "pipe", stderr: "pipe", windowsHide: true });
  const [out, err] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
  if ((await proc.exited) !== 0) throw new Error(`build failed:\n${out}${err}`);
}

// ---------------------------------------------------------------- stills

type Still = { name: string; path: string; lang: Lang; theme: "neutral" | "linen"; mode: "light" | "dark"; ready: string; steps?: Item[]; cv?: true };

// The job's menu, then "Fewer like this": the Preferences screen opens beside the choices that job offers.
const fewerLikeThis = (title: string): Item[] => [
  run(`(()=>{const r=${rowWith(title)};r.id='shot-row';r.scrollIntoView({block:'center'})})()`),
  ["hover", "#shot-row"],
  click("#shot-row [data-menu-trigger]"),
  waitFor("document.querySelector('.menu-item[data-action=fewer]')"),
  click('.menu-item[data-action="fewer"]'),
  waitFor("document.querySelector('.for .item')"),
];

// The programs filter set to both kinds, then the graduate program opened: only programs in the list, each with its mark and closing day.
const showPrograms = (title: string): Item[] => [
  click('[data-action="programs"]'),
  waitFor("document.querySelector('.menu-item[data-action=only-programs]')"),
  click('.menu-item[data-action="only-programs"]'),
  waitFor("document.querySelector('.programs-toggle.btn-primary')"),
  openRow(title),
];

// Tailors the made-up CV and has the chat of CV_SAID before the page opens, through the app's own tasks.
async function tailorFirst(base: string, lang: Lang) {
  const [change, answer] = CV_SAID[lang];
  const json = async (path: string, body?: object) =>
    (await (await fetch(`${base}/api/tasks${path}`, body && { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })).json()) as { id: string; finished: { ok: boolean } | null };
  for (const start of [{ kind: "cvTailor" }, { kind: "cvChat", text: change }, { kind: "cvChat", interview: true }, { kind: "cvChat", text: answer }]) {
    let task = await json("", { ...start, id: CV_JOB_ID });
    while (!task.finished) {
      await Bun.sleep(100);
      task = await json(`/${task.id}`);
    }
    if (!task.finished.ok) throw new Error(`Tailor CV: ${JSON.stringify(task.finished)}`);
  }
}
const CV_PATH = `/?cv=${encodeURIComponent(CV_JOB_ID)}`;
const CV_READY = "document.querySelector('.cv-chat .cv-fact, .cv-chat [data-action=save-fact]')&&/\\d/.test(document.querySelector('[data-value=score]')?.textContent)";
const showScore: Item[] = [run("document.querySelector('[data-value=score]').click()"), waitFor("document.querySelector('[data-action=interview]')")];

const STILLS: Still[] = [
  { name: "cv", path: CV_PATH, lang: "en", theme: "neutral", mode: "light", ready: CV_READY, cv: true },
  { name: "cv-score", path: CV_PATH, lang: "en", theme: "neutral", mode: "light", ready: CV_READY, steps: showScore, cv: true },
  { name: "cv-ar", path: CV_PATH, lang: "ar", theme: "neutral", mode: "light", ready: CV_READY, steps: showScore, cv: true },
  { name: "cv-dark", path: CV_PATH, lang: "en", theme: "neutral", mode: "dark", ready: CV_READY, cv: true },
  { name: "inbox", path: "/", lang: "en", theme: "neutral", mode: "light", ready: ROWS, steps: [openRow("AI Engineer, Applied LLMs")] },
  { name: "inbox-ar", path: "/", lang: "ar", theme: "neutral", mode: "light", ready: ROWS, steps: [openRow("مهندس برمجيات")] },
  { name: "programs", path: "/", lang: "en", theme: "neutral", mode: "light", ready: ROWS, steps: showPrograms("Graduate Program") },
  { name: "tracker", path: "/tracker", lang: "en", theme: "neutral", mode: "dark", ready: "document.querySelector('.tracker li.row')", steps: [openRow("Python Developer")] },
  { name: "companies", path: "/companies", lang: "en", theme: "linen", mode: "light", ready: "document.querySelector('.co-row[data-company]')&&document.querySelector('.sug-row')" },
  { name: "preferences", path: "/", lang: "en", theme: "neutral", mode: "light", ready: ROWS, steps: fewerLikeThis("Mobile Developer") },
  { name: "settings", path: "/settings", lang: "en", theme: "neutral", mode: "light", ready: "document.querySelector('.settings [data-row=schedule] [aria-checked=true]')" },
];

async function stills(names: string[]) {
  const picked = STILLS.filter((s) => !names.length || names.includes(s.name));
  mkdirSync(OUT, { recursive: true });
  for (const s of picked) {
    const server = serveFixture({ ...(s.cv ? showcaseCv(s.lang) : SHOWCASE), lang: s.lang, dist: DIST });
    if (s.cv) await tailorFirst(server.base, s.lang);
    const png = join(OUT, `${s.name}.png`).replaceAll("\\", "/");
    rmSync(png, { force: true });
    const url = `${server.base}${s.path}${s.path.includes("?") ? "&" : "?"}lang=${s.lang}&theme=${s.theme}&mode=${s.mode}`;
    const problem = await batch([
      ["set", "viewport", "1440", "900", "2"], ["open", url], waitFor(s.ready), ...(s.steps ?? []), pause(250), waitFor(SETTLED), ["screenshot", png],
    ]);
    server.stop();
    say(`${s.name}: ${problem ?? `${existsSync(png) ? (statSync(png).size / 1024).toFixed(0) : "no"} KB`}`);
  }
}


// ---------------------------------------------------------------- walkthrough

// The film is a 1920x1080 page of its own: the app in a frame (1707x880, scaled to the width of the film) over a plain
// caption bar. The cursor, its click ripple, the zoom, the fades, the cards and the captions all live in that page, so the
// app itself is never touched and the zoom is drawn by the browser at full sharpness. Clicks are real mouse events at the
// cursor's place, sent through agent-browser. The page also keeps the film's event timeline (every click, the moment the
// scores finish), which python ui/scripts/showcase_assets.py turns into the mp4's sounds.
const FILM = { w: 1920, h: 1080, bar: 90 };
const APP = { w: 1707, h: 880 };

// The product's name, and where to find it, as the film's cards say them.
export const PRODUCT = "AI Job Search";
export const REPO = "github.com/mshowaikhat/ai-job-search";

// One caption per beat, saying what the person gets. Short enough to read in two seconds; no long dash, no mid dot.
export const BEAT_KEYS = ["empty", "find", "score", "open", "remove", "save", "stages", "many", "companies", "prefs", "learn", "lang"] as const;
export type Beat = (typeof BEAT_KEYS)[number];
type Words = { title: string; sub: string; of: string; captions: Record<Beat, string> };

const TEXT: Record<Lang, Words> = {
  en: {
    title: `${PRODUCT}, Saudi edition`,
    sub: "Find jobs, see why they fit, and track every application",
    of: "of",
    captions: {
      empty: "A new search starts empty",
      find: "Find new jobs reads the companies you follow",
      score: "Each job gets a score against your profile",
      open: "Open one to see why it fits and what is missing",
      remove: "Not for you? Say why in one tap",
      save: "Save the ones worth applying to",
      stages: "Move each application through its stages",
      many: "A month in: everything you applied to, in one place",
      companies: "Follow the companies you want to work for",
      prefs: "Preferences: your roles, places and what to leave out",
      learn: "It learns from what you remove, and asks first",
      lang: "Works in English and Arabic",
    },
  },
  // Plain modern standard Arabic, written without a native reader's check; the report lists it for one.
  ar: {
    title: `${PRODUCT}، النسخة السعودية`,
    sub: "اعثر على الوظائف، واعرف لماذا تناسبك، وتابع كل طلب",
    of: "من",
    captions: {
      empty: "يبدأ البحث الجديد فارغًا",
      find: "زر «ابحث عن وظائف جديدة» يقرأ الشركات التي تتابعها",
      score: "كل وظيفة تحصل على درجة مقارنة بملفك",
      open: "افتح وظيفة لترى سبب ملاءمتها وما ينقصها",
      remove: "لا تناسبك؟ اذكر السبب بنقرة واحدة",
      save: "احفظ الوظائف التي تستحق التقديم",
      stages: "انقل كل طلب بين مراحله",
      many: "بعد شهر: كل ما قدّمت عليه في مكان واحد",
      companies: "تابع الشركات التي تريد العمل لديها",
      prefs: "التفضيلات: أدوارك وأماكنك وما تريد استبعاده",
      learn: "يتعلم مما تزيله، ويسألك أولًا",
      lang: "يعمل بالعربية والإنجليزية",
    },
  },
};
// What the README's alt text and caption are written from.
export const BEATS = TEXT.en.captions;
const END_CARD = { title: PRODUCT, sub: REPO };

// The page's script. `H` is what the walkthrough calls; every motion is a promise that ends when it has finished.
const HOST_JS = String.raw`
(function () {
  var W = ${FILM.w}, HH = ${FILM.h - FILM.bar}, AW = ${APP.w}, AH = ${APP.h}, S0 = W / AW;
  var $ = function (id) { return document.getElementById(id); };
  var frame = $('app'), cur = $('cur'), rip = $('rip'), cap = $('cap'), stp = $('stp'), veil = $('veil'), all = $('all'), card = $('card');
  var view = { s: S0, x: 0, y: 0 }, pos = { x: W * 0.62, y: HH * 0.82 };
  var doc = function () { return frame.contentDocument; };
  var ease = function (t) { return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2; };
  function put() {
    frame.style.transform = 'translate(' + view.x + 'px,' + view.y + 'px) scale(' + view.s + ')';
    cur.style.transform = 'translate(' + pos.x + 'px,' + pos.y + 'px)';
  }
  function tween(ms, step) {
    return new Promise(function (done) {
      var t0 = null;
      requestAnimationFrame(function f(now) {
        if (t0 === null) t0 = now;
        var p = Math.min(1, (now - t0) / ms);
        step(ease(p));
        if (p < 1) requestAnimationFrame(f); else done();
      });
    });
  }
  // The box of the elements a selector (or a list of them) finds in the app, in the app's own pixels; with nth, of that one match.
  function rect(sel, nth) {
    var x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
    [].concat(sel).forEach(function (s) {
      var found = [].slice.call(doc().querySelectorAll(s));
      (nth == null ? found : [found[nth]]).forEach(function (e) {
        if (!e) return;
        var r = e.getBoundingClientRect();
        if (!r.width && !r.height) return;
        x0 = Math.min(x0, r.left); y0 = Math.min(y0, r.top); x1 = Math.max(x1, r.right); y1 = Math.max(y1, r.bottom);
      });
    });
    if (x0 > x1) throw new Error('nothing matches ' + sel);
    return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  }
  var H = window.H = {
    // What happened and when (the page's clock, in ms): the film's sounds are made from this.
    events: [],
    log: function (kind) { H.events.push({ kind: kind, at: Date.now() }); },
    // Logs the kind once a condition (a source text over H) holds.
    when: function (cond, kind) {
      var f = new Function('H', 'return !!(' + cond + ')');
      var timer = setInterval(function () { try { if (f(H)) { clearInterval(timer); H.log(kind); } } catch (e) {} }, 25);
      return true;
    },
    has: function (sel) { return !!doc().querySelector(sel); },
    count: function (sel) { return doc().querySelectorAll(sel).length; },
    // The page's colours are the app's own tokens, so the bar and the cards belong to it.
    ready: function () {
      var d = doc();
      if (!d || d.readyState !== 'complete' || !d.querySelector('.bar') || d.fonts.status !== 'loaded') return false;
      if (!H.themed) {
        H.themed = true;
        var cs = getComputedStyle(d.documentElement), root = document.documentElement.style;
        [['--paper', '--bg'], ['--card', '--card'], ['--fg', '--fg'], ['--line', '--line']].forEach(function (p) { root.setProperty(p[0], cs.getPropertyValue(p[1])); });
        var css = '';
        [].forEach.call(d.styleSheets, function (sheet) { [].forEach.call(sheet.cssRules, function (r) { if (r.type === 5) css += r.cssText; }); });
        var style = document.createElement('style'); style.textContent = css; document.head.appendChild(style);
        put();
        Promise.all([document.fonts.load('400 33px Geist'), document.fonts.load('500 64px Geist'), document.fonts.load('400 33px "IBM Plex Sans Arabic"', 'ابجد'), document.fonts.load('500 64px "IBM Plex Sans Arabic"', 'ابجد')]).then(function () { H.fonts = true; });
      }
      return !!H.fonts;
    },
    // Where the cursor goes: the middle of the element (or a fraction of its box), reached on a curve with the ease of a hand.
    moveTo: function (sel, ms, nth) {
      var aim = function () { var r = rect(sel, nth || 0); return { x: view.x + (r.x + r.w * 0.5) * view.s, y: view.y + (r.y + r.h * 0.5) * view.s }; };
      var a = { x: pos.x, y: pos.y }, t = aim();
      var d = Math.hypot(t.x - a.x, t.y - a.y) || 1, bow = Math.min(70, d * 0.1), nx = -(t.y - a.y) / d, ny = (t.x - a.x) / d;
      return tween(ms || 650, function (e) {
        var k = Math.sin(Math.PI * e) * bow;
        pos.x = a.x + (t.x - a.x) * e + nx * k; pos.y = a.y + (t.y - a.y) * e + ny * k; put();
      }).then(function () {
        // What it points at may have moved while the cursor travelled (an entrance, a layout settling): a short correction lands on it.
        var n = aim();
        if (Math.hypot(n.x - t.x, n.y - t.y) < 3) return [Math.round(t.x), Math.round(t.y)];
        var b = { x: pos.x, y: pos.y };
        return tween(160, function (e) { pos.x = b.x + (n.x - b.x) * e; pos.y = b.y + (n.y - b.y) * e; put(); }).then(function () { return [Math.round(n.x), Math.round(n.y)]; });
      });
    },
    // A press: the cursor dips and a ring spreads from the tip. "tag" says what the press does, for the sounds.
    press: function (tag) {
      H.log(tag || 'click');
      rip.style.transform = 'translate(' + pos.x + 'px,' + pos.y + 'px)';
      rip.firstElementChild.animate([{ transform: 'translate(-50%,-50%) scale(.25)', opacity: 0.55 }, { transform: 'translate(-50%,-50%) scale(1)', opacity: 0 }], { duration: 560, easing: 'cubic-bezier(.2,.7,.3,1)' });
      cur.firstElementChild.animate([{ transform: 'scale(1)' }, { transform: 'scale(.82)', offset: 0.35 }, { transform: 'scale(1)' }], { duration: 260, easing: 'ease-out' });
      return true;
    },
    // Zoom so the region (a selector or list) fills the frame as far as it fits, never past 'factor' times the base size.
    zoom: function (sel, factor, ms) {
      var r = rect(sel), pad = 24;
      var f = Math.min(factor, AW / (r.w + pad * 2), AH / (r.h + pad * 2));
      var s = S0 * Math.max(1, f);
      var to = { s: s, x: Math.min(0, Math.max(W - AW * s, W / 2 - (r.x + r.w / 2) * s)), y: Math.min(0, Math.max(HH - AH * s, HH / 2 - (r.y + r.h / 2) * s)) };
      return H.view(to, ms || 520);
    },
    out: function (ms) { return H.view({ s: S0, x: 0, y: 0 }, ms || 520); },
    // The cursor stays on what it points at while the view moves.
    view: function (to, ms) {
      var a = { s: view.s, x: view.x, y: view.y }, c = { x: (pos.x - view.x) / view.s, y: (pos.y - view.y) / view.s };
      return tween(ms, function (e) {
        view.s = a.s + (to.s - a.s) * e; view.x = a.x + (to.x - a.x) * e; view.y = a.y + (to.y - a.y) * e;
        pos.x = view.x + c.x * view.s; pos.y = view.y + c.y * view.s; put();
      });
    },
    // A list the app scrolls by itself, moved to its end (or back to its start).
    scroll: function (sel, toEnd, ms) {
      var p = doc().querySelector(sel);
      while (p && !((getComputedStyle(p).overflowY === 'auto' || getComputedStyle(p).overflowY === 'scroll') && p.scrollHeight > p.clientHeight)) p = p.parentElement;
      if (!p) return false;
      var from = p.scrollTop, to = toEnd ? p.scrollHeight - p.clientHeight : 0;
      return tween(ms || 1200, function (e) { p.scrollTop = from + (to - from) * e; });
    },
    // The words under the film change by a fade out and a fade in; nothing else moves. "said" is { text, step }.
    say: function (said, ms) {
      ms = ms || 460;
      return cap.animate([{ opacity: 1 }, { opacity: 0 }], { duration: ms * 0.45, fill: 'forwards', easing: 'ease-out' }).finished.then(function () {
        cap.textContent = said.text; stp.textContent = said.step;
        return cap.animate([{ opacity: 0 }, { opacity: 1 }], { duration: ms * 0.55, fill: 'forwards', easing: 'ease-out' }).finished;
      });
    },
    // A screen change: the app dips into the paper colour and comes back (dip, then undip once the new screen has loaded).
    dip: function (said, ms) { return Promise.all([veil.animate([{ opacity: 0 }, { opacity: 1 }], { duration: ms || 220, fill: 'forwards', easing: 'ease-out' }).finished, said ? H.say(said) : 0]); },
    undip: function (ms) { return veil.animate([{ opacity: 1 }, { opacity: 0 }], { duration: ms || 300, fill: 'forwards', easing: 'ease-in-out' }).finished; },
    // The whole film fades from or to white (the start and end of a part).
    reveal: function (ms) { return all.animate([{ opacity: 1 }, { opacity: 0 }], { duration: ms || 600, fill: 'forwards', easing: 'ease-in-out' }).finished; },
    leave: function (ms) { return all.animate([{ opacity: 0 }, { opacity: 1 }], { duration: ms || 600, fill: 'forwards', easing: 'ease-in-out' }).finished; },
    // The title card goes (the film begins), or the end card (its words given) comes.
    uncard: function (ms) { return card.animate([{ opacity: 1 }, { opacity: 0 }], { duration: ms || 450, fill: 'forwards', easing: 'ease-in-out' }).finished; },
    endCard: function (words, ms) {
      card.firstElementChild.textContent = words.title; card.lastElementChild.textContent = words.sub;
      return card.animate([{ opacity: 0 }, { opacity: 1 }], { duration: ms || 500, fill: 'forwards', easing: 'ease-in-out' }).finished;
    },
    // A toast the app is still showing goes the way its own Escape key sends it, so it does not follow the film to the next screen.
    dismissToast: function () {
      var t = doc().querySelector('.toast');
      if (t) t.dispatchEvent(new (doc().defaultView.KeyboardEvent)('keydown', { key: 'Escape', bubbles: true }));
      return !!t;
    },
  };
  put();
})();
`;

type Page = { lang: Lang; appUrl: string; first: string; step: string; card: { title: string; sub: string } | null };

// The film's page: the app in a frame, the caption bar, the cursor, the cards and a white sheet that fades the film in and out.
const hostHtml = ({ lang, appUrl, first, step, card }: Page) => `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><title>film</title><style>
  :root { --paper: #fafafa; --card: #fff; --fg: #111; --line: #e5e5e5; }
  * { box-sizing: border-box; }
  html, body { margin: 0; width: ${FILM.w}px; height: ${FILM.h}px; overflow: clip; background: var(--card); }
  body { font-family: Geist, "IBM Plex Sans Arabic", system-ui, sans-serif; color: var(--fg); }
  #stage { position: absolute; left: 0; top: 0; width: ${FILM.w}px; height: ${FILM.h - FILM.bar}px; overflow: clip; background: var(--paper); }
  #app { position: absolute; left: 0; top: 0; width: ${APP.w}px; height: ${APP.h}px; border: 0; transform-origin: 0 0; background: var(--paper); }
  #veil { position: absolute; inset: 0; background: var(--paper); opacity: 0; pointer-events: none; }
  #bar { position: absolute; left: 0; top: ${FILM.h - FILM.bar}px; width: ${FILM.w}px; height: ${FILM.bar}px; background: var(--card); border-top: 1px solid var(--line); display: flex; align-items: center; justify-content: center; }
  #cap { margin: 0; font-size: 33px; line-height: 1.2; font-weight: 400; letter-spacing: -0.012em; }
  #stp { position: absolute; left: 56px; top: 0; height: 100%; display: flex; align-items: center; font-size: 22px; font-weight: 400; color: color-mix(in srgb, var(--fg) 42%, transparent); font-variant-numeric: tabular-nums; }
  #rip { position: absolute; left: 0; top: 0; width: 0; height: 0; pointer-events: none; z-index: 5; }
  #rip i { position: absolute; left: 0; top: 0; width: 76px; height: 76px; border-radius: 50%; border: 3px solid #111; opacity: 0; transform: translate(-50%, -50%) scale(.25); }
  #cur { position: absolute; left: -5.67px; top: -4.25px; width: 34px; height: 34px; pointer-events: none; z-index: 6; will-change: transform; }
  #cur svg { display: block; width: 34px; height: 34px; transform-origin: 5.67px 4.25px; filter: drop-shadow(0 2px 3px rgba(0,0,0,.28)); }
  #card { position: absolute; inset: 0; z-index: 8; background: var(--paper); display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 22px; opacity: ${card ? 1 : 0}; pointer-events: none; text-align: center; }
  #card h1 { margin: 0; font-size: 76px; line-height: 1.1; font-weight: 500; letter-spacing: -0.035em; }
  #card p { margin: 0; font-size: 31px; line-height: 1.3; font-weight: 400; letter-spacing: -0.012em; color: color-mix(in srgb, var(--fg) 62%, transparent); }
  #all { position: absolute; inset: 0; background: #fff; z-index: 9; opacity: 1; pointer-events: none; }
</style></head><body>
<div id="stage"><iframe id="app" src="${appUrl}"></iframe><div id="veil"></div></div>
<div id="bar"><span id="stp" dir="${lang === "ar" ? "rtl" : "ltr"}">${step}</span><p id="cap" dir="auto">${first}</p></div>
<div id="rip"><i></i></div>
<div id="cur"><svg viewBox="0 0 24 24"><path d="M4 3 L4 19.5 L8.6 15.4 L11.6 22 L14.6 20.7 L11.7 14.2 L17.8 14 Z" fill="#111" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/></svg></div>
<div id="card" dir="${lang === "ar" ? "rtl" : "ltr"}"><h1>${card?.title ?? ""}</h1><p>${card?.sub ?? ""}</p></div>
<div id="all"></div>
<script>${HOST_JS}<\/script></body></html>`;

// ---------------------------------------------------------------- the film's steps

const q = JSON.stringify;
const H_ = (call: string): Item => run(`H.${call}`);
const has = (selector: string) => `H.has(${q(selector)})`;
const hold = (ms: number) => Bun.sleep(ms);
// Holds still for `ms`, with the toast a move leaves behind sent away after its first half second so it never sits cut off at the edge of a zoom.
async function calm(ms: number) {
  await hold(500);
  await must([H_("dismissToast()")]);
  await hold(ms - 500);
}

async function must(items: Item[]): Promise<unknown[]> {
  const { problem, values } = await run_(items);
  if (problem) throw new Error(problem);
  return values;
}

// The language the film is being recorded in, and what it says in it.
let lang: Lang = "en";
const said = (beat: Beat) => ({ text: TEXT[lang].captions[beat], step: `${BEAT_KEYS.indexOf(beat) + 1} ${TEXT[lang].of} ${BEAT_KEYS.length}` });

// Opens the film's page over the app at `path`: a throwaway JSON page first (so the app's own scripts never run in the page that
// holds the frame), then the page written into it, so the frame and the page share one origin.
async function mount(base: string, path: string, first: Beat, withCard: boolean) {
  const { text, step } = said(first);
  const page: Page = { lang, appUrl: `${base}${path}?lang=${lang}&theme=neutral&mode=light`, first: text, step, card: withCard ? { title: TEXT[lang].title, sub: TEXT[lang].sub } : null };
  await must([["open", `${base}/api/health`]]);
  await must([run(`document.open();document.write(${q(hostHtml(page))});document.close()`), waitFor("window.H&&H.ready()")]);
}

// The cursor travels to an element (the `nth` that matches), always in view.
async function point(selector: string, ms: number, nth = 0): Promise<[number, number]> {
  const [pt] = await must([H_(`moveTo(${q(selector)},${ms},${nth})`)]);
  return pt as [number, number];
}
// The app is then clicked there by a real mouse press. `tag` names what the press does (the sound it gets).
type Tag = "click" | "save" | "stage" | "choose";
async function tap(selector: string, { ms = 520, tag = "click", nth = 0 }: { ms?: number; tag?: Tag; nth?: number } = {}) {
  const [x, y] = await point(selector, ms, nth);
  await must([["mouse", "move", String(x), String(y)], pause(140), H_(`press(${q(tag)})`), ["mouse", "down"], ["mouse", "up"]]);
  // FILM_DEBUG=1: a picture after every press, to see which step went wrong.
  if (process.env.FILM_DEBUG) await must([pause(500), ["screenshot", join(OUT, `debug-${lang}-${++taps}.png`).replaceAll("\\", "/")]]);
}
let taps = 0;
// A click on a link of the bar that changes the screen: the app dips into its paper colour while the caption changes, the
// click lands under it, and the new screen comes back once it has what it needs.
async function go(link: string, caption: Beat | null, ready: string) {
  await must([H_("dismissToast()")]);
  const [x, y] = await point(link, 560);
  await must([
    ["mouse", "move", String(x), String(y)], pause(160), H_("press()"), run(`(H.dip(${caption ? q(said(caption)) : "null"}),1)`), pause(240), ["mouse", "down"], ["mouse", "up"],
    waitFor(has(ready)), pause(120), H_("undip(300)"),
  ]);
}

type Part = { video: string; lang: Lang; started: number; beats: { beat: number; key: Beat; caption: string; at: number }[]; events: { kind: string; t: number }[]; seconds: number };
const parts: Part[] = [];
let part!: Part;
const mark = (key: Beat) => part.beats.push({ beat: BEAT_KEYS.indexOf(key) + 1, key, caption: TEXT[lang].captions[key], at: (Date.now() - part.started) / 1000 });
// A beat begins: its caption replaces the last (the first beat's is already there).
async function begin(key: Beat, change = true) {
  mark(key);
  if (change) await must([H_(`say(${q(said(key))})`)]);
}

async function film(name: string, base: string, path: string, first: Beat, withCard: boolean, play: () => Promise<void>) {
  const video = join(OUT, `walkthrough-${lang}-${name}.mp4`).replaceAll("\\", "/");
  rmSync(video, { force: true });
  await must([["set", "viewport", String(FILM.w), String(FILM.h), "1"]]);
  await mount(base, path, first, withCard);
  await must([["record", "start", video, "--fps", "30"]]);
  part = { video: `walkthrough-${lang}-${name}.mp4`, lang, started: Date.now(), beats: [], events: [], seconds: 0 };
  parts.push(part);
  try {
    await play();
    const [log] = await must([run("JSON.stringify(H.events)")]);
    part.events = (JSON.parse(String(log)) as { kind: string; at: number }[]).map((e) => ({ kind: e.kind, t: (e.at - part.started) / 1000 }));
  } catch (err) {
    // What the page showed when a step gave up, for whoever fixes the step.
    await run_([["screenshot", join(OUT, `walkthrough-${lang}-${name}-failed.png`).replaceAll("\\", "/")]]);
    throw err;
  } finally {
    await must([["record", "stop"]]);
    part.seconds = (Date.now() - part.started) / 1000;
  }
}

// Beats 1 to 7: a title card, an empty Inbox, a check, the scores, a job opened, one removed with its reason, the strongest saved,
// and its stages in the Tracker.
async function firstRun() {
  const { options, sources } = showcaseFirstRun(300, 240);
  const server = serveFixture({ ...options, lang, dist: DIST }, sources);
  try {
    await film("1", server.base, "/", "empty", true, async () => {
      mark("empty");
      await must([H_("reveal(350)")]);
      await hold(850);
      await must([H_("uncard(400)")]);
      await hold(1500);

      await begin("find");
      await hold(300);
      await tap('[data-action="find"]', { ms: 560 });
      await must([waitFor(has("[data-action=find][data-busy]")), H_(`when(${q("!" + has("[data-action=find][data-busy]"))},"scored")`), H_(`zoom(${q(".bar-end")},2,520)`)]);
      // The check reads each company in turn; scoring begins when the last is read.
      await must([waitFor(has("li.row .spin"))]);
      await must([H_("out(450)")]);

      await begin("score");
      await must([waitFor("!" + has("[data-action=find][data-busy]"))]);
      await hold(2300);

      await begin("open");
      await tap("li.row .row-btn", { ms: 520, nth: 1 });
      await must([H_(`zoom(${q(["h2.title", ".score"])},1.6,520)`)]);
      await hold(2300);
      await must([H_("out(450)")]);

      // The fifth job, the frontend one, goes by the "Not for me" on its own row.
      await begin("remove");
      await tap('li.row [data-action="not-for-me"]', { ms: 560, nth: 4 });
      await must([waitFor(has(".toast .toast-choice")), H_(`zoom(${q(".toast")},1.9,520)`)]);
      await hold(300);
      await tap(".toast .toast-choice:not([data-quiet])", { ms: 520, tag: "choose" });
      await must([waitFor(has(".toast-noted:not([data-off])"))]);
      await hold(1800);
      await must([H_("out(450)")]);

      await begin("save");
      await must([H_("dismissToast()")]);
      await tap("li.row .row-btn", { ms: 520, nth: 0 });
      await hold(300);
      await tap('footer.actions [data-action="save"]', { ms: 520, tag: "save" });
      await must([waitFor(has(".toast"))]);
      await hold(2000);

      mark("stages");
      await go('a[data-screen="tracker"]', "stages", ".tracker li.row");
      await hold(700);
      await must([H_(`zoom(${q(["h2.title", "section.track", ".score"])},1.5,520)`)]);
      await tap('.path-step[data-step="applied"]', { ms: 520, tag: "stage" });
      await calm(2000);
      await tap('.path-step[data-step="interview"]', { ms: 520, tag: "stage" });
      await must([waitFor(has('[data-action="pick-day"]'))]);
      await hold(300);
      await tap('[data-action="pick-day"]', { ms: 520 });
      await must([waitFor(has(".calendar"))]);
      await hold(400);
      // An interview day five or more days ahead on a working day of Saudi Arabia (Sunday to Thursday), in the month the calendar opens on.
      const today = new Date();
      const day = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 5);
      while ([5, 6].includes(day.getDay())) day.setDate(day.getDate() + 1);
      if (day.getMonth() !== today.getMonth()) {
        await tap('.calendar [data-slot="calendar-next"]', { ms: 500 });
        await hold(400);
      }
      const iso = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, "0")}-${String(day.getDate()).padStart(2, "0")}`;
      await tap(`.calendar [data-slot="calendar-day"][data-value="${iso}"]`, { ms: 520, tag: "stage" });
      await calm(2100);
      await must([H_("out(450)")]);
      await must([H_("leave(500)")]);
    });
  } finally {
    server.stop();
  }
}

// Beats 8 to 12: a month in, the Tracker full, a company followed, the Preferences pass, what the app learned and the person accepts,
// then Settings and the other language's Inbox, and the end card.
async function monthIn() {
  const server = serveFixture({ ...showcaseManyJobs(), lang, dist: DIST });
  const other: Lang = lang === "en" ? "ar" : "en";
  try {
    await film("2", server.base, "/tracker", "many", false, async () => {
      mark("many");
      await must([waitFor(has(".tracker li.row")), H_("reveal(500)")]);
      await hold(2400);

      await begin("companies", false);
      await go('a[data-screen="companies"]', "companies", ".co-row[data-company]");
      await hold(600);
      await tap('[data-action="follow-suggestion"]', { ms: 520, tag: "save" });
      await must([waitFor("H.count('.co-row[data-company]')===7")]);
      await hold(2200);

      mark("prefs");
      await go('a[data-screen="preferences"]', "prefs", '[data-row="roles"]');
      await hold(200);
      await must([H_(`zoom(${q(['[data-row="roles"]', '[data-row="experience"]', '[data-row="graduatePrograms"]', '[data-row="tamheer"]'])},1.5,520)`)]);
      await hold(1700);
      await must([H_(`scroll(${q('[data-row="roles"]')},true,1000)`)]);
      await must([H_(`zoom(${q(['[data-row="workModes"]', '[data-row="employmentTypes"]', '[data-row="places"]'])},1.5,520)`)]);
      await hold(1900);
      await must([H_(`zoom(${q('[data-row="excludeTitleTerms"]')},2,520)`)]);
      await hold(1500);

      await begin("learn");
      await must([H_(`zoom(${q("[data-proposal]")},1.9,520)`)]);
      await hold(1500);
      await tap('[data-proposal] [data-action="see-evidence"]', { ms: 520 });
      await must([waitFor(has("[data-proposal] .item-jobs")), H_(`zoom(${q("[data-proposal]")},1.7,450)`)]);
      await hold(1800);
      await tap('[data-proposal] [data-action="add-rule"]', { ms: 520, tag: "stage" });
      await must([waitFor("!" + has("[data-proposal]")), H_(`zoom(${q("[data-rule]")},1.5,520)`)]);
      await calm(2400);
      await must([H_("out(450)")]);

      mark("lang");
      await go('a[data-screen="settings"]', "lang", "[data-row=language]");
      await hold(500);
      await tap(`[data-row="language"] [data-value="${other}"]`, { ms: 520 });
      await must([waitFor(has(`html[dir=${other === "ar" ? "rtl" : "ltr"}]`))]);
      await hold(1300);
      await go('a[data-screen="inbox"]', null, "li.row");
      await hold(1700);
      await must([H_(`endCard(${q(END_CARD)},500)`)]);
      await hold(2000);
    });
  } finally {
    server.stop();
  }
}

async function walkthrough(which: string[]) {
  mkdirSync(OUT, { recursive: true });
  const langs = (["en", "ar"] as const).filter((l) => !which.some((w) => w === "en" || w === "ar") || which.includes(l));
  const numbers = which.filter((w) => w === "1" || w === "2");
  for (const l of langs) {
    lang = l;
    parts.length = 0;
    if (!numbers.length || numbers.includes("1")) await firstRun();
    if (!numbers.length || numbers.includes("2")) await monthIn();
    writeFileSync(join(OUT, `walkthrough-${l}.json`), JSON.stringify({ parts }, null, 2) + "\n");
    for (const p of parts) say(`${p.video}: ${p.seconds.toFixed(1)} s, ${p.beats.map((b) => `${b.beat}@${b.at.toFixed(1)}`).join(" ")}, ${p.events.length} events`);
  }
}

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  const flags = rest.filter((a) => a.startsWith("--"));
  const names = rest.filter((a) => !a.startsWith("--")).flatMap((a) => a.split(","));
  if (!existsSync(join(DIST, "index.html")) || !flags.includes("--no-build")) await build();
  await Bun.spawn(["agent-browser", "--session", SESSION, "close"], { stdout: "ignore", stderr: "ignore", windowsHide: true }).exited;
  if (command === "stills") await stills(names);
  else if (command === "walkthrough") await walkthrough(names);
  else say("usage: bun scripts/showcase.ts stills [name,...] | walkthrough [en|ar] [1|2] [--no-build]");
  await Bun.spawn(["agent-browser", "--session", SESSION, "close"], { stdout: "ignore", stderr: "ignore", windowsHide: true }).exited;
}

await main();
process.exit(0);
