import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { chromaticAccents, measure, table, TOKENS_CSS } from "../scripts/contrast.ts";
import { ICONS } from "../src/components/icons.tsx";
import { dayAhead, formatDate, formatDayAgo, formatNumber, formatRelative } from "../src/lib/format.ts";
import { ar } from "../src/messages/ar.ts";
import { en } from "../src/messages/en.ts";
import { SCREENS } from "../src/screens.ts";

const UI = join(import.meta.dir, "..");
const ARABIC_INDIC = /[٠-٩۰-۹]/;
const HIJRI_MONTHS = /محرم|صفر|ربيع|جمادى|رجب|شعبان|رمضان|شوال|ذو القعدة|ذو الحجة|هـ/;

describe("format", () => {
  const date = new Date(Date.UTC(2026, 10, 30, 12));
  test("Arabic numbers use Western digits", () => {
    const out = formatNumber(1234567.5, "ar");
    expect(out).not.toMatch(ARABIC_INDIC);
    expect(out).toMatch(/1.?234.?567/);
  });
  test("Arabic dates are Gregorian with Western digits", () => {
    const out = formatDate(date, "ar", new Date(Date.UTC(2027, 0, 2)));
    expect(out).not.toMatch(ARABIC_INDIC);
    expect(out).not.toMatch(HIJRI_MONTHS);
    expect(out).toContain("2026");
    expect(out).toContain("30");
    expect(out).toContain("نوفمبر");
  });
  test("Arabic relative dates use Western digits", () => {
    const out = formatRelative(new Date(date.getTime() - 3 * 86_400_000), date, "ar");
    expect(out).not.toMatch(ARABIC_INDIC);
    expect(out).toContain("3");
  });
  test("one date rule: relative up to 7 days, the date after, in both languages and both formatters", () => {
    const daysAgo = (n: number) => new Date(date.getTime() - n * 86_400_000);
    for (const lang of ["en", "ar"] as const) {
      expect(formatDayAgo(daysAgo(7), date, lang)).not.toBe(formatDate(daysAgo(7), lang, date));
      expect(formatDayAgo(daysAgo(8), date, lang)).toBe(formatDate(daysAgo(8), lang, date));
      expect(formatRelative(daysAgo(7), date, lang)).not.toBe(formatDate(daysAgo(7), lang, date));
      expect(formatRelative(daysAgo(11), date, lang)).toBe(formatDate(daysAgo(11), lang, date));
    }
    expect(formatDayAgo(daysAgo(7), date, "en")).toBe("7 days ago");
    expect(formatRelative(daysAgo(7), date, "en")).toBe("7 days ago");
  });
  test("English formats stay readable", () => {
    expect(formatDate(date, "en", new Date(Date.UTC(2027, 0, 2)))).toBe("30 Nov 2026");
    // The current year is noise on every date, so a date this year drops it.
    expect(formatDate(date, "en", date)).toBe("30 Nov");
    expect(formatDate(date, "ar", date)).not.toContain("2026");
    expect(formatRelative(new Date(date.getTime() - 86_400_000), date, "en")).toBe("yesterday");
  });
  test("a time ahead names its day: today, tomorrow, or later (for the date)", () => {
    const at = (hours: number) => new Date(date.getTime() + hours * 3_600_000);
    expect(dayAhead(at(1), date)).toBe("today");
    expect(dayAhead(at(24), date)).toBe("tomorrow");
    expect(dayAhead(at(72), date)).toBe("later");
  });
});

describe("messages", () => {
  test("en and ar have the same keys", () => {
    expect(Object.keys(ar).sort()).toEqual(Object.keys(en).sort());
  });
  test("no empty values", () => {
    for (const [key, value] of [...Object.entries(en), ...Object.entries(ar)]) expect(`${key}=${value.trim()}`).not.toBe(`${key}=`);
  });
  test("no message writes Arabic-Indic digits (digits are 0 to 9 in both languages)", () => {
    for (const [key, value] of Object.entries(ar)) expect(`${key}=${value}`).not.toMatch(ARABIC_INDIC);
  });
  // A field's error says what is wrong, not the label again (taste review: "Type a company name or its careers link"
  // under "Company name or careers link").
  test("the add-company error repeats none of its label's words", () => {
    for (const m of [en, ar]) {
      const words = m["companies.add.label"].split(/\s+/).filter((w) => w.length >= 4);
      for (const w of words) expect(m["companies.add.missing"]).not.toContain(w);
    }
  });
  // An empty state is a heading and its sentence, or (the Inbox) one line per reason there are no jobs.
  test("every screen has a title, and every screen with an empty scenario has an empty state", () => {
    for (const s of SCREENS) {
      expect(Object.keys(en)).toContain(`${s.id}.title`);
      if (!s.scenarios.includes("empty")) continue;
      const keys = Object.keys(en);
      expect(keys.includes(`${s.id}.empty.title`) && keys.includes(`${s.id}.empty.body`) || keys.some((k) => k.startsWith(`${s.id}.none.`))).toBe(true);
    }
  });

  // Vendor names belong on the Companies screen only; brand names and shortcut hints belong nowhere.
  const BANNED_EVERYWHERE = /\bMasar\b|مسار|\bATS\b|\bCtrl\b|⌘|\bshortcut|\bkeyboard\b|اختصار|لوحة المفاتيح|<kbd/i;
  const VENDORS = /Greenhouse|Workable|SmartRecruiters|Pinpoint|SuccessFactors|Workday|Eightfold|Talentera|Oracle Recruiting/i;
  const shipped = [
    ...[...Object.entries(en), ...Object.entries(ar)].map(([key, value]) => ({ where: key, text: value })),
    { where: "index.html", text: readFileSync(join(UI, "index.html"), "utf8") },
    { where: "manifest", text: readFileSync(join(UI, "public", "manifest.webmanifest"), "utf8") },
  ];
  test("no brand name, vendor name outside Companies, or advertised shortcut", () => {
    const hits = shipped.filter(({ where, text }) => BANNED_EVERYWHERE.test(text) || (!where.startsWith("companies.") && VENDORS.test(text)));
    expect(hits).toEqual([]);
  });
  test("the banned list catches its own fixtures", () => {
    for (const bad of ["Welcome to Masar", "Press Ctrl+K", "⌘K", "<kbd>J</kbd>", "اضغط اختصار"]) expect(BANNED_EVERYWHERE.test(bad)).toBe(true);
    expect(VENDORS.test("Synced from Greenhouse")).toBe(true);
  });
});

describe("icons", () => {
  const NEVER_MIRROR = ["search", "check", "close", "clock", "calendar", "refresh", "play", "plus", "settings", "inbox", "tracker", "companies", "less", "language", "working", "warning", "unreachable", "more", "chevronDown", "bandStrong", "bandWorth", "bandWeak"];
  test("the never-mirror list is not mirrored", () => {
    for (const [name, icon] of Object.entries(ICONS)) if (NEVER_MIRROR.includes(name)) expect(`${name}:${icon.mirror}`).toBe(`${name}:false`);
  });
  test("every icon is classified", () => {
    for (const name of Object.keys(ICONS)) expect(NEVER_MIRROR.includes(name) || ICONS[name as keyof typeof ICONS].mirror).toBe(true);
  });
});

describe("contrast", () => {
  const { rows, outOfGamut } = measure(readFileSync(TOKENS_CSS, "utf8"));
  test("every role pair meets its threshold in both themes", () => {
    expect(table(rows.filter((r) => !r.pass))).not.toContain("FAIL");
  });
  test("every primitive is inside sRGB", () => {
    expect(outOfGamut).toEqual([]);
  });
  test("a failing pair is reported", () => {
    const css = readFileSync(TOKENS_CSS, "utf8").replace("--color-text-muted: var(--light-muted);", "--color-text-muted: var(--light-line);");
    expect(measure(css).rows.some((r) => r.fg === "text-muted" && r.theme === "light" && !r.pass)).toBe(true);
  });
  test("the accent is black and white in both themes", () => {
    expect(chromaticAccents(readFileSync(TOKENS_CSS, "utf8"))).toEqual([]);
  });
  test("a hued accent is reported", () => {
    const css = readFileSync(TOKENS_CSS, "utf8")
      .replace("--light-card: oklch(1 0 0);", "--light-card: oklch(1 0 0); --hue-test-9: oklch(0.4 0.17 264);")
      .replace("--color-accent-solid: var(--dark-text);", "--color-accent-solid: var(--hue-test-9);");
    expect(chromaticAccents(css)).toEqual(['[data-theme="dark"] --color-accent-solid: var(--hue-test-9) (chroma 0.17)']);
  });
});
