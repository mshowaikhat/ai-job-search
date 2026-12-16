import { ashby } from "./ashby.js"
import { breezy } from "./breezy.js"
import { eightfold } from "./eightfold.js"
import { elevatus } from "./elevatus.js"
import { greenhouse } from "./greenhouse.js"
import { lever } from "./lever.js"
import { oracle } from "./oracle.js"
import { pinpoint } from "./pinpoint.js"
import { recruitee } from "./recruitee.js"
import { rippling } from "./rippling.js"
import { smartrecruiters } from "./smartrecruiters.js"
import { successfactors } from "./successfactors.js"
import { teamtailor } from "./teamtailor.js"
import { workable } from "./workable.js"
import { workday } from "./workday.js"
import type { Reader } from "../posting.js"

// SuccessFactors stays last: it recognises any host whose URL carries `?company=`, so the
// readers that recognise their vendor's own hosts or paths get the URL first.
export const READERS: Reader[] = [
  greenhouse, workable, smartrecruiters, pinpoint, lever, ashby, oracle, workday,
  breezy, recruitee, teamtailor, rippling, eightfold, elevatus,
  successfactors,
]

export function readerFor(vendor: string): Reader | undefined {
  return READERS.find((r) => r.vendor === vendor)
}

/** The first reader that recognises the careers URL, with the board it names. */
export function detect(careersUrl: string): { reader: Reader; board: string } | null {
  let url: URL
  try {
    url = new URL(careersUrl)
  } catch {
    return null
  }
  for (const reader of READERS) {
    const board = reader.detect(url)
    if (board) return { reader, board }
  }
  return null
}
