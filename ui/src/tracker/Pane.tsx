import { useEffect, useRef, useState, type CSSProperties } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { getTracked, trackedKey, type Ending, type InboxEntry, type ScoringQueue, type ScoringRun, type Status, type Tracked, type TrackerNote, type TrackerStatus } from "../lib/api.ts";
import { formatDate, formatLongDate } from "../lib/format.ts";
import { useLang } from "../lib/i18n.tsx";
import { openCv } from "../lib/nav.ts";
import { useNow } from "../lib/now.ts";
import { langOf, ProgramMark } from "../inbox/List.tsx";
import { Facts, Fit, Posting, Score } from "../inbox/Pane.tsx";
import { Button, TextLink, Tip } from "../ui/Button.tsx";
import { Icon } from "../ui/Icon.tsx";
import { ActionMenu, MenuButton, type MenuAction } from "../ui/Menu.tsx";
import { Scroll } from "../ui/Scroll.tsx";
import { Skeleton } from "../ui/State.tsx";
import { ToastSlot } from "../ui/Toast.tsx";
import { DayPicker } from "./DayPicker.tsx";
import { canMoveTo, companyOf, dayOf, endings, historyText, linkOf, mainAction, nextStep, PATH, reached, removable, reopenTo, sinceWord, titleOf, type Step } from "./model.ts";

export type PaneHandlers = {
  onMove: (item: Tracked, to: "saved" | TrackerStatus) => void;
  onRemove: (item: Tracked) => void;
  onNote: (item: Tracked, note: TrackerNote) => void;
  onCopy: (command: string) => void;
  onScore: (job: InboxEntry) => void;
  menuFor: (item: Tracked) => MenuAction[];
};

// Where the job stands, as five steps in a row. The step it is on is solid ink, and the ink travels when it moves.
// Every other step it can go to is a button that moves it there. An ended application shows how far it got.
function Path({ item, onMove }: { item: Tracked; onMove: (to: Step) => void }) {
  const { t } = useLang();
  const at = reached(item);
  const ended = item.stage === "ended";
  return (
    <ol className="path" aria-label={t("tracker.path.label")} data-ended={ended ? "" : undefined} style={{ "--at": at } as CSSProperties}>
      {PATH.map((step, i) => {
        const state = i < at || (ended && i === at) ? "done" : i === at ? "now" : "ahead";
        const label = t(`tracker.stage.${step}`);
        const inner = (
          <>
            {state === "done" && <Icon name="check" size={14} />}
            <span>{label}</span>
          </>
        );
        return (
          <li key={step} data-state={state}>
            {!ended && canMoveTo(item, step) ? (
              <Tip label={t("tracker.path.moveTo", { stage: label })} side="bottom">
                <button type="button" className="path-step" aria-label={t("tracker.path.moveTo", { stage: label })} onClick={() => onMove(step)} data-step={step}>
                  {inner}
                </button>
              </Tip>
            ) : (
              <span className="path-step" aria-current={state === "now" ? "step" : undefined} data-step={step}>
                {inner}
              </span>
            )}
          </li>
        );
      })}
    </ol>
  );
}

// What to do now, in a sentence, with the one small tool the stage needs: the command to hand the agent while
// applying, the day of the interview once there is one.
function Next({ item, handlers }: { item: Tracked; handlers: PaneHandlers }) {
  const words = useLang();
  const { t } = words;
  const now = useNow();
  const next = nextStep(item, now, words);
  const link = linkOf(item);
  // The words rise in when the stage changes under an open job, not when the job is opened.
  const before = useRef(item.status);
  const swapped = useRef(false);
  if (before.current !== item.status) swapped.current = true;
  useEffect(() => {
    before.current = item.status;
  });
  return (
    <div className="next" key={item.status} data-tone={next.tone} data-swap={swapped.current ? "" : undefined}>
      <p className="next-label">{t(item.stage === "ended" ? "tracker.stage.ended" : "tracker.next.label")}</p>
      <h3 className="next-title">{next.title}</h3>
      {next.body && <p className="next-body">{next.body}</p>}
      {item.stage === "drafted" && link && (
        <div className="next-tool" data-hint="">
          <p>{t("tracker.next.drafted.agent")}</p>
          <Button size="sm" icon="copy-simple" onClick={() => handlers.onCopy(`/apply ${link}`)} data-action="copy-command">
            {t("tracker.next.copy")}
          </Button>
        </div>
      )}
      {item.stage === "interview" && (
        <div className="next-tool">
          <DayPicker value={item.interviewOn} label={t(item.interviewOn ? "tracker.day.change" : "tracker.day.set")} onChange={(on) => handlers.onNote(item, { kind: "interview", on })} />
        </div>
      )}
    </div>
  );
}

// What has happened to the application, newest first, and a line to add to it. The entries are the tracker file's
// own notes, so /outcome and this screen write one history.
function History({ item, onNote }: { item: Tracked; onNote: (note: TrackerNote) => void }) {
  const words = useLang();
  const { t, lang } = words;
  const now = useNow();
  const [text, setText] = useState("");
  const field = useRef<HTMLInputElement>(null);
  const add = () => {
    if (!text.trim()) return;
    onNote({ kind: "note", text: text.trim() });
    setText("");
    // The button goes disabled with the field empty: focus goes back to the field, never to the page.
    field.current?.focus();
  };
  return (
    <section className="history" aria-labelledby="history-title">
      <div className="posting-head">
        <h2 id="history-title">{t("tracker.history.title")}</h2>
      </div>
      <form
        className="note-form"
        onSubmit={(e) => {
          e.preventDefault();
          add();
        }}
      >
        <input ref={field} className="input" value={text} maxLength={300} placeholder={t("tracker.note.placeholder")} aria-label={t("tracker.note.label")} onChange={(e) => setText(e.target.value)} />
        <Button onClick={add} disabled={!text.trim()} data-action="add-note">
          {t("tracker.note.add")}
        </Button>
      </form>
      {item.history.length > 0 && (
        <ol className="history-list">
          {item.history.toReversed().map((entry, i) => (
            <li key={`${item.history.length - i}`} data-kind={entry.kind}>
              <span className="history-date">{entry.date ? formatDate(dayOf(entry.date), lang, now) : ""}</span>
              <span dir="auto">{historyText(entry, now, words)}</span>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

type PaneProps = {
  // The open item as the list has it: shown at once, while its posting text loads.
  item: Tracked;
  // Which way the selection moved: 1 down the list, -1 up, 0 for no entrance.
  from: number;
  // Where scoring stands, as the Inbox reads it.
  queue: ScoringQueue | undefined;
  run: ScoringRun | null | undefined;
  status: Status | null;
  handlers: PaneHandlers;
};

export function Pane({ item, from, queue, run, status, handlers }: PaneProps) {
  const words = useLang();
  const { t, lang } = words;
  const now = useNow();
  // A move can rename the item (a saved job becomes an application); its posting stays up while the new name loads.
  const detail = useQuery({ queryKey: trackedKey(item.key), queryFn: () => getTracked(item.key), placeholderData: keepPreviousData });
  const full = detail.data?.job && detail.data.job.id === item.job?.id ? detail.data.job : null;
  const main = mainAction(item, now);
  const closes = endings(item);
  const link = linkOf(item);
  const since = sinceWord(item, now, words);
  const applyBy: [string, string][] = item.deadline ? [[t("tracker.applyBy"), formatLongDate(dayOf(item.deadline), lang, now)]] : [];
  const end = (how: Ending): MenuAction => ({ id: how, label: t(`tracker.end.${how}`), onSelect: () => handlers.onMove(item, how) });

  return (
    <>
      <Scroll>
        <div className="pane-inner" data-enter={from ? "" : undefined} style={{ "--from": from } as CSSProperties}>
          <div className="eyebrow">
            <bdi className="company" lang={langOf(companyOf(item), lang)}>
              {companyOf(item)}
            </bdi>
            {item.job?.program && <ProgramMark kind={item.job.program} />}
            <span className="found">{since}</span>
            <ActionMenu label={t("common.more")} actions={handlers.menuFor(item)} />
          </div>
          <h2 className="title" data-long={titleOf(item).length > 44 ? "" : undefined} dir="auto" lang={langOf(titleOf(item), lang)}>
            {titleOf(item)}
          </h2>
          <section className="track" aria-label={t("tracker.next.label")}>
            <Path item={item} onMove={(step) => handlers.onMove(item, step)} />
            <Next item={item} handlers={handlers} />
          </section>
          {item.job ? (
            <Facts job={item.job} applyBy={item.deadline} />
          ) : (
            applyBy.length > 0 && (
              <dl className="facts">
                <div>
                  <dt>{applyBy[0]![0]}</dt>
                  <dd>{applyBy[0]![1]}</dd>
                </div>
              </dl>
            )
          )}
          {/* Before an application is sent the score helps decide, so a job without one can be scored here. */}
          {item.job && (item.stage === "saved" || item.stage === "drafted" ? <Score job={item.job} queue={queue} run={run} status={status} onScore={handlers.onScore} kept /> : <Fit job={item.job} />)}
          {item.stage !== "saved" && <History item={item} onNote={(note) => handlers.onNote(item, note)} />}
          {full ? (
            <Posting key={full.id} job={full} />
          ) : !item.job ? (
            <section className="posting">
              <p className="prose" data-empty="">
                {t("tracker.outside")}
              </p>
            </section>
          ) : detail.isError ? (
            <section className="posting">
              <p className="posting-note" data-tone="error" role="alert">
                {t("posting.none.failed")}{" "}
                <button type="button" className="link" onClick={() => void detail.refetch()}>
                  {t("common.retry")}
                </button>
              </p>
            </section>
          ) : (
            <div className="pane-skeleton" aria-hidden="true">
              <Skeleton width="62%" />
              <Skeleton width="78%" />
              <Skeleton width="54%" />
            </div>
          )}
        </div>
      </Scroll>
      <ToastSlot />
      <footer className="actions">
        {main && (
          <Button variant="primary" onClick={() => (main.kind === "move" ? handlers.onMove(item, main.to) : handlers.onNote(item, { kind: "followed_up" }))} data-action="main">
            {t(main.label)}
          </Button>
        )}
        {main?.kind === "followUp" && (
          <Button onClick={() => handlers.onMove(item, "interview")} data-action="interview">
            {t("tracker.do.interview")}
          </Button>
        )}
        {removable(item) && (
          <Button onClick={() => handlers.onRemove(item)} data-action="remove">
            {t("tracker.do.remove")}
          </Button>
        )}
        {closes.length > 0 && (
          <MenuButton actions={closes.map(end)} data-action="close">
            {t("tracker.do.close")}
          </MenuButton>
        )}
        {item.stage === "ended" && (
          <Button onClick={() => handlers.onMove(item, reopenTo(item))} data-action="reopen">
            {t("tracker.do.reopen")}
          </Button>
        )}
        {item.job && item.stage !== "ended" && (
          <Button icon="file-text" onClick={() => openCv(item.job!.id)} data-action="tailor-cv">
            {t("cv.tailor")}
          </Button>
        )}
        <span className="spacer" />
        {link && (
          <TextLink href={link} icon="arrow-square-out" target="_blank" rel="noreferrer">
            {t("action.open")}
          </TextLink>
        )}
      </footer>
    </>
  );
}
