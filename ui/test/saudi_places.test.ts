// A place a user chose once matches postings in either language, and a region covers its cities (the owner chose
// "Eastern Province" from Dammam and the cities of the province were not treated as theirs).
import { expect, test } from "bun:test";
import { applyFilters } from "../server/filters.ts";
import { CITIES, REGIONS } from "../server/place_names.ts";
import { parsePreferences, type Preferences } from "../server/prefs.ts";
import { canonicalPlace, placeFit, SAUDI_PLACES } from "../server/text.ts";

const prefs = (allowed: string[]): Preferences => {
  const parsed = parsePreferences({ locations: { allowed, remote: false } });
  if (!parsed.ok) throw new Error(parsed.errors.join("; "));
  return parsed.prefs;
};

test("a province chosen once covers its cities, in English and Arabic, and the province itself", () => {
  for (const allowed of [["Eastern Province"], ["المنطقة الشرقية"], ["Eastern Province, Saudi Arabia"]]) {
    for (const where of [
      "Dammam", "الخبر", "Dhahran, Saudi Arabia", "Eastern Region", "Al Khubar, Eastern, Saudi Arabia", "الظهران، المملكة العربية السعودية",
      "Hafar Al Batin", "حفر الباطن", "Hofuf", "الأحساء", "Al Ahsa, Saudi Arabia", "Jubail Industrial City", "القطيف", "Ras Tanura", "Abqaiq", "Khafji",
      "المنطقة الشرقية", "Eastern Province, Saudi Arabia",
    ]) {
      expect([allowed[0], where, placeFit(where, allowed)]).toEqual([allowed[0], where, "yes"]);
    }
  }
  expect(applyFilters(job("Dammam"), prefs(["Eastern Province"])).passed).toBe(true);
  expect(applyFilters(job("Riyadh, Saudi Arabia"), prefs(["Eastern Province"])).failed).toEqual(["location"]);
});

test("a city chosen alone matches that city only; a posting that names only its region is kept with a label", () => {
  const dammam = ["Dammam"];
  expect(placeFit("Dammam, Saudi Arabia", dammam)).toBe("yes");
  expect(placeFit("الدمام", dammam)).toBe("yes");
  expect(placeFit("Riyadh", dammam)).toBe("no");
  expect(placeFit("Jubail", dammam)).toBe("no");
  expect(placeFit("Eastern Province", dammam)).toBe("broad");
  expect(placeFit("Eastern Region", dammam)).toBe("broad");
  expect(placeFit("Saudi Arabia", dammam)).toBe("broad");
  expect(placeFit("Makkah Region", dammam)).toBe("no");
  expect(applyFilters(job("Eastern Region"), prefs(dammam))).toMatchObject({ passed: true, labels: expect.arrayContaining(["location_not_specific"]) });
  expect(applyFilters(job("Riyadh"), prefs(dammam)).failed).toEqual(["location"]);
  // A region's own name is not also its city: the user of Jeddah is not turned away from "Makkah Region".
  expect(placeFit("Makkah Region", ["Jeddah"])).toBe("broad");
});

test("every region covers each of its cities by every name, and no city of another region", () => {
  for (const [key, region] of Object.entries(REGIONS)) {
    expect([key, region.cities.length > 0]).toEqual([key, true]);
    for (const city of region.cities) {
      const entry = CITIES[city];
      expect([key, city, entry !== undefined]).toEqual([key, city, true]);
      for (const [asked, posted] of [[region.name, entry!.name], [region.ar, entry!.ar], [region.name, entry!.ar], [region.ar, entry!.name], ...entry!.also.map((n) => [region.name, n])] as const) {
        expect([asked, posted, placeFit(posted, [asked])]).toEqual([asked, posted, "yes"]);
      }
      // The city alone is that city and not its neighbour.
      for (const other of region.cities.filter((c) => c !== city)) expect([city, other, placeFit(CITIES[other]!.name, [entry!.name])]).toEqual([city, other, "no"]);
    }
    for (const [otherKey, other] of Object.entries(REGIONS)) {
      if (otherKey === key) continue;
      for (const city of other.cities.filter((c) => !region.cities.includes(c))) expect([key, city, placeFit(CITIES[city]!.name, [region.name])]).toEqual([key, city, "no"]);
    }
  }
});

test("every city belongs to a region, and each name reads as one place", () => {
  const held = new Set(Object.values(REGIONS).flatMap((r) => r.cities));
  expect(Object.keys(CITIES).filter((c) => !held.has(c))).toEqual([]);
  expect(SAUDI_PLACES.map((p) => p.region)).toEqual([
    "Eastern Province", "Riyadh Region", "Makkah Region", "Madinah Region", "Qassim Region", "Asir Region", "Tabuk Region", "Hail Region",
    "Northern Borders Region", "Jazan Region", "Najran Region", "Al Bahah Region", "Al Jawf Region",
  ]);
  for (const { region, cities } of SAUDI_PLACES) {
    expect(canonicalPlace(region)).toBe(region);
    for (const city of cities) expect(canonicalPlace(city)).toBe(city);
  }
});

test("setup stores one name per place whatever the language or spelling the user typed", () => {
  const cases: [string, string][] = [
    ["الخبر", "Al Khobar"], ["Khobar", "Al Khobar"], ["Al-Khubar", "Al Khobar"], ["Eastern Region", "Eastern Province"], ["المنطقة الشرقية", "Eastern Province"],
    ["الدمام", "Dammam"], ["dammam", "Dammam"], ["Hofuf", "Al Ahsa"], ["الأحساء", "Al Ahsa"], ["حفر الباطن", "Hafar Al Batin"], ["Hail", "Hail"],
    ["Hail Region", "Hail Region"], ["منطقة حائل", "Hail Region"], ["Northern Borders", "Northern Borders Region"], ["الحدود الشمالية", "Northern Borders Region"],
    ["Jizan", "Jazan"], ["Qassim", "Qassim Region"], ["Mecca", "Makkah"], ["Asir", "Asir Region"],
  ];
  for (const [typed, stored] of cases) expect([typed, canonicalPlace(typed)]).toEqual([typed, stored]);
  expect(canonicalPlace("Olaya Street")).toBeNull();
  expect(canonicalPlace("Berlin")).toBeNull();
  expect(canonicalPlace("Saudi Arabia")).toBeNull();
});

function job(location: string) {
  return { title: "Cloud Engineer", location, salaryMin: null, salaryMax: null, salaryCurrency: null };
}
