export type EmploymentType = "full_time" | "part_time" | "contract" | "freelance"

export interface Posting {
  /** `<vendor>:<board>:<job_id>`, the value `detail` takes. */
  id: string
  title: string
  company: string | null
  location: string | null
  /** YYYY-MM-DD */
  date: string | null
  url: string
  vendor: string
  job_id: string
  remote: boolean
  employment_type: EmploymentType | null
  /** Plain text; `search` drops it, `detail` prints it. */
  description: string | null
  /** YYYY-MM-DD, the last day to apply when the board states one. Left out by a reader whose board never does. */
  closing_date?: string | null
}

/**
 * A list the board itself filtered for the user's places. `asked` says what the board was asked for:
 * - `places`: each of the places, as the board's own filter values name them. Every posting came back from a filter for
 *   one of them, and one whose own place names none of them carries the filter's value as its place ("2 Locations"
 *   reads "Eastern Province").
 * - `country`: the places' country, through the site's own location search. That search may also answer jobs elsewhere
 *   (a radius around the country, a loose text match), so each posting is still to be judged by its own place.
 *
 * `total` is how many postings the whole board states, with no place filter (the careers link's own filters kept), or
 * null when the site states none: a board with none of its jobs in the places is not an empty board.
 */
export interface InPlaces {
  inPlaces: Posting[]
  asked: "places" | "country"
  total: number | null
}

/** One ATS vendor's public job board. The CLI talks to vendors only through this. */
export interface Reader {
  vendor: string
  /** The shape `detail` accepts for this reader's board ids; a plain slug when omitted. */
  boardPattern?: RegExp
  /** The board slug a careers URL points at, or null when the URL is not this vendor's. */
  detect(url: URL): string | null
  /** Every published posting on the board, or null when the board does not exist. */
  list(board: string): Promise<Posting[] | null>
  /**
   * With the user's places (names as a posting may write them, the country among them): the board's postings in
   * those places or their country, asked of the board itself, or the whole board, as without places, when the reader
   * cannot filter or the board is no bigger than the request that would filter it.
   */
  list(board: string, places: readonly string[]): Promise<Posting[] | InPlaces | null>
  /**
   * How many postings the board itself states, with no filter of the reader's own, or null when the board does not
   * exist. Left out by a reader whose `list` is the whole board.
   */
  size?(board: string): Promise<number | null>
  /** One posting with its description. Readers whose `list` already carries descriptions omit it. */
  detail?(board: string, jobId: string): Promise<Posting | null>
}

export function postingId(vendor: string, board: string, jobId: string): string {
  return `${vendor}:${board}:${jobId}`
}
