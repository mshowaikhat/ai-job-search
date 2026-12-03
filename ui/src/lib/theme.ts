// The look: a theme (neutral or linen) and a mode (light or dark), both on <html> as data-theme and data-mode. One
// store, kept in this browser. The mode follows the system until the user picks one.
import { useSyncExternalStore } from "react";

export const THEMES = ["neutral", "linen"] as const;
export type Theme = (typeof THEMES)[number];
export const MODES = ["light", "dark"] as const;
export type Mode = (typeof MODES)[number];
export type Look = { theme: Theme; mode: Mode };

const THEME_KEY = "theme";
const MODE_KEY = "mode";

const stored = <T extends string>(key: string, allowed: readonly T[]): T | null => {
  try {
    const v = localStorage.getItem(key);
    return (allowed as readonly string[]).includes(v ?? "") ? (v as T) : null;
  } catch {
    return null;
  }
};
// A choice is kept for the next visit. When the address asked for a look, it is brought in step, so a reload keeps
// what was just chosen.
const store = (key: string, value: string) => {
  try {
    localStorage.setItem(key, value);
  } catch {}
  const url = new URL(location.href);
  if (!url.searchParams.has(key)) return;
  url.searchParams.set(key, value);
  history.replaceState(history.state, "", url);
};

const systemMode = (): Mode => (typeof matchMedia === "function" && matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");

// `?theme=` and `?mode=` win for one visit, so a link or a screenshot can ask for a look without changing the choice.
function initial(): Look {
  const q = new URLSearchParams(location.search);
  const pick = <T extends string>(name: string, allowed: readonly T[]) => ((allowed as readonly string[]).includes(q.get(name) ?? "") ? (q.get(name) as T) : null);
  return { theme: pick("theme", THEMES) ?? stored(THEME_KEY, THEMES) ?? "neutral", mode: pick("mode", MODES) ?? stored(MODE_KEY, MODES) ?? systemMode() };
}

let look: Look = { theme: "neutral", mode: "light" };
const listeners = new Set<() => void>();

// The whole page changes look in one frame: with `data-switching` set, no colour transition runs, so text never
// fades across a surface that has already turned.
function apply(next: Look) {
  look = next;
  const root = document.documentElement;
  root.dataset.switching = "";
  root.dataset.theme = next.theme;
  root.dataset.mode = next.mode;
  for (const l of listeners) l();
  requestAnimationFrame(() => requestAnimationFrame(() => delete root.dataset.switching));
}

export function startTheme() {
  apply(initial());
  // Until the user picks a mode, the system's change is followed.
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
    if (!stored(MODE_KEY, MODES)) apply({ ...look, mode: systemMode() });
  });
}

export function setMode(mode: Mode) {
  store(MODE_KEY, mode);
  apply({ ...look, mode });
}

export function setTheme(theme: Theme) {
  store(THEME_KEY, theme);
  apply({ ...look, theme });
}

export function useLook(): Look {
  return useSyncExternalStore(
    (changed) => {
      listeners.add(changed);
      return () => listeners.delete(changed);
    },
    () => look,
    () => look,
  );
}
