// The one place that formats numbers and dates. ESLint bans Intl and toLocale* everywhere else, because ar-SA
// defaults to Arabic-Indic digits and the Hijri calendar; both languages show Western digits and Gregorian dates.
export type Lang = "en" | "ar";

const LOCALE: Record<Lang, string> = { en: "en-GB", ar: "ar-SA-u-nu-latn-ca-gregory" };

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

// The plural form a count takes in the language. Arabic has six; every counted message carries a key for each.
export type PluralForm = Intl.LDMLPluralRule;
export const PLURAL_FORMS: readonly PluralForm[] = ["zero", "one", "two", "few", "many", "other"];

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

// A moment behind as "since …" names it: the time today, "yesterday", the weekday within a week, else the date.
export function formatSince(date: Date, now: Date, lang: Lang): string {
  const days = Math.round((dayStart(now) - dayStart(date)) / 86_400_000);
  if (days <= 0) return formatTime(date, lang);
  if (days === 1) return new Intl.RelativeTimeFormat(LOCALE[lang], { numeric: "auto" }).format(-1, "day");
  if (days < RELATIVE_DAYS) return new Intl.DateTimeFormat(LOCALE[lang], { calendar: "gregory", weekday: "long" }).format(date);
  return formatDate(date, lang, now);
}

// Whole days from `now`'s day to a "YYYY-MM-DD" day: 0 today, 1 tomorrow, negative once it has passed.
export function daysUntil(day: string, now: Date): number {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  return Math.round((new Date(y, m - 1, d).getTime() - dayStart(now)) / 86_400_000);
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
