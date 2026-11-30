import { useEffect, useRef } from "react";

// Lightest to heaviest. A space leaves a cell empty.
const RAMP = " .:-=+*#%@";
// One character per cell, so the field is a grid whatever the font.
const CELL = { width: 7, height: 13, font: 11 };

// How far the ink reaches from its corner, as a share of the field's width and of its height.
const REACH = 0.4;

// How much ink a cell gets, 0 to 1: a slow wave field, strongest at the top inline-end corner and gone by REACH of the
// way across and down, so it reads as a fade from the corner and never as a shape of its own. `x` and `y` are in
// cells, `w` and `h` the field's size in cells.
export function inkAt(x: number, y: number, w: number, h: number, rtl: boolean): number {
  const wave =
    0.5 +
    0.25 * Math.sin(x * 0.09 + Math.sin(y * 0.07) * 2.2) +
    0.15 * Math.sin(y * 0.13 - x * 0.04) +
    0.1 * Math.sin((x + y) * 0.05 + Math.cos(x * 0.03) * 1.5);
  const fromCorner = Math.hypot((rtl ? x : w - x) / w, y / h) / REACH;
  const near = Math.max(0, 1 - fromCorner);
  // The corner sets the weight and the wave only shapes it. Capped so the peaks reach `*`, as on the board, and no
  // heavier, even on a phone, where the corner is close to the title.
  return Math.min(0.69, 0.7 * (0.4 + 0.6 * wave) * near);
}

// The Companies page's backdrop: a field of characters in the muted grey, drawn once for the page's size and theme
// (never per frame), behind the content. Still, so reduced motion needs nothing of it.
export function NoiseArt() {
  const canvas = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const el = canvas.current!;
    let frame = 0;
    const draw = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const { width, height } = el.getBoundingClientRect();
        const ratio = devicePixelRatio;
        el.width = Math.round(width * ratio);
        el.height = Math.round(height * ratio);
        const ctx = el.getContext("2d");
        if (!ctx) return;
        const style = getComputedStyle(el);
        ctx.scale(ratio, ratio);
        ctx.fillStyle = style.color;
        ctx.font = `${CELL.font}px ${style.fontFamily}`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        const rtl = document.documentElement.dir === "rtl";
        const cols = Math.ceil(width / CELL.width);
        const rows = Math.ceil(height / CELL.height);
        for (let y = 0; y < rows; y++) {
          for (let x = 0; x < cols; x++) {
            const char = RAMP[Math.min(RAMP.length - 1, Math.floor(inkAt(x, y, cols, rows, rtl) * RAMP.length))]!;
            if (char !== " ") ctx.fillText(char, (x + 0.5) * CELL.width, (y + 0.5) * CELL.height);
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
