import type { IconName } from "./components/icons.tsx";

export const SCENARIOS = ["normal", "empty", "loading", "error", "large"] as const;
export type Scenario = (typeof SCENARIOS)[number];

export type ScreenId = "inbox" | "tracker" | "companies" | "less" | "settings";

// The bar renders this list, and scripts/shots.ts screenshots every screen in each scenario it lists.
// A screen adds a scenario here when it first renders something different for it; scripts/scenarios.ts holds the
// server state behind each one.
// `phone` is where the screen's link sits below the md breakpoint: a tab in the bottom bar, or a glass button beside the title.
export const SCREENS: readonly { id: ScreenId; path: string; icon: IconName; phone: "tab" | "top"; scenarios: readonly Scenario[] }[] = [
  { id: "inbox", path: "/", icon: "inbox", phone: "tab", scenarios: ["normal", "empty", "loading", "error"] },
  { id: "tracker", path: "/tracker", icon: "tracker", phone: "tab", scenarios: ["normal", "empty", "large", "loading", "error"] },
  { id: "companies", path: "/companies", icon: "companies", phone: "tab", scenarios: ["normal", "empty", "large", "loading", "error"] },
  { id: "less", path: "/less", icon: "less", phone: "tab", scenarios: ["normal", "empty"] },
  { id: "settings", path: "/settings", icon: "settings", phone: "top", scenarios: ["normal"] },
];

export type Screen = (typeof SCREENS)[number];

export function screenForPath(pathname: string) {
  return SCREENS.find((s) => s.path === pathname) ?? SCREENS[0]!;
}
