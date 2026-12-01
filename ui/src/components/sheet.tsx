import type { ReactNode } from "react";
import { DialogBackdrop, DialogClose, DialogContent, DialogTitle } from "@ui-sdk/react/dialog";
import { useLang } from "../lib/i18n.tsx";
import { ROUND } from "./actions.ts";
import { Icon } from "./icons.tsx";

// The example starts a few px after the caret, so the caret never sits on its first letter (taste review).
export const FIELD = "min-h-10 w-full rounded-field border border-border-strong bg-surface px-4 text-body placeholder:indent-1 placeholder:text-text-muted";
// The sheet's filled button, until there is something to send: the quiet fill with muted words, so it reads as
// waiting for input rather than broken. A hairline inside keeps its shape where the dark sheet is the fill's own grey.
// It stays focusable next to the field it waits on.
export const WAITING = "data-disabled:bg-fill data-disabled:text-text-muted data-disabled:inset-ring data-disabled:inset-ring-border data-disabled:hover:opacity-100";
// A sheet form's submit: its natural width at the sheet's inline end, so a waiting button is never the largest shape in
// the dialog.
export const SUBMIT = "self-end";

// The glass sheet a dialog sits in, centred in the window, over a scrim dark enough that the cards behind it cannot be
// read (taste review: they could). Its rim is the hairline in light and a brighter line in dark, with the dialog's
// own shadow, so in dark, over the dimmed cards, it still has an edge and stands above them. `finalFocus` is where focus
// goes on close when the control that opened it is gone.
export function SheetFrame({ title, initialFocus, finalFocus, children }: { title: string; initialFocus?: string; finalFocus?: () => HTMLElement | null; children: ReactNode }) {
  const { t } = useLang();
  return (
    <>
      <DialogBackdrop data-surface="scrim" className="dialog-backdrop" />
      <DialogContent initialFocus={initialFocus} finalFocus={finalFocus} className="dialog-sheet data-[presentation=dialog]:w-[min(30rem,calc(100vw-2rem))]">
        <div
          data-surface="sheet"
          className="glass flex max-h-[calc(100dvh-2rem)] flex-col overflow-hidden rounded-group text-start text-text [--color-glass:var(--color-glass-sheet)] [--color-glass-rim:var(--color-sheet-rim)] [--shadow-float:var(--shadow-dialog)]"
        >
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 pb-5">
            <div data-surface="sheet" data-progressive="sheet" aria-hidden="true" className="progressive-sheet pointer-events-none sticky top-0 z-1 -mx-5 -mb-5 h-5" />
            <div className="flex flex-col gap-4 pt-5">
              <div className="flex items-center justify-between gap-3">
                <DialogTitle className="min-w-0 text-row font-medium break-words">{title}</DialogTitle>
                <DialogClose aria-label={t("dialog.close")} className={ROUND}>
                  <Icon name="close" size={20} />
                </DialogClose>
              </div>
              {children}
            </div>
          </div>
        </div>
      </DialogContent>
    </>
  );
}
