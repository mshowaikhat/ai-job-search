// bun scripts/pyrun.ts <script.py> [args]
// Runs a Python script with the Python that server/python.ts finds, passing stdin, stdout, stderr and the exit code
// through. The two Claude Code hooks in .claude/settings.json run profile_overlay.py through it: a hook in exec form
// must name a real .exe on Windows, so it cannot be a .cmd, and `python` there can be the Microsoft Store alias.
import { spawnSync } from "node:child_process";
import { PYTHON } from "../server/python.ts";

export function pyrun(args: string[]): number {
  const r = spawnSync(PYTHON, args, { stdio: "inherit", windowsHide: true });
  return r.status ?? 1;
}

if (import.meta.main) process.exit(pyrun(process.argv.slice(2)));
