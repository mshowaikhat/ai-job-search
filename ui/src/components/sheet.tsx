import type { ReactNode } from "react";
import { DialogBackdrop, DialogClose, DialogContent, DialogTitle } from "@ui-sdk/react/dialog";
import { useLang } from "../lib/i18n.tsx";
import { ROUND } from "./actions.ts";
import { Icon } from "./icons.tsx";

export const FIELD = "min-h-13 w-full rounded-field border border-border-strong bg-surface px-4 text-body placeholder:text-text-muted";
// The sheet's filled button, until there is something to send: the quiet fill with muted words, so it reads as
// waiting for input rather than broken. A hairline inside keeps its shape where the dark sheet is the fill's own grey.
// It stays focusable next to the field it waits on.
export const WAITING = "data-disabled:bg-fill data-disabled:text-text-muted data-disabled:inset-ring data-disabled:inset-ring-border data-disabled:hover:opacity-100";

// The glass sheet a dialog sits in: a sheet on phones, a centred dialog on wide screens. `finalFocus` is where focus
// goes on close when the control that opened it is gone.
export function SheetFrame({ title, finalFocus, children }: { title: string; finalFocus?: () => HTMLElement | null; children: ReactNode }) {
  const { t } = useLang();
  return (
    <>
      <DialogBackdrop className="dialog-backdrop" />
      <DialogContent finalFocus={finalFocus} className="dialog-sheet data-[presentation=dialog]:w-[min(26rem,calc(100vw-2rem))]">
        <div
          data-surface="sheet"
          className="glass flex max-h-[calc(100dvh-2rem)] flex-col overflow-hidden rounded-sheet text-start text-text [--color-glass:var(--color-glass-sheet)]"
        >
          <span aria-hidden="true" className="mx-auto mt-2.5 hidden h-1.25 w-9 shrink-0 rounded-full bg-border-strong in-data-[presentation=sheet]:block" />
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 pb-5">
            <div data-surface="sheet" data-progressive="sheet" aria-hidden="true" className="progressive-sheet pointer-events-none sticky top-0 z-1 -mx-5 -mb-5 h-5" />
            <div className="flex flex-col gap-4 pt-5 in-data-[presentation=sheet]:pt-2">
              <div className="flex items-center justify-between gap-3">
                <DialogTitle className="min-w-0 text-section font-semibold break-words">{title}</DialogTitle>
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
