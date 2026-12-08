// What a board itself states, for the careers finder: Workday's own total with no filter of the reader's, and a
// SuccessFactors page that shows no rows and does not say it has none read as unreadable, never as an empty board.
import { afterEach, describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { statesNoPositions, successfactors } from "../src/readers/successfactors"
import { workday } from "../src/readers/workday"
import { FIXTURES } from "./helpers"

const blocked = globalThis.fetch
afterEach(() => {
  globalThis.fetch = blocked
})

// Answers every request with one body, and records what was asked.
function serve(body: string, type: string) {
  const asked: { url: string; body: string | null }[] = []
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    asked.push({ url: String(input), body: typeof init?.body === "string" ? init.body : null })
    return new Response(body, { status: 200, headers: { "content-type": type } })
  }) as typeof fetch
  return asked
}

describe("Workday's size", () => {
  test("is the board's own total, asked with only the careers link's filters", async () => {
    const asked = serve(readFileSync(join(FIXTURES, "workday-yokogawa-page1.json"), "utf8"), "application/json")
    expect(await workday.size!("wd3.myworkdaysite.com/yokogawa/yokogawa-career-site")).toBe(5)
    expect(asked).toHaveLength(1)
    expect(JSON.parse(asked[0]!.body!).appliedFacets).toEqual({})
  })
})

describe("a SuccessFactors search page", () => {
  test("with no rows and no word of none is unreadable, not empty", async () => {
    serve(`<html><head><script>var s = {"ssoCompanyId":"acme"};</script></head><body><div id="search-results"></div></body></html>`, "text/html")
    await expect(successfactors.list("careers.sample-sf.example/acme")).rejects.toThrow(/unreadable/)
  })

  test("that says it has no open positions is an empty board", async () => {
    const none = `<html><head><script>var s = {"ssoCompanyId":"acme"};</script></head><body><p>There are currently no open positions.</p></body></html>`
    expect(statesNoPositions(none)).toBe(true)
    serve(none, "text/html")
    expect(await successfactors.list("careers.sample-sf.example/acme")).toEqual([])
    expect(statesNoPositions("<p>If there are no open positions for you, register</p>")).toBe(false)
  })
})
