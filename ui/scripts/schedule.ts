// bun run schedule <install|remove|status> [--root <dir>]
//
// install: registers (or updates) this copy's Windows scheduled task that runs
//   `bun run refresh --notify` on the schedule in <root>/profile/preferences.json.
// remove: unregisters this copy's task; nothing to remove is not an error.
// status: whether it is installed, and its next and last run.
// Each acts only on the task this folder registered; another copy's task is
// named and left alone.
// --root points the scheduled run at another folder's profile/ and
// .agents/skills/, for a test install against scratch data.
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { loadPreferences } from "../server/prefs.ts";
import { runPowerShell } from "../server/powershell.ts";
import { describe, install, othersLine, remove, status, taskSpec } from "../server/schedule.ts";

const UI_DIR = join(import.meta.dir, "..");
const REPO_ROOT = join(UI_DIR, "..");
const USAGE = "usage: bun run schedule <install|remove|status> [--root <dir>]";

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { root: { type: "string" } } });
  if (positionals.length !== 1) fail(USAGE);
  if (process.platform !== "win32") fail("the schedule uses the Windows Task Scheduler; this is not Windows");
  const root = values.root ? resolve(values.root) : undefined;

  switch (positionals[0]) {
    case "install": {
      const prefsPath = join(root ?? REPO_ROOT, "profile", "preferences.json");
      const prefs = loadPreferences(prefsPath);
      if (!prefs.ok) fail(`cannot use ${prefsPath}:\n${prefs.errors.map((e) => `  ${e}`).join("\n")}`);
      const spec = taskSpec(prefs.prefs.schedule, { bun: process.execPath, uiDir: UI_DIR, root });
      await install(runPowerShell, spec);
      const { cadence, time, notify } = prefs.prefs.schedule;
      console.log(`installed "${spec.name}": ${cadence.replace(/_/g, " ")} at ${time}, ${notify ? "notifies about new jobs" : "silent"}`);
      for (const line of describe(await status(runPowerShell, UI_DIR))) console.log(line);
      return;
    }
    case "remove": {
      const { removed, others } = await remove(runPowerShell, UI_DIR);
      console.log(removed ? "removed this copy's scheduled task" : "this copy had no scheduled task");
      for (const line of othersLine(others)) console.log(line);
      return;
    }
    case "status":
      for (const line of describe(await status(runPowerShell, UI_DIR))) console.log(line);
      return;
    default:
      fail(USAGE);
  }
}

await main().catch((err: unknown) => fail(err instanceof Error ? err.message : String(err)));
