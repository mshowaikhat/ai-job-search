import { expect, test } from "bun:test";
import { CAREERS_STATES, chooseSource, linkedinFor, needsFallback, type CareersState } from "../server/source_choice.ts";

// One line per case: what is known of the careers page, and whether LinkedIn is on in Settings.
const CASES: [CareersState, boolean, boolean][] = [
  ["unread", true, false],
  ["unread", false, false],
  ["listed", true, false],
  ["listed", false, false],
  ["empty", true, true],
  ["empty", false, false],
  ["no_list", true, true],
  ["no_list", false, false],
  ["failed", true, true],
  ["failed", false, false],
];

test.each(CASES)("a careers page that is %s with LinkedIn on=%p reads LinkedIn too: %p", (careers, on, linkedin) => {
  expect(chooseSource(careers, on)).toEqual({ why: careers, linkedin });
});

test("every state of a careers page is a case above", () => {
  expect(CASES.map(([state]) => state).filter((s, i, all) => all.indexOf(s) === i).sort()).toEqual([...CAREERS_STATES].sort());
});

test("only a page that cannot be listed, did not answer or lists nothing needs LinkedIn", () => {
  expect(CAREERS_STATES.filter(needsFallback)).toEqual(["empty", "no_list", "failed"]);
});

test("LinkedIn is available for a followed company only when it is on and the search of followed companies is not turned off", () => {
  expect(linkedinFor({ enabled: true, followedCompanies: true })).toBe(true);
  expect(linkedinFor({ enabled: true, followedCompanies: false })).toBe(false);
  expect(linkedinFor({ enabled: false, followedCompanies: true })).toBe(false);
});
