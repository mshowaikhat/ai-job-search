import { useCallback, useSyncExternalStore } from "react";

// A ref for a scrolling box that marks which of its ends have more to scroll to: `data-more-start` and
// `data-more-end`, along `axis`, written straight to the element so a scroll never re-renders. In Arabic a sideways
// scroll runs negative, so only its size counts.
export function useScrollEdges<T extends HTMLElement>(axis: "x" | "y") {
  return useCallback(
    (el: T | null) => {
      if (!el) return;
      const mark = () => {
        const [at, size, total] = axis === "x" ? [Math.abs(el.scrollLeft), el.clientWidth, el.scrollWidth] : [el.scrollTop, el.clientHeight, el.scrollHeight];
        el.toggleAttribute("data-more-start", at > 1);
        el.toggleAttribute("data-more-end", at + size < total - 1);
      };
      mark();
      // Its own size, and rows coming and going inside it, both change what is left to scroll.
      const resized = new ResizeObserver(mark);
      resized.observe(el);
      const changed = new MutationObserver(mark);
      changed.observe(el, { childList: true, subtree: true });
      el.addEventListener("scroll", mark, { passive: true });
      return () => {
        resized.disconnect();
        changed.disconnect();
        el.removeEventListener("scroll", mark);
      };
    },
    [axis],
  );
}

// Whether a media query matches, kept in step as the window resizes. False where there is no window (static render).
export function useMedia(query: string): boolean {
  return useSyncExternalStore(
    (changed) => {
      const list = matchMedia(query);
      list.addEventListener("change", changed);
      return () => list.removeEventListener("change", changed);
    },
    () => matchMedia(query).matches,
    () => false,
  );
}
