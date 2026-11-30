// The Inbox's row motion, written straight to the elements (WAAPI), with every duration and curve read from the
// DESIGN §2 tokens in tokens.css. A row leaving and the rows below closing its gap move together; with reduced
// motion nothing travels and the row only fades.

const token = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const ms = (name: string) => parseFloat(token(name)) || 0;

export const reducedMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

// The DESIGN §2 gesture spring (duration 0.45s, bounce 0.15) as a `linear()` curve, started at the finger's speed:
// `velocity` is the release speed toward the target as a share of the distance per second.
export function springCurve(velocity = 0, duration = 0.45, bounce = 0.15): string {
  const zeta = 1 - bounce;
  const omega = 4.6 / (zeta * duration);
  const damped = omega * Math.sqrt(1 - zeta * zeta);
  const at = (t: number) => 1 - Math.exp(-zeta * omega * t) * (Math.cos(damped * t) + ((zeta * omega - velocity) / damped) * Math.sin(damped * t));
  const points = Array.from({ length: 31 }, (_, i) => at((i / 30) * duration).toFixed(4));
  points[30] = "1";
  return `linear(${points.join(", ")})`;
}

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
  row.style.position = "absolute";
  row.style.insetInline = "0";
  row.style.top = `${top}px`;
  row.style.zIndex = "1";
  if (reducedMotion()) {
    await row.animate([{ opacity: 1 }, { opacity: 0 }], { duration: ms("--dur-fast"), fill: "forwards" }).finished.catch(() => {});
    return;
  }
  // A fling keeps its speed; a press leaves at the list's own pace.
  const remaining = Math.max(0, width - Math.abs(from));
  const duration = speed > 0 ? Math.min(ms("--dur-base"), Math.max(ms("--dur-press"), remaining / speed)) : ms("--dur-base");
  await surface
    .animate([{ transform: `translateX(${from}px)`, opacity: 1 }, { transform: `translateX(${sign * width}px)`, opacity: 0 }], {
      duration,
      easing: token("--ease-out"),
      fill: "forwards",
    })
    .finished.catch(() => {});
}

// A row a swipe did not dismiss springs back to rest from where the finger let go; with reduced motion it snaps.
export function settle(surface: HTMLElement, from: number, speed = 0) {
  surface.style.transform = "";
  if (reducedMotion() || from === 0) return;
  surface.animate([{ transform: `translateX(${from}px)` }, { transform: "none" }], { duration: 450, easing: springCurve((-speed * 1000) / from) });
}

// A row the skip sheet let go of (closed without skipping) comes back from the inline start.
export function comeBack(row: HTMLElement, dir: "ltr" | "rtl") {
  row.style.position = row.style.insetInline = row.style.top = row.style.zIndex = "";
  const surface = row.querySelector<HTMLElement>("[data-swipe-surface]") ?? row;
  for (const a of [...row.getAnimations(), ...surface.getAnimations()]) a.cancel();
  surface.style.transform = "";
  if (reducedMotion()) return;
  const width = row.getBoundingClientRect().width;
  surface.animate([{ transform: `translateX(${(dir === "rtl" ? 1 : -1) * width}px)`, opacity: 0 }, { transform: "none", opacity: 1 }], {
    duration: ms("--dur-base"),
    easing: token("--ease-out"),
  });
}
