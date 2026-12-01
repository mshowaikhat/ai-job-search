// The Tracker board: every application in job_search_tracker.csv, in one column per stage, pipeline order from the
// inline-start edge. A card moves by dragging it, by keyboard (board.ts), or from the menu a click opens; each move
// writes the CSV row through the server. Applications quiet for 30 days say so in a line of text.
import { useId, useLayoutEffect, useMemo, useRef, useState, type MouseEvent, type PointerEvent as ReactPointerEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { TransferLists, TransferMessage } from "@ui-sdk/core";
import { Button } from "@ui-sdk/react/button";
import { Dialog } from "@ui-sdk/react/dialog";
import { Menu, MenuContent, MenuItem } from "@ui-sdk/react/menu";
import { Radio, RadioGroup, RadioIndicator } from "@ui-sdk/react/radio";
import { ENDINGS, NUDGE_DAYS, STAGES, type Ending, type Stage } from "../../server/tracker.ts";
import { getTracker, moveApplication, TRACKER_KEY, type Application, type TrackerStatus } from "../lib/api.ts";
import { formatDate, formatNumber, isolate, pluralForm } from "../lib/format.ts";
import { useLang } from "../lib/i18n.tsx";
import { useScrollEdges } from "../lib/media.ts";
import type { MessageKey } from "../messages/en.ts";
import { PRIMARY, useAct } from "./actions.ts";
import { BoardCard, BoardColumn, BoardRoot } from "./board-parts.tsx";
import { MENU_ITEM } from "./Companies.tsx";
import { SheetFrame, SUBMIT, WAITING } from "./sheet.tsx";
import { Icon } from "./icons.tsx";
import { Empty, Loading, Unreachable } from "./states.tsx";

type Go = (event: MouseEvent<HTMLAnchorElement>, to: string) => void;

// Five columns side by side from lg up. In a half-screen window the stages would stack and push Offer and Ended far
// down, so there the board scrolls sideways, a column at a time, with every heading in view: two columns fit whole
// and 2.5rem of the next one shows past them, faded into the page, so there is plainly more to the side.
const BOARD =
  "grid items-start gap-x-4 gap-y-8 lg:grid-cols-5 max-lg:-mx-6 max-lg:grid-flow-col max-lg:auto-cols-[calc((100%-1rem-2.5rem)/2)] max-lg:snap-x max-lg:overflow-x-auto max-lg:scroll-px-6 max-lg:px-6 max-lg:pb-4";
// The fade over a sideways board's edge where more columns wait (useScrollEdges marks the scroller's ends).
const EDGE = "pointer-events-none absolute inset-y-0 z-1 w-16 opacity-0 transition-opacity duration-(--dur-fast) ease-(--ease-hover) max-lg:block hidden";
const CARD =
  "board-card flex min-h-24 flex-col gap-1 rounded-group border border-border bg-surface p-4 text-start outline-offset-2 " +
  // Where the card being dragged will land: its own size, emptied to a dashed outline. As utilities, so the card's own
  // fill and edge (also utilities) give way to it; the copy under the pointer keeps the card's look.
  "[&[data-dragging]:not([data-drag-preview])]:border-dashed [&[data-dragging]:not([data-drag-preview])]:border-border-strong [&[data-dragging]:not([data-drag-preview])]:bg-transparent [&[data-dragging]:not([data-drag-preview])>*]:opacity-0";

const DAY_MS = 86_400_000;
const day = (iso: string) => {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(y!, m! - 1, d!);
};
const daysSince = (iso: string, now: Date) => Math.floor((new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime() - day(iso).getTime()) / DAY_MS);

// Days without a reply, once an application has waited NUDGE_DAYS for one; null otherwise. Only what was sent can be
// waiting on a reply (/outcome Step 2b), so a draft or an offer never is.
export function quietDays(app: Application, now: Date): number | null {
  if ((app.stage !== "applied" && app.stage !== "interview") || !app.lastActivity) return null;
  const days = daysSince(app.lastActivity, now);
  return days >= NUDGE_DAYS ? days : null;
}

const isEnding = (status: string): status is Ending => (ENDINGS as readonly string[]).includes(status);

// Newest news first in every column.
function listsOf(apps: readonly Application[]): TransferLists {
  const lists: TransferLists = Object.fromEntries(STAGES.map((s) => [s, [] as string[]]));
  const sorted = [...apps].sort((a, b) => (b.lastActivity ?? "").localeCompare(a.lastActivity ?? "") || a.key.localeCompare(b.key));
  for (const a of sorted) lists[a.stage]!.push(a.key);
  return lists;
}

function useSay() {
  const { t } = useLang();
  return ({ type, label, list }: TransferMessage) => t(`tracker.say.${type}`).replace("{label}", label).replace("{list}", list);
}

export function TrackerBody({ go }: { go: Go }) {
  const { t } = useLang();
  const tracker = useQuery({ queryKey: TRACKER_KEY, queryFn: getTracker });
  if (tracker.isError) return <Unreachable title={t("state.failed.tracker")} retry={() => tracker.refetch()} />;
  if (tracker.isPending) return <Loading shape={<SkeletonBoard />} />;
  if (tracker.data.length === 0) {
    return (
      <div className="flex flex-col gap-10">
        <Empty title={t("tracker.empty.title")} body={t("tracker.empty.body")}>
          <a href="/" onClick={(e) => go(e, "/")} className={PRIMARY}>
            {t("tracker.empty.action")}
          </a>
        </Empty>
        {/* On a wide screen the columns stand ready, so the page shows what it will become instead of a blank. */}
        <div aria-hidden="true" data-slot="board-outline" className="grid grid-cols-5 items-start gap-x-4 max-lg:hidden">
          {STAGES.map((s) => (
            <div key={s} className="flex flex-col gap-2.5">
              <ColumnHeading stage={s} />
              {/* At the start edge like a board column's empty words (DESIGN, settled), not centred under its heading. */}
              <p data-row data-slot="column-none" className="min-h-24 p-4 text-start text-meta text-text-muted">
                {t(`tracker.none.${s}`)}
              </p>
            </div>
          ))}
        </div>
      </div>
    );
  }
  return <Board apps={tracker.data} />;
}

function ColumnHeading({ stage, count, id }: { stage: Stage; count?: number; id?: string }) {
  const { t, lang } = useLang();
  return (
    <h2 id={id} className="flex min-h-9 items-center gap-2 px-1 text-row font-medium">
      {t(`tracker.stage.${stage}`)}
      {count !== undefined && <span className="font-normal text-text-muted tabular-nums">{formatNumber(count, lang)}</span>}
    </h2>
  );
}

type Asking = { app: Application; lists: TransferLists };

// The release half of a drag (DESIGN §2, layout spring, 0.35s): when the pointer lets go, the card glides from where
// its copy was to the place it keeps, instead of jumping there. Tracking stays 1:1 (createTransfer moves the copy);
// keyboard moves and reduced motion land at once. A new press on a settling card stops the glide, so it can be caught.
const SETTLE_MS = 350;
let settling: { key: string; from: { x: number; y: number } } | null = null;

function settle() {
  const s = settling;
  settling = null;
  const placed = s && document.querySelector<HTMLElement>(`[data-slot="board-card"][data-key="${s.key}"]`);
  if (!s || !placed) return;
  const to = placed.getBoundingClientRect();
  const ease = getComputedStyle(document.documentElement).getPropertyValue("--ease-out").trim();
  // Applied before the browser paints the card in its new place, and held there until it starts, so it never flashes.
  placed.animate([{ translate: `${s.from.x - to.left}px ${s.from.y - to.top}px`, scale: "1.02" }, { translate: "0 0", scale: "1" }], {
    duration: SETTLE_MS,
    easing: ease || "ease-out",
    fill: "backwards",
  });
}

function settleOnRelease(event: ReactPointerEvent<HTMLDivElement>) {
  const card = (event.target as Element).closest<HTMLElement>('[data-slot="board-card"]');
  if (!card || event.button !== 0) return;
  for (const a of card.getAnimations()) a.cancel();
  const grabbed = card.getBoundingClientRect();
  const offset = { x: event.clientX - grabbed.left, y: event.clientY - grabbed.top };
  const key = card.dataset.key!;
  // Capture phase: this runs before the drag ends, while the card still says it was being dragged. The board's
  // layout effect plays the glide right after the drop's render; a drop that changes nothing plays it next frame.
  const up = (u: PointerEvent) => {
    if (!card.hasAttribute("data-dragging") || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    settling = { key, from: { x: u.clientX - offset.x, y: u.clientY - offset.y } };
    requestAnimationFrame(settle);
  };
  addEventListener("pointerup", up, { once: true, capture: true });
}

function Board({ apps }: { apps: readonly Application[] }) {
  const { t } = useLang();
  const act = useAct();
  const say = useSay();
  const queries = useQueryClient();
  const id = useId();
  const byKey = useMemo(() => new Map(apps.map((a) => [a.key, a])), [apps]);
  const lists = useMemo(() => listsOf(apps), [apps]);
  // Where cards show while a move is being written, or while "How did it end?" is open.
  const [shown, setShown] = useState<TransferLists | null>(null);
  const [asking, setAsking] = useState<Asking | null>(null);
  const [menu, setMenu] = useState<{ key: string; el: HTMLElement } | null>(null);
  useLayoutEffect(settle);

  const move = async (app: Application, to: TrackerStatus, showing: TransferLists) => {
    setShown(showing);
    const done = await act(() => moveApplication(app, to));
    if (done) queries.setQueryData<Application[]>(TRACKER_KEY, (old) => old?.map((a) => (a.key === app.key ? done.value : a)));
    // A refused move (changed or gone elsewhere) reloads the board as the file has it now.
    else await queries.invalidateQueries({ queryKey: TRACKER_KEY });
    setShown(null);
    refocus(app.key);
  };
  // A menu or dialog that closed over a card that has since moved leaves focus nowhere; it goes back to the card.
  const refocus = (key: string) =>
    requestAnimationFrame(() => {
      if (document.activeElement === document.body) document.querySelector<HTMLElement>(`[data-slot="board-card"][data-key="${key}"]`)?.focus();
    });
  const moveTo = (app: Application, stage: Stage, showing: TransferLists) => {
    if (stage === "ended") setAsking({ app, lists: showing });
    else void move(app, stage, showing);
  };
  const placed = (key: string, stage: Stage): TransferLists => {
    const next: TransferLists = Object.fromEntries(Object.entries(shown ?? lists).map(([s, keys]) => [s, keys.filter((k) => k !== key)]));
    next[stage] = [key, ...next[stage]!];
    return next;
  };

  const menuApp = menu ? byKey.get(menu.key) : undefined;
  const edges = useScrollEdges<HTMLDivElement>("x");
  return (
    <>
      <p id={`${id}-hint`} className="sr-only">
        {t("tracker.hint")}
      </p>
      <div className="relative">
        <BoardRoot
          ref={edges}
          lists={shown ?? lists}
          order={() => [...STAGES]}
          onListsChange={(next, d) => {
            const app = d.key ? byKey.get(d.key) : undefined;
            // Within a column the order is by date, so a card dropped where it started settles back into place. A card
            // moved to another column shows at the top, where its new dated note sorts it once the write is back.
            if (!app || !d.to || d.to === d.from) return;
            moveTo(app, d.to as Stage, placed(app.key, d.to as Stage));
          }}
          cardLabel={(key) => {
            const a = byKey.get(key);
            return a && t("tracker.cardLabel").replace("{role}", isolate(a.role)).replace("{company}", isolate(a.company));
          }}
          columnLabel={(s) => t(`tracker.stage.${s as Stage}`)}
          message={say}
          onPress={(key, el) => setMenu({ key, el })}
          onPointerDownCapture={settleOnRelease}
          data-slot="board"
          className={BOARD}
        >
          {(live) =>
            STAGES.map((s) => (
              <section key={s} aria-labelledby={`${id}-${s}`} className="flex min-w-0 snap-start flex-col gap-2.5">
                <ColumnHeading stage={s} count={live[s]!.length} id={`${id}-${s}`} />
                <div className="relative">
                  <BoardColumn value={s} aria-labelledby={`${id}-${s}`} data-slot="board-column" data-stage={s} className="board-column flex min-h-24 flex-col gap-2.5 rounded-group">
                    {live[s]!.map((key) => {
                      const app = byKey.get(key);
                      return (
                        <BoardCard key={key} value={key} data-row aria-describedby={`${id}-hint`} data-slot="board-card" data-key={key} className={CARD}>
                          {app && <CardBody app={app} stage={s} />}
                        </BoardCard>
                      );
                    })}
                  </BoardColumn>
                  {live[s]!.length === 0 && (
                    // At the start edge where a card's words would begin, as every column's first words are (taste
                    // review: centred, it read unlike the columns beside it).
                    <p data-row data-slot="column-none" className="pointer-events-none absolute inset-0 p-4 text-start text-meta text-text-muted">
                      {t(`tracker.none.${s}`)}
                    </p>
                  )}
                </div>
              </section>
            ))
          }
        </BoardRoot>
        <span aria-hidden="true" data-slot="board-edge" data-edge="start" className={`${EDGE} -start-6 bg-linear-to-l from-transparent to-bg rtl:bg-linear-to-r`} />
        <span aria-hidden="true" data-slot="board-edge" data-edge="end" className={`${EDGE} -end-6 bg-linear-to-r from-transparent to-bg rtl:bg-linear-to-l`} />
      </div>
      <Menu open={menu !== null} onOpenChange={(open) => !open && setMenu(null)}>
        <MenuContent
          data-surface="menu"
          anchor={menu?.el}
          finalFocus={menu?.el}
          side="bottom"
          align="start"
          sideOffset={6}
          collisionPadding={16}
          aria-label={menuApp ? t("tracker.menu").replace("{role}", isolate(menuApp.role)) : undefined}
          className="popover glass z-30 min-w-56 rounded-group p-1.5 text-text"
        >
          {menuApp &&
            STAGES.filter((s) => s !== menuApp.stage || s === "ended").map((s) => (
              <MenuItem key={s} value={s} data-stage={s} onSelect={() => moveTo(menuApp, s, placed(menuApp.key, s))} className={MENU_ITEM}>
                {s === "ended" && menuApp.stage === "ended" ? t("tracker.end.change") : t("tracker.moveTo").replace("{stage}", t(`tracker.stage.${s}`))}
              </MenuItem>
            ))}
        </MenuContent>
      </Menu>
      <EndDialog
        asking={asking}
        onDone={(ending) => {
          const a = asking!;
          setAsking(null);
          void move(a.app, ending, a.lists);
        }}
        onCancel={() => {
          const key = asking?.app.key;
          setAsking(null);
          setShown(null);
          if (key) refocus(key);
        }}
      />
    </>
  );
}

// A card shown in another column than its own (carried there, or dropped and still being written) as it will read once
// the move is written: leaving a draft makes today the day it was sent, and every move is today's activity
// (moveTracked in tracker_write.ts). How an ending went is asked after the drop, so an Ended card says nothing yet.
function asMoved(app: Application, stage: Stage, now: Date): Application {
  if (stage === app.stage) return app;
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  return { ...app, stage, date: app.stage === "drafted" ? today : app.date, lastActivity: today };
}

// `stage` is the column the card shows in. The copy under a dragged pointer was cloned when the drag began, so its
// facts are rewritten from the card's own as it crosses columns: it never says "Send by" over Applied.
function CardBody({ app: own, stage }: { app: Application; stage: Stage }) {
  const { t, lang } = useLang();
  const now = new Date();
  const app = asMoved(own, stage, now);
  const quiet = quietDays(app, now);
  const date = (iso: string) => formatDate(day(iso), lang);
  const facts = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const copy = document.querySelector(`[data-drag-preview][data-key="${CSS.escape(own.key)}"] [data-slot="card-facts"]`);
    if (copy && facts.current) copy.innerHTML = facts.current.innerHTML;
  }, [own.key, stage]);
  return (
    <>
      {/* Each name keeps its own direction inside <bdi>, while the card's lines all align to the page's start edge. */}
      {/* Two lines of title and one of company keep the cards even; the whole name is the card's label and is on the job. */}
      <span className="line-clamp-2 text-row leading-(--lh-name) font-medium break-words">
        <bdi>{app.role}</bdi>
      </span>
      <span className="truncate text-meta text-text-muted">
        <bdi>{app.company}</bdi>
      </span>
      <span ref={facts} data-slot="card-facts" className="mt-1.5 flex flex-col gap-1 text-meta">
        {!(stage === "ended" && own.stage !== "ended") && <Fact app={app} now={now} date={date} />}
        {quiet !== null && (
          <span data-slot="nudge" className="flex items-center gap-1.5 text-text-muted tabular-nums">
            {/* Muted: waiting is not a warning, and a meaning colour here would read as the new dot's or a band's. */}
            <span className="inline-flex">
              <Icon name="clock" size={16} />
            </span>
            {t(`tracker.quiet.${pluralForm(quiet, lang)}` as MessageKey).replace("{n}", formatNumber(quiet, lang))}
          </span>
        )}
      </span>
    </>
  );
}

// The one fact a card carries for its stage: when it was drafted (or its deadline), sent, or last heard of, or how it
// ended. All in muted regular (DESIGN §5, hierarchy over contrast): only the job title leads. The icon alone carries
// colour, for what needs attention or a good ending, always beside its words.
function Fact({ app, now, date }: { app: Application; now: Date; date: (iso: string) => string }) {
  const { t, lang } = useLang();
  const muted = "text-text-muted tabular-nums";
  if (app.stage === "ended") {
    if (app.status === "hired") {
      return (
        <span className="flex items-center gap-1.5 text-text-muted">
          <span className="inline-flex text-save-text">
            <Icon name="check" size={16} />
          </span>
          {t("tracker.ending.hired")}
        </span>
      );
    }
    if (isEnding(app.status)) return <span className="text-text-muted">{t(`tracker.ending.${app.status}`)}</span>;
    // A status written by hand or by another tool is shown as written, or said to be missing.
    if (!app.status) return <span className="text-text-muted">{t("tracker.ending.none")}</span>;
    const [lead, rest] = t("tracker.ending.other").split("{status}");
    return (
      <span className="text-text-muted">
        {lead}
        <bdi>{app.status.replace(/_/g, " ")}</bdi>
        {rest}
      </span>
    );
  }
  // A draft whose posting gives a closing date says it until it closes, as a muted line behind the clock like "No reply"
  // (taste review: a filled chip, the only one on the board, read as a badge): closing is a date to plan around, not an
  // alarm (DESIGN: amber and red mean company health and errors). Once closed it says when.
  if (app.stage === "drafted" && app.deadline) {
    const left = -daysSince(app.deadline, now);
    if (left < 0) return <span className={muted}>{t("tracker.closed").replace("{date}", date(app.deadline))}</span>;
    const words =
      left === 0 ? t("tracker.closes.today")
      : left === 1 ? t("tracker.closes.tomorrow")
      : t(`tracker.closes.${pluralForm(left, lang)}` as MessageKey).replace("{n}", formatNumber(left, lang));
    return (
      <span data-slot="closes" className="flex items-center gap-1.5 text-text-muted tabular-nums">
        <span className="inline-flex">
          <Icon name="clock" size={16} />
        </span>
        {words}
      </span>
    );
  }
  const at = app.stage === "drafted" || app.stage === "applied" ? app.date : app.lastActivity;
  if (!at) return null;
  const key = app.stage === "drafted" ? "tracker.drafted" : app.stage === "applied" ? "tracker.applied" : "tracker.updated";
  return <span className={muted}>{t(key).replace("{date}", date(at))}</span>;
}

// "How did it end?": the ending is a choice the person makes, so nothing is picked for them, except the one already
// recorded when they change it. Cancelling puts the card back where it was.
function EndDialog({ asking, onDone, onCancel }: { asking: Asking | null; onDone: (ending: Ending) => void; onCancel: () => void }) {
  const { t } = useLang();
  const head = useId();
  const recorded = asking && isEnding(asking.app.status) ? asking.app.status : null;
  const [picked, setPicked] = useState<Ending | null>(null);
  const value = picked ?? recorded;
  return (
    <Dialog
      open={asking !== null}
      onOpenChange={(open) => {
        if (open) return;
        setPicked(null);
        onCancel();
      }}
      presentation="auto"
    >
      {/* Focus starts on the first ending, the choice the dialog is for, not on its close button. */}
      <SheetFrame title={t("tracker.end.title")} initialFocus='[role="radio"]'>
        {asking && (
          <p className="-mt-2 text-text-muted">
            {t("tracker.cardLabel")
              .split(/(\{role\}|\{company\})/)
              .map((part, i) => (part === "{role}" ? <bdi key={i}>{asking.app.role}</bdi> : part === "{company}" ? <bdi key={i}>{asking.app.company}</bdi> : part))}
          </p>
        )}
        <RadioGroup<Ending> value={value} onValueChange={(v) => v && setPicked(v)} aria-label={t("tracker.end.title")} className="flex flex-col">
          {ENDINGS.map((e) => (
            <label key={e} id={`${head}-${e}`} className="flex min-h-10 cursor-pointer items-center gap-3 rounded-control px-1 text-body">
              <Radio value={e} aria-labelledby={`${head}-${e}`} className="group -ms-2.5 inline-flex size-10 shrink-0 items-center justify-center rounded-full">
                <span className="inline-flex size-5.5 items-center justify-center rounded-full border-2 border-border-strong group-data-checked:border-accent-solid">
                  <RadioIndicator className="size-2.5 rounded-full bg-accent-solid" />
                </span>
              </Radio>
              {t(`tracker.ending.${e}`)}
            </label>
          ))}
        </RadioGroup>
        <Button
          disabled={!value || value === recorded}
          focusableWhenDisabled
          onClick={async () => {
            if (!value) return;
            setPicked(null);
            onDone(value);
          }}
          data-action="end-save"
          className={`${PRIMARY} ${WAITING} ${SUBMIT}`}
        >
          {t("tracker.end.save")}
        </Button>
      </SheetFrame>
    </Dialog>
  );
}

// Columns at their real width with a card or two, while the server answers.
function SkeletonBoard() {
  return (
    <div aria-hidden="true" data-slot="skeleton" className={`${BOARD} late-appear`}>
      {STAGES.map((s, i) => (
        <div key={s} className="flex flex-col gap-2.5">
          <span className="my-2.5 h-4 w-28 rounded-full bg-fill" />
          {Array.from({ length: i < 2 ? 2 : 1 }, (_, n) => (
            <span key={n} className="flex min-h-24 flex-col gap-2.5 rounded-group border border-border bg-surface p-4">
              <span className="h-3.5 w-3/4 rounded-full bg-fill" />
              <span className="h-3 w-1/2 rounded-full bg-fill" />
            </span>
          ))}
        </div>
      ))}
    </div>
  );
}
