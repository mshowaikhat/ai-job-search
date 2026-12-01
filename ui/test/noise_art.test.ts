import { describe, expect, test } from "bun:test";
import { charAt, inkAt, placeAt } from "../src/components/NoiseArt.tsx";

const [W, H] = [200, 70];
// The mean ink of a block of cells, so one wave crest does not decide the result.
const mean = (x0: number, y0: number, rtl: boolean) => {
  let sum = 0;
  for (let y = y0; y < y0 + 10; y++) for (let x = x0; x < x0 + 20; x++) sum += inkAt(x, y, W, H, rtl);
  return sum / 200;
};
const [START, END] = [0, W - 20];
// Every cell that gets any ink, as [x, y].
const inked = (rtl: boolean) => {
  const cells: [number, number][] = [];
  for (let y = 0; y <= H; y++) for (let x = 0; x <= W; x++) if (inkAt(x, y, W, H, rtl) > 0) cells.push([x, y]);
  return cells;
};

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

  test("fades out within 40% of the width and of the height from its corner", () => {
    const ltr = inked(false);
    const rtl = inked(true);
    expect(ltr.length).toBeGreaterThan(0);
    expect(rtl.length).toBeGreaterThan(0);
    // The far 60% of each axis carries no ink: no second lobe down the page or across it.
    for (const [x, y] of ltr) {
      expect(x).toBeGreaterThan(0.6 * W);
      expect(y).toBeLessThan(0.4 * H);
    }
    for (const [x, y] of rtl) {
      expect(x).toBeLessThan(0.4 * W);
      expect(y).toBeLessThan(0.4 * H);
    }
  });

  test("stays inside the ramp", () => {
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) expect(inkAt(x, y, W, H, false)).toBeLessThan(1);
  });
});

// A 1440x900 page: 206 by 70 cells, the top bar ending 82px down and 66px tall, so ink starts 148px (12 rows) down.
const [PW, PH, TOP] = [206, 70, 12];
const field = (rtl: boolean) => Array.from({ length: PH }, (_, y) => Array.from({ length: PW }, (_, x) => charAt(x, y, PW, PH, rtl, TOP)).join(""));

describe("noise art under the bar", () => {
  for (const rtl of [false, true]) {
    const dir = rtl ? "Arabic" : "English";
    test(`keeps clear of the bar by the bar's height (${dir})`, () => {
      const rows = field(rtl);
      for (let y = 0; y < TOP; y++) expect(rows[y]!.trim()).toBe("");
      expect(rows.slice(TOP).some((r) => r.trim() !== "")).toBe(true);
    });

    test(`comes in softly under its top edge, with no hard line (${dir})`, () => {
      // The first inked row carries less than a third of the ink of the heaviest row below it.
      const ink = (y: number) => Array.from({ length: PW }, (_, x) => inkAt(x, y, PW, PH, rtl, TOP)).reduce((a, b) => a + b, 0);
      const heaviest = Math.max(...Array.from({ length: PH - TOP }, (_, i) => ink(TOP + i)));
      expect(ink(TOP)).toBeLessThan(heaviest / 3);
    });

    test(`breaks up into a texture instead of bands of one mark (${dir})`, () => {
      // Runs of six or more of one mark heavier than a dot ("======", "++++++") read as scan bands. Rounding the ink
      // straight to the ramp puts over 95% of the marks in such runs (measured); the per-cell noise leaves a stray one.
      const rows = field(rtl);
      const marks = rows.join("").replace(/[ .]/g, "").length;
      const banded = rows.flatMap((r) => r.match(/([^ .])\1{5,}/g) ?? []).join("").length;
      expect(banded / marks).toBeLessThan(0.03);
    });

    test(`is a dense texture in its corner that thins out toward its edge (${dir})`, () => {
      // Under the bar, past the feathered top rows, nearly every cell of the corner carries a mark; halfway along the
      // reach far fewer do (taste review: a sparse field read as scattered specks, debris rather than texture).
      const rows = field(rtl);
      const drawn = (x0: number, y0: number) => {
        let n = 0;
        for (let y = y0; y < y0 + 4; y++) for (let x = x0; x < x0 + 16; x++) if (rows[y]![rtl ? x : PW - 1 - x] !== " ") n++;
        return n / 64;
      };
      expect(drawn(0, TOP + 6)).toBeGreaterThan(0.75);
      expect(drawn(40, TOP + 6)).toBeLessThan(drawn(0, TOP + 6) * 0.75);
    });

    test(`is gone by 40% of the page's height, the rows kept clear of the bar included (${dir})`, () => {
      const rows = field(rtl);
      for (let y = Math.ceil(0.4 * PH); y < PH; y++) expect(rows[y]!.trim()).toBe("");
    });

    test(`never rules a line of horizontal strokes (${dir})`, () => {
      // "-" and "=" side by side read as one stroke, so a run of five of either, mixed, is a band (taste review:
      // "===---" runs at the field's edge).
      const rows = field(rtl);
      const marks = rows.join("").replace(/[ .]/g, "").length;
      const ruled = rows.flatMap((r) => r.match(/[-=]{5,}/g) ?? []).join("").length;
      expect(ruled / marks).toBeLessThan(0.02);
    });

    test(`is never heavier than * (${dir})`, () => {
      for (const row of field(rtl)) expect(row).not.toMatch(/[#%@]/);
    });

    test(`fades toward its edge instead of stopping on a step (${dir})`, () => {
      // Along the top inked rows, ink falls off steadily from the corner: each tenth of the reach holds no more than
      // the tenth before it, give or take the wave.
      const tenths = Array.from({ length: 8 }, (_, i) => {
        let sum = 0;
        for (let y = TOP; y < TOP + 20; y++) {
          for (let k = 0; k < 8; k++) {
            const step = i * 8 + k;
            sum += inkAt(rtl ? step : PW - 1 - step, y, PW, PH, rtl, TOP);
          }
        }
        return sum;
      });
      for (let i = 1; i < tenths.length; i++) expect(tenths[i]!).toBeLessThanOrEqual(tenths[i - 1]! * 1.15 + 0.01);
      expect(tenths.at(-1)!).toBeLessThan(tenths[0]! / 4);
    });
  }
});

describe("noise art's top edge", () => {
  for (const rtl of [false, true]) {
    const dir = rtl ? "Arabic" : "English";
    const ink = (y: number) => Array.from({ length: PW }, (_, x) => inkAt(x, y, PW, PH, rtl, TOP)).reduce((a, b) => a + b, 0);

    test(`is feathered: the ink grows row by row over its first rows, from almost none (${dir})`, () => {
      const rows = Array.from({ length: 6 }, (_, i) => ink(TOP + i));
      const heaviest = Math.max(...Array.from({ length: PH - TOP }, (_, i) => ink(TOP + i)));
      expect(rows[0]!).toBeLessThan(heaviest / 20);
      for (let i = 1; i < rows.length; i++) expect(rows[i]!).toBeGreaterThan(rows[i - 1]!);
    });

    test(`is ragged: columns start their ink on different rows, never one straight line (${dir})`, () => {
      const first = new Set<number>();
      for (let x = 0; x < PW; x++) {
        const y = Array.from({ length: PH }, (_, i) => i).find((i) => inkAt(x, i, PW, PH, rtl, TOP) > 0);
        if (y !== undefined) first.add(y);
      }
      expect(first.size).toBeGreaterThanOrEqual(3);
    });
  }

  test("draws the marks of a row off one baseline, and never above their own cell's middle", () => {
    for (let y = 0; y < 10; y++) {
      const ys = Array.from({ length: 40 }, (_, x) => placeAt(x, y)[1]);
      expect(new Set(ys.map((v) => Math.round(v))).size).toBeGreaterThan(2);
      for (const v of ys) expect(v).toBeGreaterThanOrEqual((y + 0.5) * 13);
    }
  });
});
