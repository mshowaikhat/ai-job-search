import { expect, test } from "bun:test";
import { CAREERS_STATES, chooseSource, linkedinFor, type CareersState } from "../server/source_choice.ts";

// The rule, one line per case: whether the company has a careers page, whether LinkedIn is on for followed companies in
// Settings, whether the person turned LinkedIn off for this company, and what is read.
//   [page, linkedinOn, linkedinOff, careers read, LinkedIn read, row offers "Read on LinkedIn too"]
const RULE: [boolean, boolean, boolean, boolean, boolean, boolean][] = [
  [true, false, false, true, false, false], // LinkedIn off: the careers page only
  [true, false, true, true, false, false], // LinkedIn off, and an old opt-out: still the careers page only, and nothing to offer
  [true, true, false, true, true, false], // LinkedIn on: both, on every check
  [true, true, true, true, false, true], // LinkedIn on, opted out for this company: the careers page only
  [false, true, false, false, true, false], // no careers page, LinkedIn on: LinkedIn only
  [false, false, false, false, false, false], // no careers page, LinkedIn off: not read
];

test.each(RULE)("page=%p, LinkedIn on=%p, company opt-out=%p reads the careers page %p and LinkedIn %p", (page, linkedinOn, linkedinOff, careers, linkedin, optedOut) => {
  expect(chooseSource({ page, careers: "unread", linkedinOn, linkedinOff })).toEqual({ why: "unread", careers, linkedin, optedOut });
});

test("what the careers page did last never changes which sources are read: LinkedIn is read beside a page that lists jobs", () => {
  for (const careers of CAREERS_STATES satisfies readonly CareersState[]) {
    expect(chooseSource({ page: true, careers, linkedinOn: true, linkedinOff: false })).toEqual({ why: careers, careers: true, linkedin: true, optedOut: false });
    expect(chooseSource({ page: true, careers, linkedinOn: false, linkedinOff: false }).linkedin).toBe(false);
  }
});

test("an opt-out means nothing for a company with no careers page: it has nothing else to read", () => {
  expect(chooseSource({ page: false, careers: "no_list", linkedinOn: true, linkedinOff: true })).toMatchObject({ careers: false, linkedin: true, optedOut: false });
});

test("LinkedIn is available for a followed company only when it is on and the search of followed companies is not turned off", () => {
  expect(linkedinFor({ enabled: true, followedCompanies: true })).toBe(true);
  expect(linkedinFor({ enabled: true, followedCompanies: false })).toBe(false);
  expect(linkedinFor({ enabled: false, followedCompanies: true })).toBe(false);
});
