// The Inbox's row motion, written straight to the elements (WAAPI), with every duration and curve read from the
// DESIGN §2 tokens in tokens.css. A row leaving and the rows below closing its gap move together; with reduced
// motion nothing travels and the row only fades.

const token = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const ms = (name: string) => parseFloat(token(name)) || 0;

export const reducedMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

// The DESIGN §2 gesture spring (duration 0.45s, bounce 0.15) as a `linear()` curve, started at the finger's speed:
// `velocity` is the release speed toward the target as a share of the distance per second.
// DESIGN §2 names the spring by its duration and bounce; tokens.css has no spring token, so it lives here once.
const SPRING_S = 0.45;
export function springCurve(velocity = 0, duration = SPRING_S, bounce = 0.15): string {
  const zeta = 1 - bounce;
  const omega = 4.6 / (zeta * duration);
  const damped = omega * Math.sqrt(1 - zeta * zeta);
  // With no bounce the spring is critically damped and has no sine term.
  const at = (t: number) =>
    damped === 0
      ? 1 - Math.exp(-omega * t) * (1 + (omega - velocity) * t)
      : 1 - Math.exp(-zeta * omega * t) * (Math.cos(damped * t) + ((zeta * omega - velocity) / damped) * Math.sin(damped * t));
  const points = Array.from({ length: 31 }, (_, i) => at((i / 30) * duration).toFixed(4));
  points[30] = "1";
  return `linear(${points.join(", ")})`;
}

// A finger's speed as a share of the distance per second, kept in a range a spring can start from without overshooting
// off the screen when the distance left is tiny.
const MAX_VELOCITY = 20;
export const normalized = (pxPerMs: number, distance: number) =>
  distance > 0 ? Math.max(-MAX_VELOCITY, Math.min(MAX_VELOCITY, (pxPerMs * 1000) / distance)) : 0;

// Where each job row sits now, by its id, before the list changes.
export function snapshot(list: HTMLElement | null): Map<string, number> {
  const tops = new Map<string, number>();
  for (const row of list?.querySelectorAll<HTMLElement>("[data-job]") ?? []) tops.set(row.dataset.job!, row.getBoundingClientRect().top);
  return tops;
}

// The rows that moved since `before` slide from where they were to where they are, together.
export function closeGap(list: HTMLElement | null, before: Map<string, number>) {
  if (!list || reducedMotion()) return;
  for (const row of list.querySelectorAll<HTMLElement>("[data-job]")) {
    const was = before.get(row.dataset.job!);
    const delta = was === undefined ? 0 : was - row.getBoundingClientRect().top;
    if (Math.abs(delta) < 1) continue;
    row.animate([{ transform: `translateY(${delta}px)` }, { transform: "none" }], { duration: ms("--dur-base"), easing: token("--ease-out") });
  }
}

// A row leaves toward where its action points (save to the inline end, skip to the inline start), from wherever a
// swipe left it, and stops taking space at once so the rows below close the gap while it goes.
export async function leave(row: HTMLElement, toward: "save" | "skip", dir: "ltr" | "rtl", from = 0, speed = 0): Promise<void> {
  const surface = row.querySelector<HTMLElement>("[data-swipe-surface]") ?? row;
  const width = row.getBoundingClientRect().width;
  const sign = (toward === "save" ? 1 : -1) * (dir === "rtl" ? -1 : 1);
  const top = row.offsetTop;
  delete row.dataset.reveal;
  row.style.pointerEvents = "none";
  row.style.position = "absolute";
  row.style.insetInline = "0";
  row.style.top = `${top}px`;
  row.style.zIndex = "1";
  if (reducedMotion()) {
    await row.animate([{ opacity: 1 }, { opacity: 0 }], { duration: ms("--dur-fast"), fill: "forwards" }).finished.catch(() => {});
    return;
  }
  // A swipe hands its speed to a spring with no bounce, so the row keeps the finger's momentum; a press or a key
  // leaves at the list's own pace.
  const remaining = Math.max(0, width - Math.abs(from));
  const swiped = from !== 0 || speed > 0;
  await surface
    .animate([{ transform: `translateX(${from}px)`, opacity: 1 }, { transform: `translateX(${sign * width}px)`, opacity: 0 }], {
      duration: swiped ? SPRING_S * 1000 : ms("--dur-base"),
      easing: swiped ? springCurve(normalized(speed, remaining), SPRING_S, 0) : token("--ease-out"),
      fill: "forwards",
    })
    .finished.catch(() => {});
}

// A row a swipe did not dismiss springs back to rest from where the finger let go; with reduced motion it snaps.
export function settle(surface: HTMLElement, from: number, speed = 0) {
  surface.style.transform = "";
  if (reducedMotion() || from === 0) return;
  surface.animate([{ transform: `translateX(${from}px)` }, { transform: "none" }], { duration: SPRING_S * 1000, easing: springCurve(normalized(-speed * Math.sign(from), Math.abs(from))) });
}

// A row the skip sheet let go of (closed without skipping) comes back from the inline start.
export function comeBack(row: HTMLElement, dir: "ltr" | "rtl") {
  row.style.position = row.style.insetInline = row.style.top = row.style.zIndex = row.style.pointerEvents = "";
  delete row.dataset.reveal;
  const surface = row.querySelector<HTMLElement>("[data-swipe-surface]") ?? row;
  for (const a of [...row.getAnimations(), ...surface.getAnimations()]) a.cancel();
  surface.style.transform = "";
  if (reducedMotion()) {
    surface.animate([{ opacity: 0 }, { opacity: 1 }], { duration: ms("--dur-fast") });
    return;
  }
  const width = row.getBoundingClientRect().width;
  surface.animate([{ transform: `translateX(${(dir === "rtl" ? 1 : -1) * width}px)`, opacity: 0 }, { transform: "none", opacity: 1 }], {
    duration: ms("--dur-base"),
    easing: token("--ease-out"),
  });
}
