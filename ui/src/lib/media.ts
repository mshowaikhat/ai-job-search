import { useCallback, useSyncExternalStore } from "react";

export function useMedia(query: string): boolean {
  const subscribe = useCallback(
    (onChange: () => void) => {
      const list = matchMedia(query);
      list.addEventListener("change", onChange);
      return () => list.removeEventListener("change", onChange);
    },
    [query],
  );
  return useSyncExternalStore(subscribe, () => matchMedia(query).matches, () => false);
}

// Liquid Glass UI's WebGL glass has no solid mode, so these settings swap it for a plain solid control.
export const SOLID_GLASS = "(prefers-reduced-transparency: reduce), (forced-colors: active)";
