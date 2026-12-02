// Place names in the page's language: known Saudi cities read in Arabic under ar; anything else stays as written.
import { expect, test } from "bun:test";
import { joinPlaces, placeName } from "../src/lib/places.ts";

test("known cities and the country read in Arabic on an Arabic page", () => {
  expect(placeName("Riyadh", "ar")).toBe("الرياض");
  expect(placeName("Riyadh, Saudi Arabia", "ar")).toBe("الرياض، السعودية");
  expect(placeName("Al-Khobar", "ar")).toBe("الخبر");
  expect(placeName("  JEDDAH ", "ar")).toBe("جدة");
});

test("an unknown place and an Arabic name stay as written, and a city named again as its region is said once", () => {
  expect(placeName("Dubai", "ar")).toBe("Dubai");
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
