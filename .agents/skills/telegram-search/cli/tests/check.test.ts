import { expect, test } from "bun:test"
import { checkChannel, reportLines } from "../src/commands/check.ts"
import { NotAChannel } from "../src/fetch.ts"
import { CHANNEL, readFixture } from "./helpers.ts"
import { runCLI } from "./helpers.ts"

const NOW = new Date("2026-12-16T00:00:00Z")

test("a channel's report counts what its posts give, with sample rows", async () => {
  const r = await checkChannel(CHANNEL, readFixture, NOW)
  expect(r).toMatchObject({ channel: CHANNEL, status: "ok", error: null, title: "Sample Graduate Jobs" })
  expect(r.posts).toBeGreaterThan(9)
  expect(r.jobs).toBe(r.applyLink + r.postLinkOnly)
  expect(r.withRole + r.kindOnly + r.pictureOnly).toBe(r.jobs)
  expect(r.pictureOnly).toBe(1)
  expect(r.dropped.ping).toBe(1)
  expect(r.languages.english).toBeGreaterThan(0)
  expect(r.samples.length).toBeLessThanOrEqual(5)
  expect(r.samples[0]).toEqual({ title: expect.any(String), company: expect.anything(), host: expect.any(String) })
  expect(reportLines(r)[0]).toStartWith(`${CHANNEL} (Sample Graduate Jobs): `)
})

test("a name with no public preview page is reported as one that cannot be read", async () => {
  const r = await checkChannel("SampleGroupChat", async () => {
    throw new NotAChannel("SampleGroupChat has no public preview page (it may be a group or private)")
  })
  expect(r).toMatchObject({ status: "not_public", posts: 0, jobs: 0 })
  expect(reportLines(r)).toEqual(["SampleGroupChat: cannot be read (SampleGroupChat has no public preview page (it may be a group or private))"])
})

test("a read that fails this time is not taken for a channel that cannot be read", async () => {
  const r = await checkChannel(CHANNEL, async () => {
    throw new Error("t.me answered 503")
  })
  expect(r.status).toBe("error")
})

test("check takes a username or a t.me link and refuses anything else", async () => {
  const bad = await runCLI(["check", "t.me/a b"])
  expect(bad.exitCode).toBe(1)
  expect(JSON.parse(bad.stderr).code).toBe("BAD_ARG")
})
