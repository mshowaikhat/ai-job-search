// The scenery's maths: what a frame may and may not contain, whatever the scene looks like.
import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { Art } from "../src/art/Art.tsx";
import { INKS, paint, renderScene, type Frame, type Rect, type SceneParams } from "../src/art/scene.ts";
import { SCENES } from "../src/art/scenes.ts";

const CELL = 2;
const BAR = 56;
const TEXT: Rect = { x: 500, y: 300, width: 220, height: 90 };
const base = (over: Partial<SceneParams> = {}): SceneParams => ({ scene: "inbox", width: 960, height: 540, cell: CELL, focalX: 800, openWidth: 200, rtl: false, night: false, clear: [], barHeight: BAR, ...over });
const inked = (f: Frame) => f.cells.reduce((sum, c) => sum + (c ? 1 : 0), 0);
// Cells whose centre lies inside the rectangle, in CSS pixels.
const inkedIn = (f: Frame, r: Rect) => {
  let count = 0;
  for (let y = 0; y < f.rows; y++) for (let x = 0; x < f.cols; x++) {
    const X = (x + 0.5) * CELL, Y = (y + 0.5) * CELL;
    if (X > r.x && X < r.x + r.width && Y > r.y && Y < r.y + r.height && f.cells[y * f.cols + x]) count++;
  }
  return count;
};
const differing = (a: Frame, b: Frame) => a.cells.reduce((sum, c, i) => sum + (c === b.cells[i] ? 0 : 1), 0);

describe("art", () => {
  for (const scene of SCENES) {
    for (const night of [false, true]) {
      const name = `${scene} ${night ? "night" : "day"}`;
      const frame = renderScene(base({ scene, night, clear: [TEXT] }));

      test(`${name} is the same frame every time`, () => {
        expect(renderScene(base({ scene, night, clear: [TEXT] })).cells).toEqual(frame.cells);
      });

      test(`${name} leaves the bar and the marked text clear`, () => {
        expect(frame.cols * frame.rows).toBe(frame.cells.length);
        expect(inkedIn(frame, { x: 0, y: 0, width: 960, height: BAR })).toBe(0);
        expect(inkedIn(frame, TEXT)).toBe(0);
        expect(inkedIn(renderScene(base({ scene, night })), TEXT)).toBeGreaterThan(0);
      });

      test(`${name} is a drawing on paper, not a wallpaper`, () => {
        const share = inked(renderScene(base({ scene, night }))) / frame.cells.length;
        expect(share).toBeGreaterThan(0.02);
        expect(share).toBeLessThan(0.3);
      });

      test(`${name} is mirrored in a right-to-left page`, () => {
        const mirrored = renderScene(base({ scene, night, rtl: true, focalX: 960 - 800, clear: [{ ...TEXT, x: 960 - TEXT.x - TEXT.width }] }));
        const flipped = new Uint8Array(mirrored.cells.length);
        for (let y = 0; y < mirrored.rows; y++) for (let x = 0; x < mirrored.cols; x++) flipped[y * mirrored.cols + x] = mirrored.cells[y * mirrored.cols + mirrored.cols - 1 - x]!;
        expect(flipped).toEqual(new Uint8Array(frame.cells));
      });

      test(`${name} puts its light at the focal point`, () => {
        const sun = INKS.indexOf("sun") + 1;
        const at = (focalX: number) => {
          const f = renderScene(base({ scene, night, focalX })), xs: number[] = [];
          f.cells.forEach((c, i) => c === sun && i < f.cols * (f.rows / 2) && xs.push((i % f.cols) * CELL));
          return xs.reduce((a, b) => a + b, 0) / xs.length;
        };
        expect(Math.abs(at(800) - 800)).toBeLessThan(24);
        expect(Math.abs(at(300) - 300)).toBeLessThan(24);
      });
    }
  }

  test("the four scenes are four different places", () => {
    const frames = SCENES.map((scene) => renderScene(base({ scene })));
    for (let a = 0; a < frames.length; a++) for (let b = a + 1; b < frames.length; b++) {
      expect(differing(frames[a]!, frames[b]!) / frames[a]!.cells.length).toBeGreaterThan(0.08);
    }
  });

  test("night differs from day, and only night has stars", () => {
    const star = INKS.indexOf("star") + 1;
    for (const scene of SCENES) {
      expect(renderScene(base({ scene })).cells.includes(star)).toBe(false);
      expect(renderScene(base({ scene, night: true })).cells.includes(star)).toBe(true);
    }
  });

  test("paint gives each inked cell its ink and leaves paper transparent", () => {
    const frame: Frame = { cols: 3, rows: 1, cells: new Uint8Array([0, 1, INKS.length]) };
    const inks = INKS.map((_, i) => [i + 1, i + 2, i + 3] as const);
    expect([...paint(frame, inks)]).toEqual([0, 0, 0, 0, 1, 2, 3, 255, INKS.length, INKS.length + 1, INKS.length + 2, 255]);
  });

  test("without a canvas to draw on, the component is one hidden canvas and nothing else", () => {
    expect(renderToStaticMarkup(createElement(Art, { scene: "tracker" }))).toBe('<canvas class="art" aria-hidden="true"></canvas>');
  });
});
