import { expect, test } from "bun:test"
import { parsePage, type ChannelMessage } from "../src/message.ts"
import { toResults } from "../src/results.ts"
import { CHANNEL, fixture } from "./helpers.ts"

const newest = parsePage(fixture("channel-newest.html"), CHANNEL)
const older = parsePage(fixture("channel-before-2001.html"), CHANNEL)
const all: ChannelMessage[] = [...newest.messages, ...older.messages.filter((m) => m.id === 1990)]
const { results, dropped } = toResults(all, newest.title)
const byUrl = (url: string) => results.filter((r) => r.url === url)

test("a post that lists several roles gives one row per apply link, titled by the role and its programme", () => {
  expect(byUrl("https://www.linkedin.com/jobs/view/1111111111/")).toEqual([
    // The forward of 2001 (2006) is newer and carries the same link: the job is one row, from the newest post.
    { id: null, title: "Accounting - Internship Program", role: "Accounting", company: "Acme Trading", location: null, date: "2026-12-13", url: "https://www.linkedin.com/jobs/view/1111111111/", post: `https://t.me/${CHANNEL}/2006`, missing: null, picture: { url: "https://cdn.example/p2006.jpg", width: 800, height: 400 } },
  ])
  expect(byUrl("https://job-boards.greenhouse.io/acmetrading/jobs/5551234")[0]).toMatchObject({ title: "Marketing - Internship Program", company: "Acme Trading" })
  // "Learn More" is about the programme, not a way to apply.
  expect(byUrl("https://acme.example/programme")).toEqual([])
})

test("an Updated reply gives no row, and the post it answers takes the reply's day", () => {
  expect(byUrl("https://apply.workable.com/gamma-labs/j/ABC123DEF4/")).toEqual([
    { id: null, title: "Cloud Engineer", role: "Cloud Engineer", company: "Gamma Labs", location: null, date: "2026-12-11", url: "https://apply.workable.com/gamma-labs/j/ABC123DEF4/", post: `https://t.me/${CHANNEL}/1990`, missing: null, picture: { url: "https://cdn.example/p1990.jpg", width: 800, height: 400 } },
  ])
  expect(dropped.ping).toBe(1)
})

test("a picture with no words is one row on the post's own link, marked as a picture", () => {
  expect(byUrl(`https://t.me/${CHANNEL}/2004`)).toEqual([
    { id: null, title: "Sample Graduate Jobs, 2026-12-12", role: null, company: null, location: null, date: "2026-12-12", url: `https://t.me/${CHANNEL}/2004`, post: `https://t.me/${CHANNEL}/2004`, missing: "picture", picture: { url: "https://cdn.example/p2004.jpg", width: 800, height: 400 } },
  ])
})

test("an offer with no apply link is one row on the post's own link, naming its roles and place", () => {
  expect(byUrl(`https://t.me/${CHANNEL}/2005`)).toEqual([
    { id: null, title: "Site Engineer, Safety Officer", role: "Site Engineer, Safety Officer", company: "Beta Co", location: "Riyadh", date: "2026-12-12", url: `https://t.me/${CHANNEL}/2005`, post: `https://t.me/${CHANNEL}/2005`, missing: null, picture: { url: "https://cdn.example/p2005.jpg", width: 800, height: 400 } },
  ])
})

test("pins, SOON offers and bare links to another channel give no row, and are counted", () => {
  expect(dropped).toEqual({ service: 1, ping: 1, soon: 1, cross_channel: 1, empty: 0, repeat: 1 })
  expect(results.map((r) => r.post)).not.toContain(`https://t.me/${CHANNEL}/2007`)
})

test("an edited post is read as it reads now", () => {
  expect(byUrl("https://lnkd.in/sample1")).toEqual([
    { id: null, title: "Data Analyst - Delta GDP", role: "Data Analyst", company: "Delta Energy", location: null, date: "2026-12-14", url: "https://lnkd.in/sample1", post: `https://t.me/${CHANNEL}/2009`, missing: null, picture: { url: "https://cdn.example/p2009.jpg", width: 800, height: 400 } },
  ])
})

test("a role written only as a bullet under the kind line is read as the role; labels and notes are not", () => {
  const post = (lines: string[], links: ChannelMessage["links"] = []): ChannelMessage => ({
    channel: CHANNEL, id: 3001, date: "2026-12-14T09:00:00+00:00", edited: false, lines, links, photos: 1, picture: null, replyTo: null, forwardedFrom: null, service: false,
  })
  const apply = (line: number) => [{ label: "Apply Now", url: "https://jobs.example/1", line }]
  const title = (m: ChannelMessage) => toResults([m]).results[0]!.title
  expect(title(post(["Tamheer Program | Sample Org", "- Human Resources", "- Location: Riyadh", "- Registration: Apply Now"], apply(3)))).toBe("Human Resources - Tamheer Program")
  expect(title(post(["Tamheer Program | Sample Org", "- Human Resources", "- Location: Riyadh", "- Registration: by code 123"]))).toBe("Human Resources - Tamheer Program")
  // A line above already named the role: the bullet under it is a note.
  expect(title(post(["Internship Program | Sample Org", "Consulting Intern", "- Engineering", "- Registration: Apply Now"], apply(3)))).toBe("Consulting Intern - Internship Program")
  expect(title(post(["Internship Program | Sample Org", "- Employment Potential", "- Registration: Apply Now"], apply(2)))).toBe("Internship Program")
  expect(title(post(["Internship Program | Sample Org", "- Grads / Students", "- Registration: Apply Now"], apply(2)))).toBe("Internship Program")
})

test("a line with a bar right under the kind line is the role and its team, not a second kind line", () => {
  const post = (lines: string[], links: ChannelMessage["links"]): ChannelMessage => ({
    channel: CHANNEL, id: 3002, date: "2026-12-14T09:00:00+00:00", edited: false, lines, links, photos: 1, picture: null, replyTo: null, forwardedFrom: null, service: false,
  })
  const apply = (line: number, n: number) => ({ label: "Apply Now", url: `https://jobs.example/${n}`, line })
  const rows = (m: ChannelMessage) => toResults([m]).results.map(({ title, role, company }) => ({ title, role, company }))
  expect(rows(post(
    ["Internship Program | Sample Audit", "External Audit | Audit & Assurance", "- Registration: Apply Now", "IT Audit | Audit & Assurance", "- Registration: Apply Now"],
    [apply(2, 1), apply(4, 2)],
  ))).toEqual([
    { title: "External Audit, Audit & Assurance - Internship Program", role: "External Audit, Audit & Assurance", company: "Sample Audit" },
    { title: "IT Audit, Audit & Assurance - Internship Program", role: "IT Audit, Audit & Assurance", company: "Sample Audit" },
  ])
  // A kind line after a link starts the next offer, as before.
  expect(rows(post(["Elite GDP | Sample Telecom", "- Registration: Apply Now", "COOP Program | Sample Telecom", "- Registration: Apply Now"], [apply(1, 3), apply(3, 4)]))).toEqual([
    { title: "Elite GDP", role: null, company: "Sample Telecom" },
    { title: "COOP Program", role: null, company: "Sample Telecom" },
  ])
})
