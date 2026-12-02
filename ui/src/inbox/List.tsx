import { useEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from "react";
import type { InboxEntry, InboxGroups, ScoringQueue, ScoringRun } from "../lib/api.ts";
import { formatDayAgo, postedDay, type Lang } from "../lib/format.ts";
import { useLang } from "../lib/i18n.tsx";
import { useNow } from "../lib/now.ts";
import { placeName } from "../lib/places.ts";
import { textLang } from "../lib/posting.ts";
import { IconButton } from "../ui/Button.tsx";
import { FitMark } from "../ui/FitMark.tsx";
import { Icon } from "../ui/Icon.tsx";
import { ActionMenu, type MenuAction } from "../ui/Menu.tsx";
import { Scroll } from "../ui/Scroll.tsx";
import { Skeleton } from "../ui/State.tsx";
import { asideLabel, isRemoved, scoreState, sections } from "./model.ts";
import { reducedMotion } from "./motion.ts";

// Latin text inside the Arabic page keeps Latin spacing and face, so it is tagged with its own language.
export const langOf = (text: string, page: Lang) => (textLang(text) === page ? undefined : textLang(text));

// The first place a job is in, said in the page's language, with how many more it is posted in.
function Place({ job }: { job: InboxEntry }) {
  const { lang, count } = useLang();
  if (!job.location) return null;
  const first = placeName(job.location, lang).split(/[,،]/)[0]!.trim();
  return <span className="place">{job.places.length ? count("row.morePlaces", job.places.length, { place: first }) : first}</span>;
}

// The end of a row's second line: the fit as a word and a mark, where its scoring stands, or why it was set aside.
function Match({ job, queue, run }: { job: InboxEntry; queue: ScoringQueue | undefined; run: ScoringRun | null | undefined }) {
  const { t } = useLang();
  const aside = asideLabel(job);
  if (aside && job.setAside?.kind !== "low_score") return <span className="match">{t(aside.key, aside.vars)}</span>;
  const state = scoreState(job, queue, run);
  switch (state.kind) {
    case "scored":
      return (
        <span className="match" data-fit={state.fit}>
          {t(`fit.${state.fit}`)}
          <FitMark fit={state.fit} />
        </span>
      );
    case "scoring":
      return (
        <span className="match">
          {t("row.scoring")}
          <Icon name="circle-notch" size={14} className="spin" />
        </span>
      );
    case "queued":
      return <span className="match">{t("row.queued")}</span>;
    case "waiting_text":
      return <span className="match">{t("row.waitingText")}</span>;
    case "failed":
      return <span className="match">{t("row.failed")}</span>;
    case "none":
      return <span className="match">{t("row.notScored")}</span>;
  }
}

export type RowHandlers = {
  onOpen: (job: InboxEntry) => void;
  onRemove: (job: InboxEntry) => void;
  onBringBack: (job: InboxEntry) => void;
  menuFor: (job: InboxEntry) => MenuAction[];
};

function Row({ job, index, selected, isNew, queue, run, handlers }: {
  job: InboxEntry; index: number; selected: boolean; isNew: boolean; queue: ScoringQueue | undefined; run: ScoringRun | null | undefined; handlers: RowHandlers;
}) {
  const { t, lang } = useLang();
  const now = useNow();
  const posted = postedDay(job.postedAt);
  return (
    <li
      className="row"
      data-job={job.id}
      data-unread={job.seen || job.group === "set_aside" ? undefined : ""}
      data-selected={selected ? "" : undefined}
      data-quiet={job.group === "set_aside" ? "" : undefined}
      data-new={isNew ? "" : undefined}
      style={{ "--i": index } as CSSProperties}
    >
      <button type="button" className="row-btn" aria-current={selected ? "true" : undefined} onClick={() => handlers.onOpen(job)}>
        <span className="dot" aria-hidden="true" />
        {!job.seen && job.group !== "set_aside" && <span className="sr-only">{t("row.unread")}</span>}
        <span className="row-title" dir="auto" lang={langOf(job.title, lang)}>
          {job.title}
        </span>
        <span className="row-date">{posted ? formatDayAgo(posted, now, lang).replace(/^./, (c) => c.toUpperCase()) : ""}</span>
        <span className="row-meta">
          {job.company && (
            <bdi className="co" lang={langOf(job.company, lang)}>
              {job.company}
            </bdi>
          )}
          <Place job={job} />
        </span>
        <Match job={job} queue={queue} run={run} />
      </button>
      <div className="row-actions">
        <ActionMenu label={t("action.menu", { title: job.title })} actions={handlers.menuFor(job)} />
        {isRemoved(job) ? (
          <IconButton icon="arrow-u-up-left" label={t("action.bringBack")} tip="top" onClick={() => handlers.onBringBack(job)} data-action="bring-back" />
        ) : (
          <IconButton icon="x" label={t("row.notForMe")} tip="top" onClick={() => handlers.onRemove(job)} data-action="not-for-me" />
        )}
      </div>
    </li>
  );
}

type ListProps = {
  groups: InboxGroups;
  // Every job, before the search narrowed the list: what the head counts.
  all: InboxGroups;
  selected: string | null;
  query: string;
  onQuery: (query: string) => void;
  open: Record<"lower" | "setAside", boolean>;
  onToggle: (group: "lower" | "setAside") => void;
  queue: ScoringQueue | undefined;
  run: ScoringRun | null | undefined;
  handlers: RowHandlers;
  note: ReactNode;
  empty: ReactNode;
  scroller: RefObject<HTMLDivElement | null>;
};

export function List({ groups, all, selected, query, onQuery, open, onToggle, queue, run, handlers, note, empty, scroller }: ListProps) {
  const { t, count } = useLang();
  const now = useNow();
  const { today, earlier } = sections(groups.main, now);
  const unread = all.main.filter((j) => !j.seen).length;
  const searching = query.trim() !== "";
  const found = groups.main.length + groups.lower.length + groups.setAside.length;

  // Rows stagger in once, on the first paint. After that only a row new to the list (a new job, an Undo) animates.
  const [first, setFirst] = useState(true);
  useEffect(() => {
    const timer = setTimeout(() => setFirst(false), 900);
    return () => clearTimeout(timer);
  }, []);
  const known = useRef<Set<string> | null>(null);
  const ids = [...all.main, ...all.lower, ...all.setAside].map((j) => j.id);
  const isNew = (id: string) => known.current !== null && !known.current.has(id);
  useEffect(() => {
    known.current = new Set(ids);
  });

  // An opened group scrolls up to the top of the list once it has grown.
  const toggle = (key: "lower" | "setAside") => {
    const opening = !open[key];
    onToggle(key);
    if (!opening) return;
    const instant = reducedMotion();
    setTimeout(
      () => {
        const box = scroller.current;
        const head = box?.querySelector<HTMLElement>(`.group-head[data-group="${key}"]`);
        const body = head?.nextElementSibling as HTMLElement | null;
        if (box && body) box.scrollTo({ top: body.offsetTop - (head?.offsetHeight ?? 0), behavior: instant ? "auto" : "smooth" });
      },
      instant ? 0 : 280,
    );
  };

  let i = 0;
  const rows = (list: InboxEntry[], staggered: boolean) =>
    list.map((job) => (
      <Row key={job.id} job={job} index={staggered ? i++ : 99} selected={job.id === selected} isNew={isNew(job.id)} queue={queue} run={run} handlers={handlers} />
    ));
  const group = (key: "lower" | "setAside", label: string, list: InboxEntry[]) => {
    // A search opens every group that holds a result.
    const shown = searching ? list.length > 0 : open[key];
    if (searching && list.length === 0) return null;
    return (
      <>
        <button type="button" className="group-head" data-group={key} aria-expanded={shown} onClick={() => toggle(key)}>
          <Icon name="caret-down" size={14} className="caret" />
          <span>{label}</span>
          <span className="count">{list.length}</span>
        </button>
        <div className="group-body" data-open={shown ? "" : undefined}>
          <ul className="rows" inert={!shown}>
            {rows(list, false)}
          </ul>
        </div>
      </>
    );
  };

  return (
    <>
      <header className="list-head">
        <div className="list-count">
          <h2>{unread ? count("inbox.head.new", unread) : t("inbox.head.allRead")}</h2>
          <p>{searching ? count("inbox.head.found", found) : count("inbox.head.matches", all.main.length)}</p>
        </div>
        <div className="search">
          <Icon name="magnifying-glass" size={16} />
          <input
            type="search"
            className="input"
            value={query}
            placeholder={t("inbox.search")}
            aria-label={t("inbox.search")}
            onChange={(e) => onQuery(e.target.value)}
            onKeyDown={(e) => e.key === "Escape" && query && (e.preventDefault(), onQuery(""))}
          />
          {query && <IconButton icon="x" size={15} label={t("inbox.search.clear")} tip={false} onClick={() => onQuery("")} />}
        </div>
        {note}
      </header>
      <Scroll ref={scroller} data-first={first ? "" : undefined} aria-label={t("inbox.list.label")}>
        {empty}
        {today.length > 0 && (
          <>
            <h3 className="sect">
              {t("inbox.sect.today")}
              <span className="sect-n">{today.length}</span>
            </h3>
            <ul className="rows">{rows(today, true)}</ul>
          </>
        )}
        {earlier.length > 0 && (
          <>
            <h3 className="sect">
              {t("inbox.sect.earlier")}
              <span className="sect-n">{earlier.length}</span>
            </h3>
            <ul className="rows">{rows(earlier, true)}</ul>
          </>
        )}
        <div className="list-end" />
        {group("lower", t("inbox.group.lower"), groups.lower)}
        {group("setAside", t("inbox.group.aside"), groups.setAside)}
      </Scroll>
    </>
  );
}

export function ListSkeleton() {
  return (
    <>
      <header className="list-head">
        <Skeleton width={120} height={30} />
      </header>
      <div className="list-skeleton" aria-hidden="true">
        {[62, 48, 70, 55, 66, 44].map((w) => (
          <div key={w}>
            <Skeleton width={`${w}%`} height={14} />
            <Skeleton width={`${w - 20}%`} height={11} />
          </div>
        ))}
      </div>
    </>
  );
}
