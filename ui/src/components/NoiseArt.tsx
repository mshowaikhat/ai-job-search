import { useEffect, useRef } from "react";

// Lightest to heaviest. A space leaves a cell empty.
const RAMP = " .:-=+*#%@";
// One character per cell, so the field is a grid whatever the font.
const CELL = { width: 7, height: 13, font: 11 };
// The peaks reach `*`, as on the board, and no heavier.
const PEAK = RAMP.indexOf("*");

// How far the ink reaches from its corner, as a share of the field's width and of its height.
const REACH = 0.4;
// Rows over which the ink comes in under its top edge, eased, and how many rows each column's start may sit lower than
// its neighbour's, so the field has no hard, straight line of its own (taste review: a hard top edge).
const RAMP_IN = 8;
const RAGGED = 3;

// How much ink a cell gets, 0 to 1: a slow wave field, strongest just under the top inline-end corner and gone by
// REACH of the way across and down, so it reads as a fade from the corner and never as a shape of its own. `x` and `y`
// are in cells, `w` and `h` the field's size in cells, `top` the first row that may take ink (rows above it stay
// clear of the floating bar).
export function inkAt(x: number, y: number, w: number, h: number, rtl: boolean, top = 0): number {
  if (y < top) return 0;
  const wave =
    0.5 +
    0.25 * Math.sin(x * 0.09 + Math.sin(y * 0.07) * 2.2) +
    0.15 * Math.sin(y * 0.13 - x * 0.04) +
    0.1 * Math.sin((x + y) * 0.05 + Math.cos(x * 0.03) * 1.5);
  // Across, gone by REACH of the width; down, gone by REACH of the whole field's height counted from its top, so the
  // rows the bar keeps clear come out of the reach rather than pushing the ink further down the page. A row and a half
  // less, so the last glyph's own height, nudged down by placeAt, stays above the line too.
  const down = REACH * h - top - 1.5;
  if (down <= 0) return 0;
  const fromCorner = Math.hypot((rtl ? x : w - x) / (w * REACH), (y - top) / down);
  // Eased, so the tail thins out gradually instead of ending on a step.
  const near = Math.max(0, 1 - fromCorner) ** 1.6;
  // Feathered: each column starts a little lower than `top` by its own amount, then fades in along a smoothstep.
  const s = Math.max(0, Math.min(1, (y - top - noise(x, 31337) * RAGGED + 1) / RAMP_IN));
  const comeIn = s * s * (3 - 2 * s);
  return Math.min(0.7, 0.75 * (0.4 + 0.6 * wave) * near * comeIn);
}

// A fixed hash of a cell, 0 to 1, so the field is the same on every draw.
function noise(x: number, y: number): number {
  let h = (Math.imul(x, 374761393) + Math.imul(y, 668265263)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 2 ** 32;
}

// The character a cell shows: the ink quantised to the ramp with a little per-cell noise, so neighbouring cells of
// nearly the same ink do not all round to one character and line up as bands. Some cells stay empty, more where the
// ink is thin, so a row of `-` and `=` never joins into a ruled line (taste review: "===---" runs read as bands).
export function charAt(x: number, y: number, w: number, h: number, rtl: boolean, top = 0): string {
  const ink = inkAt(x, y, w, h, rtl, top);
  if (ink <= 0 || noise(x + 7919, 3 * y + 104729) > 0.5 + 0.4 * ink) return " ";
  const level = Math.floor(ink * RAMP.length + (noise(x, y) - 0.5) * 2.2);
  return RAMP[Math.max(0, Math.min(PEAK, level))]!;
}

// Where a cell's mark is drawn, in px: the cell's centre, nudged by a fixed per-cell amount, up to a quarter cell
// across and up to DROP of a cell down (never up, so the rows kept clear of the bar stay clear), so the marks of a row
// do not sit on one baseline and read as stripes in a narrow margin.
const DROP = 0.35;
export function placeAt(x: number, y: number): [number, number] {
  return [(x + 0.5 + (noise(x + 17, y) - 0.5) * 0.5) * CELL.width, (y + 0.5 + noise(x, y + 53) * DROP) * CELL.height];
}

// The page's backdrop on Companies: a field of characters in the muted grey, drawn once for the page's size and theme
// (never per frame), behind the content. Still, so reduced motion needs nothing of it. The ink keeps clear of a bar
// floating at the top by the bar's own height.
export function NoiseArt() {
  const canvas = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const el = canvas.current!;
    let frame = 0;
    const draw = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const { width, height, top: at } = el.getBoundingClientRect();
        const ratio = devicePixelRatio;
        el.width = Math.round(width * ratio);
        el.height = Math.round(height * ratio);
        const ctx = el.getContext("2d");
        if (!ctx) return;
        const style = getComputedStyle(el);
        ctx.scale(ratio, ratio);
        ctx.fillStyle = style.color;
        // Latin marks in both languages: the Arabic face draws `-` and `=` wide and heavy, which banded the field.
        ctx.font = `${CELL.font}px ${style.getPropertyValue("--font-sans")}`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        const rtl = document.documentElement.dir === "rtl";
        const bar = document.querySelector('nav[data-surface="bar"][data-edge="top"]')?.getBoundingClientRect();
        const clear = bar ? bar.bottom + bar.height - at : 0;
        const cols = Math.ceil(width / CELL.width);
        const rows = Math.ceil(height / CELL.height);
        const top = Math.max(0, Math.ceil(clear / CELL.height));
        el.dataset.clear = String(top * CELL.height);
        for (let y = 0; y < rows; y++) {
          for (let x = 0; x < cols; x++) {
            const char = charAt(x, y, cols, height / CELL.height, rtl, top);
            if (char !== " ") ctx.fillText(char, ...placeAt(x, y));
          }
        }
      });
    };
    // A new size redraws the field, so the glyphs are never stretched.
    const resized = new ResizeObserver(draw);
    resized.observe(el);
    // Drawn first in whatever font is ready, then again once the page's own font has loaded.
    void document.fonts.ready.then(draw);
    // A new theme or language repaints it in the new grey, or from the other corner.
    const switched = new MutationObserver(draw);
    switched.observe(document.documentElement, { attributeFilter: ["data-theme", "dir"] });
    return () => {
      cancelAnimationFrame(frame);
      resized.disconnect();
      switched.disconnect();
    };
  }, []);

  return (
    <canvas
      ref={canvas}
      aria-hidden="true"
      data-slot="noise-art"
      className="noise-art pointer-events-none absolute inset-x-0 top-0 -z-1 h-[min(100lvh,60rem)] w-full text-text-muted forced-colors:hidden"
    />
  );
}
