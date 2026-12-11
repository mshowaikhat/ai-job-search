// Readers whose site's own search can be asked for a country (Oracle's finder `location`, SuccessFactors'
// `locationsearch`, Eightfold's `location`), on invented boards that answer in each vendor's shape. The country comes
// from the user's places, whatever it is; the site's answer may hold jobs elsewhere, which are kept for the app to
// judge; and the board's own total is stated, so a board with none of its jobs in the country is not an empty one.
import { afterEach, describe, expect, test } from "bun:test"
import { runSearch } from "../src/commands/search"
import type { InPlaces, Posting, Reader } from "../src/posting"
import { eightfold } from "../src/readers/eightfold"
import { oracle } from "../src/readers/oracle"
import { successfactors } from "../src/readers/successfactors"

const blocked = globalThis.fetch
afterEach(() => {
  globalThis.fetch = blocked
})

type Job = { id: number; title: string; place: string }
const PAGE = 10
const WHOLE = 25
const job = (id: number, place: string): Job => ({ id, title: `Role ${id}`, place })
const board = (size: number) => Array.from({ length: size }, (_, i) => job(100 + i, "Houston, Texas, United States"))
// What each country's search answers. The German one leaks a job in another country, as real sites do.
const BY_COUNTRY: Record<string, Job[]> = {
  Germany: [job(1, "Munich, Bavaria, Germany"), job(2, "Berlin, Germany"), job(3, "London, United Kingdom")],
  "Saudi Arabia": [job(4, "Dammam, Eastern Province, Saudi Arabia")],
  Japan: [],
}

// One vendor's request and answer shapes: which country a request asks for (empty: none), the offset it asks from,
// and a page of jobs with the total the site states.
interface Vendor {
  reader: Reader
  board: string
  careers: string
  asked(url: URL): string
  offset(url: URL): number
  page(jobs: Job[], total: number): Response
}

const VENDORS: Record<string, Vendor> = {
  oracle: {
    reader: oracle,
    board: "careers.northwind.example/CX_7",
    careers: "https://careers.northwind.example/hcmUI/CandidateExperience/en/sites/CX_7/jobs",
    asked: (u) => /,location=([^,;&]*)/.exec(decodeURIComponent(u.search))?.[1] ?? "",
    offset: (u) => Number(/offset=(\d+)/.exec(u.search)?.[1]),
    page: (jobs, total) =>
      Response.json({ items: [{ TotalJobsCount: total, requisitionList: jobs.map((j) => ({ Id: String(j.id), Title: j.title, PrimaryLocation: j.place })) }] }),
  },
  successfactors: {
    reader: successfactors,
    board: "careers.northwind.example/northwind",
    careers: "https://careers.northwind.example/?company=northwind",
    asked: (u) => u.searchParams.get("locationsearch") ?? "",
    offset: (u) => Number(u.searchParams.get("startrow")),
    page: (jobs, total) => {
      const rows = jobs.map(
        (j) => `<tr class="data-row"><td><a class="jobTitle-link" href="/job/Role/${j.id}/">${j.title}</a></td><td><span class="jobLocation">${j.place}</span></td></tr>`,
      )
      const body = jobs.length
        ? `<span class="paginationLabel">Results <b>1 – ${jobs.length}</b> of <b>${total}</b></span><table>${rows.join("")}</table>`
        : `<p>There are currently no open positions.</p>`
      return new Response(`<html><head><script>var s = {"ssoCompanyId":"northwind"};</script></head><body>${body}</body></html>`)
    },
  },
  eightfold: {
    reader: eightfold,
    board: "jobs.northwind.example/northwind.example",
    careers: "https://jobs.northwind.example/careers?domain=northwind.example",
    asked: (u) => u.searchParams.get("location") ?? "",
    offset: (u) => Number(u.searchParams.get("start")),
    page: (jobs, total) => Response.json({ data: { count: total, positions: jobs.map((j) => ({ id: j.id, name: j.title, locations: [j.place] })) } }),
  },
}

// Serves a board of `size` jobs read whole, and BY_COUNTRY to a search for a country; records what each request asked.
function serve(vendor: Vendor, size = WHOLE) {
  const asked: { country: string; offset: number }[] = []
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = new URL(String(input))
    const country = vendor.asked(url)
    const offset = vendor.offset(url)
    asked.push({ country, offset })
    const all = country ? (BY_COUNTRY[country] ?? []) : board(size)
    return vendor.page(all.slice(offset, offset + PAGE), all.length)
  }) as typeof fetch
  return asked
}

const filtered = (read: Posting[] | InPlaces | null): InPlaces => {
  if (read === null || Array.isArray(read)) throw new Error(`expected a list asked for a country, got ${read === null ? "null" : "the whole board"}`)
  return read
}

const GERMAN = ["Munich", "Bavaria", "Germany"]
const SAUDI = ["Dammam", "Eastern Province", "Saudi Arabia"]

describe.each(Object.entries(VENDORS))("%s asked for the country among the user's places", (_, vendor) => {
  test("a German profile: the first page read whole for the board's total, then the search for Germany, its leak kept", async () => {
    const asked = serve(vendor)
    const read = filtered(await vendor.reader.list(vendor.board, GERMAN))
    expect(read.asked).toBe("country")
    expect(read.total).toBe(WHOLE)
    // The job in London is not dropped: the site's search answered it, and the app judges it by its place.
    expect(read.inPlaces.map((p) => p.location)).toEqual(["Munich, Bavaria, Germany", "Berlin, Germany", "London, United Kingdom"])
    expect(asked).toEqual([{ country: "", offset: 0 }, { country: "Germany", offset: 0 }])
  })

  test("a Saudi profile asks for Saudi Arabia on the same board", async () => {
    const asked = serve(vendor)
    const read = filtered(await vendor.reader.list(vendor.board, SAUDI))
    expect(read.inPlaces.map((p) => p.title)).toEqual(["Role 4"])
    expect(asked.map((a) => a.country)).toEqual(["", "Saudi Arabia"])
  })

  test("a country with none of the board's jobs: nothing listed, the board's total still stated", async () => {
    serve(vendor)
    expect(filtered(await vendor.reader.list(vendor.board, ["Osaka", "Japan"]))).toEqual({ inPlaces: [], asked: "country", total: WHOLE })
  })

  test("a board that fits its first page is read whole, in one request", async () => {
    const asked = serve(vendor, 4)
    const read = await vendor.reader.list(vendor.board, GERMAN)
    expect(Array.isArray(read) && read.length).toBe(4)
    expect(asked).toHaveLength(1)
  })

  test("places that name no country, or none at all, read the board whole", async () => {
    for (const places of [["Munich", "Bavaria"], undefined]) {
      const asked = serve(vendor)
      const read = places ? await vendor.reader.list(vendor.board, places) : await vendor.reader.list(vendor.board)
      expect(Array.isArray(read) && read.length).toBe(WHOLE)
      expect(asked.every((a) => a.country === "")).toBe(true)
    }
  })
})

describe("search --place reports a board asked for a country", () => {
  async function report(vendor: Vendor, places: string[]) {
    serve(vendor)
    const out: string[] = []
    const write = process.stdout.write
    process.stdout.write = ((chunk: string) => (out.push(chunk), true)) as typeof process.stdout.write
    try {
      await runSearch({ query: "", location: "any", page: 1, format: "json", companies: [{ name: "Northwind", careers_url: vendor.careers }], places })
    } finally {
      process.stdout.write = write
    }
    return JSON.parse(out.join("")) as { meta: { companies: Record<string, unknown>[] }; results: { location: string }[] }
  }

  test.each(Object.entries(VENDORS))("%s: places country, never asked, with the board's total", async (_, vendor) => {
    const { meta, results } = await report(vendor, GERMAN)
    expect(meta.companies).toEqual([expect.objectContaining({ status: "ok", count: 3, places: "country", board_total: WHOLE })])
    expect(results.map((r) => r.location)).toContain("London, United Kingdom")
    const none = await report(vendor, ["Japan"])
    expect(none.meta.companies).toEqual([expect.objectContaining({ status: "ok", count: 0, places: "country", board_total: WHOLE })])
  })
})
