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
  const fromCorner = Math.hypot((rtl ? x : w - x) / (w * REACH), (y - top) / down);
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
export function charAt(x: number, y: number, w: number, h: number, rtl: boolean, top = 0): string {
  const ink = inkAt(x, y, w, h, rtl, top);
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

// Cards on the page: the field ends a cell above the first, so no card's edge cuts it (taste review: a sliver cut hard
// by the first card column read as rendering dirt).
const CARDS = "main [data-slot=suggestion], main [data-slot=company], main ul[data-slot=skeleton]";

// The page's backdrop on an empty Companies: a field of characters in the muted grey, drawn once for the page's size
// and theme (never per frame), behind the content, in the open space above the suggested cards. Still, so reduced
// motion needs nothing of it. The ink keeps clear of a bar floating at the top by the bar's own height.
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
        // The field's reach counts down from a height that ends it a cell above the first card.
        const cardTop = Math.min(...[...document.querySelectorAll(CARDS)].map((c) => c.getBoundingClientRect().top - at));
        const field = Math.min(height / CELL.height, (cardTop / CELL.height - 1) / REACH);
        for (let y = 0; y < rows; y++) {
          for (let x = 0; x < cols; x++) {
            const char = charAt(x, y, cols, field, rtl, top);
            if (char !== " ") ctx.fillText(char, ...placeAt(x, y));
          }
        }
      });
    };
    // A new size redraws the field, so the glyphs are never stretched.
    // Cards arriving below (the suggestions load after the page) move where the field must end.
    const resized = new ResizeObserver(draw);
    resized.observe(el);
    const main = document.querySelector("main");
    if (main) resized.observe(main);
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
