// A row leaving the list, written straight to the element (Web Animations), with every duration and curve read from
// the motion tokens. With reduced motion the row only fades.
const token = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const ms = (name: string) => parseFloat(token(name)) || 0;

export const reducedMotion = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

// The row lifts away when saved (it went up to the Tracker) or slides off toward the start when removed, then the
// rows below close the gap.
export async function leaveRow(row: HTMLElement | null, toward: "saved" | "removed"): Promise<void> {
  if (!row || typeof row.animate !== "function") return;
  const easing = token("--ease-out") || "ease-out";
  const done = (a: Animation) => a.finished.catch(() => {});
  if (reducedMotion()) {
    await done(row.animate([{ opacity: 1 }, { opacity: 0 }], { duration: ms("--dur-fast"), fill: "forwards" }));
    return;
  }
  const dir = document.documentElement.dir === "rtl" ? -1 : 1;
  const to = toward === "saved" ? "translateY(-8px)" : `translateX(${-14 * dir}px)`;
  await done(row.animate([{ opacity: 1, transform: "none" }, { opacity: 0, transform: to }], { duration: ms("--dur-fast"), easing, fill: "forwards" }));
  row.style.overflow = "hidden";
  await done(row.animate([{ height: `${row.offsetHeight}px` }, { height: "0px" }], { duration: ms("--dur-base"), easing, fill: "forwards" }));
}

export const rowOf = (id: string) => document.querySelector<HTMLElement>(`[data-job="${CSS.escape(id)}"]`);
