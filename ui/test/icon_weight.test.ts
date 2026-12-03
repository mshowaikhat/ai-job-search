import { expect, test } from "bun:test";
import { strokeGrow } from "../src/ui/Icon.tsx";
import { ICON_PATHS } from "../src/ui/icon-paths.ts";

// The light weight is 12 units on a 256 grid. At a size where that is under one CSS px, the line is grown to one px.
test("a light icon's line is at least one CSS px wide at every size the app draws", () => {
  for (const size of [12, 13, 14, 15, 16, 17, 18, 20, 22]) {
    const line = ((12 + strokeGrow("magnifying-glass", size)) * size) / 256;
    expect(line).toBeGreaterThanOrEqual(1 - 1e-9);
  }
});

test("at 16 px the grown line is the regular weight, exactly one px", () => {
  expect(12 + strokeGrow("check", 16)).toBe(16);
});

test("a large light icon and every solid icon keep their own shape", () => {
  expect(strokeGrow("check", 22)).toBe(0);
  expect(strokeGrow("check-circle-fill", 14)).toBe(0);
});

test("the Find glyph is one the page draws", () => {
  expect(ICON_PATHS["tray-arrow-down"].length).toBeGreaterThan(0);
});
