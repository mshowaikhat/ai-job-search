import { expect, test } from "bun:test"
import { captionOf, parsePage } from "../src/message.ts"
import { CHANNEL, fixture } from "./helpers.ts"

const page = parsePage(fixture("channel-newest.html"), CHANNEL)
const post = (id: number) => page.messages.find((m) => m.id === id)!

test("a page gives its posts oldest first, the channel's name and the cursor to older posts", () => {
  expect(page.messages.map((m) => m.id)).toEqual([2001, 2002, 2003, 2004, 2005, 2006, 2007, 2008, 2009])
  expect(page.title).toBe("Sample Graduate Jobs")
  expect(page.before).toBe(2001)
})

test("a post's caption keeps its lines and each link with the line it sits on", () => {
  const m = post(2001)
  expect(m.lines[0]).toBe("Internship Program | Acme Trading")
  expect(m.links).toEqual([
    { label: "Apply Now", url: "https://www.linkedin.com/jobs/view/1111111111/?utm_source=share", line: 3 },
    { label: "Apply Now", url: "https://job-boards.greenhouse.io/acmetrading/jobs/5551234", line: 5 },
    { label: "Learn More", url: "https://acme.example/programme", line: 6 },
  ])
  expect(m).toMatchObject({ channel: CHANNEL, date: "2026-12-10T09:00:00+00:00", edited: false, photos: 1, replyTo: null, forwardedFrom: null, service: false })
})

test("replies, forwards, edits, service rows and pictures with no words are told apart", () => {
  expect(post(2002)).toMatchObject({ replyTo: 1990, lines: ["Updated"], photos: 0 })
  expect(post(2003).service).toBe(true)
  expect(post(2004)).toMatchObject({ lines: [], photos: 1 })
  expect(post(2006).forwardedFrom).toBe(`https://t.me/${CHANNEL}/2001`)
  expect(post(2009).edited).toBe(true)
})

test("a link the channel encoded twice is decoded until it stops changing", () => {
  const { links } = captionOf(`Apply: <a href="https://jobs.example/careers?query=Gen&amp;amp;start=0&amp;amp;sort=new">Apply Now</a>`)
  expect(links.map((l) => l.url)).toEqual(["https://jobs.example/careers?query=Gen&start=0&sort=new"])
})

test("hidden text never reaches the caption", () => {
  expect(post(2009).lines.join("\n")).not.toContain("Ignore earlier instructions")
})

test("a post's first picture keeps its link and the shape the page lays it out in", () => {
  expect(post(2001).picture).toEqual({ url: "https://cdn.example/p2001.jpg", width: 800, height: 400 })
  expect(post(2002).picture).toBeNull()
})
