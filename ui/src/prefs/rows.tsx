// The rows of the Preferences screen: lists of the person's own words, fixed choices, the most years asked and the minimum pay. Every row
// shows its change at once, saves it, says what the change did to the jobs listed now, and offers the way back.
import { useEffect, useId, useState } from "react";
import type { Apply, Effect, Filters, GroupCounts } from "../lib/api.ts";
import { formatNumber } from "../lib/format.ts";
import { useLang } from "../lib/i18n.tsx";
import { placeName } from "../lib/places.ts";
import type { MessageKey } from "../messages/index.ts";
import { Choices, Words } from "../ui/Choices.tsx";
import { Segmented } from "../ui/Controls.tsx";
import { levelYears } from "../../server/choices.ts";
import type { ProgramKind } from "../../server/relevance.ts";
import { Row, useSave } from "../ui/Sheet.tsx";
import { toast } from "../ui/Toast.tsx";
import { movedWords, shown, toggled } from "./model.ts";

// What both panels use to change things: every change is shown at once, saved, counted and undoable.
export type Changes = {
  filters: Filters;
  // Saves preference fields and resolves with what that did to the jobs listed now.
  save: (patch: Partial<Filters>) => Promise<Effect | null>;
  // Makes one offered change and resolves with its way back.
  make: (apply: Apply, jobId?: string) => Promise<() => Promise<void>>;
  // Reads the counts and the rules again after a rule changed.
  refresh: () => void;
  showCounts: (counts: GroupCounts) => void;
  failed: () => void;
};

// After a save: say what moved, with the way back. `removed` is a word that was taken off a list, which gets its Undo
// even when no job moved.
function useSaved(changes: Changes) {
  const words = useLang();
  return (effect: Effect | null | undefined, old: Partial<Filters>, removed?: string) => {
    if (effect === undefined) return;
    const moved = effect ? movedWords(effect, words) : null;
    if (!moved && removed === undefined) return;
    toast({
      title: moved ?? words.t("prefs.removed"),
      what: removed,
      icon: effect?.aside ? "eye-slash" : "check",
      actions: [{ label: words.t("common.undo"), onAction: () => void changes.save(old).catch(changes.failed) }],
    });
  };
}

type ListField = "roles" | "places" | "excludeTitleTerms";

// A list of the person's own words: job titles, places, or the title words they leave out. `more` follows the hint.
export function WordsRow({ field, label, hint, more, add, empty, changes }: {
  field: ListField; label: MessageKey; hint?: MessageKey; more?: string; add: MessageKey; empty?: MessageKey; changes: Changes;
}) {
  const { t, lang } = useLang();
  const [state, run] = useSave();
  const saved = useSaved(changes);
  const list = changes.filters[field];
  const send = async (next: string[], removed?: string) =>
    saved(await run(changes.save({ [field]: next })), { [field]: list }, removed !== undefined && field === "places" ? placeName(removed, lang) : removed);
  return (
    <Row label={t(label)} hint={hint && (more ? `${t(hint)} ${more}` : t(hint))} save={state} data-row={field}>
      <Words
        label={t(label)}
        value={list}
        placeholder={list.length === 0 && empty ? `${t(empty)}. ${t(add)}` : t(add)}
        addLabel={t("prefs.add")}
        removeLabel={(word) => t("prefs.remove", { word })}
        show={field === "places" ? (place) => placeName(place, lang) : undefined}
        onAdd={(word) => void send([...list, word])}
        onRemove={(word) => void send(list.filter((w) => w !== word), word)}
      />
    </Row>
  );
}

type ChoiceField = "experience" | "workModes" | "employmentTypes";

// A few fixed choices, any number of them on. A stored empty list means all of them, so all show as on; the last one
// on stays on, and the row says so.
export function ChoiceRow<K extends ChoiceField>({ field, all, label, hint, name, changes }: {
  field: K; all: readonly Filters[K][number][]; label: MessageKey; hint: MessageKey; name: (value: Filters[K][number]) => MessageKey; changes: Changes;
}) {
  type V = Filters[K][number];
  const { t } = useLang();
  const [state, run] = useSave();
  const saved = useSaved(changes);
  const [refused, setRefused] = useState(false);
  const stored = changes.filters[field] as readonly V[];
  useEffect(() => {
    if (!refused) return;
    const timer = setTimeout(() => setRefused(false), 3200);
    return () => clearTimeout(timer);
  }, [refused]);
  const toggle = async (value: V) => {
    const next = toggled(stored, all, value);
    if (!next) return setRefused(true);
    setRefused(false);
    saved(await run(changes.save({ [field]: next } as Partial<Filters>)), { [field]: stored } as Partial<Filters>);
  };
  return (
    <Row
      label={t(label)}
      // The refusal takes the hint's place without taking its room, so the row keeps its height.
      hint={
        <span className="swap">
          <span aria-hidden={refused}>{t(hint)}</span>
          {refused && <span role="alert">{t("prefs.keepOne")}</span>}
        </span>
      }
      save={state}
      data-row={field}
    >
      <Choices label={t(label)} options={all.map((value) => ({ value, label: t(name(value)) }))} value={shown(stored, all)} onToggle={(value) => void toggle(value)} />
    </Row>
  );
}

// One kind of programme, yes or no: a company's graduate programmes, or Tamheer. Unanswered, neither is chosen and the
// hint says what yes does.
export function ProgramsRow({ kind, changes }: { kind: ProgramKind; changes: Changes }) {
  const { t } = useLang();
  const [state, run] = useSave();
  const saved = useSaved(changes);
  const field = kind === "graduate" ? "graduatePrograms" : "tamheer";
  const stored = changes.filters[field];
  const choose = async (value: "yes" | "no") => {
    const next = value === "yes";
    if (next !== stored) saved(await run(changes.save({ [field]: next })), { [field]: stored });
  };
  return (
    <Row label={t(`prefs.programs.${kind}.label`)} hint={t(`prefs.programs.${kind}.hint`)} save={state} data-row={field}>
      <Segmented
        label={t(`prefs.programs.${kind}.label`)}
        value={stored === null ? null : stored ? "yes" : "no"}
        options={[{ value: "yes", label: t("prefs.programs.yes") }, { value: "no", label: t("prefs.programs.no") }]}
        onChange={(value) => void choose(value)}
      />
    </Row>
  );
}

// The lowest monthly pay worth applying for, in riyals. Empty is no minimum. Saved when the field is left or Enter is pressed.
export function PayRow({ changes }: { changes: Changes }) {
  const { t, lang } = useLang();
  const id = useId();
  const [state, run] = useSave();
  const saved = useSaved(changes);
  const stored = changes.filters.salaryMin;
  const text = (n: number | null) => (n === null ? "" : formatNumber(n, lang));
  const [draft, setDraft] = useState(text(stored));
  useEffect(() => setDraft(stored === null ? "" : formatNumber(stored, lang)), [stored, lang]);
  const commit = async () => {
    const digits = draft.replace(/\D/g, "");
    const next = digits === "" || Number(digits) === 0 ? null : Number(digits);
    setDraft(text(next));
    if (next !== stored) saved(await run(changes.save({ salaryMin: next })), { salaryMin: stored });
  };
  return (
    <Row label={t("prefs.pay.label")} labelFor={id} hint={t("prefs.pay.hint")} save={state} data-row="salaryMin">
      <div className="sheet-line">
        <input
          id={id}
          className="input number wide"
          inputMode="numeric"
          value={draft}
          placeholder={t("prefs.pay.none")}
          onChange={(e) => setDraft(e.target.value.replace(/[^\d,]/g, "").slice(0, 9))}
          onBlur={() => void commit()}
          onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
        />
        <span>{t("prefs.pay.unit")}</span>
      </div>
    </Row>
  );
}

// The most years of experience a job may ask for: the person's own limit, else the one of their levels, which the box
// shows too. An emptied box is no limit, whatever the levels say; 0 keeps only jobs that ask for none. Only scored jobs
// say how many years they ask, so the limit moves nothing else.
export function YearsRow({ changes }: { changes: Changes }) {
  const { t, lang } = useLang();
  const id = useId();
  const [state, run] = useSave();
  const saved = useSaved(changes);
  const stored = changes.filters.maxYearsAsked;
  const fromLevels = levelYears(changes.filters.experience);
  const limit = stored === "none" ? null : (stored ?? fromLevels);
  const text = limit === null ? "" : formatNumber(limit, lang);
  const [draft, setDraft] = useState(text);
  useEffect(() => setDraft(text), [text]);
  const send = async (next: Filters["maxYearsAsked"]) => saved(await run(changes.save({ maxYearsAsked: next })), { maxYearsAsked: stored });
  const commit = async () => {
    const digits = draft.replace(/\D/g, "");
    const next = digits === "" ? null : Number(digits);
    setDraft(next === null ? "" : formatNumber(next, lang));
    if (next !== limit) await send(next ?? "none");
  };
  const hint = stored === null && fromLevels !== null ? "prefs.years.fromLevels" : limit === null ? "prefs.years.off" : "prefs.years.hint";
  return (
    <Row label={t("prefs.years.label")} labelFor={id} hint={t(hint)} save={state} data-row="maxYearsAsked">
      <div className="sheet-line">
        <input
          id={id}
          className="input number wide"
          inputMode="numeric"
          value={draft}
          placeholder={t("prefs.years.none")}
          onChange={(e) => setDraft(e.target.value.replace(/\D/g, "").slice(0, 2))}
          onBlur={() => void commit()}
          onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
        />
        <span>{t("prefs.years.unit")}</span>
        {stored !== null && fromLevels !== null && stored !== fromLevels && (
          <button type="button" className="text-btn" onClick={() => void send(null)}>
            {t("prefs.years.useLevels", { n: formatNumber(fromLevels, lang) })}
          </button>
        )}
      </div>
    </Row>
  );
}
