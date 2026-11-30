import { describe, expect, test } from "bun:test";
import { inkAt } from "../src/components/NoiseArt.tsx";

const [W, H] = [200, 70];
// The mean ink of a block of cells, so one wave crest does not decide the result.
const mean = (x0: number, y0: number, rtl: boolean) => {
  let sum = 0;
  for (let y = y0; y < y0 + 10; y++) for (let x = x0; x < x0 + 20; x++) sum += inkAt(x, y, W, H, rtl);
  return sum / 200;
};
const [START, END] = [0, W - 20];

describe("noise art", () => {
  test("is heaviest at the top inline-end corner and empty at the far corner", () => {
    expect(mean(END, 0, false)).toBeGreaterThan(2 * mean(W / 2, H / 2, false));
    expect(mean(END, 0, false)).toBeGreaterThan(2 * mean(START, 0, false));
    expect(inkAt(0, H, W, H, false)).toBe(0);
  });

  test("mirrors to the top-left in Arabic", () => {
    expect(mean(START, 0, true)).toBeGreaterThan(2 * mean(END, 0, true));
    expect(inkAt(W, H, W, H, true)).toBe(0);
  });

  test("stays inside the ramp", () => {
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) expect(inkAt(x, y, W, H, false)).toBeLessThan(1);
  });
});
