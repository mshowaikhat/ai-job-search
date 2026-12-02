import { useEffect, useRef } from "react";
import { ms } from "../inbox/motion.ts";

// Which rows are new to a list (a new job, a follow, an Undo), so each grows into place; the list a page opens with is
// not new. A row stays new until its entrance has played: a re-render a moment later must not cut the animation short.
// `ready` is false while the list is still loading, so its first contents do not count as arrivals.
export function useArrivals(ids: readonly string[], ready = true): (id: string) => boolean {
  const known = useRef<Set<string> | null>(null);
  const since = useRef(new Map<string, number>());
  const now = performance.now();
  if (known.current) for (const id of ids) if (!known.current.has(id)) since.current.set(id, now);
  useEffect(() => {
    if (!ready) return;
    known.current = new Set(ids);
    for (const id of since.current.keys()) if (!known.current.has(id)) since.current.delete(id);
  });
  const span = ms("--dur-slow");
  return (id) => {
    const at = since.current.get(id);
    return at !== undefined && now - at <= span;
  };
}
