// One toast at a time: what just happened, the thing it happened to, and the way back. A new toast replaces the one
// showing. It stays 9 seconds, and waits while the pointer or focus is on it.
import { useEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { Icon, type IconName } from "./Icon.tsx";

export type ToastAction = { label: string; onAction: () => void };
// An optional question under the toast, answered with one press or not at all ("Why?", up to three reasons and a quiet
// "Other"). "Other" turns into one short text field in its place: Enter saves, Escape or leaving it goes back. Every
// state of the question sits in the same place at once, the inactive ones hidden, so the toast keeps its size as it
// changes; the toast stays until it times out as usual.
export type ToastAsk = {
  label: string; name: string; done: string; choices: ToastAction[];
  other?: { label: string; field: string; max: number; quote: (text: string) => string; onSave: (text: string) => void };
};
// `onClose` runs when the toast goes without one of its actions pressed: timed out, dismissed or replaced.
export type ToastSpec = { title: string; what?: string; icon?: IconName; actions?: ToastAction[]; ask?: ToastAsk; onClose?: () => void };
// `replaced`: it took the place of a toast still showing, so it is there at once rather than fading in from nothing.
type Shown = ToastSpec & { id: number; replaced: boolean };

const STAY_MS = 9000;
const LEAVE_MS = 160;

let current: Shown | null = null;
let ids = 0;
const listeners = new Set<() => void>();
const emit = () => {
  for (const l of listeners) l();
};
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

export function toast(spec: ToastSpec) {
  const before = current;
  current = { ...spec, id: ++ids, replaced: before !== null };
  emit();
  before?.onClose?.();
}

// News about the whole app (a newer version): shown at the foot of the window on every screen, beside any toast and
// never replaced by one, and it stays until its action or its close button is pressed.
export type NoticeSpec = { title: string; icon?: IconName; actions: ToastAction[]; closeLabel: string };
let notice: (NoticeSpec & { id: number }) | null = null;

export function showNotice(spec: NoticeSpec) {
  notice = { ...spec, id: ++ids };
  emit();
}

export function dismissNotice() {
  notice = null;
  emit();
}

export function dismissToast() {
  const before = current;
  current = null;
  emit();
  before?.onClose?.();
}

// An action pressed: the toast goes, and what the action does stands in for `onClose`.
function closeForAction() {
  current = null;
  emit();
}

// Where the toast shows. A screen places a <ToastSlot /> inside a positioned panel to keep the toast beside the thing
// it is about; without one, the app's own slot at the foot of the window is used.
let slots: HTMLElement[] = [];
const slotListeners = new Set<() => void>();
const setSlots = (next: HTMLElement[]) => {
  slots = next;
  for (const l of slotListeners) l();
};
const subscribeSlots = (l: () => void) => {
  slotListeners.add(l);
  return () => slotListeners.delete(l);
};

export function ToastSlot({ fallback = false }: { fallback?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current!;
    setSlots(fallback ? [el, ...slots] : [...slots, el]);
    return () => setSlots(slots.filter((s) => s !== el));
  }, [fallback]);
  return <div ref={ref} className="toast-slot" data-default={fallback ? "" : undefined} />;
}

export function Toasts() {
  const shown = useSyncExternalStore(subscribe, () => current, () => null);
  const slot = useSyncExternalStore(subscribeSlots, () => slots.at(-1) ?? null, () => null);
  const windowSlot = useSyncExternalStore(subscribeSlots, () => slots.find((s) => s.dataset.default !== undefined) ?? null, () => null);
  const news = useSyncExternalStore(subscribe, () => notice, () => null);
  // The toast leaving stays on screen for its exit.
  const [leaving, setLeaving] = useState<Shown | null>(null);
  const last = useRef<Shown | null>(null);
  const held = useRef(false);
  useEffect(() => {
    const before = last.current;
    last.current = shown;
    if (shown || !before) return setLeaving(null);
    setLeaving(before);
    const done = setTimeout(() => setLeaving(null), LEAVE_MS);
    return () => clearTimeout(done);
  }, [shown]);
  useEffect(() => {
    if (!shown) return;
    held.current = false;
    const timer = setInterval(() => {
      if (!held.current) dismissToast();
    }, STAY_MS);
    return () => clearInterval(timer);
  }, [shown]);

  const item = shown ?? leaving;
  // Where the question stands on the toast showing, by its id, so a new toast starts unanswered.
  const [asked, setAsked] = useState<{ id: number; state: Asked } | null>(null);
  const state: Asked = item && asked?.id === item.id ? asked.state : { kind: "asking" };
  const setState = (next: Asked) => item && setAsked({ id: item.id, state: next });
  return (
    <>
      <ToastSlot fallback />
      {slot &&
        createPortal(
          // The live region is always there, so a screen reader hears each toast arrive.
          <div role="status" aria-live="polite" className="contents">
            {item && (
              <div
                key={item.id}
                className="toast"
                data-leaving={shown ? undefined : ""}
                data-replaced={shown?.replaced ? "" : undefined}
                data-ask={item.ask ? "" : undefined}
                onPointerEnter={() => (held.current = true)}
                onPointerLeave={() => (held.current = false)}
                onFocus={() => (held.current = true)}
                onBlur={() => (held.current = false)}
                onKeyDown={(e) => e.key === "Escape" && dismissToast()}
              >
                {item.icon && <Icon name={item.icon} size={17} />}
                <span className="toast-title">{item.title}</span>
                {item.what && (
                  <span className="toast-what" dir="auto">
                    {item.what}
                  </span>
                )}
                {item.actions && item.actions.length > 0 && (
                  <span className="toast-actions">
                    {item.actions.map((a) => (
                      <button
                        key={a.label}
                        type="button"
                        className="toast-action"
                        onClick={() => {
                          closeForAction();
                          a.onAction();
                        }}
                      >
                        {a.label}
                      </button>
                    ))}
                  </span>
                )}
                {item.ask && <Ask ask={item.ask} state={state} onState={setState} />}
              </div>
            )}
          </div>,
          slot,
        )}
      {windowSlot &&
        createPortal(
          <div role="status" aria-live="polite" className="contents">
            {news && (
              <div key={news.id} className="toast" data-notice="" onKeyDown={(e) => e.key === "Escape" && dismissNotice()}>
                {news.icon && <Icon name={news.icon} size={17} />}
                <span className="toast-title">{news.title}</span>
                <span className="toast-actions">
                  {news.actions.map((a) => (
                    <button
                      key={a.label}
                      type="button"
                      className="toast-action"
                      onClick={() => {
                        dismissNotice();
                        a.onAction();
                      }}
                    >
                      {a.label}
                    </button>
                  ))}
                  <button type="button" className="toast-action toast-close" aria-label={news.closeLabel} onClick={dismissNotice}>
                    <Icon name="x" size={15} />
                  </button>
                </span>
              </div>
            )}
          </div>,
          windowSlot,
        )}
    </>
  );
}

type Asked = { kind: "asking" } | { kind: "typing" } | { kind: "noted"; label: string };

// The question's three states, stacked in one place. Only the active one is seen and reachable; the others still hold
// their room, so the toast is as wide as its widest state from the start and never changes size.
function Ask({ ask, state, onState }: { ask: ToastAsk; state: Asked; onState: (s: Asked) => void }) {
  const otherRef = useRef<HTMLButtonElement>(null);
  const fieldRef = useRef<HTMLInputElement>(null);
  const groupRef = useRef<HTMLSpanElement>(null);
  // Answered: the pressed choice or the field is hidden, so focus moves on to the toast's first action (Undo) rather
  // than falling to the page.
  const noted = (label: string) => {
    const hadFocus = groupRef.current?.contains(document.activeElement) ?? false;
    onState({ kind: "noted", label });
    if (hadFocus) requestAnimationFrame(() => groupRef.current?.closest(".toast")?.querySelector<HTMLElement>(".toast-action")?.focus());
  };
  useEffect(() => {
    if (state.kind === "typing") fieldRef.current?.focus();
  }, [state.kind]);
  // Set once the field has had its answer or been left, so the blur its own removal may bring changes nothing.
  const settled = useRef(false);
  useEffect(() => {
    if (state.kind === "typing") settled.current = false;
  }, [state.kind]);
  const back = (refocus: boolean) => {
    if (settled.current) return;
    settled.current = true;
    onState({ kind: "asking" });
    if (refocus) requestAnimationFrame(() => otherRef.current?.focus());
  };
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Escape") {
      // Escape leaves the field only; the toast stays.
      e.stopPropagation();
      back(true);
    } else if (e.key === "Enter") {
      e.preventDefault();
      const text = e.currentTarget.value.trim();
      if (!text) return back(true);
      settled.current = true;
      noted(ask.other!.quote(text));
      ask.other!.onSave(text);
    }
  };
  const off = (kind: Asked["kind"]) => (state.kind === kind ? undefined : "");
  return (
    <span ref={groupRef} className="toast-ask" role="group" aria-label={ask.name}>
      <span className="toast-ask-layer" data-off={off("asking")}>
        <span className="toast-why" aria-hidden="true">
          {ask.label}
        </span>
        {ask.choices.map((c) => (
          <button
            key={c.label}
            type="button"
            className="toast-choice"
            onClick={() => {
              noted(c.label);
              c.onAction();
            }}
          >
            {c.label}
          </button>
        ))}
        {ask.other && (
          <button ref={otherRef} type="button" className="toast-choice" data-quiet="" onClick={() => onState({ kind: "typing" })}>
            {ask.other.label}
          </button>
        )}
      </span>
      {ask.other && (
        <span className="toast-ask-layer" data-off={off("typing")} data-fill="">
          {state.kind === "typing" && (
            <input
              ref={fieldRef}
              className="toast-field"
              dir="auto"
              aria-label={ask.other.field}
              placeholder={ask.other.field}
              maxLength={ask.other.max}
              onKeyDown={onKey}
              onBlur={() => back(false)}
            />
          )}
        </span>
      )}
      <span className="toast-ask-layer toast-noted" data-off={off("noted")} data-fill="">
        <Icon name="check" size={14} />
        <span className="toast-noted-text">
          {ask.done}
          {state.kind === "noted" && (
            <>
              {": "}
              {/* The answer in its own direction: typed words may be in either language. */}
              <bdi dir="auto">{state.label}</bdi>
            </>
          )}
        </span>
      </span>
    </span>
  );
}
