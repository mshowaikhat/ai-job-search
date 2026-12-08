// The title judge's labelled measure, replayed: hand-labelled titles (TITLE_CORPUS, private, kept out of the
// repository) with the verdicts the AI gave them when the judge was measured (judged-*.tsv there), run through the real
// title gate. It holds the gate's side of the bar: which answers a verdict may override, and that the recorded verdicts
// still reach keep recall 0.95 for the owner's settings (TITLE_OWNER_PREFS) and 0.90 for the second profile, with drop
// precision 0.90 and no labelled keep among the entry-level titles the word lists set aside. Skipped without the corpus.
import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { titleGate, titleKey, type RelevancePrefs, type TitleVerdict } from "../server/relevance.ts";

const dir = process.env.TITLE_CORPUS;
const ownerPrefs = process.env.TITLE_OWNER_PREFS;

type Row = Record<string, string>;
function rows(file: string): Row[] {
  const lines = readFileSync(join(dir!, file), "utf8").split(/\r?\n/).filter((l) => l && !l.startsWith("#"));
  const head = lines[0]!.split("\t");
  return lines.slice(1).map((l) => Object.fromEntries(l.split("\t").map((v, i) => [head[i], v])));
}
const prefsOf = (path: string): RelevancePrefs => {
  const p = JSON.parse(readFileSync(path, "utf8"));
  return { roles: p.roles ?? [], experience: p.experience ?? [], excludeTitleTerms: p.excludeTitleTerms ?? [], graduatePrograms: p.graduatePrograms, tamheer: p.tamheer };
};

function measure(set: string, labelled: Row[], prefs: RelevancePrefs) {
  const file = readdirSync(dir!).find((f) => /^judged-.*\.tsv$/.test(f))!;
  const verdicts = new Map(rows(file).filter((r) => r.set === set && r.verdict).map((r) => [titleKey(r.title!), r.verdict as TitleVerdict]));
  const gate = titleGate(prefs, (t) => verdicts.get(titleKey(t)) ?? null);
  const kept = (r: Row) => gate(r.title!).tier !== "off_target";
  const keeps = labelled.filter((r) => r.label === "keep");
  const aside = labelled.filter((r) => !kept(r));
  return {
    recall: keeps.filter(kept).length / keeps.length,
    precision: aside.filter((r) => r.label === "drop").length / aside.length,
    lostEntry: keeps.filter((r) => r.entry_set_aside === "yes" && !kept(r)).map((r) => r.title),
  };
}

describe.skipIf(!dir || !existsSync(dir))("the labelled titles, with the recorded verdicts", () => {
  test.skipIf(!ownerPrefs || !existsSync(ownerPrefs))("the owner's settings", () => {
    const m = measure("owner", rows("owner.tsv"), prefsOf(ownerPrefs!));
    expect(m.recall).toBeGreaterThanOrEqual(0.95);
    expect(m.precision).toBeGreaterThanOrEqual(0.9);
    expect(m.lostEntry).toEqual([]);
  });

  test("a second, invented profile in another field and country", () => {
    const { _invented, ...prefs } = JSON.parse(readFileSync(join(dir!, "other_prefs.json"), "utf8"));
    void _invented;
    const m = measure("other", rows("other.tsv"), { roles: prefs.roles, experience: prefs.experience, excludeTitleTerms: prefs.excludeTitleTerms, graduatePrograms: prefs.graduatePrograms });
    expect(m.recall).toBeGreaterThanOrEqual(0.9);
    expect(m.precision).toBeGreaterThanOrEqual(0.9);
  });
});
