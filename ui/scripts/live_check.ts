// PLAN item 15's check: a status changed from the CLI shows in an open page
// without a reload, within a second.
//
//   bun scripts/live_check.ts [--runs <n>] [--session <name>] [--skip-build]
//
// Serves the built UI over a made-up user with <n> new jobs, opens it in
// headless agent-browser, then drafts one job at a time with
// scripts/tracker_write.ts in its own process. The page notes when the Inbox
// row's count changes; each latency runs from the first file the CLI wrote
// (the tracker CSV) to that change, both on this machine's clock, and the
// DB commit that carries the new count is reported on its own. Exits 1 when
// a change is missed or any latency reaches a second.
import { statSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { dedupJobs, open } from "../server/db/index.ts";
import { serveFixture } from "./fixture_workspace.ts";
import { browserSession, evalJson } from "./shots.ts";

const UI_DIR = join(import.meta.dir, "..");
const LIMIT_MS = 1000;
const WAIT_MS = 5000;

const { values } = parseArgs({
  options: {
    runs: { type: "string", default: "10" },
    session: { type: "string", default: "live-check" },
    "skip-build": { type: "boolean", default: false },
  },
});
const runs = Number(values.runs);
if (!(Number.isInteger(runs) && runs > 0)) throw new Error("--runs must be a whole number above 0");

if (!values["skip-build"]) {
  const build = Bun.spawnSync([process.execPath, "run", "build"], { cwd: UI_DIR, stdout: "inherit", stderr: "inherit", windowsHide: true });
  if (build.exitCode !== 0) process.exit(1);
}

const server = serveFixture({ jobs: runs, ranHoursAgo: 2 });
const store = open(server.ws.db, server.ws.repo);
const ids = dedupJobs(store).map((j) => j.id);
store.db.close();

const ab = browserSession(values.session);
const ROW = `document.querySelector('nav a[href="/"]')`;
// Every change to the Inbox row's text, with the time it happened.
const OBSERVE = `(() => { window.__changes = []; const row = ${ROW};
  new MutationObserver(() => window.__changes.push({ at: Date.now(), text: row.textContent })).observe(row, { subtree: true, childList: true, characterData: true });
  return "1"; })()`;
const CHANGES = "JSON.stringify(window.__changes)";
const LOADS = "JSON.stringify(performance.getEntriesByType('navigation').length + ':' + performance.timeOrigin)";

const latencies: number[] = [];
const committed: number[] = [];
const problems: string[] = [];
try {
  await ab("set", "viewport", "1440", "900");
  await ab("open", `${server.base}/?lang=en`);
  await ab("wait", "--fn", `${ROW}?.textContent.includes("${runs} new")`);
  const loaded = await evalJson<string>(ab, LOADS);
  await evalJson<string>(ab, OBSERVE);

  for (const [i, id] of ids.entries()) {
    const left = runs - i - 1;
    const cli = Bun.spawnSync([process.execPath, join(UI_DIR, "scripts", "tracker_write.ts"), "--job", id, "--status", "drafted", "--repo", server.ws.repo, "--db", server.ws.db], { windowsHide: true });
    if (cli.exitCode !== 0) throw new Error(`tracker_write failed: ${cli.stderr.toString()}`);
    const wrote = statSync(join(server.ws.repo, "job_search_tracker.csv")).mtimeMs;
    // The count comes from the DB, which the CLI commits after the CSV.
    committed.push(statSync(server.ws.db).mtimeMs - wrote);
    const until = Date.now() + WAIT_MS;
    let seen: { at: number; text: string } | undefined;
    while (!seen && Date.now() < until) {
      const changes = await evalJson<{ at: number; text: string }[]>(ab, CHANGES);
      // With no new jobs left the count disappears.
      seen = changes.find((c) => c.at >= wrote && (left ? c.text.includes(`${left} new`) : !/\d+ new/.test(c.text)));
      if (!seen) await Bun.sleep(50);
    }
    if (!seen) problems.push(`run ${i + 1}: the Inbox row never showed ${left} new jobs within ${WAIT_MS} ms`);
    else latencies.push(seen.at - wrote);
  }
  if ((await evalJson<string>(ab, LOADS)) !== loaded) problems.push("the page reloaded");
} catch (e) {
  problems.push(e instanceof Error ? e.message : String(e));
} finally {
  await ab("close").catch(() => {});
  server.stop();
}

const sorted = [...latencies].sort((a, b) => a - b);
const at = (q: number) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]!;
for (const [i, ms] of latencies.entries()) console.log(`run ${i + 1}: ${Math.round(ms)} ms (DB committed ${Math.round(committed[i]!)} ms after the CSV)`);
if (sorted.length) {
  console.log(`latency ms over ${sorted.length} runs: min ${Math.round(sorted[0]!)}, median ${Math.round(at(0.5))}, max ${Math.round(sorted.at(-1)!)}`);
  if (sorted.at(-1)! >= LIMIT_MS) problems.push(`slowest change took ${Math.round(sorted.at(-1)!)} ms, limit ${LIMIT_MS}`);
}
for (const p of problems) console.log(`problem: ${p}`);
console.log(`live_check: ${problems.length ? "FAIL" : "pass"}, ${latencies.length}/${runs} changes seen without a reload`);
process.exit(problems.length ? 1 : 0);
