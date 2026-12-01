// The Inbox's row motion, written straight to the elements (WAAPI), with every duration and curve read from the
// DESIGN §2 tokens in tokens.css. A row leaving and the rows below closing its gap move together; with reduced
// motion nothing travels and the row only fades.

const token = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const ms = (name: string) => parseFloat(token(name)) || 0;

export const reducedMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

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

// A row leaves toward where its action points (save to the inline end, skip to the inline start) at the list's own
// pace, and stops taking space at once so the rows below close the gap while it goes.
export async function leave(row: HTMLElement, toward: "save" | "skip", dir: "ltr" | "rtl"): Promise<void> {
  const surface = row.querySelector<HTMLElement>("[data-row-button]") ?? row;
  const width = row.getBoundingClientRect().width;
  const sign = (toward === "save" ? 1 : -1) * (dir === "rtl" ? -1 : 1);
  const top = row.offsetTop;
  row.style.pointerEvents = "none";
  row.style.position = "absolute";
  row.style.insetInline = "0";
  row.style.top = `${top}px`;
  row.style.zIndex = "1";
  if (reducedMotion()) {
    await row.animate([{ opacity: 1 }, { opacity: 0 }], { duration: ms("--dur-fast"), fill: "forwards" }).finished.catch(() => {});
    return;
  }
  await surface
    .animate([{ transform: "none", opacity: 1 }, { transform: `translateX(${sign * width}px)`, opacity: 0 }], {
      duration: ms("--dur-base"),
      easing: token("--ease-out"),
      fill: "forwards",
    })
    .finished.catch(() => {});
}
