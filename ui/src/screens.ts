import type { SceneName } from "./art/scenes.ts";

export type ScreenId = "inbox" | "tracker" | "companies" | "preferences" | "settings";

// The bar renders this list in order; Settings sits at its far end. `scene` is the scenery behind the screen (none on
// Settings).
export const SCREENS: readonly { id: ScreenId; path: string; scene?: SceneName }[] = [
  { id: "inbox", path: "/", scene: "inbox" },
  { id: "tracker", path: "/tracker", scene: "tracker" },
  { id: "companies", path: "/companies", scene: "companies" },
  { id: "preferences", path: "/preferences", scene: "preferences" },
  { id: "settings", path: "/settings" },
];

export type Screen = (typeof SCREENS)[number];

export function screenForPath(pathname: string): Screen {
  return SCREENS.find((s) => s.path === pathname) ?? SCREENS[0]!;
}
