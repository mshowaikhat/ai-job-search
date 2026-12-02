import { useEffect } from "react";

// Arrow keys walk a list beside its open item. Not advertised, and never while typing or inside a menu, a dialog or
// another control that owns the arrows. `order` is the ids as drawn; `onPick` opens the one stepped to.
export function useListKeys(order: readonly string[], selected: string | null, onPick: (id: string) => void) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.key !== "ArrowDown" && e.key !== "ArrowUp") || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      const el = e.target instanceof Element ? e.target : null;
      if (el?.closest("input, textarea, select, [contenteditable], [role=dialog], [role=menu], [role=radiogroup], [role=grid]")) return;
      const next = order[(selected ? order.indexOf(selected) : -1) + (e.key === "ArrowDown" ? 1 : -1)];
      if (!next) return;
      e.preventDefault();
      onPick(next);
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, [onPick, order, selected]);
}
