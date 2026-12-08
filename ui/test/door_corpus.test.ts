// Door finding over real careers sites saved as discovery read them (the DOOR_CORPUS folder, scripts/door_corpus.ts),
// against the doors a person would want on each, labelled by hand. A wrong door fails: a CV sent to the wrong mailbox is
// wasted. Recall may not fall below what this round measured. Nothing reaches the network. The corpus is not in the
// repository; without it these tests are skipped.
import { existsSync } from "node:fs";
import { expect, test } from "bun:test";
import { CORPUS, loadCorpus, score, table, totals, type Loaded, type Scored } from "../scripts/door_corpus.ts";
import { siteDoors } from "../server/discover/discover.ts";
import { judgedDoors, type DoorVerdicts } from "../server/discover/judge.ts";

// What this round measured on 47 sites: 17 of 20 wanted doors by the rules, 19 of 20 with an AI that judges the open
// candidates as the labels do (Saudi Ceramics' TD@ sits behind a link no rule opens). Two of the 20 are a "Post your CV"
// that leads to an account's sign-in, which the owner decided (2026-12-08) is not a way to register interest: a person
// with an account there finds it, and a task that opens a login reads as a form that is not there. Without them, 15 and 17.
const RULES_RECALL = 15 / 20;
const AI_RECALL = 17 / 20;

const present = existsSync(CORPUS);
const corpus = present ? loadCorpus() : [];
const found = await Promise.all(corpus.map(async (l) => ({ l, found: await siteDoors(l.pages, l.site.method, l.open) })));
const wanted = (l: Loaded, url: string) => l.site.want.some((w) => [w.url, ...(w.also ?? [])].map((u) => u.toLowerCase().replace(/\/+$/, "")).includes(url.toLowerCase().replace(/\/+$/, "")));
const wrongOnes = (rows: readonly Scored[]) => rows.flatMap((r) => r.wrong.map((d) => `${r.name}: ${d.how} ${d.url}`));

test.skipIf(!present)("the corpus holds every page door finding opens, on at least 26 sites", () => {
  expect(corpus.length).toBeGreaterThanOrEqual(26);
  expect(found.flatMap(({ l }) => l.misses.map((u) => `${l.site.name}: ${u}`))).toEqual([]);
});

test.skipIf(!present)("the rules find no wrong door on the real sites, and keep their recall", () => {
  const rows = found.map(({ l, found }) => score(l, found.doors));
  console.log(`Rules only\n${table(rows)}`);
  expect(wrongOnes(rows)).toEqual([]);
  expect(totals(rows).recall).toBeGreaterThanOrEqual(RULES_RECALL);
});

test.skipIf(!present)("an AI that judges the open candidates as the labels do finds more doors and no wrong one", () => {
  const rows = found.map(({ l, found }) => {
    const verdicts: DoorVerdicts = Object.fromEntries((found.undecided ?? []).map((u) => [u.url, wanted(l, u.url)]));
    return score(l, judgedDoors(found, verdicts));
  });
  console.log(`With the AI\n${table(rows)}`);
  expect(wrongOnes(rows)).toEqual([]);
  expect(totals(rows).recall).toBeGreaterThanOrEqual(AI_RECALL);
});

test.skipIf(!present)("what the AI is shown is a short line per candidate, never a page", () => {
  const candidates = found.flatMap(({ found }) => found.undecided);
  expect(candidates.length).toBeGreaterThan(0);
  for (const c of candidates) {
    expect(c.context.length).toBeLessThanOrEqual(600);
    expect(c.context).not.toMatch(/<[a-z]/i);
  }
});
