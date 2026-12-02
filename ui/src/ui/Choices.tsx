// Lists a person edits in place: a few fixed choices of which any number can be on, and words they add and remove.
import { useId, useRef, useState, type KeyboardEvent } from "react";
import { Icon } from "./Icon.tsx";

// Several choices side by side, any number of them on. Each is a button that says whether it is on, with a box that
// fills when it is, so nothing changes width when one is pressed.
export function Choices<T extends string>({ label, options, value, onToggle, disabled = false }: {
  label: string;
  options: readonly { value: T; label: string }[];
  value: readonly T[];
  onToggle: (value: T) => void;
  disabled?: boolean;
}) {
  return (
    <div className="choices" role="group" aria-label={label}>
      {options.map((o) => {
        const on = value.includes(o.value);
        return (
          <button key={o.value} type="button" className="choice" aria-pressed={on} disabled={disabled} data-value={o.value} onClick={() => onToggle(o.value)}>
            <span className="choice-box" aria-hidden="true">
              <Icon name="check" size={12} />
            </span>
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

// Words a person keeps: each with a button that removes it, then a field that adds one on Enter or the Add button.
// `removeLabel` names a word's remove button ("Remove {word}"). `show` says a kept word in the page's language (a place
// in Arabic on an Arabic page); the word itself is what is stored.
export function Words({ label, value, onAdd, onRemove, placeholder, addLabel, removeLabel, show = (word) => word }: {
  label: string;
  value: readonly string[];
  onAdd: (word: string) => void;
  onRemove: (word: string) => void;
  placeholder: string;
  addLabel: string;
  removeLabel: (word: string) => string;
  show?: (word: string) => string;
}) {
  const id = useId();
  const [draft, setDraft] = useState("");
  const field = useRef<HTMLInputElement>(null);
  const add = () => {
    const word = draft.trim();
    if (!word) return;
    setDraft("");
    // The button goes disabled with the field empty: focus goes back to the field, never to the page.
    field.current?.focus();
    if (!value.some((v) => v.toLowerCase() === word.toLowerCase())) onAdd(word);
  };
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== "Enter") return;
    e.preventDefault();
    add();
  };
  return (
    <div className="words">
      {value.length > 0 && (
        <ul className="word-list" aria-label={label}>
          {value.map((word) => (
            <li key={word} className="word">
              <bdi dir="auto">{show(word)}</bdi>
              <button type="button" className="word-remove" aria-label={removeLabel(show(word))} onClick={() => onRemove(word)}>
                <Icon name="x" size={13} />
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="word-add">
        <input ref={field} id={id} className="input" dir="auto" value={draft} placeholder={placeholder} aria-label={placeholder} onChange={(e) => setDraft(e.target.value)} onKeyDown={onKey} enterKeyHint="done" />
        <button type="button" className="icon-btn" aria-label={addLabel} disabled={draft.trim() === ""} onClick={add}>
          <Icon name="plus" size={16} />
        </button>
      </div>
    </div>
  );
}
