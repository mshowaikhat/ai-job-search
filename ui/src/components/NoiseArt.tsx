import { useEffect, useRef } from "react";

// Lightest to heaviest. A space leaves a cell empty.
const RAMP = " .:-=+*#%@";
// One character per cell, so the field is a grid whatever the font.
const CELL = { width: 7, height: 13, font: 11 };
// The peaks reach `*`, as on the board, and no heavier.
const PEAK = RAMP.indexOf("*");

// How far the ink reaches from its corner, as a share of the field's width and of its height.
const REACH = 0.4;
const ACROSS = 1.6;
// Rows over which the ink comes in under its top edge, eased, and how many rows each column's start may sit lower than
// its neighbour's, so the field has no hard, straight line of its own (taste review: a hard top edge).
const RAMP_IN = 6;
const RAGGED = 3;

// How much ink a cell gets, 0 to 1: a dense field in the top inline-end corner, just under the bar, thinning smoothly
// to nothing by REACH of the way across and down. The fade carries the shape; a fine, low wave only keeps it from
// reading as a flat gradient, so it reads as one deliberate texture and never as scattered specks (taste review: the
// earlier slow wave left ragged patches that read as debris). `x` and `y` are in cells, `w` and `h` the field's size in
// cells, `top` the first row that may take ink (rows above it stay clear of the floating bar).
export function inkAt(x: number, y: number, w: number, h: number, rtl: boolean, top = 0): number {
  if (y < top) return 0;
  const wave = 0.5 + 0.3 * Math.sin(x * 0.21 + Math.sin(y * 0.17) * 1.8) + 0.2 * Math.sin(y * 0.29 - x * 0.11);
  // Across, gone by REACH of the width; down, gone by REACH of the whole field's height counted from its top, so the
  // rows the bar keeps clear come out of the reach rather than pushing the ink further down the page. A row and a half
  // less, so the last glyph's own height, nudged down by placeAt, stays above the line too.
  const down = REACH * h - top - 1.5;
  if (down <= 0) return 0;
  // Across, it reaches no further than ACROSS times as far as it reaches down, in px, so on a wide window it stays a
  // corner rather than a long, low strip under the bar (taste review: a strip across the top read as banding).
  const across = Math.min(w * REACH, (ACROSS * down * CELL.height) / CELL.width);
  const fromCorner = Math.hypot((rtl ? x : w - x) / across, (y - top) / down);
  if (fromCorner >= 1) return 0;
  // A smoothstep from the reach's edge to the corner: flat at both ends, so the field neither stops on a step at its
  // edge nor peaks to a point in its corner.
  const t = Math.min(1, 1.6 * (1 - fromCorner));
  const near = t * t * (3 - 2 * t);
  // Feathered: each column starts a little lower than `top` by its own amount, then fades in along a smoothstep.
  const s = Math.max(0, Math.min(1, (y - top - noise(x, 31337) * RAGGED + 1) / RAMP_IN));
  const comeIn = s * s * (3 - 2 * s);
  return Math.min(0.85, (0.75 + 0.25 * wave) * near * comeIn);
}

// A fixed hash of a cell, 0 to 1, so the field is the same on every draw.
function noise(x: number, y: number): number {
  let h = (Math.imul(x, 374761393) + Math.imul(y, 668265263)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 2 ** 32;
}

// The character a cell shows. Whether a cell is drawn at all is dithered by its ink: nearly every cell in the corner,
// fewer and fewer toward the edge, so the field thins out by count and never ends on a line. A drawn cell takes the ink
// quantised to the ramp with a little per-cell noise, so neighbours of nearly the same ink do not all round to one
// character and line up as bands (taste review: "===---" runs read as bands). The two flat strokes, `-` and `=`, join
// into a rule when they sit side by side, so about half of them take the upright mark beside them on the ramp instead.
const UPRIGHT: Record<string, string> = { "-": ":", "=": "+" };
export function charAt(x: number, y: number, w: number, h: number, rtl: boolean, top = 0, open = 1): string {
  const ink = inkAt(x, y, w, h, rtl, top) * open;
  if (ink <= 0 || noise(x + 7919, 3 * y + 104729) > Math.min(0.95, 1.4 * ink)) return " ";
  const level = Math.floor(ink * (PEAK + 1) + (noise(x, y) - 0.5) * 2.4);
  const mark = RAMP[Math.max(1, Math.min(PEAK, level))]!;
  return UPRIGHT[mark] && noise(x + 4241, y + 211) < 0.5 ? UPRIGHT[mark]! : mark;
}

// Where a cell's mark is drawn, in px: the cell's centre, nudged by a fixed per-cell amount, up to a quarter cell
// across and up to DROP of a cell down (never up, so the rows kept clear of the bar stay clear), so the marks of a row
// do not sit on one baseline and read as stripes in a narrow margin.
const DROP = 0.35;
export function placeAt(x: number, y: number): [number, number] {
  return [(x + 0.5 + (noise(x + 17, y) - 0.5) * 0.5) * CELL.width, (y + 0.5 + noise(x, y + 53) * DROP) * CELL.height];
}

// What the page draws on: the field stays in the open space around it, so no card, heading or button sits on ink.
export const CONTENT = "main [data-slot=company], main [data-slot=suggestion], main ul[data-slot=skeleton], main [data-slot=skeleton], main h2, main p, main button, main a[href], main [role=status]";
// How many cells of open space the ink takes to come in beside content, so it thins toward a card's edge rather than
// stopping on it (taste review: a sliver cut hard by a card read as rendering dirt).
const SOFT = 3;
export type Box = { left: number; top: number; right: number; bottom: number };

// How much of a cell's ink is left beside content, 0 to 1: none on or right at a box, full SOFT cells away. `x` and `y`
// are the cell's centre in px.
export function openAt(x: number, y: number, boxes: readonly Box[]): number {
  let near = Infinity;
  for (const b of boxes) {
    const dx = Math.max(b.left - x, 0, x - b.right);
    const dy = Math.max(b.top - y, 0, y - b.bottom);
    near = Math.min(near, Math.hypot(dx / CELL.width, dy / CELL.height));
  }
  const t = Math.max(0, Math.min(1, (near - 1.5) / SOFT));
  return t * t * (3 - 2 * t);
}

// The page's backdrop on Companies, in every state: a field of characters in the muted grey, drawn once for the page's
// size, theme and content (never per frame), behind the content and only in the open space around it, heaviest in the
// top inline-end corner and gone by 40% of the width and height. Still, so reduced motion needs nothing of it. The ink
// keeps clear of a bar floating at the top by the bar's own height.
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
        const left = el.getBoundingClientRect().left;
        const boxes = [...document.querySelectorAll(CONTENT)]
          .map((c) => c.getBoundingClientRect())
          .filter((r) => r.width && r.height)
          .map((r) => ({ left: r.left - left, right: r.right - left, top: r.top - at, bottom: r.bottom - at }));
        for (let y = 0; y < rows; y++) {
          for (let x = 0; x < cols; x++) {
            const [px, py] = placeAt(x, y);
            const char = charAt(x, y, cols, rows, rtl, top, openAt(px, py, boxes));
            if (char !== " ") ctx.fillText(char, px, py);
          }
        }
      });
    };
    // A new size redraws the field, so the glyphs are never stretched; content arriving or changing (the cards load
    // after the page, a card's button comes and goes) moves where the open space is.
    const resized = new ResizeObserver(draw);
    resized.observe(el);
    const main = document.querySelector("main");
    if (main) resized.observe(main);
    const changed = new MutationObserver(draw);
    if (main) changed.observe(main, { childList: true, subtree: true });
    // Drawn first in whatever font is ready, then again once the page's own font has loaded.
    void document.fonts.ready.then(draw);
    // A new theme or language repaints it in the new grey, or from the other corner.
    const switched = new MutationObserver(draw);
    switched.observe(document.documentElement, { attributeFilter: ["data-theme", "dir"] });
    return () => {
      cancelAnimationFrame(frame);
      resized.disconnect();
      changed.disconnect();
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
