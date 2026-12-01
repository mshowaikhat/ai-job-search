import { useSyncExternalStore } from "react";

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
