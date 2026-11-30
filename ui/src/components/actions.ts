import { createToaster } from "@ui-sdk/react/toast";
import { ApiError } from "../lib/api.ts";
import { useLang } from "../lib/i18n.tsx";
import type { MessageKey } from "../messages/en.ts";

const PRESS = "transition-[scale,background-color] duration-(--dur-press) ease-out active:scale-(--press-scale) motion-reduce:active:scale-100";
const PILL = `inline-flex items-center justify-center gap-2 rounded-full text-center text-body font-semibold text-balance data-pending:opacity-70 ${PRESS}`;
// One filled action per view; a phone gives it the taller target.
export const PRIMARY = `${PILL} min-h-13 bg-accent-solid px-6 py-2 text-on-accent hover:bg-accent-hover md:min-h-12`;
export const SECONDARY = `${PILL} min-h-13 bg-fill px-6 py-2 text-text hover:bg-fill-hover md:min-h-12`;
// A round control inside a row or a sheet header.
export const ROUND = `inline-flex size-11 shrink-0 items-center justify-center rounded-full bg-fill text-text hover:bg-fill-hover ${PRESS}`;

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
