// A Workday board asked for the user's places, on an invented board shaped like a real tenant's answers: a top "City"
// facet that lists only the biggest cities, and a location group whose "Country" facet holds cities and whose
// "State/Province" facet holds regions and "<country> - Remote". Each value is asked alone, the answers are joined and
// checked against the counts the facets state, and a board whose answers do not add up is read whole.
import { afterEach, describe, expect, test } from "bun:test"
import { runSearch } from "../src/commands/search"
import type { InPlaces, Posting } from "../src/posting"
import { smartrecruiters } from "../src/readers/smartrecruiters"
import { workday } from "../src/readers/workday"

const blocked = globalThis.fetch
afterEach(() => {
  globalThis.fetch = blocked
})

const BOARD = "northwind.wd5.myworkdayjobs.com/northwind/Careers"
const SEARCH = `https://northwind.wd5.myworkdayjobs.com/wday/cxs/northwind/Careers/jobs`
const id = (n: number) => n.toString(16).padStart(32, "0")

// Facet values: [parameter, id, label, stated count].
const V = {
  houston: ["locationHierarchy", id(1), "Houston", 60],
  dammam: ["locationHierarchy1", id(2), "Dammam", 1],
  dhahran: ["locationHierarchy1", id(3), "Dhahran", 1],
  munich: ["locationHierarchy1", id(4), "Munich", 2],
  eastern: ["locationHierarchy2", id(5), "Eastern Province", 3],
  saRemote: ["locationHierarchy2", id(6), "Saudi Arabia - Remote", 1],
  bavaria: ["locationHierarchy2", id(7), "Bavaria", 2],
  deRemote: ["locationHierarchy2", id(8), "Germany - Remote", 1],
  family: ["jobFamilyGroup", id(9), "Eastern Province Projects", 4],
} as const
type Value = (typeof V)[keyof typeof V]
const leaf = ([, vid, descriptor, count]: Value) => ({ descriptor, id: vid, count })
const FACETS = [
  { facetParameter: "locationHierarchy", descriptor: "City", values: [leaf(V.houston)] },
  { facetParameter: "jobFamilyGroup", descriptor: "Job Category", values: [leaf(V.family)] },
  {
    facetParameter: "locationMainGroup",
    values: [
      { facetParameter: "locationHierarchy1", descriptor: "Country", values: [V.dammam, V.dhahran, V.munich].map(leaf) },
      { facetParameter: "locationHierarchy2", descriptor: "State/Province", values: [V.eastern, V.saRemote, V.bavaria, V.deRemote].map(leaf) },
    ],
  },
]

const job = (n: number, place: string) => ({ title: `Role ${n}`, externalPath: `/job/Place/Role-${n}_R${n}`, locationsText: place, postedOn: "Posted Today" })
// What each value answers when asked alone. The city values of the "Country" facet answer nothing, as the real tenant's
// do; their jobs come back under the region.
const ANSWERS: Record<string, ReturnType<typeof job>[]> = {
  [V.eastern[1]]: [job(1, "SA-Eastern Province-Dhahran-Plant 4"), job(2, "SA-DAMMAM-2ND INDUSTRIAL CITY"), job(3, "2 Locations")],
  [V.saRemote[1]]: [job(4, "SA-OTHER SAUDI ARABIA")],
  [V.dammam[1]]: [],
  [V.dhahran[1]]: [],
  [V.bavaria[1]]: [job(5, "DE-Bavaria-Munich-Campus"), job(6, "3 Locations")],
  [V.munich[1]]: [job(5, "DE-Bavaria-Munich-Campus"), job(7, "DE-Munich-Office")],
  [V.deRemote[1]]: [job(8, "Germany - Remote")],
}
const WHOLE = 130

type Asked = Record<string, string[]>
// Serves the board: the whole board (no filter) states WHOLE jobs over pages of 20; a value asked alone answers
// ANSWERS; two values together answer nothing. `over` replaces an answer.
function serve(over: Record<string, ReturnType<typeof job>[]> = {}) {
  const asked: { facets: Asked; offset: number }[] = []
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    expect(String(input)).toBe(SEARCH)
    const { appliedFacets, offset } = JSON.parse(String(init?.body)) as { appliedFacets: Asked; offset: number }
    asked.push({ facets: appliedFacets, offset })
    const ids = Object.values(appliedFacets).flat()
    let jobs: ReturnType<typeof job>[]
    let total: number
    if (ids.length === 0) {
      jobs = Array.from({ length: Math.min(20, WHOLE - offset) }, (_, i) => job(100 + offset + i, "US-Texas-Houston"))
      total = WHOLE
    } else {
      const all = ids.length === 1 ? (over[ids[0]!] ?? ANSWERS[ids[0]!] ?? []) : []
      jobs = all.slice(offset, offset + 20)
      total = all.length
    }
    return Response.json({ total: offset === 0 ? total : 0, jobPostings: jobs, facets: offset === 0 ? FACETS : [] })
  }) as typeof fetch
  return asked
}

const SAUDI = ["Dammam", "Eastern Province", "Dhahran", "Al Khobar", "Riyadh", "Saudi Arabia"]
const GERMAN = ["Munich", "München", "Bavaria", "Germany"]

const inPlaces = (read: Posting[] | InPlaces | null): Posting[] => {
  if (read === null || Array.isArray(read)) throw new Error(`expected a read in places, got ${read === null ? "null" : "the whole board"}`)
  return read.inPlaces
}
const places = (postings: Posting[]) => Object.fromEntries(postings.map((p) => [p.title, p.location]))

describe("Workday asked for the user's places", () => {
  test("a Saudi profile: each matching value alone, never combined, joined, a '2 Locations' row in its matched place", async () => {
    const asked = serve()
    const read = inPlaces(await workday.list(BOARD, SAUDI))
    expect(places(read)).toEqual({
      // Its own place names one of the user's places: kept as the board writes it.
      "Role 1": "SA-Eastern Province-Dhahran-Plant 4",
      "Role 2": "SA-DAMMAM-2ND INDUSTRIAL CITY",
      // "2 Locations" names none: it takes the value it came back from, so the place filter can judge it.
      "Role 3": "Eastern Province",
      "Role 4": "SA-OTHER SAUDI ARABIA",
    })
    // The first page for the facets, then each value on its own: no request names two values, and none names the job
    // family whose label happens to hold a place.
    expect(asked.map((a) => Object.values(a.facets).flat())).toEqual([[], [V.eastern[1]], [V.dammam[1]], [V.dhahran[1]], [V.saRemote[1]]])
  })

  test("a German profile on the same board", async () => {
    const asked = serve()
    const read = inPlaces(await workday.list(BOARD, GERMAN))
    expect(places(read)).toEqual({
      "Role 5": "DE-Bavaria-Munich-Campus",
      "Role 6": "Bavaria",
      "Role 7": "DE-Munich-Office",
      "Role 8": "Germany - Remote",
    })
    expect(read.find((p) => p.title === "Role 8")!.remote).toBe(true)
    expect(asked).toHaveLength(4)
  })

  test("a value that answers more than its facet states: the board is read whole, as a reader that cannot filter", async () => {
    const asked = serve({ [V.eastern[1]]: [...ANSWERS[V.eastern[1]]!, job(9, "SA-Eastern Province-Jubail")] })
    const read = await workday.list(BOARD, SAUDI)
    expect(Array.isArray(read)).toBe(true)
    expect((read as Posting[]).length).toBe(WHOLE)
    // The values, then the whole board from its first page on.
    expect(asked.slice(5).map((a) => [Object.keys(a.facets).length, a.offset])).toEqual(Array.from({ length: 6 }, (_, i) => [0, 20 * (i + 1)]))
  })

  test("a city value that answers none while the joined jobs do not name it as often as its facet states: read whole", async () => {
    serve({ [V.eastern[1]]: [job(1, "SA-Eastern Province-Plant 4"), job(2, "SA-DAMMAM-2ND INDUSTRIAL CITY"), job(3, "2 Locations")] })
    // Dhahran states 1 and answers 0, and no joined job names Dhahran now.
    expect(Array.isArray(await workday.list(BOARD, SAUDI))).toBe(true)
  })

  test("a board whose place facets name none of the places has none of their jobs: one request, nothing listed", async () => {
    const asked = serve()
    expect(await workday.list(BOARD, ["Osaka", "Japan"])).toEqual({ inPlaces: [], asked: "places", total: WHOLE })
    expect(asked).toHaveLength(1)
  })

  test("a small board is read whole: asking each value would cost more requests than the board itself", async () => {
    globalThis.fetch = (async () =>
      Response.json({ total: 3, jobPostings: [job(1, "2 Locations"), job(2, "US-Texas-Houston"), job(3, "SA-DAMMAM")], facets: FACETS })) as unknown as typeof fetch
    const read = await workday.list(BOARD, SAUDI)
    expect(Array.isArray(read) && read.length).toBe(3)
  })
})

describe("search --place", () => {
  test("says per company whether the board was asked for the places", async () => {
    serve()
    const out: string[] = []
    const write = process.stdout.write
    process.stdout.write = ((chunk: string) => (out.push(chunk), true)) as typeof process.stdout.write
    try {
      await runSearch({ query: "", location: "any", page: 1, format: "json", companies: [{ name: "Northwind", careers_url: `https://${BOARD.split("/")[0]}/Careers` }], places: GERMAN })
    } finally {
      process.stdout.write = write
    }
    const { meta, results } = JSON.parse(out.join(""))
    expect(meta.companies).toEqual([expect.objectContaining({ status: "ok", count: 4, places: "asked", board_total: WHOLE })])
    expect(results.map((r: { location: string }) => r.location)).toContain("Bavaria")
  })
})

describe("a job listed once per city under one id", () => {
  test("keeps the row of each city when they fall on different pages, and drops a row repeated whole", async () => {
    const row = (city: string) => ({ id: "7", name: "Data Analyst", location: { fullLocation: `${city}, Saudi Arabia` } });
    const pages = [[row("Jeddah"), row("Jizan")], [row("Jizan"), row("Riyadh")]];
    globalThis.fetch = (async (input: string | URL | Request) => {
      const offset = Number(new URL(String(input)).searchParams.get("offset"));
      return Response.json({ totalFound: 4, content: pages[offset / 2] });
    }) as typeof fetch;
    const listed = (await smartrecruiters.list("Acme")) as Posting[];
    expect(listed.map((p) => p.location?.split(",")[0])).toEqual(["Jeddah", "Jizan", "Riyadh"]);
  });
});
