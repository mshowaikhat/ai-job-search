import { useEffect, useId, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@ui-sdk/react/button";
import { Checkbox, CheckboxGroup, CheckboxIndicator } from "@ui-sdk/react/checkbox";
import { Radio, RadioGroup, RadioIndicator } from "@ui-sdk/react/radio";
import { Switch, SwitchThumb } from "@ui-sdk/react/switch";
import { GlassTabs } from "@/components/liquid-glass/glass-tabs";
// choices.ts holds the server's lists with no file access, so the page can import their values.
import { CADENCES, EMPLOYMENT_TYPES, localDay, pausedOn, RUNTIMES, type BrowserWindow, type Cadence, type EmploymentType } from "../../server/choices.ts";
import type { Schedule } from "../../server/prefs.ts";
import type { ScheduleChange } from "../../server/settings.ts";
import {
  getModels, getSettings, getUpdate, modelsKey, runRefresh, saveSettings, SETTINGS_KEY, startUpdate, STATUS_KEY, UPDATE_KEY, type ModelOption, type Runtime,
  type SettingsChange, type SettingsView, type Status, type UpdateRun,
} from "../lib/api.ts";
import { dayAhead, formatDate, formatDay, formatTime, isolate, type Lang } from "../lib/format.ts";
import { useLang } from "../lib/i18n.tsx";
import { applyTextSize, storedTextSize, TEXT_SIZES, type TextSize } from "../lib/textSize.ts";
import type { MessageKey } from "../messages/en.ts";
import { OUTLINE, PRIMARY, SEGMENTED, SEGMENTED_LENS, SWITCH, SWITCH_THUMB, TEXT, useAct } from "./actions.ts";
import { Icon } from "./icons.tsx";
import { SpinningIcon } from "./Refresh.tsx";
import { FIELD, WAITING } from "./sheet.tsx";
import { GROUP, Loading, Unreachable } from "./states.tsx";

// Each name is written in its own language, so it reads the same whichever language the page is in.
const ENDONYMS: Record<Lang, string> = { en: "English", ar: "العربية" };
const LANGUAGES = (["en", "ar"] as const).map((value) => ({ value, label: <span lang={value}>{ENDONYMS[value]}</span> }));
// Product names stay in Latin script in either language.
const RUNTIME_NAMES: Record<Runtime, string> = { claude: "Claude Code", opencode: "OpenCode" };

function Tabs<T extends string>({ label, value, options, onChange }: { label: string; value: T | null; options: readonly { value: T; label: ReactNode }[]; onChange: (v: T) => void }) {
  return <GlassTabs aria-label={label} value={value} onValueChange={onChange} options={options} size="lg" highlightClassName={SEGMENTED_LENS} className={SEGMENTED} />;
}

// One row of a group: its label at the start and its control at the end, wrapping under the label when the window
// is narrow; a muted note under both when the setting needs one.
const ROW = "flex min-h-14 flex-col gap-1.5 border-border px-4 py-3 not-last:border-b";
function Row({ label, labelId, note, children, slot }: { label: ReactNode; labelId?: string; note?: ReactNode; children?: ReactNode; slot?: string }) {
  return (
    <li data-row data-slot={slot} className={ROW}>
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
        <span id={labelId} className="text-body">
          {label}
        </span>
        {children}
      </div>
      {note && <p className="max-w-[65ch] text-meta text-pretty text-text-muted">{note}</p>}
    </li>
  );
}

// A group: its heading, then a solid inset list. `state` is what saving its settings is doing, beside the heading.
function Group({ id, title, state, children }: { id: string; title: string; state?: ReactNode; children: ReactNode }) {
  return (
    <section aria-labelledby={`${id}-title`} data-slot={`settings-${id}`} className="flex flex-col gap-3">
      <div className="flex min-h-10 flex-wrap items-center justify-between gap-x-4 gap-y-1 px-1">
        <h2 id={`${id}-title`} className="text-row font-medium">
          {title}
        </h2>
        {state}
      </div>
      <ul className={GROUP}>{children}</ul>
    </section>
  );
}

type Save = { kind: "idle" } | { kind: "saving" } | { kind: "failed"; change: SettingsChange };

// A schedule change as the settings hold it: resuming (null) leaves no pausedUntil.
const scheduleOf = ({ pausedUntil, ...rest }: ScheduleChange): Schedule => (pausedUntil ? { ...rest, pausedUntil } : rest);

// What the next value of the settings will be once `change` is saved, so a control shows the choice at once.
function merged(view: SettingsView, change: SettingsChange): SettingsView {
  return {
    ...view,
    ...(change.scoring ? { scoring: change.scoring } : {}),
    ...(change.schedule ? { schedule: scheduleOf(change.schedule) } : {}),
    ...(change.browser ? { browser: change.browser } : {}),
    filters: { ...view.filters, ...change.filters },
  };
}

// Saving one group's settings: the control shows the new value straight away; the group says it is saving, and if the
// save fails it keeps the choice on screen, says so, and offers to try again.
function useSave() {
  const queries = useQueryClient();
  const [state, setState] = useState<Save>({ kind: "idle" });
  const save = async (change: SettingsChange) => {
    queries.setQueryData<SettingsView>(SETTINGS_KEY, (v) => v && merged(v, change));
    setState({ kind: "saving" });
    try {
      queries.setQueryData(SETTINGS_KEY, await saveSettings(change));
      setState({ kind: "idle" });
      void queries.invalidateQueries({ queryKey: STATUS_KEY });
    } catch {
      setState({ kind: "failed", change });
    }
  };
  return { state, save };
}

function SaveState({ save }: { save: ReturnType<typeof useSave> }) {
  const { t } = useLang();
  const { state } = save;
  return (
    <div data-row data-slot="save-state" data-state={state.kind} className="flex min-h-10 items-center gap-3">
      <span role="status" className="flex items-center gap-2 text-meta">
        {state.kind === "saving" && (
          <span className="flex items-center gap-2 text-text-muted">
            <SpinningIcon size={16} />
            {t("settings.saving")}
          </span>
        )}
        {state.kind === "failed" && (
          <span className="flex items-center gap-2 text-danger-text">
            <Icon name="warning" size={16} />
            {t("settings.saveFailed")}
          </span>
        )}
      </span>
      {state.kind === "failed" && (
        <Button data-action="save-retry" onClick={() => save.save(state.change)} className={OUTLINE}>
          {t("state.retry")}
        </Button>
      )}
    </div>
  );
}

// When the scheduled check runs next, naming its day ("Next: Today 12:26 pm", "Tomorrow", else the date), so a time is
// never read as today when it is tomorrow; while paused, the day checks start again; null while the server has not said.
function nextCheck(status: Status | null, schedule: Schedule, t: (key: MessageKey) => string, lang: Lang, now = new Date()): string | null {
  if (pausedOn(schedule, now)) return t("status.paused").replace("{day}", formatDay(schedule.pausedUntil!, lang, now));
  if (!status) return null;
  if (!status.nextRun) return t("status.noSchedule");
  const next = new Date(status.nextRun);
  const when = dayAhead(next, now);
  const day = when === "later" ? formatDate(next, lang, now) : t(`status.${when}`);
  return t("status.next").replace("{day}", day).replace("{time}", formatTime(next, lang));
}

// Settings: how the app looks first (kept in this browser, so it works even when the app cannot be reached), then
// scoring, the filters, blocked pages, the automatic checks and updates, each saved to preferences.json as it changes.
// The schedule is secondary (DESIGN): it lives here only, with what it depends on.
export function SettingsBody({ status }: { status: Status | null }) {
  const { t } = useLang();
  const query = useQuery({ queryKey: SETTINGS_KEY, queryFn: getSettings });
  return (
    <div data-slot="settings" className="flex w-full flex-col gap-8">
      <Look />
      {query.isError ? (
        <Unreachable title={t("settings.failed")} retry={() => query.refetch()} />
      ) : !query.data ? (
        <Loading />
      ) : (
        <>
          <Scoring view={query.data} />
          <FiltersGroup view={query.data} />
          <BrowserGroup view={query.data} />
          <Checks view={query.data} status={status} />
          <Update />
        </>
      )}
    </div>
  );
}

function Look() {
  const { t, lang, setLang } = useLang();
  const [size, setSize] = useState<TextSize>(storedTextSize);
  return (
    <ul data-slot="settings-look" className={GROUP}>
      <Row label={t("settings.language")} slot="language">
        <Tabs label={t("settings.language")} value={lang} options={LANGUAGES} onChange={setLang} />
      </Row>
      <Row label={t("settings.textSize")} slot="text-size">
        <Tabs
          label={t("settings.textSize")}
          value={size}
          options={TEXT_SIZES.map((value) => ({ value, label: t(`settings.textSize.${value}`) }))}
          onChange={(next) => {
            setSize(next);
            applyTextSize(next, true);
          }}
        />
      </Row>
    </ul>
  );
}

const fill = (template: string, values: Record<string, string>) => Object.entries(values).reduce((s, [k, v]) => s.replace(`{${k}}`, v), template);

// The AI that scores jobs: the runtime, then a model the runtime lists live (free ones marked, with what that means),
// then its effort. Nothing is chosen for the user; Save waits until the choice is whole, and the saved choice can be
// changed at any time.
function Scoring({ view }: { view: SettingsView }) {
  const { t } = useLang();
  const save = useSave();
  const saved = view.scoring;
  const [runtime, setRuntime] = useState<Runtime | null>(saved?.runtime ?? null);
  const [model, setModel] = useState<string | null>(saved?.model ?? null);
  const [effort, setEffort] = useState<string | null>(saved?.effort ?? null);
  const models = useQuery({ queryKey: modelsKey(runtime ?? "claude"), queryFn: () => getModels(runtime!), enabled: runtime !== null });
  const picked = models.data?.models.find((m) => m.id === model) ?? null;
  const needsEffort = !!picked && picked.efforts.length > 0;
  const whole = runtime !== null && picked !== null && (!needsEffort || (effort !== null && picked.efforts.includes(effort)));
  const changed = !saved || saved.runtime !== runtime || saved.model !== model || (saved.effort ?? null) !== (needsEffort ? effort : null);
  const runtimeName = runtime ? RUNTIME_NAMES[runtime] : "";
  const modelLabel = useId();
  const whyId = useId();
  // What is still missing, said only once Save is pressed without it (taste review: "Pick a model to save." beside a
  // disabled Save said it twice); a new pick clears it.
  const [tried, setTried] = useState(false);
  const missing: MessageKey | null = !models.data?.models.length ? null : !picked ? "settings.scoring.needModel" : needsEffort && !whole ? "settings.scoring.needEffort" : null;
  const why = tried ? missing : null;

  let list: ReactNode = null;
  if (runtime && models.isPending) {
    list = (
      <p className="flex items-center gap-2 text-meta text-text-muted">
        <SpinningIcon size={16} />
        {fill(t("settings.scoring.listing"), { runtime: runtimeName })}
      </p>
    );
  } else if (runtime && models.isError) {
    list = (
      <div className="flex flex-wrap items-center gap-3">
        <p className="text-meta text-danger-text">{t("settings.scoring.listFailed")}</p>
        <Button onClick={async () => void (await models.refetch())} className={OUTLINE}>
          {t("state.retry")}
        </Button>
      </div>
    );
  } else if (runtime && models.data && !models.data.installed) {
    list = <p className="text-meta text-text-muted">{fill(t("settings.scoring.notInstalled"), { runtime: runtimeName })}</p>;
  } else if (runtime && models.data && models.data.models.length === 0) {
    list = <p className="text-meta text-text-muted">{fill(t("settings.scoring.noModels"), { runtime: runtimeName })}</p>;
  } else if (models.data) {
    list = <ModelList models={models.data.models} value={model} labelledBy={modelLabel} onChange={(id) => (setModel(id), setEffort(null), setTried(false))} />;
  }

  return (
    <Group id="scoring" title={t("settings.scoring")} state={<SaveState save={save} />}>
      <Row label={t("settings.scoring.runtime")} slot="runtime" note={saved ? undefined : <span data-slot="not-chosen">{t("settings.scoring.notChosen")}</span>}>
        <Tabs
          label={t("settings.scoring.runtime")}
          value={runtime}
          options={RUNTIMES.map((r) => ({ value: r, label: <bdi>{RUNTIME_NAMES[r]}</bdi> }))}
          onChange={(r) => {
            setTried(false);
            setRuntime(r);
            if (r !== runtime) (setModel(null), setEffort(null));
          }}
        />
      </Row>
      {runtime && (
        <li data-row data-slot="models" className={ROW}>
          <span id={modelLabel} className="text-body">
            {t("settings.scoring.model")}
          </span>
          {list}
          {models.data?.models.some((m) => m.free) && <p data-slot="free-note" className="max-w-[65ch] text-meta text-pretty text-text-muted">{t("settings.scoring.freeNote")}</p>}
        </li>
      )}
      {needsEffort && (
        <Row label={t("settings.scoring.effort")} slot="effort">
          <Tabs
            label={t("settings.scoring.effort")}
            value={effort}
            options={picked!.efforts.map((e) => ({ value: e, label: EFFORTS.has(e) ? t(`settings.effort.${e}` as MessageKey) : <bdi>{e}</bdi> }))}
            onChange={(e) => (setEffort(e), setTried(false))}
          />
        </Row>
      )}
      {runtime && (
        // Save is always pressable; pressed before the choice is whole, the line beside it says what is missing.
        <li data-row className="flex flex-wrap items-center justify-end gap-x-4 gap-y-2 px-4 py-3">
          {why && (
            <p id={whyId} role="alert" data-slot="save-why" className="flex items-center gap-2 text-meta text-danger-text">
              <Icon name="warning" size={16} />
              {t(why)}
            </p>
          )}
          <Button
            data-action="scoring-save"
            disabled={save.state.kind === "saving"}
            aria-describedby={why ? whyId : undefined}
            focusableWhenDisabled
            onClick={() => {
              if (!whole) return setTried(true);
              if (changed) save.save({ scoring: { runtime, model: model!, effort: needsEffort ? effort : null } });
            }}
            className={`${PRIMARY} ${WAITING}`}
          >
            {t("settings.scoring.save")}
          </Button>
        </li>
      )}
    </Group>
  );
}

const EFFORTS = new Set(["low", "medium", "high", "xhigh", "max"]);

// The runtime's models, one radio each, by the name a person reads (DESIGN: no IDs), free ones marked in words beside
// it. Only where two models share a name does the runtime's id follow, muted, on a line of its own, as the one thing
// that tells them apart. A long list scrolls inside itself.
function ModelList({ models, value, labelledBy, onChange }: { models: ModelOption[]; value: string | null; labelledBy: string; onChange: (id: string) => void }) {
  const { t } = useLang();
  const shared = new Set(models.filter((m, i) => models.findIndex((o) => o.name === m.name) !== i).map((m) => m.name));
  return (
    <RadioGroup<string>
      value={value}
      onValueChange={(v) => v && onChange(v)}
      aria-labelledby={labelledBy}
      className="-mx-2 flex max-h-72 flex-col overflow-y-auto overscroll-contain"
    >
      {models.map((m) => (
        <label key={m.id} data-model={m.id} className="flex min-h-10 cursor-pointer items-center gap-3 rounded-control px-2 text-body hover:bg-hover">
          <Radio value={m.id} aria-label={[isolate(m.name), shared.has(m.name) ? isolate(m.id) : null, m.free ? t("settings.scoring.free") : null].filter(Boolean).join(", ")} className="group inline-flex size-6 shrink-0 items-center justify-center rounded-full">
            <span className="inline-flex size-5.5 items-center justify-center rounded-full border-2 border-border-strong group-data-checked:border-accent-solid">
              <RadioIndicator className="size-2.5 rounded-full bg-accent-solid" />
            </span>
          </Radio>
          <span className="flex min-w-0 flex-col py-1.5">
            <bdi dir="auto" data-slot="model-name" className="min-w-0 break-words">
              {m.name}
            </bdi>
            {shared.has(m.name) && (
              <bdi dir="ltr" data-slot="model-id" className="min-w-0 text-meta break-all text-text-muted">
                {m.id}
              </bdi>
            )}
          </span>
          {/* A muted word, not a chip: a chip's small type fell under the 13px floor (taste review). */}
          {m.free && (
            <span data-slot="free" className="shrink-0 text-meta text-text-muted">
              {t("settings.scoring.free")}
            </span>
          )}
        </label>
      ))}
    </RadioGroup>
  );
}

// Lists typed as text: commas in either script separate them.
const splitList = (text: string) => text.split(/[,،]/).map((w) => w.trim()).filter(Boolean);
const sameList = (a: string[], b: string[]) => a.length === b.length && a.every((w, i) => w === b[i]);

// A text field saved when it loses focus or Enter is pressed, and only when its value changed.
function SavedField({ id, value, placeholder, inputMode, onCommit, label, suffix }: {
  id: string;
  value: string;
  placeholder: string;
  inputMode?: "numeric" | "text";
  onCommit: (text: string) => void;
  label: string;
  suffix?: string;
}) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  const commit = () => text.trim() !== value && onCommit(text.trim());
  return (
    <span className="flex w-full max-w-90 items-center gap-2.5 md:w-auto md:min-w-72">
      <input
        id={id}
        aria-label={label}
        dir="auto"
        inputMode={inputMode}
        value={text}
        placeholder={placeholder}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => e.key === "Enter" && commit()}
        className={`${FIELD} min-w-0 flex-1 text-start`}
      />
      {suffix && <span className="shrink-0 text-meta whitespace-nowrap text-text-muted">{suffix}</span>}
    </span>
  );
}

const toDigits = (text: string) => text.replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x660)).replace(/[^\d]/g, "");

function FiltersGroup({ view }: { view: SettingsView }) {
  const { t } = useLang();
  const save = useSave();
  const f = view.filters;
  const id = useId();
  const typesLabel = `${id}-types`;
  return (
    <Group id="filters" title={t("settings.filters")} state={<SaveState save={save} />}>
      <Row label={<label htmlFor={`${id}-pay`}>{t("settings.filters.pay")}</label>} slot="pay">
        <SavedField
          id={`${id}-pay`}
          label={t("settings.filters.pay")}
          inputMode="numeric"
          value={f.salaryMin === null ? "" : String(f.salaryMin)}
          placeholder={t("settings.filters.payNone")}
          suffix={t("settings.filters.payUnit")}
          onCommit={(text) => {
            const n = Number(toDigits(text));
            void save.save({ filters: { salaryMin: n > 0 ? n : null } });
          }}
        />
      </Row>
      <Row label={<label htmlFor={`${id}-places`}>{t("settings.filters.places")}</label>} slot="places" note={t("settings.filters.listNote")}>
        <SavedField
          id={`${id}-places`}
          label={t("settings.filters.places")}
          value={f.places.join(", ")}
          placeholder={t("settings.filters.placesNone")}
          onCommit={(text) => !sameList(splitList(text), f.places) && void save.save({ filters: { places: splitList(text) } })}
        />
      </Row>
      <Row label={<label htmlFor={`${id}-remote`}>{t("settings.filters.remote")}</label>} slot="remote">
        <Switch id={`${id}-remote`} checked={f.remote} onCheckedChange={(remote: boolean) => void save.save({ filters: { remote } })} className={SWITCH}>
          <SwitchThumb className={SWITCH_THUMB} />
        </Switch>
      </Row>
      <li data-row data-slot="types" className={ROW}>
        <span id={typesLabel} className="text-body">
          {t("settings.filters.types")}
        </span>
        <CheckboxGroup
          aria-labelledby={typesLabel}
          value={f.employmentTypes}
          onValueChange={(v) => void save.save({ filters: { employmentTypes: v as EmploymentType[] } })}
          className="flex flex-wrap gap-2.5"
        >
          {EMPLOYMENT_TYPES.map((type) => (
            <label key={type} className="inline-flex">
              <Checkbox
                value={type}
                className="group/chip inline-flex min-h-10 cursor-pointer items-center gap-2 rounded-full bg-fill ps-3 pe-4 text-body font-medium pressable hover:bg-fill-hover data-checked:bg-accent-solid data-checked:text-on-accent forced-colors:border forced-colors:data-checked:outline-2"
              >
                <span className="inline-flex group-data-checked/chip:hidden">
                  <Icon name="plus" size={18} />
                </span>
                <CheckboxIndicator className="inline-flex">
                  <Icon name="check" size={18} />
                </CheckboxIndicator>
                {t(`settings.filters.type.${type}`)}
              </Checkbox>
            </label>
          ))}
        </CheckboxGroup>
        <p className="text-meta text-text-muted">{t("settings.filters.typesNote")}</p>
      </li>
      <Row label={<label htmlFor={`${id}-exclude`}>{t("settings.filters.exclude")}</label>} slot="exclude" note={t("settings.filters.listNote")}>
        <SavedField
          id={`${id}-exclude`}
          label={t("settings.filters.exclude")}
          value={f.excludeTitleTerms.join(", ")}
          placeholder={t("settings.filters.excludeNone")}
          onCommit={(text) => !sameList(splitList(text), f.excludeTitleTerms) && void save.save({ filters: { excludeTitleTerms: splitList(text) } })}
        />
      </Row>
    </Group>
  );
}

function BrowserGroup({ view }: { view: SettingsView }) {
  const { t } = useLang();
  const save = useSave();
  const options: { value: BrowserWindow; label: string }[] = [
    { value: "headless", label: t("settings.browser.headless") },
    { value: "visible", label: t("settings.browser.visible") },
  ];
  return (
    <Group id="browser" title={t("settings.browser")} state={<SaveState save={save} />}>
      <Row label={t("settings.browser.label")} slot="browser" note={t("settings.browser.note")}>
        <Tabs label={t("settings.browser.label")} value={view.browser} options={options} onChange={(browser) => void save.save({ browser })} />
      </Row>
    </Group>
  );
}

// The schedule: when the next check runs (or, paused, when checks start again, with Resume now), what it depends on, how
// often and at what time, whether it tells the user about new jobs, a pause until a day, and one check that looks
// further back than usual without changing the schedule.
function Checks({ view, status }: { view: SettingsView; status: Status | null }) {
  const { t, lang } = useLang();
  const save = useSave();
  const s = view.schedule;
  const paused = pausedOn(s, new Date());
  const next = nextCheck(status, s, t, lang);
  const id = useId();
  const change = (part: Partial<ScheduleChange>) => void save.save({ schedule: { ...s, ...part } });
  return (
    <Group id="checks" title={t("settings.checks")} state={<SaveState save={save} />}>
      <li data-row data-slot="checks" className={ROW}>
        {next && (
          <span className="flex min-h-10 flex-wrap items-center gap-x-4">
            <span data-fact="next" data-paused={paused ? "" : undefined} className="text-body tabular-nums">
              {next}
            </span>
            {paused && (
              <button type="button" data-action="resume" onClick={() => change({ pausedUntil: null })} className={TEXT}>
                {t("settings.checks.resume")}
              </button>
            )}
          </span>
        )}
        <p className="max-w-[65ch] text-meta text-pretty text-text-muted">{t("settings.checksNote")}</p>
      </li>
      <Row label={t("settings.checks.often")} slot="cadence">
        <Tabs<Cadence>
          label={t("settings.checks.often")}
          value={s.cadence}
          options={CADENCES.map((c) => ({ value: c, label: t(`settings.cadence.${c}`) }))}
          onChange={(cadence) => change({ cadence })}
        />
      </Row>
      <Row label={<label htmlFor={`${id}-at`}>{t("settings.checks.at")}</label>} slot="time">
        <input
          id={`${id}-at`}
          type="time"
          dir="ltr"
          defaultValue={s.time}
          key={s.time}
          onBlur={(e) => e.target.value && e.target.value !== s.time && change({ time: e.target.value as Schedule["time"] })}
          className={`${FIELD} max-w-40 tabular-nums`}
        />
      </Row>
      <Row label={<label htmlFor={`${id}-notify`}>{t("settings.checks.notify")}</label>} slot="notify">
        <Switch id={`${id}-notify`} checked={s.notify} onCheckedChange={(notify: boolean) => change({ notify })} className={SWITCH}>
          <SwitchThumb className={SWITCH_THUMB} />
        </Switch>
      </Row>
      {/* A day from tomorrow on; picked, it saves, and the line above says until when, with Resume now. */}
      <Row label={<label htmlFor={`${id}-pause`}>{t("settings.checks.pause")}</label>} slot="pause">
        <input
          id={`${id}-pause`}
          type="date"
          dir="ltr"
          min={tomorrow()}
          defaultValue={paused ? s.pausedUntil : ""}
          key={s.pausedUntil ?? "running"}
          onBlur={(e) => e.target.value !== (paused ? s.pausedUntil : "") && change({ pausedUntil: e.target.value || null })}
          onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
          className={`${FIELD} max-w-48 tabular-nums`}
        />
      </Row>
      <LookBack />
    </Group>
  );
}

const tomorrow = () => localDay(new Date(Date.now() + 86_400_000));

const LOOK_BACK = [7, 14, 30] as const;

// One check that reads further back than the schedule's usual window, which the next check returns to. It runs like
// the bar's Refresh: the bar's button counts the companies as it goes.
function LookBack() {
  const { t } = useLang();
  const act = useAct();
  const [days, setDays] = useState<(typeof LOOK_BACK)[number]>(30);
  const label = useId();
  return (
    <li data-row data-slot="look-back" className={`${ROW} gap-3`}>
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
        <span id={label} className="text-body">
          {t("settings.checks.lookBack")}
        </span>
        {/* The choice sets a value and Check now acts at once, so the action sits under the choice, not beside it
            (release review: two kinds of control on one row read as one). */}
        <span className="flex flex-col items-end gap-3">
          <Tabs
            label={t("settings.checks.lookBack")}
            value={String(days)}
            options={LOOK_BACK.map((d) => ({ value: String(d), label: t(`settings.checks.lookBack.${d}`) }))}
            onChange={(d) => setDays(Number(d) as (typeof LOOK_BACK)[number])}
          />
          <Button data-action="look-back" aria-describedby={label} onClick={() => act(() => runRefresh(undefined, days))} pendingAnnouncement={t("action.pending")} className={OUTLINE}>
            {t("settings.checks.lookBackRun")}
          </Button>
        </span>
      </div>
    </li>
  );
}

// Update: `git pull` in the app's folder, with what it prints shown as it comes, then one plain line for how it went.
function Update() {
  const { t } = useLang();
  const queries = useQueryClient();
  const run = useQuery({ queryKey: UPDATE_KEY, queryFn: getUpdate }).data ?? null;
  const [asking, setAsking] = useState(false);
  // The app itself did not take the request, so git never ran.
  const [unsent, setUnsent] = useState(false);
  const running = asking || (run !== null && !run.finished);
  const failed = !running && (unsent || run?.finished?.ok === false);
  const start = async () => {
    setAsking(true);
    setUnsent(false);
    try {
      const started = await startUpdate();
      // The run's own events can arrive before this answer does; a quick update may already be over.
      queries.setQueryData<UpdateRun | null>(UPDATE_KEY, (seen) => (seen?.id === started.id && (seen.finished || seen.lines.length > started.lines.length) ? seen : started));
    } catch {
      setUnsent(true);
    } finally {
      setAsking(false);
    }
  };
  const result = !run?.finished || running ? null : run.finished.ok ? t(run.finished.changed ? "settings.update.changed" : "settings.update.current") : null;
  return (
    <Group id="update" title={t("settings.update")}>
      <li data-row data-slot="update" data-state={running ? "running" : failed ? "failed" : run?.finished ? "done" : "idle"} className={`${ROW} gap-3`}>
        <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
          <span role="status" className="flex min-h-10 items-center gap-2 text-body">
            {running ? (
              <>
                <SpinningIcon size={18} />
                {t("settings.update.running")}
              </>
            ) : failed ? (
              <span className="flex items-center gap-2 text-danger-text">
                <Icon name="warning" size={18} />
                {t("settings.update.failed")}
              </span>
            ) : (
              (result ?? t("settings.update.about"))
            )}
          </span>
          {!running && (
            <Button data-action="update" onClick={start} className={failed ? PRIMARY : OUTLINE}>
              {failed ? t("state.retry") : t("settings.update.action")}
            </Button>
          )}
        </div>
        {run && run.lines.length > 0 && (
          // git speaks English, left to right, whichever language the page is in.
          <ol aria-label={t("settings.update.output")} dir="ltr" lang="en" data-slot="update-output" tabIndex={0} className="flex max-h-48 flex-col gap-0.5 overflow-y-auto overscroll-contain rounded-field bg-bg px-4 py-3 text-meta break-words text-text-muted inset-ring inset-ring-border">
            {run.lines.map((line, i) => (
              <li key={i}>{line}</li>
            ))}
          </ol>
        )}
      </li>
    </Group>
  );
}
