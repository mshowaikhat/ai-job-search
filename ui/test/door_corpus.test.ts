// Door finding over real careers sites saved as discovery read them (test/fixtures/doors/corpus, scripts/door_corpus.ts),
// against the doors a person would want on each, labelled by hand. A wrong door fails: a CV sent to the wrong mailbox is
// wasted. Recall may not fall below what this round measured. Nothing reaches the network.
import { expect, test } from "bun:test";
import { loadCorpus, score, table, totals, type Scored } from "../scripts/door_corpus.ts";
import { siteDoors } from "../server/discover/discover.ts";

// What this round measured on 47 sites: 17 of 20 wanted doors.
const RULES_RECALL = 17 / 20;

const corpus = loadCorpus();
const found = await Promise.all(corpus.map(async (l) => ({ l, found: await siteDoors(l.pages, l.site.method, l.open) })));
const wrongOnes = (rows: readonly Scored[]) => rows.flatMap((r) => r.wrong.map((d) => `${r.name}: ${d.how} ${d.url}`));

test("the corpus holds every page door finding opens, on at least 26 sites", () => {
  expect(corpus.length).toBeGreaterThanOrEqual(26);
  expect(found.flatMap(({ l }) => l.misses.map((u) => `${l.site.name}: ${u}`))).toEqual([]);
});

test("the rules find no wrong door on the real sites, and keep their recall", () => {
  const rows = found.map(({ l, found }) => score(l, found.doors));
  console.log(`Rules only\n${table(rows)}`);
  expect(wrongOnes(rows)).toEqual([]);
  expect(totals(rows).recall).toBeGreaterThanOrEqual(RULES_RECALL);
});
