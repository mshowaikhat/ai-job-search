import { flushSync } from "react-dom";
import { ms, reducedMotion, token } from "../inbox/motion.ts";

// A change to the list, with everything it moved gliding to its new place instead of jumping there: each marked
// element ([data-glide]) is measured, the change is drawn, and each one that moved starts from where it was.
// `renamed` names a row whose key the change replaced (a saved job that became an application), so it glides too.
// A row travels no further than the box is tall: one that comes from far outside it would only streak past. With reduced
// motion the change is simply drawn.
export function glide(box: HTMLElement | null, change: () => void, renamed?: { from: string; to: string }) {
  if (!box || reducedMotion() || typeof box.animate !== "function") return change();
  const marked = () => [...box.querySelectorAll<HTMLElement>("[data-glide]")];
  const before = new Map(marked().map((el) => [el.dataset.glide!, el.getBoundingClientRect().top]));
  if (renamed && before.has(renamed.from)) before.set(renamed.to, before.get(renamed.from)!);
  flushSync(change);
  const options = { duration: ms("--dur-slide"), easing: token("--ease-in-out") || "ease-in-out" };
  for (const el of marked()) {
    const was = before.get(el.dataset.glide!);
    if (was === undefined) continue;
    // A glide still running is stopped before the new place is measured, so a second change starts from where the
    // row is seen (`before`), not from where the first glide would have put it. A row that glides in does not also
    // fade in as a new one.
    for (const a of el.getAnimations()) a.cancel();
    const by = was - el.getBoundingClientRect().top;
    if (Math.abs(by) < 1) continue;
    const from = Math.sign(by) * Math.min(Math.abs(by), box.clientHeight);
    el.animate([{ transform: `translateY(${from}px)` }, { transform: "none" }], options);
  }
}
