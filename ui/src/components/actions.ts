import { createToaster } from "@ui-sdk/react/toast";
import { NotAvailableError } from "../lib/api.ts";
import { useLang } from "../lib/i18n.tsx";

const PILL =
  "inline-flex min-h-12 items-center justify-center gap-2 rounded-full px-6 py-2 text-center text-base font-semibold text-balance transition-transform duration-(--dur-press) ease-out active:scale-(--press-scale) data-pending:opacity-70 motion-reduce:transition-none motion-reduce:active:scale-100";
export const PRIMARY = `${PILL} bg-accent-solid text-on-accent shadow-accent`;
export const SECONDARY = `${PILL} bg-fill text-text hover:bg-surface-active`;

export const toaster = createToaster();

// Wraps one api.ts call for a ui-sdk Button: the returned Promise keeps the button pending, and a failure becomes a toast.
export function useAct() {
  const { t } = useLang();
  return async <T>(call: () => Promise<T>): Promise<{ value: T } | null> => {
    try {
      return { value: await call() };
    } catch (error) {
      toaster(t(error instanceof NotAvailableError ? "api.notAvailable" : "api.failed"));
      return null;
    }
  };
}
