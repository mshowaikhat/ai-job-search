// The current time for anything that says "2 hours ago": it ticks every half minute, and at once when the window is
// looked at again, so a relative time is never stale and needs no navigation to update.
import { useSyncExternalStore } from "react";

const TICK_MS = 30_000;
let now = Date.now();
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | null = null;

const tick = () => {
  now = Date.now();
  for (const l of listeners) l();
};

function subscribe(changed: () => void) {
  listeners.add(changed);
  if (!timer) {
    timer = setInterval(tick, TICK_MS);
    document.addEventListener("visibilitychange", tick);
    tick();
  }
  return () => {
    listeners.delete(changed);
    if (listeners.size === 0 && timer) {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
      timer = null;
    }
  };
}

export function useNow(): Date {
  const ms = useSyncExternalStore(subscribe, () => now, () => now);
  return new Date(ms);
}
