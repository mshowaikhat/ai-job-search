import { expect, test } from "bun:test"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { readWindow, searchChannels } from "../src/commands/search.ts"
import { CHANNEL, fixture, parseJSON, readFixture, runCLI } from "./helpers.ts"

test("the window reads pages until one starts before it, and no further", async () => {
  const asked: (number | undefined)[] = []
  const read = (c: string, before?: number) => (asked.push(before), readFixture(c, before))
  const window = await readWindow(CHANNEL, new Date("2026-12-09T00:00:00Z"), read)
  expect(asked).toEqual([undefined, 2001])
  // 1989 is older than the window; 1990 is kept because 2002, in the window, answers it.
  expect(window.messages.map((m) => m.id).sort()).toEqual([1990, 2001, 2002, 2003, 2004, 2005, 2006, 2007, 2008, 2009])
})

test("an Updated reply's older post is read again even when the window's pages do not reach it", async () => {
  const asked: (number | undefined)[] = []
  // The first page as a channel's only page: no cursor to older posts.
  const read = async (c: string, before?: number) => {
    asked.push(before)
    const page = await readFixture(c, before)
    return before === undefined ? { ...page, before: null } : page
  }
  const window = await readWindow(CHANNEL, new Date("2026-12-09T00:00:00Z"), read)
  expect(asked).toEqual([undefined, 1991])
  expect(window.messages.map((m) => m.id)).toContain(1990)
  expect(window.messages.map((m) => m.id)).not.toContain(1989)
})

test("short links are followed, and a channel that cannot be read is named without stopping the others", async () => {
  const read = (c: string, before?: number) => (c === "NoSuchChannel" ? Promise.reject(new Error("NoSuchChannel has no public preview page")) : readFixture(c, before))
  const follow = async (url: string) => (url === "https://lnkd.in/sample1" ? "https://www.linkedin.com/jobs/view/2222222222/" : url)
  const out = await searchChannels({ channels: [CHANNEL, "NoSuchChannel"], jobage: 7, format: "json" }, read, follow, new Date("2026-12-15T00:00:00Z"))
  expect(out.results.map((r) => r.url)).toContain("https://www.linkedin.com/jobs/view/2222222222/")
  expect(out.meta.channels.map((c) => [c.channel, c.status])).toEqual([[CHANNEL, "ok"], ["NoSuchChannel", "error"]])
  expect(out.results.every((r) => r.id === null)).toBe(true)
})

test("search through the CLI asks t.me politely and prints the contract's shape", async () => {
  const dir = mkdtempSync(join(tmpdir(), "telegram-search-"))
  const log = join(dir, "requests.jsonl")
  const preload = join(dir, "fetch.ts")
  const pages = { "": fixture("channel-newest.html"), "2001": fixture("channel-before-2001.html") }
  writeFileSync(join(dir, "pages.json"), JSON.stringify(pages))
  writeFileSync(preload, `
    import { appendFileSync, readFileSync } from "node:fs"
    const pages = JSON.parse(readFileSync(${JSON.stringify(join(dir, "pages.json"))}, "utf8"))
    globalThis.fetch = async (input, init) => {
      const url = new URL(String(input))
      appendFileSync(${JSON.stringify(log)}, JSON.stringify({ url: url.toString(), at: Date.now(), ua: init?.headers?.["User-Agent"] }) + "\\n")
      if (url.hostname === "lnkd.in") return new Response(null, { status: 301, headers: { location: "https://www.linkedin.com/jobs/view/2222222222/" } })
      if (url.hostname !== "t.me" || url.pathname !== "/s/${CHANNEL}") throw new Error("unexpected request " + url)
      const page = pages[url.searchParams.get("before") ?? ""]
      return page ? new Response(page) : new Response("", { status: 404 })
    }
  `)
  try {
    const out = parseJSON<{ meta: { count: number; channels: { status: string; pages: number }[] }; results: { id: null; title: string; url: string }[] }>(
      await runCLI(["search", "--channels", CHANNEL, "--jobage", "3650"], preload),
    )
    expect(out.meta.channels).toMatchObject([{ status: "ok", pages: 2 }])
    expect(out.meta.count).toBe(out.results.length)
    expect(out.results.map((r) => r.url)).toContain("https://www.linkedin.com/jobs/view/2222222222/")
    const requests = readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l) as { url: string; at: number; ua: string })
    expect(requests.map((r) => r.url)).toEqual([`https://t.me/s/${CHANNEL}`, `https://t.me/s/${CHANNEL}?before=2001`, "https://lnkd.in/sample1"])
    expect(requests.every((r) => r.ua === "Mozilla/5.0 (compatible; telegram-search-cli/1.0)")).toBe(true)
    for (let i = 1; i < requests.length; i++) expect(requests[i]!.at - requests[i - 1]!.at).toBeGreaterThanOrEqual(990)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("a wrong or missing flag exits 1 with a JSON error on stderr", async () => {
  for (const args of [["search"], ["search", "--channels", CHANNEL, "--bogus", "1"], ["search", "--channels", "a b"], ["search", "--channels", CHANNEL, "--jobage", "0"], ["detail", "not-a-post"]]) {
    const r = await runCLI(args)
    expect(r.exitCode).toBe(1)
    expect(r.stdout).toBe("")
    expect(JSON.parse(r.stderr.split("\n").at(-1)!)).toHaveProperty("code")
  }
})
