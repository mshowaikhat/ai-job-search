import { useEffect, useId, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { DatePicker, DatePickerContent, DatePickerPreset, DatePickerTrigger } from "@ui-sdk/react/date-picker";
import { CADENCES, pausedOn, RUNTIMES, type BrowserWindow, type Cadence, type Runtime } from "../../server/choices.ts";
import { ApiError, getModels, getUpdate, modelsKey, saveLanguage, startUpdate, UPDATE_KEY, type SettingsView, type Status, type UpdateRun } from "../lib/api.ts";
import { dayAhead, formatDay, formatLongDate, formatTime } from "../lib/format.ts";
import { useLang } from "../lib/i18n.tsx";
import { useNow } from "../lib/now.ts";
import { useSettings } from "../lib/settings.ts";
import { MODES, setMode, setTheme, THEMES, useLook } from "../lib/theme.ts";
import { Button } from "../ui/Button.tsx";
import { Segmented, Switch } from "../ui/Controls.tsx";
import { Frame, Panel } from "../ui/Frame.tsx";
import { Icon } from "../ui/Icon.tsx";
import { Scroll } from "../ui/Scroll.tsx";
import { Select } from "../ui/Select.tsx";
import { Note, OnOff, Row, Section, useSave } from "../ui/Sheet.tsx";
import { Skeleton, State } from "../ui/State.tsx";
import { Month, useCalendarLocale } from "../tracker/DayPicker.tsx";
import { firstPauseEnd, pauseEnd, PAUSES, perCheckOf, scheduleChoice, timeChoices, withSchedule, type ScheduleChoice } from "./model.ts";

type Change = ReturnType<typeof useSettings>["change"];

const RUNTIME_NAMES: Record<Runtime, string> = { claude: "Claude Code", opencode: "OpenCode" };
const DEFAULT_EFFORT = "default";
// The effort levels the runtimes name today, in words; one they add later shows under its own name.
const EFFORT_WORDS = ["low", "medium", "high", "xhigh", "max"] as const;
const isNamed = (effort: string): effort is (typeof EFFORT_WORDS)[number] => (EFFORT_WORDS as readonly string[]).includes(effort);

export function Settings({ status }: { status: Status | null }) {
  const { t } = useLang();
  const { settings, query, change } = useSettings();

  if (query.isError && !settings) {
    const kind = query.error instanceof ApiError && query.error.code === "offline" ? "offline" : query.error instanceof ApiError && query.error.code === "bad_files" ? "files" : "generic";
    return (
      <Frame className="settings">
        <Panel className="sheet">
          <div className="sheet-solo">
            <State tone="error" title={t(`error.${kind}.title`)} body={t(`error.${kind}.body`)}>
              <Button variant="primary" onClick={() => void query.refetch()}>
                {t("common.retry")}
              </Button>
            </State>
          </div>
        </Panel>
      </Frame>
    );
  }

  return (
    <Frame className="settings">
      <Panel className="sheet" aria-busy={!settings || undefined}>
        <Scroll className="sheet-body">
          <Section title={t("settings.find.title")}>
            {settings ? (
              <>
                <ScheduleRow settings={settings} status={status} change={change} />
                <LinkedInRow settings={settings} change={change} />
                <BrowserRow settings={settings} change={change} />
              </>
            ) : (
              <RowsSkeleton rows={3} />
            )}
          </Section>
          <Section title={t("settings.score.title")}>
            {settings ? (
              <>
                <AiRow settings={settings} change={change} />
                <AutoRow settings={settings} change={change} />
              </>
            ) : (
              <RowsSkeleton rows={2} />
            )}
          </Section>
        </Scroll>
      </Panel>
      <Panel className="sheet">
        <Scroll className="sheet-body">
          <Section title={t("settings.app.title")}>
            <LookRows />
            <UpdateRow />
          </Section>
        </Scroll>
      </Panel>
    </Frame>
  );
}

function RowsSkeleton({ rows }: { rows: number }) {
  return (
    <div className="sheet-skeleton" aria-hidden="true">
      {Array.from({ length: rows }, (_, i) => (
        <div className="sheet-row" key={i}>
          <Skeleton width={120} height={14} />
          <Skeleton width={i % 2 ? 220 : 320} height={36} />
        </div>
      ))}
    </div>
  );
}

// How often the app looks for jobs by itself, when, and whether it says so. "Off" keeps the time and the notice as
// they are, greyed, so turning it on again brings them back.
function ScheduleRow({ settings, status, change }: { settings: SettingsView; status: Status | null; change: Change }) {
  const { t, lang } = useLang();
  const now = useNow();
  const [save, run] = useSave();
  const timeId = useId();
  const notifyId = useId();
  const schedule = settings.schedule;
  const task = status?.schedule ?? null;
  const choice = scheduleChoice(schedule, task?.installed ?? null);
  const off = choice === "off";
  const send = (next: SettingsView["schedule"], resume = false) =>
    void run(change((s) => ({ ...s, schedule: next }), { schedule: { ...next, pausedUntil: resume ? null : next.pausedUntil } })).catch(() => {});
  const choose = (next: ScheduleChoice) => send(withSchedule(schedule, next));
  // A time of day as the page's language says it, on any day.
  const clock = (time: string) => formatTime(new Date(2000, 0, 1, Number(time.slice(0, 2)), Number(time.slice(3, 5))), lang);

  const next = task?.nextRun ? new Date(task.nextRun) : null;
  const nextDay = next ? dayAhead(next, now) : null;
  // A pause ends by itself on its day: from then on the row reads as not paused, whatever the file still says.
  const paused = !off && pausedOn(schedule, now) ? schedule.pausedUntil! : null;
  // Pausing or resuming hides the control that did it, so focus goes to the one that undoes it.
  const moved = useRef(false);
  useEffect(() => {
    if (!moved.current) return;
    moved.current = false;
    document.querySelector<HTMLElement>(`[data-row=schedule] [data-action=${paused ? "resume" : "pause"}]`)?.focus();
  }, [paused]);
  const pause = (pausedUntil: string | undefined) => {
    moved.current = true;
    send({ ...schedule, pausedUntil }, pausedUntil === undefined);
  };
  // The row says one thing about a change: while Windows is being told, and when it refused, the note below says so,
  // and "Saved" beside either would be a second answer.
  const mark = task?.saving || (task?.error && !off) ? "idle" : save;
  return (
    <Row label={t("settings.schedule.label")} save={mark} data-row="schedule">
      <Segmented<ScheduleChoice>
        label={t("settings.schedule.label")}
        value={choice}
        onChange={choose}
        options={(["off", ...CADENCES] as const).map((value) => ({ value, label: t(`settings.schedule.${value}`) }))}
      />
      <div className="sheet-line" data-off={off || undefined}>
        <label htmlFor={timeId}>{t("settings.schedule.at")}</label>
        <span className="sheet-time">
          <Select
            id={timeId}
            label={t("settings.schedule.at")}
            value={schedule.time}
            disabled={off}
            options={timeChoices(schedule.time).map((value) => ({ value, label: clock(value) }))}
            onChange={(time) => time !== schedule.time && send({ ...schedule, time: time as typeof schedule.time })}
          />
        </span>
        <span className="sheet-switch">
          <Switch id={notifyId} labelledBy={`${notifyId}-label`} checked={schedule.notify} disabled={off} onChange={(notify) => send({ ...schedule, notify })} />
          <label id={`${notifyId}-label`} htmlFor={notifyId}>
            {t("settings.schedule.notify")}
          </label>
        </span>
      </div>
      <Note
        shown={choice === null ? "reading" : off ? "off" : task?.saving ? "applying" : task?.error ? "failed" : paused ? "paused" : "on"}
        tone={task?.error && !off && !task.saving ? "error" : undefined}
        options={{
          reading: t("settings.schedule.reading"),
          off: t("settings.schedule.offNote"),
          applying: (
            <>
              <Icon name="circle-notch" size={14} className="spin" />
              {t("settings.schedule.applying")}
            </>
          ),
          failed: (
            <>
              {t("settings.schedule.failed")}{" "}
              <button type="button" className="link" onClick={() => send(schedule)}>
                {t("common.retry")}
              </button>
            </>
          ),
          paused: paused && (
            <>
              {t("settings.schedule.paused", { day: formatDay(paused, lang, now) })}{" "}
              <button type="button" className="link" data-action="resume" onClick={() => pause(undefined)}>
                {t("settings.schedule.resume")}
              </button>
            </>
          ),
          // Laid out even while off or reading, hidden, so turning the schedule on or off moves nothing below it.
          on: (
            <>
              {t(`settings.schedule.means.${choice === null || off ? schedule.cadence : choice}`)}
              {next && nextDay && (
                <>
                  {" "}
                  {t(`settings.schedule.next.${nextDay}`, { day: formatLongDate(next, lang, now), time: formatTime(next, lang) })}
                </>
              )}{" "}
              <PauseUntil now={now} onPick={pause} />
            </>
          ),
        }}
      />
      {/* Another copy of the app on this computer keeps its own schedule, which nothing here changes. */}
      {task?.otherCopies.map((folder) => (
        <p key={folder} className="sheet-note" data-other-copy="">
          {t("settings.schedule.otherCopy")}{" "}
          <bdi dir="ltr">{folder}</bdi>
        </p>
      ))}
    </Row>
  );
}

// "Pause": the lengths most people mean at one press, or the day checks start again, picked in the app's calendar.
// It pauses the scheduled checks only; Find new jobs works throughout.
function PauseUntil({ now, onPick }: { now: Date; onPick: (day: string) => void }) {
  const { t } = useLang();
  return (
    <DatePicker value={null} min={firstPauseEnd(now)} onValueChange={(day) => typeof day === "string" && onPick(day)} {...useCalendarLocale()}>
      <DatePickerTrigger className="link" data-action="pause" aria-label={t("settings.pause.action")}>
        {t("settings.pause.action")}
      </DatePickerTrigger>
      <DatePickerContent className="calendar pause" aria-label={t("settings.pause.title")} side="bottom" align="start" sideOffset={6} collisionPadding={12}>
        <p className="pause-lead">{t("settings.pause.title")}</p>
        <div className="pause-presets">
          {PAUSES.map((p) => (
            <DatePickerPreset key={p} value={pauseEnd(p, now)} className="btn btn-sm" data-pause={p}>
              {t(`settings.pause.${p}`)}
            </DatePickerPreset>
          ))}
        </div>
        <p className="pause-lead">{t("settings.pause.orDay")}</p>
        <Month />
      </DatePickerContent>
    </DatePicker>
  );
}

function LinkedInRow({ settings, change }: { settings: SettingsView; change: Change }) {
  const { t } = useLang();
  const [save, run] = useSave();
  const id = useId();
  return (
    <Row label="LinkedIn" labelFor={id} save={save} data-row="linkedin">
      <span className="sheet-switch">
        <Switch id={id} checked={settings.linkedin} onChange={(linkedin) => void run(change((s) => ({ ...s, linkedin }), { linkedin })).catch(() => {})} />
        <OnOff on={settings.linkedin} />
      </span>
      <p className="sheet-note">{t("settings.linkedin.hint")}</p>
    </Row>
  );
}

// What happens when a company's site will not let the app read its jobs: a browser reads it, hidden or in a window.
function BrowserRow({ settings, change }: { settings: SettingsView; change: Change }) {
  const { t } = useLang();
  const [save, run] = useSave();
  return (
    <Row label={t("settings.browser.label")} save={save} data-row="browser">
      <Segmented<BrowserWindow>
        label={t("settings.browser.label")}
        value={settings.browser}
        onChange={(browser) => void run(change((s) => ({ ...s, browser }), { browser })).catch(() => {})}
        options={[
          { value: "headless", label: t("settings.browser.headless") },
          { value: "visible", label: t("settings.browser.visible") },
        ]}
      />
      <Note shown={settings.browser} options={{ headless: t("settings.browser.means.headless"), visible: t("settings.browser.means.visible") }} />
    </Row>
  );
}

// The AI that scores jobs: the tool, its model, and how carefully it reads. Changing the tool is saved once a model
// of that tool is chosen, since one cannot be saved without the other.
function AiRow({ settings, change }: { settings: SettingsView; change: Change }) {
  const { t } = useLang();
  const [save, run] = useSave();
  const modelId = useId();
  const effortId = useId();
  const saved = settings.scoring;
  const [draft, setDraft] = useState<Runtime | null>(null);
  const runtime = draft ?? saved?.runtime ?? null;
  const switching = draft !== null && draft !== saved?.runtime;
  const models = useQuery({ queryKey: modelsKey(runtime ?? "claude"), queryFn: () => getModels(runtime!), enabled: runtime !== null && settings.installed[runtime] });
  const list = models.data?.models ?? [];
  const model = switching ? null : (saved?.model ?? null);
  const current = list.find((m) => m.id === model);
  const efforts = current?.efforts ?? (saved?.effort && !switching ? [saved.effort] : []);
  const missing = runtime !== null && !settings.installed[runtime];

  const send = (scoring: NonNullable<SettingsView["scoring"]>) => {
    setDraft(null);
    void run(change((s) => ({ ...s, scoring: { ...s.scoring, ...scoring } }), { scoring })).catch(() => {});
  };
  const options = [
    ...(model && !current ? [{ value: model, label: model }] : []),
    ...list.map((m) => ({ value: m.id, label: m.name, note: m.free ? t("settings.ai.free") : undefined })),
  ];
  return (
    <Row label={t("settings.ai.label")} save={save} data-row="ai">
      <Segmented<Runtime>
        label={t("settings.ai.label")}
        value={runtime}
        onChange={(next) => setDraft(next === saved?.runtime ? null : next)}
        options={RUNTIMES.map((value) => ({ value, label: RUNTIME_NAMES[value] }))}
      />
      <div className="sheet-pair">
        <div className="sheet-field">
          <label htmlFor={modelId}>{t("settings.ai.model")}</label>
          <Select
            id={modelId}
            label={t("settings.ai.model")}
            value={model}
            placeholder={t("settings.ai.model.choose")}
            disabled={runtime === null || missing}
            options={options}
            search={list.length > 8 ? { label: t("settings.ai.model.search"), empty: t("settings.ai.model.none") } : undefined}
            onChange={(id) => runtime && send({ ...saved, runtime, model: id, effort: list.find((m) => m.id === id)?.efforts.includes(saved?.effort ?? "") && !switching ? saved!.effort : null })}
          />
        </div>
        <div className="sheet-field">
          <label htmlFor={effortId}>{t("settings.ai.effort")}</label>
          <Select
            id={effortId}
            label={t("settings.ai.effort")}
            value={model ? (saved?.effort ?? DEFAULT_EFFORT) : null}
            placeholder={t("settings.ai.effort.default")}
            disabled={!saved || switching || efforts.length === 0}
            options={[{ value: DEFAULT_EFFORT, label: t("settings.ai.effort.default") }, ...efforts.map((e) => ({ value: e, label: isNamed(e) ? t(`settings.ai.effort.${e}`) : e }))]}
            onChange={(effort) => saved && send({ ...saved, effort: effort === DEFAULT_EFFORT ? null : effort })}
          />
        </div>
      </div>
      <Note
        shown={missing ? "missing" : runtime === null ? "none" : switching ? "switching" : models.isError ? "listFailed" : runtime}
        tone={missing ? "error" : undefined}
        options={{
          missing: runtime && t("settings.ai.missing", { name: RUNTIME_NAMES[runtime] }),
          none: t("settings.ai.none"),
          switching: runtime && t("settings.ai.switching", { name: RUNTIME_NAMES[runtime] }),
          listFailed: runtime && t("settings.ai.listFailed", { name: RUNTIME_NAMES[runtime] }),
          claude: `${t("settings.ai.hint")} ${t("settings.ai.means.claude")}`,
          opencode: `${t("settings.ai.hint")} ${t("settings.ai.means.opencode")}`,
        }}
      />
    </Row>
  );
}

// Whether a look also scores what it found, and how many jobs at most.
function AutoRow({ settings, change }: { settings: SettingsView; change: Change }) {
  const { t } = useLang();
  const [save, run] = useSave();
  const id = useId();
  const limitId = useId();
  const scoring = settings.scoring;
  const on = scoring !== null && scoring.auto !== false;
  const stored = String(perCheckOf(scoring));
  const [limit, setLimit] = useState(stored);
  useEffect(() => setLimit(stored), [stored]);
  const send = (next: NonNullable<SettingsView["scoring"]>) => void run(change((s) => ({ ...s, scoring: next }), { scoring: next })).catch(() => {});
  const commit = () => {
    const n = Number(limit);
    if (!scoring || !Number.isInteger(n) || n < 1 || n > 500) return setLimit(stored);
    if (String(n) !== stored) send({ ...scoring, perCheck: n });
  };
  return (
    <Row label={t("settings.auto.label")} save={save} data-row="auto">
      <div className="sheet-line" data-off={!on || undefined}>
        <span className="sheet-switch">
          <Switch id={id} label={t("settings.auto.label")} checked={on} disabled={!scoring} onChange={(auto) => scoring && send({ ...scoring, auto })} />
          <OnOff on={on} />
        </span>
        <label htmlFor={limitId}>{t("settings.auto.limit")}</label>
        <input
          id={limitId}
          className="input number"
          inputMode="numeric"
          value={limit}
          disabled={!on}
          onChange={(e) => setLimit(e.target.value.replace(/\D/g, "").slice(0, 3))}
          onBlur={commit}
          onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
        />
        <span>{t("settings.auto.unit")}</span>
      </div>
      <Note shown={scoring ? "hint" : "needsAi"} options={{ hint: t("settings.auto.hint"), needsAi: t("settings.auto.needsAi") }} />
    </Row>
  );
}

// Language, theme, and light or dark: kept in this browser, and changed on the page at once.
function LookRows() {
  const { t, lang, setLang } = useLang();
  const { theme, mode } = useLook();
  const [langSave, langRun] = useSave();
  const [themeSave, themeRun] = useSave();
  const [modeSave, modeRun] = useSave();
  const done = Promise.resolve();
  return (
    <>
      <Row label={t("look.language")} save={langSave} data-row="language">
        <Segmented
          label={t("look.language")}
          value={lang}
          onChange={(next) => {
            setLang(next);
            void langRun(saveLanguage(next));
          }}
          options={[
            { value: "en", label: "English", lang: "en" },
            { value: "ar", label: "العربية", lang: "ar" },
          ]}
        />
      </Row>
      <Row label={t("look.theme")} save={themeSave} data-row="theme">
        <Segmented
          label={t("look.theme")}
          value={theme}
          onChange={(next) => {
            setTheme(next);
            void themeRun(done);
          }}
          options={THEMES.map((value) => ({ value, label: t(`look.theme.${value}`) }))}
        />
      </Row>
      <Row label={t("look.mode")} save={modeSave} data-row="mode">
        <Segmented
          label={t("look.mode")}
          value={mode}
          onChange={(next) => {
            setMode(next);
            void modeRun(done);
          }}
          options={MODES.map((value) => ({ value, label: t(`look.mode.${value}`) }))}
        />
      </Row>
    </>
  );
}

// Brings the app up to date. The result is one plain sentence; when it failed, or took the new version and left
// profile files to look at, the last thing the update said is shown under it as it was written.
function UpdateRow() {
  const { t } = useLang();
  const client = useQueryClient();
  const update = useQuery({ queryKey: UPDATE_KEY, queryFn: getUpdate });
  const [failed, setFailed] = useState(false);
  const run = update.data ?? null;
  const busy = run !== null && !run.finished;
  const end = run?.finished ?? null;
  const start = () => {
    setFailed(false);
    // A short update can end, and say so on the event stream, before this answer arrives: the answer never replaces
    // the end of its own run.
    startUpdate().then(
      (started) => client.setQueryData<UpdateRun | null>(UPDATE_KEY, (now) => (now?.id === started.id && now.finished ? now : started)),
      () => setFailed(true),
    );
  };
  const broke = failed || (end !== null && !end.ok);
  return (
    <Row label={t("settings.update.label")} data-row="update">
      <Button icon="arrows-clockwise" busy={busy} busyLabel={t("settings.update.working")} onClick={start} data-action="update">
        {t("settings.update.action")}
      </Button>
      <Note
        shown={broke ? (!failed && end?.changed ? "attention" : "failed") : end ? (end.changed ? "done" : "current") : busy ? "busy" : "hint"}
        tone={broke ? "error" : undefined}
        options={{
          hint: t("settings.update.hint"),
          busy: t("settings.update.busy"),
          done: t("settings.update.done"),
          current: t("settings.update.current"),
          failed: t("settings.update.failed"),
          attention: t("settings.update.attention"),
        }}
      />
      {broke && run?.lines.length ? (
        <p className="sheet-detail" dir="ltr" lang="en">
          {run.lines.at(-1)}
        </p>
      ) : null}
    </Row>
  );
}
