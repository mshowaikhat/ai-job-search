// PLAN item 18's check: in Arabic, a headless agent-browser session drags a Tracker card to the next column, and the
// row in job_search_tracker.csv changes to match; then the keyboard moves another one the same way.
//
//   bun scripts/tracker_check.ts [--session <name>] [--skip-build]
//
// Serves the built UI over a made-up user (the normal fixture's tracker), drags the first card in Ready to send onto
// Applied with real mouse events, and carries the first Applied card to Interviewing with Space, ArrowLeft (toward
// the next column in Arabic) and Space. Prints each row before and after; exits 1 when a row does not change.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { readApplications } from "../server/tracker.ts";
import { serveFixture } from "./fixture_workspace.ts";
import { SCENARIO_FIXTURES } from "./scenarios.ts";
import { browserSession, evalJson } from "./shots.ts";

const UI_DIR = join(import.meta.dir, "..");
const { values } = parseArgs({ options: { session: { type: "string", default: "tracker" }, "skip-build": { type: "boolean", default: false } } });

if (!values["skip-build"]) {
  const build = Bun.spawnSync([process.execPath, "run", "build"], { cwd: UI_DIR, stdout: "inherit", stderr: "inherit", windowsHide: true });
  if (build.exitCode !== 0) process.exit(1);
}

const server = serveFixture(SCENARIO_FIXTURES.normal);
const csv = join(server.ws.repo, "job_search_tracker.csv");
const rowOf = (key: string) => readFileSync(csv, "utf8").split(/\r?\n/)[Number(key.slice("row-".length))]!;
const stageOf = (key: string) => readApplications(server.ws.repo).find((a) => a.key === key)?.stage;
const box = (selector: string) =>
  `JSON.stringify((() => { const r = document.querySelector('${selector}').getBoundingClientRect(); const c = document.querySelector('${selector}');
    return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), top: Math.round(r.top), key: c.dataset.key ?? null }; })())`;
const card = (stage: string) => `[data-slot="board-column"][data-stage="${stage}"] [data-slot="board-card"]`;

const ab = browserSession(values.session);
const problems: string[] = [];
try {
  await ab("set", "viewport", "1440", "900");
  await ab("open", `${server.base}/tracker?lang=ar`);
  await ab("wait", '[data-slot="board-card"]');
  const dir = await evalJson<string>(ab, "JSON.stringify(document.documentElement.dir)");
  if (dir !== "rtl") problems.push(`the page is ${dir}, not rtl`);

  // Drag: Ready to send -> Applied. In Arabic Applied sits to the left of Ready to send.
  const from = await evalJson<{ x: number; y: number; key: string }>(ab, box(card("drafted")));
  const to = await evalJson<{ x: number; top: number }>(ab, box('[data-slot="board-column"][data-stage="applied"]'));
  if (to.x >= from.x) problems.push(`Applied (x=${to.x}) is not to the left of Ready to send (x=${from.x}) in Arabic`);
  const before = rowOf(from.key);
  await ab("mouse", "move", String(from.x), String(from.y));
  await ab("mouse", "down");
  for (const step of [0.25, 0.5, 0.75, 1]) {
    await ab("mouse", "move", String(Math.round(from.x + (to.x - from.x) * step)), String(Math.round(from.y + (to.top + 30 - from.y) * step)));
  }
  await ab("mouse", "up");
  // On release the card glides from where its copy was into its place, rather than jumping there.
  const glides = await evalJson<number>(
    ab,
    `new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => r(JSON.stringify(document.querySelector('[data-slot="board-card"][data-key="${from.key}"]')?.getAnimations().length ?? 0))))))`,
  );
  if (glides < 1) problems.push("drag: the card jumped into place on release; expected it to glide");
  await ab("wait", `${card("applied")}[data-key="${from.key}"]`);
  await Bun.sleep(300);
  console.log(`drag ${from.key}\n  before: ${before}\n  after:  ${rowOf(from.key)}`);
  if (stageOf(from.key) !== "applied") problems.push(`drag: ${from.key} is ${stageOf(from.key)} in the CSV, not applied`);

  // Keyboard: Applied -> Interviewing.
  const next = await evalJson<{ key: string }>(ab, box(`${card("applied")}:not([data-key="${from.key}"])`));
  const was = rowOf(next.key);
  await ab("focus", `[data-slot="board-card"][data-key="${next.key}"]`);
  await ab("press", " ");
  await ab("press", "ArrowLeft");
  await ab("press", " ");
  await Bun.sleep(500);
  console.log(`keyboard ${next.key}\n  before: ${was}\n  after:  ${rowOf(next.key)}`);
  if (stageOf(next.key) !== "interview") problems.push(`keyboard: ${next.key} is ${stageOf(next.key)} in the CSV, not interview`);

  // Single pointer (WCAG 2.5.7): a click opens the card's menu, and "Move to Offer" moves it.
  const clicked = await evalJson<{ key: string }>(ab, box(card("interview")));
  const had = rowOf(clicked.key);
  await ab("click", `[data-slot="board-card"][data-key="${clicked.key}"]`);
  await ab("wait", '[data-surface="menu"] [role="menuitem"][data-stage="offer"]');
  await ab("click", '[data-surface="menu"] [role="menuitem"][data-stage="offer"]');
  await ab("wait", `${card("offer")}[data-key="${clicked.key}"]`);
  await Bun.sleep(300);
  console.log(`menu ${clicked.key}\n  before: ${had}\n  after:  ${rowOf(clicked.key)}`);
  if (stageOf(clicked.key) !== "offer") problems.push(`menu: ${clicked.key} is ${stageOf(clicked.key)} in the CSV, not offer`);
} catch (e) {
  problems.push(e instanceof Error ? e.message : String(e));
} finally {
  await ab("close").catch(() => {});
  server.stop();
}
for (const p of problems) console.log(`PROBLEM ${p}`);
console.log(`tracker_check: ${problems.length ? "FAIL" : "pass"}, ${problems.length} problems`);
process.exit(problems.length ? 1 : 0);
