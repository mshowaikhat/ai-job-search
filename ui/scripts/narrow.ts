// Every screen at a narrow window: 600, 700, 800 and 900 px wide, in English and Arabic. Fails when the top bar overlaps
// itself, anything scrolls or sticks out sideways, a control or text is cut, a heading breaks inside a word, or a panel
// is squeezed (scripts/overflow.ts says what each means). No pictures: shots.ts takes those.
//
//   bun scripts/narrow.ts                    every screen, width and language
//   bun scripts/narrow.ts --no-build         use the page already built into .shots/dist
//
// Same made-up users (scripts/scenarios.ts) and the same headless browser CLI (agent-browser) as shots.ts.
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { LANGS } from "../server/scoring/score.ts";
import { FIT_JS, OVERFLOW_JS } from "./overflow.ts";
import { serveShot, type ShotKind } from "./scenarios.ts";

const UI = resolve(import.meta.dir, "..");
const DIST = join(UI, ".shots", "dist");
const SESSION = `ksa-narrow-${Bun.hash(UI).toString(36).slice(0, 6)}`;
const WIDTHS = [600, 700, 800, 900] as const;
const HEIGHT = 720;

type Item = string[];
const waitFor = (js: string): Item => ["wait", "--fn", `!!(${js})`];
const ROWS = "document.querySelector('li.row')";
const STILL = "document.fonts.status==='loaded'&&document.getAnimations().every(a=>a.playState!=='running'||a.effect.getComputedTiming().iterations===Infinity)";
// A job opened as a click on its row opens it; the second row, so the first one's automatic opening is not what is seen.
const openSecond: Item[] = [["eval", "document.querySelectorAll('li.row .row-btn')[1].click()"], waitFor("document.querySelector('.pane .title, .pane .pane-inner')")];

// Every width here is too narrow for a list and its job side by side, so the browser's Back from an open job returns
// to the list, with focus on the job's row.
const BACK_TO_LIST = `(() => {
  const found = [];
  if (getComputedStyle(document.querySelector(".list")).visibility !== "visible") found.push("Back did not return to the list");
  if (!document.activeElement?.matches(".row[data-selected] .row-btn")) found.push("Back left focus on " + (document.activeElement?.className || "the page"));
  return found;
})()`;

const SCREENS: { name: string; kind: ShotKind; path: string; ready: string; steps?: Item[]; expect?: string }[] = [
  { name: "inbox", kind: "normal", path: "/", ready: ROWS },
  { name: "inbox-job", kind: "normal", path: "/", ready: ROWS, steps: openSecond },
  { name: "inbox-back", kind: "normal", path: "/", ready: ROWS, steps: [...openSecond, ["back"], ["wait", "200"]], expect: BACK_TO_LIST },
  { name: "tracker-back", kind: "normal", path: "/tracker", ready: ROWS, steps: [...openSecond, ["back"], ["wait", "200"]], expect: BACK_TO_LIST },
  { name: "tracker", kind: "normal", path: "/tracker", ready: ROWS },
  { name: "tracker-job", kind: "normal", path: "/tracker", ready: ROWS, steps: openSecond },
  { name: "companies", kind: "companies", path: "/companies", ready: "document.querySelector('.co-row[data-company]')" },
  { name: "preferences", kind: "prefs", path: "/preferences", ready: "document.querySelector('.prefs .choice')" },
  { name: "settings", kind: "prefs", path: "/settings", ready: "document.querySelector('.settings [data-row=schedule] [aria-checked=true]')" },
];

async function build() {
  const proc = Bun.spawn([process.execPath, join(UI, "node_modules", "vite", "bin", "vite.js"), "build", "--outDir", DIST, "--logLevel", "warn"], { cwd: UI, stdout: "inherit", stderr: "inherit", windowsHide: true });
  if ((await proc.exited) !== 0) throw new Error("building the page failed");
}

// One page: open it at the width, wait for it, act, let it settle, and answer what does not fit.
async function check(url: string, width: number, ready: string, steps: Item[], expect?: string): Promise<string[]> {
  const checks = [OVERFLOW_JS, FIT_JS, ...(expect ? [expect] : [])];
  const items: Item[] = [
    ["set", "viewport", String(width), String(HEIGHT)],
    ["open", url],
    waitFor(ready),
    ...steps,
    ["wait", "150"],
    waitFor(STILL),
    ...checks.map((js) => ["eval", js]),
  ];
  const proc = Bun.spawn(["agent-browser", "--session", SESSION, "batch", "--bail", "--json"], { windowsHide: true, stdin: "pipe", stdout: "pipe", stderr: "pipe", env: { ...process.env, AGENT_BROWSER_DEFAULT_TIMEOUT: "10000" } });
  proc.stdin.write(JSON.stringify(items));
  await proc.stdin.end();
  const out = await new Response(proc.stdout).text();
  await proc.exited;
  let results: { command: string[]; success: boolean; error: string | null; result: { result?: unknown } | null }[];
  try {
    results = JSON.parse(out);
  } catch {
    return [`agent-browser gave no JSON: ${out.trim().slice(0, 200)}`];
  }
  if (!Array.isArray(results)) return [`agent-browser: ${JSON.stringify(results).slice(0, 200)}`];
  const bad = results.find((r) => !r.success);
  if (bad) return [`${bad.command.slice(0, 3).join(" ").slice(0, 90)}: ${bad.error ?? "failed"}`];
  return results.filter((r) => r.command[0] === "eval" && checks.includes(r.command[1]!)).flatMap((r) => (Array.isArray(r.result?.result) ? r.result.result.map(String) : ["a check gave no answer"]));
}

if (!process.argv.includes("--no-build") || !existsSync(join(DIST, "index.html"))) await build();
const say = console.log.bind(console);
console.log = () => {};
let failed = 0;
let pages = 0;
for (const screen of SCREENS) {
  for (const lang of LANGS) {
    const server = serveShot(screen.kind, lang, DIST);
    try {
      for (const width of WIDTHS) {
        const found = await check(`${server.base}${screen.path}?lang=${lang}&theme=neutral&mode=light`, width, screen.ready, screen.steps ?? [], screen.expect);
        pages++;
        if (found.length) failed++;
        say(`${found.length ? "FAIL" : "ok  "} ${screen.name} ${width} ${lang}${found.map((f) => `\n     ${f}`).join("")}`);
      }
    } finally {
      await server.stop();
    }
  }
}
await Bun.spawn(["agent-browser", "--session", SESSION, "close"], { stdout: "ignore", stderr: "ignore", windowsHide: true }).exited;
say(`\n${pages} pages, ${failed} failed`);
process.exit(failed ? 1 : 0);
