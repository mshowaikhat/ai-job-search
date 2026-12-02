// The scene maths: no DOM, no colour. A scene is a density and an ink per cell, Atkinson dithered into one ink id per
// cell. The worker, the idle fallback and the test all call renderScene.
import type { SceneName } from "./scenes.ts";

// A cell holds 0 for paper or 1 + the index of its ink in this list. art.css defines `--art-<name>` for each.
export const INKS = ["sky", "far", "mid", "near", "ground", "water", "sun", "star"] as const;
export type InkName = (typeof INKS)[number];
const [SKY, FAR, MID, NEAR, GROUND, WATER, SUN, STAR] = [1, 2, 3, 4, 5, 6, 7, 8];

export type Rect = { x: number; y: number; width: number; height: number };
// Lengths are CSS pixels in the viewport's own (physical) coordinates; `rtl` mirrors the scene around them.
export type SceneParams = {
  scene: SceneName;
  width: number;
  height: number;
  cell: number;
  focalX: number;
  // Width of the open space the focal point sits in, so the sun and its neighbours fit a narrow strip.
  openWidth?: number;
  rtl: boolean;
  night: boolean;
  clear: Rect[];
  barHeight: number;
};
export type Frame = { cols: number; rows: number; cells: Uint8Array };
export type Rgb = readonly [number, number, number];

const FADE_BELOW_BAR = 76;
const FEATHER = 28;

const fract = (x: number) => x - Math.floor(x);
const mix = (a: number, b: number, k: number) => a + (b - a) * k;
const clamp = (x: number, a: number, b: number) => Math.min(b, Math.max(a, x));
const sstep = (a: number, b: number, x: number) => {
  const k = clamp((x - a) / (b - a), 0, 1);
  return k * k * (3 - 2 * k);
};
const hash = (x: number, y: number) => {
  let px = fract(x * 0.1234), py = fract(y * 0.4562);
  const d = px * (px + 45.32) + py * (py + 45.32);
  px += d;
  py += d;
  return fract(px * py);
};
const noise = (x: number, y: number) => {
  const ix = Math.floor(x), iy = Math.floor(y);
  let fx = x - ix, fy = y - iy;
  fx = fx * fx * (3 - 2 * fx);
  fy = fy * fy * (3 - 2 * fy);
  return mix(mix(hash(ix, iy), hash(ix + 1, iy), fx), mix(hash(ix, iy + 1), hash(ix + 1, iy + 1), fx), fy);
};
const fbm = (x: number, y: number, octaves: number) => {
  let a = 0.5, s = 0;
  for (let i = 0; i < octaves; i++) {
    s += a * noise(x, y);
    x = x * 2.03 + 17;
    y = y * 2.03 + 17;
    a *= 0.5;
  }
  return s;
};
const ridged = (x: number, y: number) => {
  let a = 0.5, s = 0;
  for (let i = 0; i < 4; i++) {
    s += a * (1 - Math.abs(2 * noise(x, y) - 1));
    x = x * 2.1 + 9;
    y = y * 2.1 + 9;
    a *= 0.5;
  }
  return s;
};

// The scene is measured in units of its own height: px runs from the inline start, v runs up from the bottom.
type Geo = { cols: number; rows: number; cellsPerUnit: number; aspect: number; fx: number; span: number; sr: number; night: boolean };
// A sampler returns the density at a cell and leaves the cell's ink in `ink`.
type Sampler = (x: number, y: number, px: number, v: number) => number;
type Built = { sample: Sampler; sunV: number; starFloor: number; starRate: number };
let ink = 0;

// Haze that thins with height, a halo of clear paper around the light, and the sun's disc or the moon's crescent.
function sky(g: Geo, px: number, v: number, sunV: number, haze: number, lo: number, hi: number): number {
  const sd = Math.hypot(px - g.fx, v - sunV);
  if (sd < g.sr) {
    ink = SUN;
    if (!g.night) return 0.62 + 0.1 * sstep(g.sr * 0.6, g.sr, sd);
    return Math.hypot(px - g.fx - g.sr * 0.42, v - sunV - g.sr * 0.16) > g.sr * 0.92 ? 1.2 : 0;
  }
  ink = SKY;
  return haze * (1 - sstep(lo, hi, v)) * mix(0.08, 1, sstep(g.sr, g.sr + 0.24, sd));
}

// Crest heights and how much each crest faces the light, worked out once per column for `n` layers.
function columns(g: Geo, n: number, crest: (i: number, px: number) => number, gain: (i: number) => number) {
  const h = new Float32Array(g.cols * n), lit = new Float32Array(g.cols * n), e = 0.03;
  for (let x = 0; x < g.cols; x++) {
    const px = (x + 0.5) / g.cellsPerUnit, toSun = clamp((g.fx - px) * 5, -1, 1);
    for (let i = 0; i < n; i++) {
      h[x * n + i] = crest(i, px);
      lit[x * n + i] = clamp((-(crest(i, px + e) - crest(i, px - e)) / (2 * e)) * toSun * gain(i), -1, 1);
    }
  }
  return { h, lit };
}

// Inbox: a desert at first light. Five ranges fading into mist, four dunes with a lit and a shaded face.
function desert(g: Geo): Built {
  const RANGES = 5, DUNES = 4, n = RANGES + DUNES, sunV = 0.71;
  const peakAt = clamp(g.span * 0.42, 0.07, 0.185), peakVar = (peakAt * 0.47) ** 2, peakH = 0.135 * clamp(peakAt / 0.185, 0.6, 1);
  const crest = (i: number, px: number) => {
    if (i < RANGES) {
      const w = px + 0.06 * noise(px * 1.7 + i * 5.1, 2.3);
      let h = 0.6 - i * 0.07 + (0.15 - i * 0.015) * (ridged(w * (2.0 + i * 0.75) + i * 31.7, i * 9.1) - 0.55);
      if (i === 1) {
        const q = (px - g.fx + peakAt) ** 2;
        h += peakH * Math.exp(-q / peakVar) + 0.02 * (ridged(px * 8 + 2, 4.2) - 0.5) * Math.exp(-q / (peakVar * 4));
      }
      return h;
    }
    const k = i - RANGES, x = px * (3.6 + k * 0.8) + k * 13.3 + 0.7;
    const sharp = 1 - Math.abs(2 * noise(x, k * 4.7) - 1);
    return 0.222 - k * 0.07 + (0.07 - k * 0.006) * sharp ** 1.4 + 0.014 * Math.sin(px * (7.3 + k * 1.7) + k * 2.1);
  };
  const col = columns(g, n, crest, (i) => (i < RANGES ? 1.6 : 2.6));
  const sample: Sampler = (x, _y, px, v) => {
    let d = sky(g, px, v, sunV, 0.1, 0.5, 0.94), id = ink;
    if (id === SKY && v > 0.6) d += 0.19 * sstep(0.52, 0.68, fbm(px * 1.1 + 3.1, v * 17, 4)) * sstep(0.62, 0.72, v) * sstep(0.93, 0.8, v) * sstep(g.sr * 1.4, g.sr * 3, Math.hypot(px - g.fx, v - sunV));
    const o = x * n;
    for (let i = 0; i < RANGES; i++) {
      const h = col.h[o + i]!;
      if (v >= h) continue;
      const dark = (0.25 + i * 0.085) * (1 - 0.34 * col.lit[o + i]!), depth = h - v;
      d = mix(dark, dark * 0.14, sstep(0, 0.13 + i * 0.022, depth)) + 0.3 * sstep(0.0045, 0, depth);
      id = i < 2 ? FAR : i < 4 ? MID : NEAR;
    }
    const away = px > g.fx ? 1 : -1;
    for (let k = 0; k < DUNES; k++) {
      const h = col.h[o + RANGES + k]!;
      if (v >= h) continue;
      const depth = h - v;
      // The edge between the lit face and the slip face leans away from the light as it runs down the dune.
      const xs = clamp(Math.round(x - away * depth * 0.9 * g.cellsPerUnit), 0, g.cols - 1);
      const face = col.lit[xs * n + RANGES + k]!, base = (0.4 + k * 0.06) * (1 - 0.5 * face);
      const ripple = Math.sin(depth * 250 + 6 * noise(px * 1.8 + k * 7, 3.3)) * sstep(0.004, 0.02, depth) * sstep(0.085, 0.03, depth);
      d = mix(base, base * 0.28, sstep(0, 0.09, depth)) + 0.05 * ripple + 0.22 * sstep(0.004, 0, depth);
      id = GROUND;
    }
    ink = id;
    return d;
  };
  return { sample, sunV, starFloor: 0.46, starRate: 0.9986 };
}

// Tracker: a calm coast. A long horizon, headlands, a low sun and its broken path on the swell, a cove of sand.
function coast(g: Geo): Built {
  const hz = 0.5, sunV = hz + g.sr * 2.1, n = 3;
  const farEnd = Math.max(0.3, g.fx - 0.34), nearEnd = Math.max(0.16, g.fx - 0.8), isle = g.fx + g.sr + 0.03;
  const col = columns(g, n, (i, px) => {
    if (i === 0) return hz + Math.max(0.062 * sstep(farEnd, farEnd - 0.6, px) * (0.5 + ridged(px * 2.3 + 4, 1.7)), 0.04 * sstep(isle, isle + 0.16, px) * (0.45 + ridged(px * 3.1 + 9, 5)));
    if (i === 1) return hz - 0.014 + 0.115 * sstep(nearEnd, nearEnd - 0.5, px) * (0.45 + ridged(px * 2.9 + 12, 3.3));
    // The sand rises towards the inline end, where the open space is.
    return 0.034 + 0.15 * Math.exp(-(((g.aspect - px) / 0.42) ** 2)) + 0.05 * Math.exp(-((px / 0.5) ** 2)) + 0.005 * Math.sin(px * 11 + 1) + 0.012 * noise(px * 2.3, 8.8);
  }, () => 2);
  const sample: Sampler = (x, y, px, v) => {
    const o = x * n, shore = col.h[o + 2]!;
    if (v < shore) {
      ink = GROUND;
      const depth = shore - v;
      return mix(0.44, 0.13, sstep(0, 0.045, depth)) + 0.07 * sstep(0.6, 0.75, noise(px * 60, v * 150));
    }
    if (v >= hz) {
      const far = col.h[o]!;
      if (v < far) {
        ink = FAR;
        return mix(0.3, 0.12, sstep(0, 0.05, far - v)) * (1 - 0.3 * col.lit[o]!) + 0.25 * sstep(0.004, 0, far - v);
      }
      let d = sky(g, px, v, sunV, 0.13, hz, 0.9);
      if (ink === SKY) d += 0.2 * sstep(0.54, 0.7, fbm(px * 1.3 + 1.3, v * 30, 4)) * sstep(hz + 0.1, hz + 0.16, v) * sstep(0.88, 0.74, v) * sstep(g.sr * 1.3, g.sr * 3, Math.hypot(px - g.fx, v - sunV));
      const near = col.h[o + 1]!;
      if (v < near) {
        ink = MID;
        d = mix(0.42, 0.2, sstep(0, 0.07, near - v)) * (1 - 0.3 * col.lit[o + 1]!) + 0.25 * sstep(0.004, 0, near - v);
      }
      return d;
    }
    const near = col.h[o + 1]!;
    if (v < near && v > hz - 0.014) {
      ink = MID;
      return 0.3;
    }
    // Sea. `w` is distance in perspective: the swell crowds at the horizon and opens out towards the shore.
    const t = (hz - v) / hz, w = Math.log(t + 0.035), ph = w * 30 + 1.6 * noise(px * 1.1 + 3, w * 1.3);
    const swell = 0.5 + 0.5 * Math.sin(ph), calm = sstep(0.42, 0.62, noise((px * 1.7) / (t * 1.2 + 0.15) + 7, w * 2.3));
    let d = mix(0.32, 0.2, sstep(0, 0.7, t)) * (0.7 + 0.8 * swell * swell) * mix(0.72, 1, calm) + 0.32 * sstep(0.008, 0, t);
    ink = WATER;
    // Two arcs of foam above the sand: bare paper, each with a thin line on its seaward side.
    const up = v - shore;
    if (up < 0.06) {
      const second = up - 0.03 - 0.008 * noise(px * 7, 2.2);
      if (up < 0.011 || (second > 0 && second < 0.005)) return 0;
      if (up < 0.015 || (second >= 0.005 && second < 0.0075)) return 0.55;
      d *= 0.6;
    }
    // The light's path: short dashes on alternate rows, thick on the axis, thinning to the sides and with distance.
    const half = g.sr * (0.42 + 1.5 * t), a = Math.abs(px - g.fx - 0.01 * Math.sin(w * 7) * t) / half;
    if (a < 1.6 && t < 0.9) {
      const reach = sstep(0.9, 0.35, t) * (1 - sstep(0.25, 1.6, a));
      if (y % 2 === 0 && noise((px * 55) / (t * 2.5 + 0.35), y * 0.83) < reach * 0.72) {
        ink = SUN;
        return 0.9;
      }
      d *= mix(0.2, 1, sstep(0.4, 1.6, a));
    }
    return d;
  };
  return { sample, sunV, starFloor: hz + 0.04, starRate: 0.9985 };
}

type Butte = { c: number; w: number; top: number; skirt: number };

// Companies: sandstone country at first light. Tablelands far off, mesas and one tall butte nearer, each a block of
// soft beds that thins into mist at its foot; their long shadows and a pale dry wash on the valley floor.
function sandstone(g: Geo): Built {
  const floor = 0.3, sunV = 0.72, n = 3, { cols } = g;
  const at = clamp(g.span * 0.42, 0.075, 0.2), focalW = clamp(g.span * 0.2, 0.045, 0.075);
  const layers: Butte[][] = [[], [], []];
  for (let j = 0; j * 0.4 - 0.3 < g.aspect + 0.3; j++) layers[0]!.push({ c: -0.3 + j * 0.4 + 0.2 * hash(j, 1.3), w: 0.11 + 0.12 * hash(j, 2.9), top: 0.385 + 0.07 * hash(j, 4.1), skirt: 0.5 });
  // Every mesa is wider than it is tall: a thin one reads as a tower, not as rock.
  for (let j = 0; j * 0.46 - 0.1 < g.aspect + 0.2; j++) {
    const c = -0.1 + j * 0.46 + 0.26 * hash(j, 7.7), w = 0.04 + 0.06 * hash(j, 8.3);
    if (Math.abs(c - g.fx + at) > focalW + w + 0.2) layers[1]!.push({ c, w, top: floor + clamp(w * (1.5 + 1.3 * hash(j, 9.1)), 0.1, 0.23), skirt: 0.36 });
  }
  layers[1]!.push({ c: g.fx - at - focalW * 0.4, w: focalW, top: 0.58, skirt: 0.34 }, { c: g.fx + at * 1.9 + 0.12, w: focalW * 1.1, top: 0.47, skirt: 0.36 });
  layers[2]!.push({ c: -0.06, w: 0.3, top: 0.395, skirt: 0.4 }, { c: g.aspect + 0.1, w: 0.13, top: 0.36, skirt: 0.45 });
  // Height of one butte at px, or 0 beyond its apron. A worn, slightly tilted cap; a steep cliff that on one side
  // stops at a shoulder half way down; then a concave apron of fallen rock.
  const butteH = (b: Butte, px: number) => {
    const dx = Math.abs(px - b.c), rise = b.top - floor, talusTop = floor + rise * b.skirt;
    const cap = b.top - 0.007 * noise(px * 18, b.c * 9) + (0.012 * (hash(b.c * 3, 1.7) - 0.5) * (px - b.c)) / b.w;
    if (dx < b.w) return cap;
    const cliff = 0.004 + rise * 0.06, shoulder = hash(b.c * 31, 5.5) > 0.5 === px > b.c ? b.w * 0.4 : 0;
    let e = dx - b.w, from = cap;
    if (shoulder) {
      const ledge = talusTop + (b.top - talusTop) * 0.5 - 0.005 * noise(px * 24, b.c * 4);
      if (e < cliff) return mix(cap, ledge, sstep(0, 1, e / cliff));
      if (e < cliff + shoulder) return ledge;
      e -= cliff + shoulder;
      from = ledge;
    }
    if (e < cliff) return mix(from, talusTop, sstep(0, 1, e / cliff));
    const u = (e - cliff) / (rise * b.skirt * 1.7);
    return u < 1 ? floor + (talusTop - floor) * (1 - u) ** 1.3 : 0;
  };
  const h = new Float32Array(cols * n), talus = new Float32Array(cols * n), lit = new Float32Array(cols * n), ground = new Float32Array(cols), cast = new Float32Array(cols);
  for (let x = 0; x < cols; x++) {
    const px = (x + 0.5) / g.cellsPerUnit;
    ground[x] = floor + 0.008 * (noise(px * 2, 3) - 0.5);
    for (let i = 0; i < n; i++) {
      for (const b of layers[i]!) {
        const bh = butteH(b, px);
        if (bh <= h[x * n + i]!) continue;
        h[x * n + i] = bh;
        talus[x * n + i] = Math.min(bh, floor + (b.top - floor) * b.skirt);
        lit[x * n + i] = clamp(((px - b.c) / (b.w + 0.02)) * (g.fx > b.c ? 1 : -1), -1, 1);
      }
    }
  }
  // How far each column lies in the shadow of rock on its sunward side: swept outwards from the light.
  const sunX = clamp(Math.round(g.fx * g.cellsPerUnit), 0, cols - 1), fall = 1 / g.cellsPerUnit / 1.7;
  for (const step of [1, -1]) {
    let reach = 0;
    for (let x = sunX; x >= 0 && x < cols; x += step) {
      reach = Math.max(reach - fall, h[x * n + 1]! - floor, 0);
      cast[x] = reach;
    }
  }
  const BASE = [0.29, 0.44, 0.58], INK = [FAR, MID, NEAR];
  const sample: Sampler = (x, _y, px, v) => {
    let d = sky(g, px, v, sunV, 0.1, 0.42, 0.92), id = ink;
    if (id === SKY && v > 0.6) d += 0.19 * sstep(0.53, 0.68, fbm(px * 1.2 + 8.1, v * 22, 4)) * sstep(0.64, 0.72, v) * sstep(0.92, 0.8, v) * sstep(g.sr * 1.4, g.sr * 3, Math.hypot(px - g.fx, v - sunV));
    const o = x * n, fl = ground[x]!;
    for (let i = 0; i < n; i++) {
      const top = h[o + i]!;
      if (v >= top || v < fl - 0.012) continue;
      const shade = mix(1.3, 0.78, sstep(-0.5, 0.4, lit[o + i]!)), foot = talus[o + i]!;
      if (v > foot) {
        // Cliff: beds a little darker and a little lighter, bent slightly, and faint fluting down the face.
        const beds = 0.78 + 0.44 * noise((v + 0.004 * noise(px * 5 + i * 3, 1.1)) * 34, i + 0.5);
        d = BASE[i]! * shade * beds * (0.9 + 0.2 * noise(px * 110, i * 3.1));
      } else {
        // Apron: thins towards the valley floor, into the morning mist.
        d = BASE[i]! * shade * 0.74 * mix(1, 0.2, sstep(0, 0.1, foot - v));
      }
      d += 0.26 * sstep(0.0045, 0, top - v);
      id = INK[i]!;
    }
    if (v < fl) {
      const t = (fl - v) / fl, w = Math.log(t + 0.05);
      // Gravel flats that darken towards the viewer, with soft patches of scrub: streaks far off, broad near by.
      const scrub = sstep(0.5, 0.72, noise((px * 5) / (t * 1.6 + 0.22) + 3, w * 5.5));
      d = mix(0.09, 0.2, sstep(0.05, 1, t)) + 0.2 * scrub * mix(0.5, 1, t) + 0.12 * sstep(0.006, 0, fl - v);
      if (fl - v < 0.16 * cast[x]!) d += 0.24 * (1 - (fl - v) / (0.16 * cast[x]!));
      // A dry wash winds down the valley: a narrow ribbon of paler ground.
      const cx = g.fx + 0.03 + t * 0.3 * Math.sin(t * 4.2 + 0.6), half = 0.003 + 0.022 * t;
      d *= mix(0.25, 1, sstep(half * 0.5, half * 1.6, Math.abs(px - cx)));
      id = GROUND;
    }
    ink = id;
    return d;
  };
  return { sample, sunV, starFloor: 0.44, starRate: 0.9984 };
}

// Preferences: an oasis under a big sky. Still water, palms in silhouette and their reflections, low dunes far off.
function oasis(g: Geo): Built {
  const hz = 0.3, sunV = 0.65, U = g.cellsPerUnit, { cols, rows } = g;
  const cover = new Uint8Array(cols * rows);
  const stamp = (cx: number, cy: number, r: number) => {
    const x0 = Math.max(0, Math.floor(cx - r)), x1 = Math.min(cols - 1, Math.ceil(cx + r)), y0 = Math.max(0, Math.floor(cy - r)), y1 = Math.min(rows - 1, Math.ceil(cy + r));
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) if ((x + 0.5 - cx) ** 2 + (y + 0.5 - cy) ** 2 <= Math.max(r * r, 0.5)) cover[y * cols + x] = 1;
  };
  const line = (ax: number, ay: number, bx: number, by: number, r: number) => {
    const steps = Math.ceil(Math.hypot(bx - ax, by - ay) * 1.5) + 1;
    for (let s = 0; s <= steps; s++) stamp(mix(ax, bx, s / steps), mix(ay, by, s / steps), r);
  };
  // Cell coordinates, y down. A palm is a leaning trunk and a crown of arched fronds, each a rib with hanging leaflets.
  const palm = (px: number, baseV: number, height: number, lean: number, seed: number) => {
    const size = (height * U) / 96, bx = px * U, by = (1 - baseV) * rows, cx = bx + lean * U, cy = by - height * U;
    for (let s = 0; s <= 60; s++) {
      const t = s / 60, k = 1 - t;
      stamp(k * k * bx + 2 * k * t * (bx + lean * U * 0.15) + t * t * cx, mix(by, cy, t), mix(1.5, 0.85, t) * size);
    }
    stamp(cx, cy, 1.7 * size);
    const fronds = 11;
    for (let j = 0; j < fronds; j++) {
      const a = ((-28 + (236 * (j + 0.3 * hash(seed, j * 3.1))) / (fronds - 1)) * Math.PI) / 180;
      const len = (26 + 12 * hash(seed + 1.7, j * 5.3)) * size, ca = Math.cos(a), sa = Math.sin(a);
      const mx = cx + ca * len * 0.55, my = cy - sa * len * 0.55 - len * 0.3;
      const ex = cx + ca * len, ey = cy - sa * len + len * (0.42 + 0.3 * (1 - sa));
      const steps = Math.ceil(len * 1.4);
      for (let s = 0; s <= steps; s++) {
        const t = s / steps, k = 1 - t;
        const rx = k * k * cx + 2 * k * t * mx + t * t * ex, ry = k * k * cy + 2 * k * t * my + t * t * ey;
        stamp(rx, ry, 0.55 * size);
        if (t > 0.1 && s % 2 === 0) line(rx, ry, rx + ca * 0.25 * len * t * 0.4, ry + 0.24 * len * Math.sin(Math.PI * Math.min(1, t * 1.05)) ** 0.7, 0.3);
      }
    }
  };
  const shoreV = hz - 0.035;
  for (const [dx, height, lean] of [[-0.078, 0.235, -0.03], [-0.128, 0.16, -0.05], [-0.04, 0.13, 0.022], [0.092, 0.19, 0.04], [0.15, 0.115, 0.02]] as const) palm(g.fx + dx, shoreV + 0.012, height, lean, dx * 40);
  // Groves far along the shore: one to three small palms each, with gaps between.
  for (let j = 0; j * 0.34 < g.aspect; j++) {
    const grove = j * 0.34 + 0.2 * hash(j, 12.7), count = 1 + Math.floor(2.6 * hash(j, 5.5));
    for (let k = 0; k < count; k++) {
      const px = grove + k * 0.04 + 0.02 * hash(j, k + 0.7);
      if (Math.abs(px - g.fx) > 0.32) palm(px, hz - 0.014 + 0.014 * hash(j + k, 3.9), 0.055 + 0.07 * hash(j * 3 + k, 6.1), 0.03 * (hash(j, k + 2.2) - 0.5), j * 7 + k + 20);
    }
  }
  const col = columns(g, 3, (i, px) => {
    if (i === 0) return hz + 0.04 + 0.085 * ridged(px * 1.2 + 3, 2.2);
    if (i === 1) return hz + 0.004 + 0.04 * noise(px * 2.1 + 5, 1.4) + 0.012 * Math.sin(px * 6.1);
    return 0.05 + 0.035 * noise(px * 1.7, 9.1);
  }, () => 2.2);
  const wx = g.fx - 0.07, wy = shoreV - 0.066;
  const sample: Sampler = (x, y, px, v) => {
    if (cover[y * cols + x]) {
      ink = NEAR;
      return 1.2;
    }
    const o = x * 3;
    let d = sky(g, px, v, sunV, 0.1, hz, 0.8), id = ink;
    if (id === SKY && v > 0.5) d += 0.2 * sstep(0.54, 0.7, fbm(px * 1.2 + 4.4 + v * 1.6, v * 14, 4)) * sstep(0.5, 0.62, v) * sstep(0.95, 0.82, v) * sstep(g.sr * 1.4, g.sr * 3, Math.hypot(px - g.fx, v - sunV));
    const far = col.h[o]!, mid = col.h[o + 1]!;
    if (v < far) {
      d = mix(0.22, 0.07, sstep(0, 0.08, far - v)) * (1 - 0.4 * col.lit[o]!) + 0.22 * sstep(0.004, 0, far - v);
      id = FAR;
    }
    if (v < mid) {
      d = mix(0.3, 0.12, sstep(0, 0.05, mid - v)) * (1 - 0.45 * col.lit[o + 1]!) + 0.2 * sstep(0.004, 0, mid - v);
      id = MID;
    }
    if (v < hz - 0.02) {
      const edge = Math.hypot((px - wx) / 0.6, (v - wy) / 0.066) + 0.1 * (noise(px * 3.1, 7.7) - 0.5);
      if (edge < 1) {
        // Still water: a few long broken lines, the palms upside down and shortened, and the light's path.
        id = WATER;
        d = y % 4 === 0 && noise(px * 7 + y * 0.31, y * 0.53) > 0.52 ? 0.8 : 0.05;
        const up = clamp(Math.round((1 - (shoreV + 0.012 + (shoreV - v) * 1.9)) * rows), 0, rows - 1), wob = Math.round(Math.sin(y * 0.9) * 0.9);
        const a = Math.abs(px - g.fx) / (g.sr * 0.9);
        if (cover[up * cols + clamp(x + wob, 0, cols - 1)]) {
          id = NEAR;
          d = y % 2 === 0 ? 0.7 : 0.12;
        } else if (a < 1.5 && y % 2 === 1 && noise(px * 60, y * 0.83) < 0.62 * (1 - sstep(0.2, 1.5, a))) {
          id = SUN;
          d = 0.9;
        } else if (edge > 0.94) d = 0.4;
      } else {
        id = GROUND;
        const near = col.h[o + 2]!;
        d = 0.1 + 0.14 * sstep(0.6, 0.72, noise(px * 30, v * 160)) + 0.34 * sstep(1.09, 1, edge);
        if (v < near) d = mix(0.34, 0.14, sstep(0, 0.05, near - v)) + 0.2 * sstep(0.004, 0, near - v);
      }
    }
    ink = id;
    return d;
  };
  return { sample, sunV, starFloor: hz + 0.06, starRate: 0.9972 };
}

const BUILD: Record<SceneName, (g: Geo) => Built> = { inbox: desert, tracker: coast, companies: sandstone, preferences: oasis };

export function renderScene(p: SceneParams): Frame {
  const { cell, width, height } = p, cols = Math.ceil(width / cell), rows = Math.ceil(height / cell), n = cols * rows;
  const span = p.openWidth ? p.openWidth / height : 0.44;
  const g: Geo = { cols, rows, cellsPerUnit: height / cell, aspect: width / height, fx: (p.rtl ? width - p.focalX : p.focalX) / height, span, sr: clamp(span * 0.2, 0.03, 0.047), night: p.night };
  const built = BUILD[p.scene](g);
  // Everything below works on the scene before it is mirrored, so the Arabic frame is the exact mirror image.
  const clear = p.clear.map((r) => ({ x0: (p.rtl ? width - r.x - r.width : r.x) - cell, x1: (p.rtl ? width - r.x : r.x + r.width) + cell, y0: r.y - cell, y1: r.y + r.height + cell }));
  const dens = new Float32Array(n), ids = new Uint8Array(n), keep = new Float32Array(n), stars = new Uint8Array(n);
  for (let y = 0; y < rows; y++) {
    const Y = (y + 0.5) * cell, v = 1 - Y / height, band = sstep(p.barHeight, p.barHeight + FADE_BELOW_BAR, Y);
    if (band <= 0) continue;
    const beside = clear.filter((r) => Y > r.y0 - FEATHER && Y < r.y1 + FEATHER);
    for (let x = 0; x < cols; x++) {
      const X = (x + 0.5) * cell, i = y * cols + x;
      let m = band;
      for (const r of beside) m *= sstep(0, FEATHER, Math.hypot(Math.max(r.x0 - X, X - r.x1, 0), Math.max(r.y0 - Y, Y - r.y1, 0)));
      if (m <= 0) continue;
      const px = X / height, d = built.sample(x, y, px, v);
      dens[i] = d * m * m * (p.night ? 0.9 : 1);
      ids[i] = ink;
      keep[i] = m;
      // No star close to the moon: a crescent beside a star reads as an emblem.
      if (p.night && ink === SKY && m > 0.6 && v > built.starFloor && hash(x * 1.7 + 3, y * 1.3 + 11) > built.starRate && Math.hypot(px - g.fx, v - built.sunV) > g.sr * 4) stars[i] = 1;
    }
  }
  const cells = new Uint8Array(n);
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      const i = y * cols + x, old = dens[i]!, on = old > 0.5 ? 1 : 0, err = (old - on) / 8;
      if (stars[i]) cells[i] = STAR;
      else if (on && keep[i]! > 0.04) cells[i] = ids[i]!;
      if (x + 1 < cols) dens[i + 1]! += err;
      if (x + 2 < cols) dens[i + 2]! += err;
      if (y + 1 < rows) {
        if (x > 0) dens[i + cols - 1]! += err;
        dens[i + cols]! += err;
        if (x + 1 < cols) dens[i + cols + 1]! += err;
      }
      if (y + 2 < rows) dens[i + 2 * cols]! += err;
    }
  }
  if (p.rtl) for (let y = 0; y < rows; y++) cells.subarray(y * cols, (y + 1) * cols).reverse();
  return { cols, rows, cells };
}

// RGBA pixels for a frame: each inked cell in its ink, paper left transparent. `inks` follows INKS.
export function paint(frame: Frame, inks: readonly Rgb[]): Uint8ClampedArray<ArrayBuffer> {
  const out = new Uint8ClampedArray(frame.cells.length * 4);
  for (let i = 0; i < frame.cells.length; i++) {
    const c = inks[frame.cells[i]! - 1];
    if (!c) continue;
    out[i * 4] = c[0];
    out[i * 4 + 1] = c[1];
    out[i * 4 + 2] = c[2];
    out[i * 4 + 3] = 255;
  }
  return out;
}
