import { memo, useEffect, useState, type CSSProperties, type ReactNode, type RefObject } from "react";
import { useArrivals } from "../lib/arrivals.ts";
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from "@ui-sdk/react/menu";
import type { InboxEntry, InboxGroups, LastLook, ScoringQueue, ScoringRun } from "../lib/api.ts";
import type { ProgramKind } from "../../server/relevance.ts";
import { useRovingRows } from "../lib/focus.ts";
import { formatDate, formatDayAgo, formatList, postedDay, type Lang } from "../lib/format.ts";
import { useLang } from "../lib/i18n.tsx";
import { useNow } from "../lib/now.ts";
import { placeName } from "../lib/places.ts";
import { textLang } from "../lib/posting.ts";
import { Button, IconButton, Tip } from "../ui/Button.tsx";
import { FitMark } from "../ui/FitMark.tsx";
import { Icon } from "../ui/Icon.tsx";
import { ActionMenu, type MenuAction } from "../ui/Menu.tsx";
import { Scroll } from "../ui/Scroll.tsx";
import { Skeleton } from "../ui/State.tsx";
import { dayOf } from "../tracker/model.ts";
import { asideLabel, closing, isRemoved, PROGRAM_ONLY, scoreState, sections, unreadOf, type ProgramOnly, type ScoreState } from "./model.ts";
import { ms, revealGroup } from "./motion.ts";

// Latin text inside the Arabic page keeps Latin spacing and face, so it is tagged with its own language.
export const langOf = (text: string, page: Lang) => (textLang(text) === page ? undefined : textLang(text));

// The first place a job is in, said in the page's language, with how many more it is posted in.
function Place({ job }: { job: InboxEntry }) {
  const { lang, count } = useLang();
  if (!job.location) return null;
  const first = placeName(job.location, lang).split(/[,،]/)[0]!.trim();
  return <span className="place">{job.places.length ? count("row.morePlaces", job.places.length, { place: first }) : first}</span>;
}

// A programme's quiet mark, naming its kind beside a cap: in full in a pane ("Graduate program", "Tamheer"), and in a
// word on a row, where the cap says the rest.
export function ProgramMark({ kind, row = false }: { kind: ProgramKind; row?: boolean }) {
  const { t } = useLang();
  return (
    <span className="program-mark" data-kind={kind}>
      <Icon name="graduation-cap" size={15} />
      {t(row ? `row.program.${kind}.short` : `row.program.${kind}`)}
    </span>
  );
}

// A posting by a recruiting agency or a company that hides its name: the same quiet mark as a programme's, with a
// building, for jobs that do not say who would employ you.
export function AgencyMark({ row = false }: { row?: boolean }) {
  const { t } = useLang();
  return (
    <span className="program-mark" data-kind="agency">
      <Icon name="buildings" size={15} />
      {t(row ? "row.agency" : "pane.agency")}
    </span>
  );
}

// The end of a row's first line: when the posting closes while that is two weeks off or nearer, or that it has
// closed; else when it was posted.
function RowDate({ job }: { job: InboxEntry }) {
  const { t, lang } = useLang();
  const now = useNow();
  const ends = closing(job, now);
  if (ends) {
    const says = ends.kind === "closed" ? t("row.closed") : ends.days === 0 ? t("row.closesToday") : t("row.closes", { day: formatDate(dayOf(job.closesOn!), lang, now) });
    return (
      <span className="row-date" data-closing={ends.kind === "closed" ? "closed" : ends.days <= 3 ? "soon" : ""}>
        {says}
      </span>
    );
  }
  const posted = postedDay(job.postedAt);
  return <span className="row-date">{posted ? formatDayAgo(posted, now, lang).replace(/^./, (c) => c.toUpperCase()) : ""}</span>;
}

// The end of a row's second line: the fit as a word and a mark, where its scoring stands, or why it was set aside.
function Match({ job, state }: { job: InboxEntry; state: ScoreState }) {
  const { t } = useLang();
  const aside = asideLabel(job);
  if (aside && job.setAside?.kind !== "low_score") return <span className="match">{t(aside.key, aside.vars)}</span>;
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
      return <span className="match">{t(state.read === "now" ? "row.textNow" : state.read === "next" ? "row.textNext" : "row.waitingText")}</span>;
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

type RowProps = { job: InboxEntry; index: number; selected: boolean; isNew: boolean; score: ScoreState; handlers: RowHandlers };

// Where a row's score stands is worked out for every row on every status event; the row draws again only when it moved.
const sameScore = (a: ScoreState, b: ScoreState) => {
  const keys = Object.keys(a) as (keyof ScoreState)[];
  return keys.length === Object.keys(b).length && keys.every((k) => a[k] === b[k]);
};
const sameRow = (a: RowProps, b: RowProps) =>
  a.job === b.job && a.index === b.index && a.selected === b.selected && a.isNew === b.isNew && a.handlers === b.handlers && sameScore(a.score, b.score);

const Row = memo(function Row({ job, index, selected, isNew, score, handlers }: RowProps) {
  const { t, lang } = useLang();
  return (
    <li
      className="row"
      data-job={job.id}
      data-glide={job.id}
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
        <RowDate job={job} />
        <span className="row-meta">
          {job.company && (
            <bdi className="co" lang={langOf(job.company, lang)}>
              {job.company}
            </bdi>
          )}
          {job.program && <ProgramMark kind={job.program} row />}
          {job.agency && <AgencyMark row />}
          <Place job={job} />
        </span>
        <Match job={job} state={score} />
      </button>
      <div className="row-actions">
        <ActionMenu label={t("action.menu", { title: job.title })} actions={handlers.menuFor(job)} />
        {isRemoved(job) ? (
          <IconButton icon="arrow-u-up-left" label={t("action.bringBack")} name={t("common.forItem", { action: t("action.bringBack"), title: job.title })} tip="top" onClick={() => handlers.onBringBack(job)} data-action="bring-back" />
        ) : (
          <IconButton icon="x" label={t("row.notForMe")} name={t("common.forItem", { action: t("row.notForMe"), title: job.title })} tip="top" onClick={() => handlers.onRemove(job)} data-action="not-for-me" />
        )}
      </div>
    </li>
  );
}, sameRow);

// The programmes filter: the kinds it offers (those the list holds or the person asked for), the one shown now, and how
// many of each there are.
export type ProgramFilter = { kinds: readonly ProgramKind[]; only: ProgramOnly | null; counts: Record<ProgramOnly, number>; onChange: (only: ProgramOnly | null) => void };

// Beside the search: with one kind on offer, a button that shows only that kind; with both, a button that opens the
// choice of either or both. While on it is ink and names what it shows, and pressing it again (or "Show all jobs")
// clears it.
function ProgramsButton({ programs }: { programs: ProgramFilter }) {
  const { t } = useLang();
  const { kinds, only, counts, onChange } = programs;
  if (kinds.length === 0) return null;
  const face = (label: string, n: number) => (
    <>
      <Icon name="graduation-cap" size={16} />
      {label}
      <span className="swap">
        <span className="programs-n" aria-hidden={only !== null}>
          {n}
        </span>
        <span className="programs-x" aria-hidden={only === null}>
          <Icon name="x" size={14} />
        </span>
      </span>
    </>
  );
  const cls = `btn programs-toggle${only ? " btn-primary" : ""}`;
  if (kinds.length === 1) {
    const kind = kinds[0]!;
    return (
      <Tip label={t(only ? "inbox.programs.clear" : "inbox.programs.show")}>
        <button type="button" className={cls} aria-pressed={only !== null} onClick={() => onChange(only ? null : kind)} data-action="programs">
          {face(t(`inbox.only.${kind}.label`), counts[kind])}
        </button>
      </Tip>
    );
  }
  const shown = only ?? "programs";
  return (
    <Menu>
      <MenuTrigger className={cls} data-action="programs" data-menu-trigger="" aria-label={only ? t(`inbox.only.${only}.label`) : t("inbox.programs.show")}>
        {face(t(`inbox.only.${shown}.label`), counts.programs)}
      </MenuTrigger>
      <MenuContent side="bottom" align="end" sideOffset={6} collisionPadding={12} className="menu">
        {PROGRAM_ONLY.map((o) => (
          <MenuItem key={o} value={o} onSelect={() => onChange(o)} className="menu-item" data-action={`only-${o}`} data-checked={o === only ? "" : undefined}>
            <Icon name={o === only ? "check" : "graduation-cap"} size={17} />
            {t(o === "programs" ? "inbox.only.both" : `inbox.only.${o}.label`)}
            <span className="menu-n">{counts[o]}</span>
          </MenuItem>
        ))}
        {only && (
          <>
            <MenuSeparator className="menu-sep" />
            <MenuItem value="all" onSelect={() => onChange(null)} className="menu-item" data-action="only-clear">
              <Icon name="x" size={17} />
              {t("inbox.programs.clear")}
            </MenuItem>
          </>
        )}
      </MenuContent>
    </Menu>
  );
}

// What the last look for new jobs brought and where it went, kept until the next look, with the press that lists those
// jobs alone and the way back.
export function LookLine({ last, only, onOnly }: { last: LastLook; only: boolean; onOnly: (on: boolean) => void }) {
  const { t, count, lang } = useLang();
  const found = [
    last.main > 0 && count("inbox.look.forYou", last.main),
    last.unscored > 0 && count("inbox.look.unscored", last.unscored),
    last.lower > 0 && count("inbox.look.lower", last.lower),
    last.setAside > 0 && count("inbox.look.aside", last.setAside),
    last.repeats > 0 && count("inbox.look.repeats", last.repeats),
  ].filter((part) => part !== false);
  return (
    <p className="list-look">
      <span>{found.length ? t("inbox.look", { list: formatList(found, lang) }) : t("inbox.look.none")}</span>
      {(found.length > 0 || only) && (
        <button type="button" className="link" onClick={() => onOnly(!only)} data-action="last-look">
          {t(only ? "inbox.programs.clear" : "inbox.look.show")}
        </button>
      )}
    </p>
  );
}

// Set aside as the list draws it: how many jobs it holds (null while a search of it is under way), how many the next
// page brings (0 once every page is loaded), and the press that loads it.
export type AsideRows = { total: number | null; next: number; loading: boolean; onMore: () => void };

type ListProps = {
  groups: InboxGroups;
  // Every job, before the search narrowed the list: what the head counts.
  all: InboxGroups;
  aside: AsideRows;
  selected: string | null;
  query: string;
  onQuery: (query: string) => void;
  programs: ProgramFilter;
  open: Record<"lower" | "setAside", boolean>;
  onToggle: (group: "lower" | "setAside") => void;
  queue: ScoringQueue | undefined;
  run: ScoringRun | null | undefined;
  // A search is going that still reads posting texts (model.ts readsTexts).
  reading: boolean;
  handlers: RowHandlers;
  // A search or a filter narrows the list.
  narrowed: boolean;
  // Sorts the rows now, while they are out of their best order; null when they are in it.
  onSort: (() => void) | null;
  look: ReactNode;
  note: ReactNode;
  empty: ReactNode;
  scroller: RefObject<HTMLDivElement | null>;
};

export function List({ groups, all, aside, selected, query, onQuery, programs, open, onToggle, queue, run, reading, handlers, narrowed: searching, onSort, look, note, empty, scroller }: ListProps) {
  const { t, count } = useLang();
  const now = useNow();
  useRovingRows(scroller, selected);
  const { today, earlier } = sections(groups.main, now);
  const unread = unreadOf(all);
  const found = groups.main.length + groups.unscored.length + groups.lower.length + (aside.total ?? groups.setAside.length);

  // Rows stagger in once, on the first paint. After that only a row new to the list (a new job, an Undo) animates.
  const [first, setFirst] = useState(true);
  useEffect(() => {
    const timer = setTimeout(() => setFirst(false), 900);
    return () => clearTimeout(timer);
  }, []);
  const isNew = useArrivals([...all.main, ...all.unscored, ...all.lower, ...all.setAside].map((j) => j.id));

  // An opened group scrolls up to the top of the list once it has grown. A closed group draws no rows, once it has
  // finished closing: Set aside can hold thousands.
  const [closing, setClosing] = useState<"lower" | "setAside" | null>(null);
  const toggle = (key: "lower" | "setAside") => {
    const opening = !open[key];
    onToggle(key);
    if (opening) return revealGroup(scroller.current, key);
    setClosing(key);
    setTimeout(() => setClosing((c) => (c === key ? null : c)), ms("--dur-slide"));
  };

  let i = 0;
  const rows = (list: InboxEntry[], staggered: boolean) =>
    list.map((job) => (
      <Row key={job.id} job={job} index={staggered ? i++ : 99} selected={job.id === selected} isNew={isNew(job.id)} score={scoreState(job, queue, run, reading)} handlers={handlers} />
    ));
  const group = (key: "lower" | "setAside", label: string, list: InboxEntry[], total: number, more = 0) => {
    // A search opens every group that holds a result.
    const shown = searching ? list.length > 0 : open[key];
    if (searching && list.length === 0) return null;
    const drawn = shown || closing === key;
    return (
      <>
        <button type="button" className="group-head" data-group={key} aria-expanded={shown} onClick={() => toggle(key)}>
          <Icon name="caret-down" size={14} className="caret" />
          <span>{label}</span>
          <span className="count">{total}</span>
        </button>
        <div className="group-body" data-open={shown ? "" : undefined}>
          <ul className="rows" inert={!shown}>
            {drawn && rows(list, false)}
            {drawn && more > 0 && (
              <li className="rows-more">
                <Button size="sm" busy={aside.loading} onClick={aside.onMore} data-action="aside-more">
                  {count("inbox.aside.more", more)}
                </Button>
              </li>
            )}
          </ul>
        </div>
      </>
    );
  };

  return (
    <>
      <header className="list-head">
        <div className="list-count">
          <h2>{unread ? count("inbox.head.unread", unread) : t("inbox.head.allRead")}</h2>
          {onSort && (
            <button type="button" className="link list-sort" onClick={onSort} data-action="sort-now">
              {t("inbox.sortNow")}
            </button>
          )}
          <p role="status">{programs.only ? count(`inbox.only.${programs.only}`, found) : searching ? count("inbox.head.found", found) : count("inbox.head.matches", all.main.length)}</p>
        </div>
        <div className="list-find">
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
        <ProgramsButton programs={programs} />
        </div>
        {look}
        {note}
      </header>
      <Scroll ref={scroller} data-first={first ? "" : undefined}>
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
        {groups.unscored.length > 0 && (
          <>
            <h3 className="sect" data-sect="unscored">
              {t("inbox.group.unscored")}
              <span className="sect-n">{groups.unscored.length}</span>
            </h3>
            <ul className="rows">{rows(groups.unscored, true)}</ul>
          </>
        )}
        <div className="list-end" />
        {group("lower", t("inbox.group.lower"), groups.lower, groups.lower.length)}
        {group("setAside", t("inbox.group.aside"), groups.setAside, aside.total ?? groups.setAside.length, aside.next)}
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
