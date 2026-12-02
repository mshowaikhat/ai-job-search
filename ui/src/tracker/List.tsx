import { useEffect, useRef, useState, type CSSProperties, type RefObject } from "react";
import type { Tracked } from "../lib/api.ts";
import { useRovingRows } from "../lib/focus.ts";
import { formatDayAgo } from "../lib/format.ts";
import { useLang } from "../lib/i18n.tsx";
import { useNow } from "../lib/now.ts";
import { placeName } from "../lib/places.ts";
import { langOf, ProgramMark } from "../inbox/List.tsx";
import { revealGroup } from "../inbox/motion.ts";
import { IconButton } from "../ui/Button.tsx";
import { FitMark } from "../ui/FitMark.tsx";
import { Icon } from "../ui/Icon.tsx";
import { ActionMenu, type MenuAction } from "../ui/Menu.tsx";
import { Scroll } from "../ui/Scroll.tsx";
import { companyOf, dayOf, removable, rowNote, sections, sinceDay, titleOf } from "./model.ts";

export type RowHandlers = {
  onOpen: (item: Tracked) => void;
  onRemove: (item: Tracked) => void;
  menuFor: (item: Tracked) => MenuAction[];
};

// The end of a row's second line: the one fact that matters at its stage, else how well the job fits while the
// decision to apply is still open.
function Note({ item }: { item: Tracked }) {
  const words = useLang();
  const now = useNow();
  const note = rowNote(item, now, words);
  if (note) return <span className="match" data-strong={note.strong ? "" : undefined}>{note.text}</span>;
  const fit = item.stage === "saved" || item.stage === "drafted" ? item.job?.score?.fit : undefined;
  if (!fit) return null;
  return (
    <span className="match" data-fit={fit}>
      {words.t(`fit.${fit}`)}
      <FitMark fit={fit} />
    </span>
  );
}

function Row({ item, index, selected, isNew, handlers }: { item: Tracked; index: number; selected: boolean; isNew: boolean; handlers: RowHandlers }) {
  const words = useLang();
  const { t, lang } = words;
  const now = useNow();
  const since = sinceDay(item);
  const place = item.job?.location ? placeName(item.job.location, lang).split(/[,،]/)[0]!.trim() : null;
  // The dot marks a row that needs something today: a deadline close by, an overdue reply, an interview ahead.
  const due = rowNote(item, now, words)?.strong ?? false;
  return (
    <li
      className="row"
      data-job={item.key}
      data-glide={item.key}
      data-unread={due ? "" : undefined}
      data-selected={selected ? "" : undefined}
      data-quiet={item.stage === "ended" ? "" : undefined}
      data-new={isNew ? "" : undefined}
      style={{ "--i": index } as CSSProperties}
    >
      <button type="button" className="row-btn" aria-current={selected ? "true" : undefined} onClick={() => handlers.onOpen(item)}>
        <span className="dot" aria-hidden="true" />
        <span className="row-title" dir="auto" lang={langOf(titleOf(item), lang)}>
          {titleOf(item)}
        </span>
        <span className="row-date">{since ? formatDayAgo(dayOf(since), now, lang).replace(/^./, (c) => c.toUpperCase()) : ""}</span>
        <span className="row-meta">
          <bdi className="co" lang={langOf(companyOf(item), lang)}>
            {companyOf(item)}
          </bdi>
          {item.job?.program && <ProgramMark kind={item.job.program} row />}
          {place && <span className="place">{place}</span>}
        </span>
        <Note item={item} />
      </button>
      <div className="row-actions">
        <ActionMenu label={t("action.menu", { title: titleOf(item) })} actions={handlers.menuFor(item)} />
        {removable(item) && <IconButton icon="x" label={t("tracker.do.removeLong")} tip="top" onClick={() => handlers.onRemove(item)} data-action="remove" />}
      </div>
    </li>
  );
}

type ListProps = {
  list: readonly Tracked[];
  selected: string | null;
  // Whether what has ended is listed, and the press that lists or folds it.
  endedOpen: boolean;
  onToggleEnded: () => void;
  handlers: RowHandlers;
  scroller: RefObject<HTMLDivElement | null>;
};

export function List({ list, selected, endedOpen, onToggleEnded, handlers, scroller }: ListProps) {
  useRovingRows(scroller, selected);
  const { t, count } = useLang();
  const { open, ended } = sections(list);
  const toReview = list.filter((item) => item.stage === "saved").length;

  // Rows stagger in once, on the first paint. After that only a row new to the list (an Undo) animates.
  const [first, setFirst] = useState(true);
  useEffect(() => {
    const timer = setTimeout(() => setFirst(false), 900);
    return () => clearTimeout(timer);
  }, []);
  const known = useRef<Set<string> | null>(null);
  const isNew = (key: string) => known.current !== null && !known.current.has(key);
  useEffect(() => {
    known.current = new Set(list.map((item) => item.key));
  });

  const toggleEnded = () => {
    if (!endedOpen) revealGroup(scroller.current, "ended");
    onToggleEnded();
  };

  let i = 0;
  const rows = (items: readonly Tracked[], staggered: boolean) =>
    items.map((item) => <Row key={item.key} item={item} index={staggered ? i++ : 99} selected={item.key === selected} isNew={isNew(item.key)} handlers={handlers} />);

  return (
    <>
      <header className="list-head">
        <div className="list-count">
          <h2>{toReview ? count("tracker.head.review", toReview) : t("tracker.head.none")}</h2>
          <p>{count("tracker.head.total", list.length)}</p>
        </div>
      </header>
      <Scroll ref={scroller} data-first={first ? "" : undefined} aria-label={t("tracker.list.label")}>
        {open.map(({ stage, items }) => (
          <section key={stage} className="stage" data-stage={stage}>
            <h3 className="sect" data-glide={`stage-${stage}`}>
              {t(`tracker.stage.${stage}`)}
              <span className="sect-n">{items.length}</span>
            </h3>
            <ul className="rows">{rows(items, true)}</ul>
          </section>
        ))}
        <div className="list-end" />
        {ended.length > 0 && (
          <>
            <button type="button" className="group-head" data-group="ended" aria-expanded={endedOpen} onClick={toggleEnded}>
              <Icon name="caret-down" size={14} className="caret" />
              <span>{t("tracker.stage.ended")}</span>
              <span className="count">{ended.length}</span>
            </button>
            <div className="group-body" data-open={endedOpen ? "" : undefined}>
              <ul className="rows" inert={!endedOpen}>
                {rows(ended, false)}
              </ul>
            </div>
          </>
        )}
      </Scroll>
    </>
  );
}
