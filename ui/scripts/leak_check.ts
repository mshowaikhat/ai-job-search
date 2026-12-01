// Opt-in, real-browser check that the headless rung leaves no agent-browser daemon or browser running, even when
// agent-browser replaces its daemon mid-page. Windows only: it counts processes with PowerShell.
//
//   bun scripts/leak_check.ts [--pages 3]
//
// It serves a local page that only fills in with JavaScript, reads it on the headless rung, and after each `open`
// points the session's .port file at a dead port, which is what a failed loopback connect looks like to the next
// command: agent-browser launches a new daemon and browser and forgets the old pair. It prints the agent-browser and
// agent-browser Chrome process counts before and after, and every daemon the pages started that still runs. Other
// agent-browser users on the machine move the counts, so the daemon list is the verdict. It ends what it finds.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { attempt, systemRunner, type Runner } from "../server/fetch/ladder.ts";

const { values } = parseArgs({ options: { pages: { type: "string", default: "3" } } });
const SESSIONS = process.env.AGENT_BROWSER_SOCKET_DIR ?? join(homedir(), ".agent-browser");
const PAGE = `<html><body><div id="root"></div><script>document.getElementById("root").innerHTML = "<h1>Open roles</h1><p>${"We are hiring across Riyadh and Jeddah. ".repeat(10)}</p>"</script></body></html>`;

function countProcesses(): { daemons: number; chrome: number } {
  const ps = Bun.spawnSync([
    "powershell",
    "-NoProfile",
    "-Command",
    "$p = Get-CimInstance Win32_Process; " +
      "\"$(@($p | ? { $_.Name -like 'agent-browser*' }).Count) $(@($p | ? { $_.ExecutablePath -like '*\\.agent-browser\\browsers\\*' }).Count)\"",
  ], { windowsHide: true });
  const [daemons, chrome] = ps.stdout.toString().trim().split(" ").map(Number);
  return { daemons: daemons!, chrome: chrome! };
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const server = Bun.serve({ port: 0, fetch: () => new Response(PAGE, { headers: { "content-type": "text/html" } }) });
const seen = new Set<number>();
const runner: Runner = {
  ...systemRunner,
  async exec(cmd, timeoutMs) {
    const proc = await systemRunner.exec(cmd, timeoutMs);
    const session = cmd[0] === "agent-browser" ? cmd[cmd.indexOf("--session") + 1] : undefined;
    const pidFile = join(SESSIONS, `${session}.pid`);
    if (session && existsSync(pidFile)) seen.add(Number(readFileSync(pidFile, "utf8")));
    if (session && cmd.includes("open")) writeFileSync(join(SESSIONS, `${session}.port`), "1");
    return proc;
  },
};

const before = countProcesses();
for (let i = 0; i < Number(values.pages); i++) {
  const url = `http://127.0.0.1:${server.port}/jobs`;
  const ctx = { runner, sessionPrefix: `leakcheck${i}`, robots: async () => ({ kind: "allowed" as const }) };
  const outcome = await attempt("headless", url, ctx);
  console.log(`page ${i + 1}: ${outcome.kind}${"message" in outcome ? ` (${outcome.message.slice(0, 90)})` : ""}`);
}
await Bun.sleep(3_000);
const after = countProcesses();
const left = [...seen].filter(alive);
server.stop();

console.log(`before: ${before.daemons} agent-browser, ${before.chrome} chrome`);
console.log(`after:  ${after.daemons} agent-browser, ${after.chrome} chrome`);
console.log(`daemons the pages started: ${seen.size}; still running: ${left.length}${left.length ? ` (${left.join(", ")})` : ""}`);
for (const pid of left) Bun.spawnSync(["taskkill", "/F", "/T", "/FI", "IMAGENAME eq agent-browser*", "/PID", String(pid)], { windowsHide: true });
process.exit(left.length ? 1 : 0);
