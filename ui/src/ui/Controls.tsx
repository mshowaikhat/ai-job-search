// Form controls and the dialog in the app's look, on ui-sdk's behaviour (keyboard, focus, form values, ARIA).
import type { ReactNode } from "react";
import { Dialog, DialogBackdrop, DialogClose, DialogContent, DialogTitle } from "@ui-sdk/react/dialog";
import { SegmentedControl, SegmentedControlItem } from "@ui-sdk/react/segmented-control";
import { Switch as SdkSwitch, SwitchThumb } from "@ui-sdk/react/switch";
import { Icon } from "./Icon.tsx";

export function Switch({ checked, onChange, id, label }: { checked: boolean; onChange: (checked: boolean) => void; id?: string; label?: string }) {
  return (
    <SdkSwitch id={id} aria-label={label} checked={checked} onCheckedChange={(next: boolean) => onChange(next)} className="switch">
      <SwitchThumb className="switch-thumb" />
    </SdkSwitch>
  );
}

// A few choices side by side, one chosen. The chosen one is a raised chip; nothing slides, so it never looks half set.
export function Segmented<T extends string>({ value, onChange, options, label }: {
  value: T; onChange: (value: T) => void; options: readonly { value: T; label: string }[]; label: string;
}) {
  return (
    <SegmentedControl<T> value={value} onValueChange={(next) => onChange(next as T)} aria-label={label} className="segmented">
      {options.map((o) => (
        <SegmentedControlItem key={o.value} value={o.value} className="segmented-item">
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
      <DialogContent className="dialog">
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
