// Measures every role-token pair in src/styles/tokens.css with WCAG 2 contrast, in both themes.
// `bun scripts/contrast.ts` prints the table as Markdown and exits 1 when a pair misses its threshold.
import { readFileSync } from "node:fs";
import { join } from "node:path";

export const TOKENS_CSS = join(import.meta.dir, "..", "src", "styles", "tokens.css");

type Rgba = { r: number; g: number; b: number; a: number };
export type Theme = "light" | "dark";
export type Pair = { fg: string; bg: string; min: 3 | 4.5; over?: string };
export type Row = Pair & { theme: Theme; ratio: number; pass: boolean };

const TEXT_BGS = ["bg", "surface", "surface-raised", "surface-hover", "surface-active", "selected"];
export const PAIRS: readonly Pair[] = [
  ...TEXT_BGS.map((bg) => ({ fg: "text", bg, min: 4.5 as const })),
  ...TEXT_BGS.map((bg) => ({ fg: "text-muted", bg, min: 4.5 as const })),
  ...[...TEXT_BGS, "accent-soft"].map((bg) => ({ fg: "accent-text", bg, min: 4.5 as const })),
  { fg: "on-accent", bg: "accent-solid", min: 4.5 },
  ...["text", "text-muted", "accent-text"].flatMap((fg) => [
    { fg, bg: "glass", over: "bg", min: 4.5 as const },
    { fg, bg: "glass", over: "text", min: 4.5 as const },
  ]),
  ...["bg", "surface"].map((bg) => ({ fg: "border-strong", bg, min: 3 as const })),
  ...["bg", "surface", "surface-active"].map((bg) => ({ fg: "accent-solid", bg, min: 3 as const })),
  ...["bg", "text"].map((under) => ({ fg: "accent-solid", bg: "glass", over: under, min: 3 as const })),
  ...TEXT_BGS.map((bg) => ({ fg: "focus", bg, min: 3 as const })),
];

function block(css: string, head: string): string {
  const start = css.indexOf(`${head} {`);
  if (start < 0) throw new Error(`tokens.css has no "${head} {" block`);
  return css.slice(start, css.indexOf("\n}", start));
}

function decls(text: string): Map<string, string> {
  return new Map([...text.matchAll(/(--[\w-]+):\s*([^;]+);/g)].map((m) => [m[1]!, m[2]!.trim()]));
}

function oklchToRgba(value: string): Rgba {
  const m = value.match(/^oklch\(\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)\s*(?:\/\s*([\d.]+))?\s*\)$/);
  if (!m) throw new Error(`not an oklch() literal: ${value}`);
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

const encode = (c: number) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);
const decode = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const clamp = (c: number) => Math.min(1, Math.max(0, c));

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

export function toHex(c: Rgba): string {
  return "#" + [c.r, c.g, c.b].map((v) => Math.round(encode(clamp(v)) * 255).toString(16).padStart(2, "0")).join("");
}

export function loadThemes(css: string): { primitives: Map<string, Rgba>; roles: Record<Theme, Map<string, Rgba>> } {
  const primitives = new Map([...decls(block(css, ":root"))].filter(([, v]) => v.startsWith("oklch(")).map(([k, v]) => [k, oklchToRgba(v)]));
  const resolve = (map: Map<string, string>) =>
    new Map(
      [...map]
        .filter(([k]) => k.startsWith("--color-") && !k.endsWith("*"))
        .map(([k, v]) => {
          const ref = v.match(/^var\((--[\w-]+)\)$/)?.[1];
          const rgba = ref ? primitives.get(ref) : undefined;
          if (!rgba) throw new Error(`${k} must point at a primitive with var(), got ${v}`);
          return [k.slice("--color-".length), rgba];
        }),
    );
  const light = resolve(decls(block(css, "@theme")));
  const dark = new Map([...light, ...resolve(decls(block(css, '[data-theme="dark"]')))]);
  return { primitives, roles: { light, dark } };
}

export function measure(css: string): { rows: Row[]; outOfGamut: string[] } {
  const { primitives, roles } = loadThemes(css);
  const rows = (["light", "dark"] as const).flatMap((theme) =>
    PAIRS.map((pair) => {
      const get = (name: string) => {
        const c = roles[theme].get(name);
        if (!c) throw new Error(`no --color-${name} in the ${theme} theme`);
        return c;
      };
      const bg = pair.over ? over(get(pair.bg), get(pair.over)) : get(pair.bg);
      const value = ratio(get(pair.fg), bg);
      return { ...pair, theme, ratio: value, pass: value >= pair.min };
    }),
  );
  const eps = 1e-4;
  const outOfGamut = [...primitives]
    .filter(([, c]) => [c.r, c.g, c.b].some((v) => v < -eps || v > 1 + eps))
    .map(([k]) => k);
  return { rows, outOfGamut };
}

export function table(rows: Row[]): string {
  const lines = ["| Theme | Foreground | Background | Ratio | Needs | |", "|---|---|---|---|---|---|"];
  for (const r of rows) {
    const bg = r.over ? `${r.bg} over ${r.over}` : r.bg;
    lines.push(`| ${r.theme} | ${r.fg} | ${bg} | ${r.ratio.toFixed(2)} | ${r.min} | ${r.pass ? "pass" : "FAIL"} |`);
  }
  return lines.join("\n");
}

if (import.meta.main) {
  const { rows, outOfGamut } = measure(readFileSync(TOKENS_CSS, "utf8"));
  console.log(table(rows));
  const failed = rows.filter((r) => !r.pass);
  console.log(`\ncontrast: ${rows.length} pairs, ${failed.length} below threshold, ${outOfGamut.length} primitives outside sRGB`);
  if (outOfGamut.length) console.log(`outside sRGB: ${outOfGamut.join(", ")}`);
  process.exit(failed.length || outOfGamut.length ? 1 : 0);
}
