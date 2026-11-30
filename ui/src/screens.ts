import type { IconName } from "./components/icons.tsx";

export const SCENARIOS = ["normal", "empty", "loading", "error", "large"] as const;
export type Scenario = (typeof SCENARIOS)[number];

export type ScreenId = "inbox" | "tracker" | "companies" | "less" | "settings";

// The sidebar renders this list, and scripts/shots.ts screenshots every screen in each scenario it lists.
// A screen adds a scenario here when it first renders something different for it.
export const SCREENS: readonly { id: ScreenId; path: string; icon: IconName; scenarios: readonly Scenario[] }[] = [
  { id: "inbox", path: "/", icon: "inbox", scenarios: ["empty"] },
  { id: "tracker", path: "/tracker", icon: "tracker", scenarios: ["empty"] },
  { id: "companies", path: "/companies", icon: "companies", scenarios: ["empty"] },
  { id: "less", path: "/less", icon: "less", scenarios: ["empty"] },
  { id: "settings", path: "/settings", icon: "settings", scenarios: ["normal"] },
];

export function screenForPath(pathname: string) {
  return SCREENS.find((s) => s.path === pathname) ?? SCREENS[0]!;
}
