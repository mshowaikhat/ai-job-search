// Measures every role-token pair in src/styles/tokens.css with WCAG 2 contrast, in both themes.
// `bun scripts/contrast.ts` prints the table as Markdown and exits 1 when a pair misses its threshold.
import { readFileSync } from "node:fs";
import { join } from "node:path";

export const TOKENS_CSS = join(import.meta.dir, "..", "src", "styles", "tokens.css");

type Rgba = { r: number; g: number; b: number; a: number };
export type Theme = "light" | "dark";
// `on` lists what the foreground sits on, top layer first; translucent layers are blended down to the last, solid one.
export type Pair = { fg: string; on: readonly string[]; min: 3 | 4.5 };
export type Row = Pair & { theme: Theme; ratio: number; pass: boolean };

const SOLID = ["bg", "surface", "surface-raised"];
const STATUS = ["save", "attention", "skip", "danger"];
const text = (fg: string, ...grounds: string[][]): Pair[] => grounds.map((on) => ({ fg, on, min: 4.5 }));
const edge = (fg: string, ...grounds: string[][]): Pair[] => grounds.map((on) => ({ fg, on, min: 3 }));
const solids = SOLID.map((bg) => [bg]);
// The bars float over the page ground and over list surfaces.
const glass = [["glass", "bg"], ["glass", "surface"]];
const lens = glass.map((g) => ["lens", ...g]);

export const PAIRS: readonly Pair[] = [
  // Hover tints are translucent, so they are measured over what they sit on: the page, a card, the bar.
  ...["text", "text-muted"].flatMap((fg) => text(fg, ...solids, ["fill"], ["fill-hover", "bg"], ["fill-hover", "surface"], ["accent-soft"], ["accent-soft-hover", "bg"], ["accent-soft-hover", ...glass[0]!], ["hover", "bg"], ["hover", "surface"], ...glass, ["hover", ...glass[0]!])),
  // Accent words: links, the plain action (also under its hover tint), the tinted row action, the current tab.
  ...text("accent-text", ...solids, ["accent-soft"], ["hover", "bg"], ["hover", "surface"], ...lens),
  ...text("text", ...lens, ["lens", "fill"]),
  ...["text", "text-muted"].flatMap((fg) => text(fg, ["glass-sheet", "scrim", "bg"], ["fill", "glass-sheet", "scrim", "bg"])),
  ...text("on-accent", ["accent-solid"], ["accent-hover"]),
  // A switch's knob against its track: off, the muted knob on the fill track; on, the page-colour knob on the accent.
  ...edge("text-muted", ["fill"]),
  ...edge("on-accent", ["accent-solid"]),
  ...STATUS.flatMap((s) => text(`${s}-text`, [`${s}-soft`], ...solids)),
  // A failed check in the bar, and each source's state in the glass popover that lists them.
  ...["danger-text", "save-text", "accent-text"].flatMap((fg) => text(fg, ...glass)),
  // A gap's warning word on the selected row's fill and under a row's hover tint.
  ...["save-text", "attention-text"].flatMap((fg) => text(fg, ["fill"], ["hover", "surface"])),
  // The band icons (C3): beside a list row on the page, under its hover tint, on the selected row's fill, and on the
  // job pane's card and its hover.
  ...["band-strong", "band-worth", "band-weak"].flatMap((fg) => edge(fg, ["bg"], ["hover", "bg"], ["fill"], ["surface"], ["hover", "surface"])),
  ...["border-strong", "focus"].flatMap((fg) => edge(fg, ...solids)),
  ...edge("focus", ...glass, ...lens),
  ...edge("accent-solid", ["bg"], ["surface"]),
  ...STATUS.flatMap((s) => edge(`${s}-solid`, ["surface"])),
  // The blue new dot: on the page beside a list row, under a row's hover tint, on the selected row's fill, and on
  // the job pane's card and its hover.
  ...edge("new", ["bg"], ["hover", "bg"], ["fill"], ["surface"], ["hover", "surface"]),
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
      const bg = pair.on.map(get).reduceRight((under, top) => over(top, under));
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

// The accent is black and white: every accent role, in both themes, must point at a grey (OKLCH chroma under 0.01),
// so a blue (or any hue) cannot come back as the accent.
export const ACCENT_ROLES = ["accent-solid", "accent-hover", "accent-text", "accent-soft", "accent-soft-hover", "on-accent", "focus"];
const MAX_ACCENT_CHROMA = 0.01;

export function chromaticAccents(css: string): string[] {
  const chroma = new Map(
    [...decls(block(css, ":root"))].flatMap(([k, v]) => {
      const m = v.match(/^oklch\(\s*[\d.]+\s+([\d.]+)/);
      return m ? [[k, Number(m[1])] as const] : [];
    }),
  );
  return (["@theme", '[data-theme="dark"]'] as const).flatMap((head) =>
    [...decls(block(css, head))]
      .filter(([k]) => ACCENT_ROLES.includes(k.slice("--color-".length)))
      .flatMap(([k, v]) => {
        const c = chroma.get(v.match(/^var\((--[\w-]+)\)$/)?.[1] ?? "");
        return c !== undefined && c < MAX_ACCENT_CHROMA ? [] : [`${head} ${k}: ${v} (chroma ${c ?? "unknown"})`];
      }),
  );
}

export function table(rows: Row[]): string {
  const lines = ["| Theme | Foreground | Background | Ratio | Needs | |", "|---|---|---|---|---|---|"];
  for (const r of rows) {
    lines.push(`| ${r.theme} | ${r.fg} | ${r.on.join(" over ")} | ${r.ratio.toFixed(2)} | ${r.min} | ${r.pass ? "pass" : "FAIL"} |`);
  }
  return lines.join("\n");
}

if (import.meta.main) {
  const css = readFileSync(TOKENS_CSS, "utf8");
  const { rows, outOfGamut } = measure(css);
  const hued = chromaticAccents(css);
  console.log(table(rows));
  const failed = rows.filter((r) => !r.pass);
  console.log(`\ncontrast: ${rows.length} pairs, ${failed.length} below threshold, ${outOfGamut.length} primitives outside sRGB`);
  if (outOfGamut.length) console.log(`outside sRGB: ${outOfGamut.join(", ")}`);
  console.log(`accent: ${hued.length ? `FAIL, not achromatic: ${hued.join("; ")}` : `${ACCENT_ROLES.length} roles achromatic in both themes`}`);
  process.exit(failed.length || outOfGamut.length || hued.length ? 1 : 0);
}
