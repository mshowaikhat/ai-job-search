import { createToaster } from "@ui-sdk/react/toast";
import { ApiError } from "../lib/api.ts";
import { useLang } from "../lib/i18n.tsx";
import type { MessageKey } from "../messages/en.ts";

// Two weights of action, so a view's one filled button stands out from everything else it offers. Content controls
// are 40px tall (DESIGN: desktop controls 36 to 40px); only the floating bar keeps its 48px capsules.
const ACTION = "inline-flex items-center justify-center gap-2 text-center text-balance data-pending:opacity-70 pressable";
// Capsules belong to the floating bars; actions in content take the modest control corner.
// The one filled action per view. Hovered it goes deeper (black on light, white on dark), never fainter: a fill that fades
// under the pointer read as disabled beside a form's error (taste review: Add and Save "look disabled").
export const PRIMARY = `${ACTION} min-h-10 rounded-control bg-accent-solid px-6 py-1 text-body font-medium text-on-accent hover:bg-accent-hover`;
// Every secondary action in content (a card's Fix link, Try again or Follow, Suggest, a toast's Undo): outlined with the
// hairline, so a view keeps its one fill and the fill grey stays for hover, the selected tab and monogram tiles.
export const OUTLINE = `${ACTION} min-h-10 rounded-control border border-border px-4 text-meta font-medium text-text hover:bg-hover`;
// An action inside a line of text or a list row: words in the text colour, no edge, underlined on hover. It keeps a
// 40px target, pulled into the line by its own inline padding so its words sit where the text around them would.
export const TEXT = `${ACTION} -mx-2 min-h-10 rounded-control px-2 text-body font-medium text-text underline-offset-4 hover:underline`;
// A button in the floating bar, shaped and weighted like the section links beside it, so the tint marks only the current one.
export const BAR = `${ACTION} min-h-12 min-w-12 rounded-full px-3 text-body font-medium text-text hover:bg-hover xl:ps-3.5 xl:pe-4.5`;
// One switch everywhere. Off, a knob in the muted grey on the fill track inside a muted edge; on, a knob in the page
// colour on the text colour. Either way the knob stands 3:1 or more off its track (contrast.ts checks the pairs; taste
// review: a white knob on a pale grey track was close to invisible).
export const SWITCH =
  "inline-flex h-7 w-12 shrink-0 cursor-pointer items-center rounded-full border border-border-strong bg-fill p-0.5 transition-colors duration-(--dur-fast) ease-(--ease-hover) data-checked:border-accent-solid data-checked:bg-accent-solid forced-colors:border-[CanvasText] forced-colors:data-checked:bg-[Highlight]";
export const SWITCH_THUMB =
  "size-5.5 rounded-full bg-text-muted transition-transform duration-(--dur-base) ease-(--ease-out) data-checked:translate-x-5 data-checked:bg-on-accent motion-reduce:transition-none rtl:data-checked:-translate-x-5 forced-colors:bg-[CanvasText]";
// A round control inside a sheet header.
export const ROUND = "inline-flex size-10 shrink-0 items-center justify-center rounded-full bg-fill text-text hover:bg-fill-hover pressable";

// GlassTabs sizes its items for dense UIs, sets them semibold (DESIGN keeps semibold for two things) and adds its own
// focus ring; these give 40px targets that grow with the text, body-size text, role-token colours and the app's focus
// outline. Its track stays the translucent tint it ships with (the text colour thinly over the card), with a hairline
// edge, so it reads as the bar's glass control rather than a flat grey slab. One look for every segmented control.
export const SEGMENTED =
  "!bg-hover inset-ring inset-ring-border max-w-full flex-wrap [&_[role=radio]]:!h-auto [&_[role=radio]]:min-h-10 [&_[role=radio]]:min-w-0 [&_[role=radio]]:!px-4.5 [&_[role=radio]]:!text-body [&_[role=radio]]:!font-medium [&_[role=radio]]:!whitespace-normal [&_[role=radio]]:focus-visible:!ring-0 [&_[aria-checked=false]]:!text-text-muted [&_[aria-checked=true]]:!text-text";
// The sliding lens under the chosen segment.
export const SEGMENTED_LENS = "bg-lens shadow-lens forced-colors:outline-2 forced-colors:outline-[Highlight]";

export const toaster = createToaster();

// The errors a person can act on get their own words; the rest say "try again".
const WORDED: Partial<Record<ApiError["code"], MessageKey>> = {
  not_found: "api.notFound",
  bad_files: "api.badFiles",
  offline: "api.offline",
  changed: "api.changed",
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
