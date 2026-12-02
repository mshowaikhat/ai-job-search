// The closing date read from a posting's text: the phrasings postings in Saudi Arabia use, in English and Arabic, and
// the dates that must not be taken for one (when it was posted, when the work starts, a Hijri date, a day and month
// that could be either way round).
import { describe, expect, test } from "bun:test";
import { closingDate } from "../server/closing.ts";

const POSTED = "2026-11-20";

describe("a stated closing date is read", () => {
  test.each([
    ["Closing Date: 15 December 2026", "2026-12-15"],
    ["Application deadline: December 15, 2026.", "2026-12-15"],
    ["Please apply by 15th Dec 2026 through our portal.", "2026-12-15"],
    ["Applications close on Thursday, 10 December 2026", "2026-12-10"],
    ["Job Posting End Date: 12/31/2026", "2026-12-31"],
    ["Last date to apply: 31/12/2026", "2026-12-31"],
    ["Deadline - 2026-12-08", "2026-12-08"],
    ["Apply before 8 Dec", "2026-12-08"],
    ["Deadline: 5 January", "2027-01-05"],
    ["آخر موعد للتقديم: 15 ديسمبر 2026", "2026-12-15"],
    ["آخر موعد للتقديم ٢٠٢٦/١٢/١٥م", "2026-12-15"],
    ["ينتهي التقديم يوم الخميس 10 ديسمبر 2026", "2026-12-10"],
    ["التقديم متاح حتى 31-12-2026", "2026-12-31"],
    ["تاريخ إغلاق التقديم: 8 يناير 2027", "2027-01-08"],
    ["Posted 3 days ago.\nAbout the programme...\nClosing date\n20 December 2026\nStart date: 1 February 2027", "2026-12-20"],
  ])("%s", (text, day) => {
    expect(closingDate(text, POSTED)).toBe(day);
  });
});

describe("no date is better than a wrong one", () => {
  test.each([
    // Other dates a posting states.
    "Posting date: 15 December 2026",
    "Date posted: 2026-11-20. Start date: 1 January 2027.",
    "The programme starts on 15 January 2027 and runs for 18 months.",
    "Expected joining date: 01/02/2027",
    "تاريخ النشر: 20 نوفمبر 2026، تاريخ المباشرة 1 يناير 2027",
    // Words that are not about the closing date.
    "You thrive in a deadline-driven environment. Founded 12 May 1998.",
    "Apply by 2027",
    // A day and month that could be either way round.
    "Apply by 03/04/2027",
    // Hijri dates.
    "آخر موعد للتقديم 1448/06/15هـ",
    "آخر موعد للتقديم 15/06/1448",
    // Two different closing dates.
    "Deadline: 10 December 2026. Applications close on 20 December 2026.",
    // A date far from the posting: a template's leftover.
    "Closing date: 15 December 2019",
    "",
  ])("%s", (text) => {
    expect(closingDate(text, POSTED)).toBeNull();
  });

  test("the same date said twice is one date", () => {
    expect(closingDate("Apply by 15 December 2026. Deadline: 15/12/2026", POSTED)).toBe("2026-12-15");
  });

  test("a day that does not exist is not read", () => {
    expect(closingDate("Deadline: 31 November 2026", POSTED)).toBeNull();
  });
});
