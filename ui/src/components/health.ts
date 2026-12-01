import type { IconName } from "./icons.tsx";

// How a company is being read, as an icon and a colour, the one vocabulary every screen uses for it: Companies' cards
// and the bar's list of a check both draw a failure with these (taste review: one failure in three icon and colour
// pairings). `checking` is a check of it under way right now.
export type HealthLook = "working" | "needs_look" | "cant_reach" | "unchecked" | "checking";

export const HEALTH_LOOK: Record<HealthLook, { icon: IconName; tone: string }> = {
  working: { icon: "working", tone: "text-save-text" },
  needs_look: { icon: "warning", tone: "text-attention-text" },
  cant_reach: { icon: "unreachable", tone: "text-danger-text" },
  unchecked: { icon: "clock", tone: "text-text-muted" },
  checking: { icon: "refresh", tone: "text-text-muted" },
};

// A read that failed, as Companies would show the company afterwards: a jobs page that is gone needs a look (a new
// link fixes it); anything else could not reach the company.
export const failureLook = (reason: "timeout" | "offline" | "gone" | "other" | null): "needs_look" | "cant_reach" =>
  reason === "gone" ? "needs_look" : "cant_reach";
