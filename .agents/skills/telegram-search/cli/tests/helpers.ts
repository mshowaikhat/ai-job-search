import { join } from "path"
import { readFileSync } from "node:fs"
import { parsePage, type ChannelPage } from "../src/message.ts"

const CLI_PATH = join(import.meta.dir, "../src/cli.ts")
export const NO_NETWORK = join(import.meta.dir, "no-network.ts")
export const CHANNEL = "SampleGradJobs"

export interface CLIResult {
  stdout: string
  stderr: string
  exitCode: number
}

export async function runCLI(args: string[], preload = NO_NETWORK): Promise<CLIResult> {
  const proc = Bun.spawn(["bun", "run", "--preload", preload, CLI_PATH, ...args], { stdout: "pipe", stderr: "pipe" })
  const [stdout, stderr, exitCode] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited])
  return { stdout: stdout.trim(), stderr: stderr.trim(), exitCode }
}

export function parseJSON<T = unknown>(result: CLIResult): T {
  if (result.exitCode !== 0) throw new Error(`CLI exited with code ${result.exitCode}. stderr: ${result.stderr}`)
  return JSON.parse(result.stdout) as T
}

export const fixture = (name: string) => readFileSync(join(import.meta.dir, "fixtures", name), "utf8")

// The two saved pages, as `read` in search.ts takes them.
export const PAGES: Record<string, string> = { "": "channel-newest.html", "2001": "channel-before-2001.html", "1991": "channel-before-2001.html" }
export async function readFixture(channel: string, before?: number): Promise<ChannelPage> {
  const name = PAGES[before === undefined ? "" : String(before)]
  if (!name) throw new Error(`no saved page for ?before=${before}`)
  return parsePage(fixture(name), channel)
}
