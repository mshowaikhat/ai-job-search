// The one place that formats numbers and dates. ESLint bans Intl and toLocale* everywhere else, because ar-SA
// defaults to Arabic-Indic digits and the Hijri calendar; both languages show Western digits and Gregorian dates.
export type Lang = "en" | "ar";

const LOCALE: Record<Lang, string> = { en: "en-GB", ar: "ar-SA-u-nu-latn-ca-gregory" };

// The locale to hand a component that formats dates itself (the calendar): Western digits, Gregorian, as above.
export const localeOf = (lang: Lang) => LOCALE[lang];

export function formatNumber(value: number, lang: Lang): string {
  return new Intl.NumberFormat(LOCALE[lang], { numberingSystem: "latn" }).format(value);
}

// A currency as the language writes it beside an amount: "SAR" in English, "ر.س.‏" in Arabic. An unknown code is
// shown as given.
export function currencySymbol(code: string, lang: Lang): string {
  try {
    const parts = new Intl.NumberFormat(LOCALE[lang], { style: "currency", currency: code }).formatToParts(0);
    return parts.find((p) => p.type === "currency")?.value.trim() ?? code;
  } catch {
    return code;
  }
}

// Compares two names as the language sorts them, case and accents aside, with a number inside a name taken as a number.
export function compareNames(lang: Lang): (a: string, b: string) => number {
  return new Intl.Collator(LOCALE[lang], { sensitivity: "base", numeric: true }).compare;
}

// "16 Nov", with the year only when it is not the year of `now`: the current year on every date is noise.
export function formatDate(date: Date, lang: Lang, now: Date = new Date()): string {
  return new Intl.DateTimeFormat(LOCALE[lang], {
    calendar: "gregory",
    numberingSystem: "latn",
    day: "numeric",
    month: "short",
    ...(date.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
  }).format(date);
}

// "LinkedIn and Bayt", "LinkedIn, Bayt and Tanqeeb": a list as the language joins it.
export function formatList(items: readonly string[], lang: Lang): string {
  return new Intl.ListFormat(LOCALE[lang], { type: "conjunction", style: "long" }).format(items);
}

// "sales or marketing", "sales, marketing or media": any one of a list, as the language joins it.
export function formatChoices(items: readonly string[], lang: Lang): string {
  return new Intl.ListFormat(LOCALE[lang], { type: "disjunction", style: "long" }).format(items);
}

// "1 December": a day with its month in full, for a fact read on its own line.
export function formatLongDate(date: Date, lang: Lang, now: Date = new Date()): string {
  return new Intl.DateTimeFormat(LOCALE[lang], {
    calendar: "gregory",
    numberingSystem: "latn",
    day: "numeric",
    month: "long",
    ...(date.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
  }).format(date);
}

// A posting's date as a local day. Sources give "YYYY-MM-DD"; a full timestamp is read as it is. Null when it is
// neither, so a bad date is left out and never breaks a row.
export function postedDay(postedAt: string | null): Date | null {
  if (!postedAt) return null;
  const date = new Date(/^\d{4}-\d{2}-\d{2}$/.test(postedAt) ? `${postedAt}T12:00:00` : postedAt);
  return Number.isNaN(date.getTime()) ? null : date;
}

// A name put into a sentence that is a plain string (a toast, an accessible name, an announcement), where no <bdi>
// can go: first-strong isolates, so a Latin name keeps its own direction inside an Arabic sentence and the
// punctuation around it stays put (DESIGN §7). Screen readers skip the two marks.
export const isolate = (text: string) => `\u2068${text}\u2069`;

// The plural form a count takes in the language. Arabic has six; every counted message carries a key for each.
export type PluralForm = Intl.LDMLPluralRule;

export function pluralForm(count: number, lang: Lang): PluralForm {
  return new Intl.PluralRules(LOCALE[lang]).select(count);
}

const UNITS: readonly [Intl.RelativeTimeFormatUnit, number][] = [
  ["day", 86_400_000],
  ["hour", 3_600_000],
  ["minute", 60_000],
];

// One date rule everywhere: up to a week away a date is said relative to now ("3 days ago"); past that, as the date
// itself, so one list never mixes "11 days ago" with "16 Nov 2026".
const RELATIVE_DAYS = 7;

// "2 hours ago", or with `style` "short", "2 hr ago"; past a week, the date.
export function formatRelative(date: Date, now: Date, lang: Lang, style: Intl.RelativeTimeFormatStyle = "long"): string {
  const diff = date.getTime() - now.getTime();
  if (Math.round(Math.abs(diff) / 86_400_000) > RELATIVE_DAYS) return formatDate(date, lang, now);
  const [unit, ms] = UNITS.find(([, size]) => Math.abs(diff) >= size) ?? ["minute", 60_000];
  return new Intl.RelativeTimeFormat(LOCALE[lang], { numeric: "auto", style }).format(Math.round(diff / ms), unit);
}

export function formatTime(date: Date, lang: Lang): string {
  return new Intl.DateTimeFormat(LOCALE[lang], { calendar: "gregory", numberingSystem: "latn", hour: "numeric", minute: "2-digit", hour12: true }).format(date);
}

const dayStart = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();

// The day a date fell on, as a person says it: "today", "yesterday", "5 days ago", then the date itself after a
// week. A posting's time of day means nothing to a reader.
export function formatDayAgo(date: Date, now: Date, lang: Lang): string {
  const days = Math.max(0, Math.round((dayStart(now) - dayStart(date)) / 86_400_000));
  if (days > RELATIVE_DAYS) return formatDate(date, lang, now);
  return new Intl.RelativeTimeFormat(LOCALE[lang], { numeric: "auto" }).format(-days, "day");
}

// A "YYYY-MM-DD" day as a date with its weekday, "Thursday 10 Dec", for a day ahead a person plans around.
export function formatDay(day: string, lang: Lang, now: Date = new Date()): string {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  const date = new Date(y, m - 1, d);
  return new Intl.DateTimeFormat(LOCALE[lang], {
    calendar: "gregory",
    numberingSystem: "latn",
    weekday: "long",
    day: "numeric",
    month: "long",
    ...(date.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
  }).format(date);
}

// Which day a time ahead falls on: today, tomorrow, or later (when the caller names the date).
export function dayAhead(date: Date, now: Date): "today" | "tomorrow" | "later" {
  const days = Math.round((dayStart(date) - dayStart(now)) / 86_400_000);
  return days <= 0 ? "today" : days === 1 ? "tomorrow" : "later";
}
