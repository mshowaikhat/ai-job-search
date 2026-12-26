import { useEffect, useId, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { DatePicker, DatePickerContent, DatePickerPreset, DatePickerTrigger } from "@ui-sdk/react/date-picker";
import { CADENCES, pausedOn, RUNTIMES, type BrowserWindow, type Cadence, type Runtime } from "../../server/choices.ts";
import { ApiError, checkChannel, answerRecheck, checkUpdate, getModels, getRecheck, modelsKey, RECHECK_KEY, saveLanguage, UPDATE_NOTICE_KEY, type SettingsView, type Status, type UpdateCheck, type UpdateNotice } from "../lib/api.ts";
import { dayAhead, formatDay, formatLongDate, formatNumber, formatTime } from "../lib/format.ts";
import { useLang } from "../lib/i18n.tsx";
import { navigate } from "../lib/nav.ts";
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
import { toast } from "../ui/Toast.tsx";
import { useKnownUpdate } from "../shell/useUpdateToast.ts";
import { Month, useCalendarLocale } from "../tracker/DayPicker.tsx";
import { costWords, firstPauseEnd, pauseEnd, PAUSES, perCheckOf, scheduleChoice, timeChoices, withSchedule, type ScheduleChoice } from "./model.ts";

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
                <TelegramRow settings={settings} change={change} />
                <BrowserRow settings={settings} change={change} />
                <RobotsRow settings={settings} change={change} />
              </>
            ) : (
              <RowsSkeleton rows={5} />
            )}
          </Section>
          <Section title={t("settings.score.title")}>
            {settings ? (
              <>
                <AiRow settings={settings} change={change} />
                <AutoRow settings={settings} status={status} change={change} />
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
            <RecheckRow />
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

// The public Telegram channels read for jobs. A channel is read before it is added, so a name the app can never read
// (a group, a private channel) is refused at once, and the person sees what its newest posts gave.
type Added = { kind: "read"; channel: string; posts: number; jobs: number } | { kind: "unchecked"; channel: string };
type Refusal = "name" | "closed" | "failed";
function TelegramRow({ settings, change }: { settings: SettingsView; change: Change }) {
  const { t, lang } = useLang();
  const [save, run] = useSave();
  const fieldId = useId();
  const field = useRef<HTMLInputElement>(null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState<{ why: Refusal; name: string } | null>(null);
  const [added, setAdded] = useState<Added | null>(null);
  const channels = settings.telegram;
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  const keep = (telegram: string[]) => run(change((s) => ({ ...s, telegram }), { telegram }));

  const add = async () => {
    const typed = text.trim();
    if (!typed || busy) return;
    setBusy(true);
    setRefused(null);
    setAdded(null);
    try {
      const report = await checkChannel(typed);
      if (report.status === "not_public") {
        setRefused({ why: "closed", name: report.channel });
        return;
      }
      if (!channels.some((c) => same(c, report.channel))) await keep([...channels, report.channel]);
      setAdded(report.status === "ok" ? { kind: "read", channel: report.channel, posts: report.posts, jobs: report.jobs } : { kind: "unchecked", channel: report.channel });
      setText("");
      field.current?.focus();
    } catch (err) {
      setRefused({ why: err instanceof ApiError && err.code === "bad_request" ? "name" : "failed", name: typed });
    } finally {
      setBusy(false);
    }
  };

  const remove = (channel: string) => {
    const before = channels;
    setAdded(null);
    void keep(channels.filter((c) => c !== channel)).then((saved) => {
      if (!saved) return;
      toast({ title: t("settings.telegram.removed"), what: channel, icon: "minus", actions: [{ label: t("common.undo"), onAction: () => void keep(before) }] });
    });
    field.current?.focus();
  };

  return (
    <Row label={t("settings.telegram.label")} labelFor={fieldId} save={save} data-row="telegram">
      {channels.length > 0 ? (
        <ul className="tg-list" aria-label={t("settings.telegram.label")}>
          {channels.map((c) => (
            <li key={c} className="tg-item">
              <bdi dir="ltr">{c}</bdi>
              <button type="button" className="link" data-action="remove-channel" aria-label={t("common.forItem", { action: t("settings.telegram.remove"), title: c })} onClick={() => remove(c)}>
                {t("settings.telegram.remove")}
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="sheet-note">{t("settings.telegram.none")}</p>
      )}
      <form
        className="tg-add"
        onSubmit={(e) => {
          e.preventDefault();
          void add();
        }}
      >
        <input
          ref={field}
          id={fieldId}
          className="input"
          value={text}
          autoComplete="off"
          spellCheck={false}
          placeholder={t("settings.telegram.placeholder")}
          aria-invalid={refused ? true : undefined}
          aria-describedby={`${fieldId}-note`}
          onChange={(e) => {
            setText(e.target.value);
            setRefused(null);
          }}
        />
        <Button icon="plus" busy={busy} busyLabel={t("settings.telegram.checking")} disabled={!text.trim()} onClick={() => void add()} data-action="add-channel">
          {t("settings.telegram.add")}
        </Button>
      </form>
      <p id={`${fieldId}-note`} className="sheet-note" role={refused ? "alert" : "status"} data-tone={refused ? "error" : undefined}>
        {refused
          ? t(`settings.telegram.refused.${refused.why}`, { channel: refused.name })
          : added?.kind === "read"
            ? t("settings.telegram.added", { channel: added.channel, posts: formatNumber(added.posts, lang), jobs: formatNumber(added.jobs, lang) })
            : added
              ? t("settings.telegram.addedUnchecked", { channel: added.channel })
              : t("settings.telegram.hint")}
      </p>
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

// Off until the person chooses: read a company's pages although the site's robots.txt asks tools to stay out. A
// single company can be allowed from its row on Companies instead.
function RobotsRow({ settings, change }: { settings: SettingsView; change: Change }) {
  const { t } = useLang();
  const [save, run] = useSave();
  const id = useId();
  const on = settings.readDespiteRobots;
  return (
    <Row label={t("settings.robots.label")} labelFor={id} save={save} data-row="robots">
      <span className="sheet-switch">
        <Switch id={id} checked={on} onChange={(readDespiteRobots) => void run(change((s) => ({ ...s, readDespiteRobots }), { readDespiteRobots })).catch(() => {})} />
        <OnOff on={on} />
      </span>
      <p className="sheet-note">{t("settings.robots.hint")}</p>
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

// Whether a look also scores what it found, and how many jobs at most: every one when the box is empty.
function AutoRow({ settings, status, change }: { settings: SettingsView; status: Status | null; change: Change }) {
  const { t } = useLang();
  const cost = costWords(status?.scoring.cost ?? null);
  const [save, run] = useSave();
  const id = useId();
  const limitId = useId();
  const scoring = settings.scoring;
  const on = scoring !== null && scoring.auto !== false;
  const stored = perCheckOf(scoring);
  const [limit, setLimit] = useState(stored);
  useEffect(() => setLimit(stored), [stored]);
  const send = (next: NonNullable<SettingsView["scoring"]>) => void run(change((s) => ({ ...s, scoring: next }), { scoring: next })).catch(() => {});
  const commit = () => {
    const n = limit === "" ? null : Number(limit);
    if (!scoring || n === 0) return setLimit(stored);
    if (String(n ?? "") !== stored) send({ ...scoring, perCheck: n, perCheckSet: n !== null });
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
          className="input number wide"
          placeholder={t("settings.auto.none")}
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
      {/* What scoring has cost lately, so "At most N jobs each time" can be judged. */}
      {status && (
        <p className="sheet-note" data-cost="">
          {t(cost.key, cost.vars)}
        </p>
      )}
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

// The way back to the "check again" card after "Not now" (inbox/RecheckCard.tsx); no row once it is ended or empty.
function RecheckRow() {
  const { t } = useLang();
  const client = useQueryClient();
  const { data } = useQuery({ queryKey: RECHECK_KEY, queryFn: getRecheck });
  if (data?.answer !== "later") return null;
  const show = () =>
    void answerRecheck(null).then(
      (next) => {
        client.setQueryData(RECHECK_KEY, next);
        navigate("/");
      },
      () => toast({ title: t("error.action"), icon: "warning-circle" }),
    );
  return (
    <Row label={t("recheck.settings.label")} data-row="recheck">
      <Button onClick={show} data-action="recheck-show">
        {t("recheck.settings.action")}
      </Button>
      <p className="sheet-note">{t("recheck.settings.hint")}</p>
    </Row>
  );
}

// Whether a newer version is out. A release the app's own look already found shows as soon as Settings opens, and the
// button looks again. It only looks: the update is done by the person's AI agent, which can keep whatever they changed,
// so a newer version comes with the sentence to say to it.
function UpdateRow() {
  const { t } = useLang();
  const client = useQueryClient();
  const known = useKnownUpdate();
  const [busy, setBusy] = useState(false);
  const [found, setFound] = useState<UpdateCheck | null>(null);
  const [failed, setFailed] = useState(false);
  const check = () => {
    setBusy(true);
    setFailed(false);
    checkUpdate()
      .then((next) => {
        setFound(next);
        // What the check found is what the app knows now, for this row and the dot on Settings.
        if (next.state !== "unknown") {
          client.setQueryData<UpdateNotice>(UPDATE_NOTICE_KEY, (was) => was && { ...was, known: next.state === "newer" ? next.release : null });
        }
      }, () => setFailed(true))
      .finally(() => setBusy(false));
  };
  const idle = !busy && !failed;
  const newer = idle && found?.state === "newer" ? found : null;
  const release = newer?.release ?? (idle && found === null ? known : null);
  const shown = failed ? "failed" : busy ? "busy" : found === null ? (known ? "newer" : "hint") : found.state === "unknown" ? found.why : found.state === "newer" ? "newer" : "current";
  return (
    <Row label={t("settings.update.label")} data-row="update">
      <Button icon="arrows-clockwise" busy={busy} busyLabel={t("settings.update.working")} onClick={check} data-action="update">
        {found || known ? t("settings.update.again") : t("settings.update.action")}
      </Button>
      {/* The note keeps the room its longest sentence needs; with a release listed, the release says it instead, so no
          empty lines stand between the button and the release. */}
      {!release && <Note
        shown={shown}
        tone={failed || found?.state === "unknown" ? "error" : undefined}
        options={{
          hint: t("settings.update.hint"),
          busy: t("settings.update.busy"),
          current: t("settings.update.current"),
          failed: t("settings.update.failed"),
          offline: t("settings.update.offline"),
          no_version: t("settings.update.noVersion"),
          newer: t("settings.update.newer"),
        }}
      />}
      {release && (
        <div className="sheet-update" data-update="newer">
          <p className="sheet-note">{t("settings.update.newer")}</p>
          <p className="sheet-note" dir="auto">
            {release.tag} {release.title}
          </p>
          <p className="sheet-note">{t("settings.update.say")}</p>
          <blockquote className="sheet-say" data-say="">
            {t("settings.update.sentence")}
          </blockquote>
          {newer?.localChanges && <p className="sheet-note">{t("settings.update.local")}</p>}
        </div>
      )}
    </Row>
  );
}
