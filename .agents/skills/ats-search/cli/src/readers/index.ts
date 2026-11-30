import { greenhouse } from "./greenhouse.js"
import { workable } from "./workable.js"
import type { Reader } from "../posting.js"

export const READERS: Reader[] = [greenhouse, workable]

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
