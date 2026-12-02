// The README pictures and the walkthrough, from the made-up job search in showcase_data.ts (no network, no AI, no real data).
//
//   bun scripts/showcase.ts stills [name,...]    one PNG per picture, 1440x900 at 2x, into ui/.shots/showcase/
//   bun scripts/showcase.ts walkthrough          the check, open, save and track video, ui/.shots/showcase/walkthrough.mp4
//
// Add --no-build to use the page already built into .shots/showcase-dist.
import { existsSync, mkdirSync, rmSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Lang } from "../server/scoring/score.ts";
import { serveFixture } from "./fixture_workspace.ts";
import { SHOWCASE, showcaseWalkthrough } from "./showcase_data.ts";

const UI = resolve(import.meta.dir, "..");
const OUT = join(UI, ".shots", "showcase");
const DIST = join(UI, ".shots", "showcase-dist");
const SESSION = "showcase";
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

async function batch(items: Item[]): Promise<string | null> {
  const proc = Bun.spawn(["agent-browser", "--session", SESSION, "batch", "--bail", "--json"], {
    stdin: "pipe", stdout: "pipe", stderr: "pipe", windowsHide: true, env: { ...process.env, AGENT_BROWSER_DEFAULT_TIMEOUT: String(STEP_TIMEOUT_MS) },
  });
  proc.stdin.write(JSON.stringify(items));
  await proc.stdin.end();
  const [out, err] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
  await proc.exited;
  try {
    const results = JSON.parse(out) as { command: string[]; success: boolean; error: string | null; result?: { errors?: unknown[] } | null }[];
    if (!Array.isArray(results)) return `agent-browser: ${out.slice(0, 200)}`;
    const bad = results.find((r) => !r.success);
    if (bad) return `${bad.command.slice(0, 3).join(" ")}: ${bad.error}`;
    return null;
  } catch {
    return `agent-browser gave no JSON: ${(out + err).slice(0, 200)}`;
  }
}

async function build() {
  const proc = Bun.spawn([process.execPath, join(UI, "node_modules", "vite", "bin", "vite.js"), "build", "--outDir", DIST, "--logLevel", "warn"], { cwd: UI, stdout: "pipe", stderr: "pipe", windowsHide: true });
  const [out, err] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
  if ((await proc.exited) !== 0) throw new Error(`build failed:\n${out}${err}`);
}

// ---------------------------------------------------------------- stills

type Still = { name: string; path: string; lang: Lang; theme: "neutral" | "linen"; mode: "light" | "dark"; ready: string; steps?: Item[] };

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

const STILLS: Still[] = [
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
    const server = serveFixture({ ...SHOWCASE, lang: s.lang, dist: DIST });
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

async function walkthrough() {
  const { options, sources } = showcaseWalkthrough();
  const server = serveFixture({ ...options, lang: "en", dist: DIST }, sources);
  mkdirSync(OUT, { recursive: true });
  const video = join(OUT, "walkthrough.mp4").replaceAll("\\", "/");
  rmSync(video, { force: true });
  const url = `${server.base}/?lang=en&theme=neutral&mode=light`;
  say((await batch([["set", "viewport", "1280", "800", "1"], ["open", url], waitFor(ROWS), openRow("Software Engineer, Platform"), pause(300), waitFor(SETTLED), pause(500)])) ?? "page ready");
  say((await batch([["record", "start", video, "--fps", "30"]])) ?? "recording");
  const problem = await batch([
    pause(1400),
    click('[data-action="find"]'),
    // The check reads six companies, then the AI scores what it found.
    waitFor("document.querySelectorAll('li.row .spin').length>0"),
    waitFor("document.querySelectorAll('li.row .spin').length===0&&[...document.querySelectorAll('li.row')].some(r=>r.textContent.includes('AI Engineer'))"),
    pause(900),
    openRow("AI Engineer, Applied LLMs"),
    pause(2600),
    click('footer.actions [data-action="save"]'),
    waitFor("document.querySelector('.toast')"),
    pause(1600),
    click('a[data-screen="tracker"]'),
    waitFor("document.querySelector('.tracker li.row')"),
    pause(2800),
  ]);
  say(problem ?? "walkthrough done");
  say((await batch([["record", "stop"]])) ?? "stopped");
  server.stop();
}

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  const flags = rest.filter((a) => a.startsWith("--"));
  const names = rest.filter((a) => !a.startsWith("--")).flatMap((a) => a.split(","));
  if (!existsSync(join(DIST, "index.html")) || !flags.includes("--no-build")) await build();
  await Bun.spawn(["agent-browser", "--session", SESSION, "close"], { stdout: "ignore", stderr: "ignore", windowsHide: true }).exited;
  if (command === "stills") await stills(names);
  else if (command === "walkthrough") await walkthrough();
  else say("usage: bun scripts/showcase.ts stills [name,...] | walkthrough [--no-build]");
  await Bun.spawn(["agent-browser", "--session", SESSION, "close"], { stdout: "ignore", stderr: "ignore", windowsHide: true }).exited;
}

await main();
process.exit(0);
