// A sheet of settings: titled sections of rows, each row a label, what it means in a line, the control, and a mark at
// the row's end that says the change was saved. A change shows at once and is saved in the background; the mark sits
// in a place of its own, so nothing on the row moves while that happens.
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useLang } from "../lib/i18n.tsx";
import { Icon } from "./Icon.tsx";

export type SaveState = "idle" | "saving" | "saved" | "failed";

const SHOWN_MS = 2200;

// One row's save. `run` follows a save to its end and resolves with its answer, or with undefined when it failed (the
// caller then puts the old value back). "saved" fades by itself; "failed" stays until the next try.
export function useSave(): [SaveState, <T>(work: Promise<T>) => Promise<T | undefined>] {
  const [state, setState] = useState<SaveState>("idle");
  const latest = useRef(0);
  const timer = useRef(0);
  useEffect(() => () => clearTimeout(timer.current), []);
  const run = useCallback(async <T,>(work: Promise<T>): Promise<T | undefined> => {
    const mine = ++latest.current;
    clearTimeout(timer.current);
    setState("saving");
    try {
      const result = await work;
      if (mine === latest.current) {
        setState("saved");
        timer.current = window.setTimeout(() => mine === latest.current && setState("idle"), SHOWN_MS);
      }
      return result;
    } catch {
      if (mine === latest.current) setState("failed");
      return undefined;
    }
  }, []);
  return [state, run];
}

// "Saved", "Not saved", or (only when a save takes a while) "Saving". Always in the page, so a screen reader hears
// the change and nothing shifts when it shows.
export function SaveMark({ state }: { state: SaveState }) {
  const { t } = useLang();
  return (
    <span className="save-mark" data-state={state} role="status">
      {state === "saved" && (
        <>
          <Icon name="check" size={14} />
          {t("save.saved")}
        </>
      )}
      {state === "failed" && (
        <>
          <Icon name="warning-circle" size={14} />
          {t("save.failed")}
        </>
      )}
      {state === "saving" && (
        <>
          <Icon name="circle-notch" size={14} className="spin" />
          {t("save.saving")}
        </>
      )}
    </span>
  );
}

export function Section({ title, lead, children }: { title: string; lead?: string; children: ReactNode }) {
  return (
    <section className="sheet-section">
      <header className="sheet-head">
        <h2>{title}</h2>
        {lead && <p>{lead}</p>}
      </header>
      {children}
    </section>
  );
}

// The sentence under a control, when it is one of a few: every one of them is laid in the same place and only `shown`
// is seen, so the row is as tall as its longest sentence and nothing under it moves when the sentence changes.
export function Note<K extends string>({ shown, options, tone }: { shown: K; options: Record<K, ReactNode>; tone?: "error" }) {
  return (
    <p className="sheet-note sheet-notes" role="status" data-tone={tone}>
      {(Object.keys(options) as K[]).map((key) => (
        <span key={key} aria-hidden={key === shown ? undefined : true} data-note={key}>
          {options[key]}
        </span>
      ))}
    </p>
  );
}

// The word beside a switch. Both words are laid in the same place, so what follows the switch on its line stays where
// it is when the switch is turned.
export function OnOff({ on }: { on: boolean }) {
  const { t } = useLang();
  return (
    <span className="sheet-onoff" aria-hidden="true">
      <span data-shown={on || undefined}>{t("settings.on")}</span>
      <span data-shown={!on || undefined}>{t("settings.off")}</span>
    </span>
  );
}

// `label` names the row; pass `labelFor` when the row holds one field, or `labelId` to name a group of controls with
// it. `save` shows the row's mark.
export function Row({ label, hint, labelFor, labelId, save, children, ...rest }: {
  label: string; hint?: ReactNode; labelFor?: string; labelId?: string; save?: SaveState; children: ReactNode; "data-row"?: string;
}) {
  return (
    <div className="sheet-row" {...rest}>
      <div className="sheet-label">
        {labelFor ? <label htmlFor={labelFor}>{label}</label> : <span id={labelId}>{label}</span>}
        {hint && <p>{hint}</p>}
      </div>
      <div className="sheet-control">{children}</div>
      {save && <SaveMark state={save} />}
    </div>
  );
}
