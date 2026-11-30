// The one place that formats numbers and dates. ESLint bans Intl and toLocale* everywhere else, because ar-SA
// defaults to Arabic-Indic digits and the Hijri calendar; both languages show Western digits and Gregorian dates.
export type Lang = "en" | "ar";

const LOCALE: Record<Lang, string> = { en: "en-GB", ar: "ar-SA-u-nu-latn-ca-gregory" };

export function formatNumber(value: number, lang: Lang): string {
  return new Intl.NumberFormat(LOCALE[lang], { numberingSystem: "latn" }).format(value);
}

export function formatDate(date: Date, lang: Lang): string {
  return new Intl.DateTimeFormat(LOCALE[lang], {
    calendar: "gregory",
    numberingSystem: "latn",
    day: "numeric",
    month: "short",
    year: "numeric",
  }).format(date);
}

const UNITS: readonly [Intl.RelativeTimeFormatUnit, number][] = [
  ["year", 365 * 86_400_000],
  ["month", 30 * 86_400_000],
  ["week", 7 * 86_400_000],
  ["day", 86_400_000],
  ["hour", 3_600_000],
  ["minute", 60_000],
];

export function formatRelative(date: Date, now: Date, lang: Lang): string {
  const diff = date.getTime() - now.getTime();
  const [unit, ms] = UNITS.find(([, size]) => Math.abs(diff) >= size) ?? ["minute", 60_000];
  return new Intl.RelativeTimeFormat(LOCALE[lang], { numeric: "auto" }).format(Math.round(diff / ms), unit);
}
