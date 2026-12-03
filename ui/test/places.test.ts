// Place names in the page's language: known Saudi cities read in Arabic under ar; anything else stays as written.
import { expect, test } from "bun:test";
import { arabicPlace } from "../server/text.ts";
import { joinPlaces, placeName } from "../src/lib/places.ts";

test("known cities and the country read in Arabic on an Arabic page", () => {
  expect(placeName("Riyadh", "ar")).toBe("الرياض");
  expect(placeName("Riyadh, Saudi Arabia", "ar")).toBe("الرياض، السعودية");
  expect(placeName("Al-Khobar", "ar")).toBe("الخبر");
  expect(placeName("  JEDDAH ", "ar")).toBe("جدة");
});

test("Gulf places, regions, an optional Al and a board's list of places with its work mode read in Arabic", () => {
  expect(placeName("Dubai", "ar")).toBe("دبي");
  expect(placeName("Abu Dhabi, United Arab Emirates", "ar")).toBe("أبوظبي، الإمارات");
  expect(placeName("Doha, Qatar", "ar")).toBe("الدوحة، قطر");
  expect(placeName("Eastern Province", "ar")).toBe("المنطقة الشرقية");
  expect(placeName("Al Jubail", "ar")).toBe("الجبيل");
  expect(placeName("Riyadh, Saudi Arabia (on-site)", "ar")).toBe("الرياض، السعودية (حضوري)");
  expect(placeName("Dubai; Jeddah (hybrid)", "ar")).toBe("دبي؛ جدة (هجين)");
  // The same table the filters match places with: what matches "Riyadh" is what shows as الرياض.
  expect(placeName("Riyadh", "ar")).toBe(arabicPlace("riyadh")!);
});

test("an unknown place and an Arabic name stay as written, and a city named again as its region is said once", () => {
  expect(placeName("Berlin, Germany", "ar")).toBe("Berlin, Germany");
  expect(placeName("Riyadh Office, Saudi Arabia", "ar")).toBe("Riyadh Office، السعودية");
  expect(placeName("الرياض", "ar")).toBe("الرياض");
  expect(placeName("Riyadh, Saudi Arabia", "en")).toBe("Riyadh, Saudi Arabia");
  // LinkedIn names the region after the city, and for the capital they are one word.
  expect(placeName("Riyadh, Riyadh, Saudi Arabia", "en")).toBe("Riyadh, Saudi Arabia");
  expect(placeName("Riyadh, Riyadh, Saudi Arabia", "ar")).toBe("الرياض، السعودية");
  expect(placeName("Riyadh, Olaya Street", "ar")).toBe("الرياض، Olaya Street");
});

test("places join with the language's own comma", () => {
  expect(joinPlaces(["الرياض", "عن بُعد"], "ar")).toBe("الرياض، عن بُعد");
  expect(joinPlaces(["Riyadh", "Remote"], "en")).toBe("Riyadh, Remote");
});
