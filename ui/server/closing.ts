// The closing date a posting states ("Apply by 15 December 2026", "آخر موعد للتقديم 2026/12/15"), read in code. It is
// conservative on purpose: a date counts only when it follows words that name a closing date, with nothing but a
// colon or "on" between them, and is a Gregorian day that makes sense beside when the job was posted. Two different
// closing dates, a Hijri date, or a day and month that could be either way round give no date: none is better than
// a wrong one.

// Letters as the reader compares them: Western digits, no marks, one form of alef, yeh and teh marbuta.
const fold = (text: string) =>
  text
    .normalize("NFKC")
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .toLowerCase()
    .replace(/[ً-ْـ]/g, "")
    .replace(/[أإآ]/g, "ا")
    .replace(/ى/g, "ي")
    .replace(/ة/g, "ه");

const MONTHS: [number, string[]][] = [
  [1, ["january", "jan", "يناير", "كانون الثاني"]],
  [2, ["february", "feb", "فبراير", "شباط"]],
  [3, ["march", "mar", "مارس", "اذار"]],
  [4, ["april", "apr", "ابريل", "نيسان"]],
  [5, ["may", "مايو", "ايار"]],
  [6, ["june", "jun", "يونيو", "يونيه", "حزيران"]],
  [7, ["july", "jul", "يوليو", "يوليه", "تموز"]],
  [8, ["august", "aug", "اغسطس", "اب"]],
  [9, ["september", "sept", "sep", "سبتمبر", "ايلول"]],
  [10, ["october", "oct", "اكتوبر", "تشرين الاول"]],
  [11, ["november", "nov", "نوفمبر", "تشرين الثاني"]],
  [12, ["december", "dec", "ديسمبر", "كانون الاول"]],
];
const MONTH_OF = new Map(MONTHS.flatMap(([n, names]) => names.map((name) => [fold(name), n] as const)));
// Longest first, so "كانون الثاني" wins over a shorter name inside it.
const MONTH = [...MONTH_OF.keys()].sort((a, b) => b.length - a.length).join("|");

// Words that name the closing date. Never "posted", "start" or "joining": those dates are not when applying ends.
const TRIGGERS = [
  "closing date", "close date", "closes on", "closes", "closing on", "application deadline", "applications deadline", "deadline to apply",
  "deadline for applications", "submission deadline", "deadline", "apply by", "apply before", "apply no later than", "apply until",
  "applications close on", "applications close", "applications must be received by", "applications must be submitted by",
  "applications will be accepted until", "applications are accepted until", "accepting applications until", "open until",
  "last date to apply", "last day to apply", "last date for applications", "last date of application", "last date for application",
  "posting end date", "job posting end date", "application end date",
  "اخر موعد للتقديم", "اخر موعد للتسجيل", "اخر موعد", "اخر يوم للتقديم", "اخر يوم للتسجيل", "موعد اغلاق التقديم", "تاريخ اغلاق التقديم",
  "تاريخ انتهاء التقديم", "موعد انتهاء التقديم", "تاريخ اغلاق باب التقديم", "اغلاق باب التقديم", "اغلاق التقديم", "ينتهي التقديم",
  "يغلق باب التقديم", "يغلق التقديم", "التقديم متاح حتى", "التقديم مفتوح حتى", "التقديم حتى", "يستمر التقديم حتى", "يستمر التقديم لغاية",
  "تاريخ انتهاء الاعلان", "ينتهي الاعلان",
];
const TRIGGER = TRIGGERS.map(fold).sort((a, b) => b.length - a.length).map((t) => t.replace(/ /g, "\\s+")).join("|");
// What may stand between the trigger and the date: punctuation, "on", "is", a weekday.
const WEEKDAY = "sunday|monday|tuesday|wednesday|thursday|friday|saturday|الاحد|الاثنين|الثلاثاء|الاربعاء|الخميس|الجمعه|السبت";
const GAP = `(?:[\\s:\\-–—,.،(]|\\b(?:is|on|by|the|date|of)\\b|في|يوم|بتاريخ|تاريخ|هو|${WEEKDAY})*`;

const DAY = "(\\d{1,2})(?:st|nd|rd|th)?";
const YEAR = "(\\d{4})";
// Each way a posting writes a day, with which group holds what. A group left out is a part the date does not state.
const FORMS: { re: string; y?: number; m?: number; d?: number; mName?: number; numeric?: true }[] = [
  { re: `${YEAR}[-/.](\\d{1,2})[-/.](\\d{1,2})`, y: 1, m: 2, d: 3 },
  { re: `(\\d{1,2})[-/.](\\d{1,2})[-/.]${YEAR}`, d: 1, m: 2, y: 3, numeric: true },
  { re: `${DAY}\\s*(?:of\\s+|من\\s+)?(${MONTH})\\.?(?:[\\s,،]+${YEAR})?`, d: 1, mName: 2, y: 3 },
  { re: `(${MONTH})\\.?\\s+${DAY}(?:[\\s,،]+${YEAR})?`, mName: 1, d: 2, y: 3 },
];
// The date ends at a word's end; an Arabic posting may close the year with م (Gregorian).
const PATTERNS = FORMS.map((f) => ({ ...f, at: new RegExp(`(?:${TRIGGER})${GAP}${f.re}(?=م?(?![\\p{L}\\d]))`, "gu") }));
// A Hijri date: the year is written with هـ or AH after it, or is a Hijri year.
const HIJRI_AFTER = /^\s*(?:هـ|ه(?![\p{L}])|a\.?h\b|hijri)/iu;

const DAY_MS = 86_400_000;
const iso = (y: number, m: number, d: number) => `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
const realDay = (y: number, m: number, d: number) => {
  const at = new Date(Date.UTC(y, m - 1, d));
  return at.getUTCFullYear() === y && at.getUTCMonth() === m - 1 && at.getUTCDate() === d;
};

// The closing date `text` states, as YYYY-MM-DD, or null. `posted` (YYYY-MM-DD) is when the job was posted or first
// seen: a date without a year is the next one on or after it, and a date far from it is taken as a mistake.
export function closingDate(text: string | null, posted: string): string | null {
  if (!text) return null;
  const hay = fold(text);
  const ref = Date.parse(`${posted.slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(ref)) return null;
  const found = new Set<string>();
  for (const form of PATTERNS) {
    for (const m of hay.matchAll(form.at)) {
      if (HIJRI_AFTER.test(hay.slice(m.index + m[0].length))) return null;
      let d = Number(m[form.d!]);
      let mo = form.mName ? MONTH_OF.get(m[form.mName]!.replace(/\s+/g, " "))! : Number(m[form.m!]);
      if (form.numeric) {
        // Day first, as Saudi postings write it; month first only when the day first cannot be. Both twelve or under
        // and different could be either: no date.
        if (mo > 12 && d <= 12) [d, mo] = [mo, d];
        else if (d <= 12 && mo <= 12 && d !== mo) return null;
      }
      const stated = form.y && m[form.y] ? Number(m[form.y]) : null;
      if (stated !== null && stated < 1900) return null;
      let y = stated ?? new Date(ref).getUTCFullYear();
      // No year: the first such day that is not well before the posting.
      if (stated === null && Date.UTC(y, mo - 1, d) < ref - 31 * DAY_MS) y += 1;
      if (!realDay(y, mo, d)) continue;
      const at = Date.UTC(y, mo - 1, d);
      // A closing date a year before the posting or two after it is a template's leftover or a misreading.
      if (at < ref - 365 * DAY_MS || at > ref + 2 * 365 * DAY_MS || (stated === null && at > ref + 300 * DAY_MS)) continue;
      found.add(iso(y, mo, d));
    }
  }
  return found.size === 1 ? [...found][0]! : null;
}
