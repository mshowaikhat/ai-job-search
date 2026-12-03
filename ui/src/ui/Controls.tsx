// Form controls and the dialog in the app's look, on ui-sdk's behaviour (keyboard, focus, form values, ARIA).
import type { ReactNode } from "react";
import { Dialog, DialogBackdrop, DialogClose, DialogContent, DialogTitle } from "@ui-sdk/react/dialog";
import { SegmentedControl, SegmentedControlItem } from "@ui-sdk/react/segmented-control";
import { Switch as SdkSwitch, SwitchThumb } from "@ui-sdk/react/switch";
import { Icon } from "./Icon.tsx";

// `labelledBy` names it by the id of words already on the page; `label` when there are none.
export function Switch({ checked, onChange, id, label, labelledBy, disabled = false }: {
  checked: boolean; onChange: (checked: boolean) => void; id?: string; label?: string; labelledBy?: string; disabled?: boolean;
}) {
  return (
    <SdkSwitch id={id} aria-label={label} aria-labelledby={labelledBy} checked={checked} disabled={disabled} onCheckedChange={(next: boolean) => onChange(next)} className="switch">
      <SwitchThumb className="switch-thumb" />
    </SdkSwitch>
  );
}

// A few choices side by side, one chosen. The chosen one is a raised chip; nothing slides, so it never looks half set.
// A null value chooses none (the answer is not known yet); an option or the whole control can be disabled.
export function Segmented<T extends string>({ value, onChange, options, label, disabled = false }: {
  value: T | null; onChange: (value: T) => void; options: readonly { value: T; label: string; disabled?: boolean; lang?: string }[]; label: string; disabled?: boolean;
}) {
  return (
    <SegmentedControl<T> value={value} onValueChange={(next) => next !== null && onChange(next as T)} aria-label={label} disabled={disabled} className="segmented">
      {options.map((o) => (
        <SegmentedControlItem key={o.value} value={o.value} disabled={o.disabled} className="segmented-item" data-value={o.value} lang={o.lang}>
          {o.label}
        </SegmentedControlItem>
      ))}
    </SegmentedControl>
  );
}

// A labelled field: the label, the control (give it className="input" and the same id), then a hint or the error.
export function Field({ label, htmlFor, hint, error, children }: { label: string; htmlFor: string; hint?: string; error?: string; children: ReactNode }) {
  return (
    <div className="field">
      <label className="field-label" htmlFor={htmlFor}>
        {label}
      </label>
      {children}
      {error ? (
        <p className="field-error" role="alert">
          {error}
        </p>
      ) : (
        hint && <p className="field-hint">{hint}</p>
      )}
    </div>
  );
}

// A centred dialog over a dimmed page. `closeLabel` names its X.
export function Modal({ open, onOpenChange, title, closeLabel, children }: {
  open: boolean; onOpenChange: (open: boolean) => void; title: string; closeLabel: string; children: ReactNode;
}) {
  return (
    <Dialog open={open} onOpenChange={(next: boolean) => onOpenChange(next)}>
      <DialogBackdrop className="dialog-backdrop" />
      {/* Focus starts in the dialog's field, so a person can type at once; the Close button is one Tab back. */}
      <DialogContent className="dialog" initialFocus="input">
        <div className="dialog-head">
          <DialogTitle className="dialog-title">{title}</DialogTitle>
          <DialogClose aria-label={closeLabel} className="icon-btn">
            <Icon name="x" size={18} />
          </DialogClose>
        </div>
        {children}
      </DialogContent>
    </Dialog>
  );
}
