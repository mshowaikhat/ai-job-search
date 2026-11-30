import { createToaster } from "@ui-sdk/react/toast";
import { ApiError } from "../lib/api.ts";
import { useLang } from "../lib/i18n.tsx";
import type { MessageKey } from "../messages/en.ts";

// Three weights of action, so a view's one filled button stands out from everything else it offers.
const ACTION = "inline-flex items-center justify-center gap-2 text-center text-balance data-pending:opacity-70 pressable";
// Capsules belong to the floating bars; actions in content take the modest control corner.
// The one filled action per view; a phone gives it the taller target.
export const PRIMARY = `${ACTION} min-h-13 rounded-control bg-accent-solid px-6 py-2 text-body font-semibold text-on-accent hover:bg-accent-hover md:min-h-12`;
// The action inside a list row: small and tinted, so a column of them stays calm.
export const TINTED = `${ACTION} min-h-11 rounded-control bg-accent-soft px-4 text-meta font-semibold text-accent-text hover:bg-accent-soft-hover`;
// The one action on a content card when something needs doing: outlined, so a grid of cards keeps the view's one fill.
export const OUTLINE = `${ACTION} min-h-11 rounded-control border border-border-strong px-4 text-meta font-semibold text-text hover:bg-hover`;
// A button in the floating bar, shaped and weighted like the section links beside it, so the tint marks only the current one.
export const BAR = `${ACTION} min-h-12 min-w-12 rounded-full px-3 text-body font-medium text-text hover:bg-hover xl:ps-3.5 xl:pe-4.5`;
// A round control inside a sheet header.
export const ROUND = "inline-flex size-11 shrink-0 items-center justify-center rounded-full bg-fill text-text hover:bg-fill-hover pressable";

export const toaster = createToaster();

// The errors a person can act on get their own words; the rest say "try again".
const WORDED: Partial<Record<ApiError["code"], MessageKey>> = {
  not_found: "api.notFound",
  bad_files: "api.badFiles",
  offline: "api.offline",
};

// Wraps one api.ts call for a ui-sdk Button: the returned Promise keeps the button pending, and a failure becomes a toast.
export function useAct() {
  const { t } = useLang();
  return async <T>(call: () => Promise<T>): Promise<{ value: T } | null> => {
    try {
      return { value: await call() };
    } catch (error) {
      toaster(t((error instanceof ApiError && WORDED[error.code]) || "api.failed"));
      return null;
    }
  };
}
