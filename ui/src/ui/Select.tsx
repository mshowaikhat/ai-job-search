// One choice from a list in a popup, in the app's look, on ui-sdk's behaviour (keyboard, typeahead, ARIA).
import { Select as SdkSelect, SelectContent, SelectEmpty, SelectInput, SelectItem, SelectItemIndicator, SelectList, SelectTrigger, SelectValue } from "@ui-sdk/react/select";
import { Icon } from "./Icon.tsx";

export type SelectOption<T extends string> = { value: T; label: string; note?: string };

// `label` names it for screen readers. `search` adds a field that narrows a long list (`searchLabel` names the field,
// `emptyLabel` is said when nothing matches). The trigger keeps the width its box gives it, whatever is chosen.
export function Select<T extends string>({ value, onChange, options, label, placeholder, disabled = false, search, id }: {
  value: T | null;
  onChange: (value: T) => void;
  options: readonly SelectOption<T>[];
  label: string;
  placeholder?: string;
  disabled?: boolean;
  search?: { label: string; empty: string };
  id?: string;
}) {
  const items = options.map((o) => (
    <SelectItem key={o.value} value={o.value} label={o.label} className="select-item">
      <span className="select-item-text">{o.label}</span>
      {o.note && <span className="select-item-note">{o.note}</span>}
      <SelectItemIndicator className="select-item-check">
        <Icon name="check" size={15} />
      </SelectItemIndicator>
    </SelectItem>
  ));
  return (
    <SdkSelect<T>
      items={options.map((o) => ({ value: o.value, label: o.label }))}
      value={value}
      onValueChange={(next) => next !== null && onChange(next as T)}
      placeholder={placeholder}
      disabled={disabled}
    >
      <SelectTrigger id={id} aria-label={label} className="select">
        <SelectValue className="select-value" />
        <Icon name="caret-down" size={14} />
      </SelectTrigger>
      <SelectContent side="bottom" align="start" sideOffset={6} collisionPadding={12} className="menu select-menu">
        {search ? (
          <>
            <SelectInput aria-label={search.label} placeholder={search.label} className="select-search" />
            <SelectEmpty className="select-empty">{search.empty}</SelectEmpty>
            <SelectList className="select-list scroll">{items}</SelectList>
          </>
        ) : (
          <SelectList className="select-list scroll">{items}</SelectList>
        )}
      </SelectContent>
    </SdkSelect>
  );
}
