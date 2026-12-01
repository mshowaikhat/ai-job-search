import type { IconName } from "./components/icons.tsx";

export const SCENARIOS = ["normal", "empty", "loading", "error", "large"] as const;
export type Scenario = (typeof SCENARIOS)[number];

export type ScreenId = "inbox" | "tracker" | "companies" | "less" | "settings";

// The bar renders this list, and scripts/shots.ts screenshots every screen in each scenario it lists.
// A screen adds a scenario here when it first renders something different for it; scripts/scenarios.ts holds the
// server state behind each one.
export const SCREENS: readonly { id: ScreenId; path: string; icon: IconName; scenarios: readonly Scenario[] }[] = [
  { id: "inbox", path: "/", icon: "inbox", scenarios: ["normal", "empty", "large", "loading", "error"] },
  { id: "tracker", path: "/tracker", icon: "tracker", scenarios: ["normal", "empty", "large", "loading", "error"] },
  { id: "companies", path: "/companies", icon: "companies", scenarios: ["normal", "empty", "large", "loading", "error"] },
  { id: "less", path: "/less", icon: "less", scenarios: ["normal", "empty", "large", "loading", "error"] },
  { id: "settings", path: "/settings", icon: "settings", scenarios: ["normal", "loading", "error"] },
];

export type Screen = (typeof SCREENS)[number];

export function screenForPath(pathname: string) {
  return SCREENS.find((s) => s.path === pathname) ?? SCREENS[0]!;
}
