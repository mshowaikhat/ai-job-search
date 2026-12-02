// A row leaving the list, written straight to the element (Web Animations), with every duration and curve read from
// the motion tokens. With reduced motion the row only fades.
export const token = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
// A duration as CSS writes it, in milliseconds. The built page writes 150ms as ".15s", so both units are read.
export const toMs = (duration: string) => (parseFloat(duration) || 0) * (/\dms$/.test(duration.trim()) ? 1 : 1000);
export const ms = (name: string) => toMs(token(name));

export const reducedMotion = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

// The row lifts away when saved (it went up to the Tracker) or slides off toward the start when removed, while the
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
  // The fade and the close run together: the app answers (next job, toast) when the row is gone, so its going is short.
  row.style.overflow = "hidden";
  await Promise.all([
    done(row.animate([{ opacity: 1, transform: "none" }, { opacity: 0, transform: to }], { duration: ms("--dur-fast"), easing, fill: "forwards" })),
    done(row.animate([{ height: `${row.offsetHeight}px` }, { height: "0px" }], { duration: ms("--dur-base"), easing, fill: "forwards" })),
  ]);
}

// A group that was just opened scrolls up to the top of its list, once it has grown.
export function revealGroup(box: HTMLElement | null, group: string) {
  const instant = reducedMotion();
  setTimeout(
    () => {
      const head = box?.querySelector<HTMLElement>(`.group-head[data-group="${group}"]`);
      const body = head?.nextElementSibling as HTMLElement | null;
      if (!box || !body) return;
      // A glide over more than one screen of rows is a long wait, not a cue: a far group is jumped to.
      const top = body.offsetTop - (head?.offsetHeight ?? 0);
      box.scrollTo({ top, behavior: instant || Math.abs(top - box.scrollTop) > box.clientHeight ? "auto" : "smooth" });
    },
    instant ? 0 : ms("--dur-slide") + 20,
  );
}

export const rowOf = (id: string) => document.querySelector<HTMLElement>(`[data-job="${CSS.escape(id)}"]`);
