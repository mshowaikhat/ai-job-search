// The careers finder replayed on the measured corpus (scripts/careers_corpus.ts): recorded pages and searches, and the
// AI's recorded steps. It never reaches a site or a model. Skipped without CAREERS_CORPUS, which is private data.
import { expect, test } from "bun:test";
import { CORPUS, recordedWeb, replayAll } from "../scripts/careers_corpus.ts";

test.skipIf(!CORPUS)("on the corpus nothing wrong is confirmed, and the outcome matches the measured one on 70 or more", async () => {
  const web = recordedWeb();
  const rows = await replayAll(web);
  expect(web.missed).toEqual([]);
  expect(rows.filter((r) => r.found.outcome === "confirmed" && !r.right).map((r) => r.company)).toEqual([]);
  expect(rows.filter((r) => r.same).length).toBeGreaterThanOrEqual(70);
}, 120_000);
