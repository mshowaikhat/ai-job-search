// A scoring CLI that never finishes. It prints one JSON event, logs HANG_LOG
// to stderr when set (as `opencode run --print-logs` logs a provider error),
// starts a grandchild that shares its output pipe, writes both pids to
// HANG_PIDS, and waits forever.
import { writeFileSync } from "node:fs";

const child = Bun.spawn([process.execPath, "-e", "setInterval(() => {}, 1000)"], { stdout: "inherit", stderr: "inherit", windowsHide: true });
writeFileSync(process.env.HANG_PIDS!, JSON.stringify([process.pid, child.pid]));
console.log(JSON.stringify({ type: "step_start", sessionID: "ses_hang", part: { type: "step-start" } }));
if (process.env.HANG_LOG) console.error(process.env.HANG_LOG);
setInterval(() => {}, 1000);
