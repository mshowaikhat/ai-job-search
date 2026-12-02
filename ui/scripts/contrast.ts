// Measures the token pairs the UI puts together, with WCAG 2 contrast, in both themes and both modes.
// `bun scripts/contrast.ts` prints the table as Markdown and exits 1 when a pair misses its threshold.
import { readFileSync } from "node:fs";
import { join } from "node:path";

export const TOKENS_CSS = join(import.meta.dir, "..", "src", "styles", "tokens.css");

type Rgba = { r: number; g: number; b: number; a: number };
export const LOOKS = ["neutral light", "neutral dark", "linen light", "linen dark"] as const;
export type Look = (typeof LOOKS)[number];
// `on` lists what the foreground sits on, top layer first; translucent layers are blended down to the last, solid one.
// `alpha` is the foreground's own opacity where the UI dims it.
export type Pair = { fg: string; on: readonly string[]; min: 3 | 4.5; alpha?: number };
export type Row = Pair & { look: Look; ratio: number; pass: boolean };

const text = (fg: string, ...grounds: string[][]): Pair[] => grounds.map((on) => ({ fg, on, min: 4.5 }));
const mark = (fg: string, ...grounds: string[][]): Pair[] => grounds.map((on) => ({ fg, on, min: 3 }));
const SURFACES = [["bg"], ["card"], ["popover"]];
// A hovered row or button, and a highlighted menu item.
const TINTED = [["fill", "card"], ["fill", "bg"], ["fill-2", "popover"], ["fill-2", "card"]];

export const PAIRS: readonly Pair[] = [
  ...["fg", "fg-2", "muted"].flatMap((fg) => text(fg, ...SURFACES, ...TINTED)),
  // The open row, the primary button, the toast and the tooltip: ink with the page colour on it, and its dimmed
  // second line.
  ...text("on-primary", ["primary"], ["fill-on-primary", "primary"]),
  { fg: "on-primary", on: ["primary"], min: 4.5, alpha: 0.72 },
  // An error's words, and the unread count in the bar.
  ...text("danger", ["bg"], ["card"], ["popover"]),
  ...text("accent-text", ["bg"], ["fill", "bg"]),
  // Marks: the unread dot, the quiet icons and fit marks, the switch's knob on its track.
  ...mark("accent", ["card"], ["fill", "card"]),
  ...mark("faint", ["card"], ["fill", "card"], ["popover"]),
  ...mark("muted", ["fill", "card"]),
  ...mark("on-primary", ["primary"]),
  // A control's edge where it is the only cue (a field, a select, an empty checkbox, a switch that is off): against
  // the surface around it and the fill inside it.
  ...mark("edge", ...SURFACES, ["fill", "card"], ["fill", "bg"]),
  // The fit marks in their band colour: on a row, a hovered row and the job pane, and on the open (ink) row, where
  // the middle band is dimmed with its word.
  ...["fit-strong", "fit-good", "fit-moderate"].flatMap((fg) => mark(fg, ["card"], ["fill", "card"])),
  ...mark("fit-strong-on-primary", ["primary"]),
  ...mark("fit-good-on-primary", ["primary"]),
  { fg: "fit-moderate-on-primary", on: ["primary"], min: 3, alpha: 0.72 },
];

function block(css: string, look: Look): string {
  const [theme, mode] = look.split(" ");
  const head = `html[data-theme="${theme}"][data-mode="${mode}"] {`;
  const start = css.indexOf(head);
  if (start < 0) throw new Error(`tokens.css has no "${head}" block`);
  return css.slice(start, css.indexOf("\n}", start));
}

const decode = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const encode = (c: number) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);
const clamp = (c: number) => Math.min(1, Math.max(0, c));

// A colour literal as linear RGB: #rgb, #rrggbb, rgb(r g b / a) or oklch(l c h / a).
export function parseColor(value: string): Rgba {
  const hex = value.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i)?.[1];
  if (hex) {
    const full = hex.length === 3 ? [...hex].map((c) => c + c).join("") : hex;
    const [r, g, b] = [0, 2, 4].map((i) => decode(parseInt(full.slice(i, i + 2), 16) / 255)) as [number, number, number];
    return { r, g, b, a: 1 };
  }
  const rgb = value.match(/^rgb\(\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)\s*(?:\/\s*([\d.]+))?\s*\)$/);
  if (rgb) return { r: decode(Number(rgb[1]) / 255), g: decode(Number(rgb[2]) / 255), b: decode(Number(rgb[3]) / 255), a: rgb[4] === undefined ? 1 : Number(rgb[4]) };
  const m = value.match(/^oklch\(\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)\s*(?:\/\s*([\d.]+))?\s*\)$/);
  if (!m) throw new Error(`not a colour this script reads: ${value}`);
  const [L, C, H, A] = [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])];
  const a = C * Math.cos((H * Math.PI) / 180);
  const b = C * Math.sin((H * Math.PI) / 180);
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const mm = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return {
    r: 4.0767416621 * l - 3.3077115913 * mm + 0.2309699292 * s,
    g: -1.2684380046 * l + 2.6097574011 * mm - 0.3413193965 * s,
    b: -0.0041960863 * l - 0.7034186147 * mm + 1.707614701 * s,
    a: A,
  };
}

// Browsers blend translucent layers in gamma-encoded sRGB.
function over(top: Rgba, under: Rgba): Rgba {
  const mix = (t: number, u: number) => decode(encode(clamp(t)) * top.a + encode(clamp(u)) * (1 - top.a));
  return { r: mix(top.r, under.r), g: mix(top.g, under.g), b: mix(top.b, under.b), a: 1 };
}

const luminance = (c: Rgba) => 0.2126 * clamp(c.r) + 0.7152 * clamp(c.g) + 0.0722 * clamp(c.b);

export function ratio(fg: Rgba, bg: Rgba): number {
  const [hi, lo] = [luminance(fg), luminance(bg)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

export function loadLook(css: string, look: Look): Map<string, Rgba> {
  const colours = new Map<string, Rgba>();
  for (const m of block(css, look).matchAll(/--([\w-]+):\s*([^;]+);/g)) {
    const value = m[2]!.trim();
    if (/^(?:#|rgb\(|oklch\()/.test(value) && !value.includes(",")) colours.set(m[1]!, parseColor(value));
  }
  return colours;
}

export function measure(css: string): Row[] {
  return LOOKS.flatMap((look) => {
    const colours = loadLook(css, look);
    const get = (name: string) => {
      const c = colours.get(name);
      if (!c) throw new Error(`no --${name} in ${look}`);
      return c;
    };
    return PAIRS.map((pair) => {
      const bg = pair.on.map(get).reduceRight((under, top) => over(top, under));
      const ink = get(pair.fg);
      const value = ratio(over({ ...ink, a: ink.a * (pair.alpha ?? 1) }, bg), bg);
      return { ...pair, look, ratio: value, pass: value >= pair.min };
    });
  });
}

export function table(rows: Row[]): string {
  const lines = ["| Look | Foreground | Background | Ratio | Needs | |", "|---|---|---|---|---|---|"];
  for (const r of rows) {
    lines.push(`| ${r.look} | ${r.fg}${r.alpha ? ` at ${r.alpha}` : ""} | ${r.on.join(" over ")} | ${r.ratio.toFixed(2)} | ${r.min} | ${r.pass ? "pass" : "FAIL"} |`);
  }
  return lines.join("\n");
}

if (import.meta.main) {
  const rows = measure(readFileSync(TOKENS_CSS, "utf8"));
  const failed = rows.filter((r) => !r.pass);
  console.log(table(process.argv.includes("--all") ? rows : failed));
  console.log(`\ncontrast: ${rows.length} pairs, ${failed.length} below threshold`);
  process.exit(failed.length ? 1 : 0);
}
