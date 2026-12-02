// One toast at a time: what just happened, the thing it happened to, and the way back. A new toast replaces the one
// showing. It stays 9 seconds, and waits while the pointer or focus is on it.
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { Icon, type IconName } from "./Icon.tsx";

export type ToastAction = { label: string; onAction: () => void };
// An optional question under the toast, answered with one press or not at all ("Why?" and two or three reasons). The
// pressed answer stays in its place, so nothing moves; the toast stays until it times out as usual.
export type ToastAsk = { label: string; name: string; done: string; choices: ToastAction[] };
export type ToastSpec = { title: string; what?: string; icon?: IconName; actions?: ToastAction[]; ask?: ToastAsk };
type Shown = ToastSpec & { id: number };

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
  current = { ...spec, id: ++ids };
  emit();
}

export function dismissToast() {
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
  // The answer pressed on the toast showing, by its id, so a new toast starts unanswered.
  const [answered, setAnswered] = useState<{ id: number; label: string } | null>(null);
  const answer = item && answered?.id === item.id ? answered.label : null;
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
                          dismissToast();
                          a.onAction();
                        }}
                      >
                        {a.label}
                      </button>
                    ))}
                  </span>
                )}
                {item.ask && (
                  <span className="toast-ask" role="group" aria-label={item.ask.name}>
                    {answer === null ? (
                      <>
                        <span className="toast-why" aria-hidden="true">
                          {item.ask.label}
                        </span>
                        {item.ask.choices.map((c) => (
                          <button
                            key={c.label}
                            type="button"
                            className="toast-choice"
                            onClick={() => {
                              setAnswered({ id: item.id, label: c.label });
                              c.onAction();
                            }}
                          >
                            {c.label}
                          </button>
                        ))}
                      </>
                    ) : (
                      <span className="toast-noted">
                        <Icon name="check" size={14} />
                        {`${item.ask.done}: ${answer}`}
                      </span>
                    )}
                  </span>
                )}
              </div>
            )}
          </div>,
          slot,
        )}
    </>
  );
}
