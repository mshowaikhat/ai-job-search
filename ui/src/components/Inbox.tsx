import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@ui-sdk/react/button";
import { Checkbox, CheckboxGroup, CheckboxIndicator } from "@ui-sdk/react/checkbox";
import { Dialog } from "@ui-sdk/react/dialog";
import { Field, FieldLabel } from "@ui-sdk/react/field";
import { Resizable, ResizableHandle, ResizablePanel } from "@ui-sdk/react/resizable";
import { Textarea } from "@ui-sdk/react/textarea";
import { heldBack } from "../../server/held.ts";
import {
  answerDuplicate, DUPLICATES_KEY, getDuplicates, getInbox, getJob, INBOX_KEY, jobKey, markInbox, markSeen, setJobStatus, STATUS_KEY, translatePosting,
  translationKey, type DuplicatePair, type InboxJob, type SkipReason, type Status,
} from "../lib/api.ts";
import { currencySymbol, formatDayAgo, formatNumber, pluralForm } from "../lib/format.ts";
import { useLang } from "../lib/i18n.tsx";
import { useMedia, useScrollEdges } from "../lib/media.ts";
import { joinPlaces, placeName } from "../lib/places.ts";
import { closeGap, leave, snapshot } from "../lib/motion.ts";
import { postingBlocks, textLang } from "../lib/posting.ts";
import { groups, keyAction, nextAfter, type Triage } from "../lib/triage.ts";
import { translateView } from "../lib/translate.ts";
import type { MessageKey } from "../messages/en.ts";
import { OUTLINE, PRIMARY, TEXT, toaster, useAct } from "./actions.ts";
import { Icon } from "./icons.tsx";
import { LessNudge } from "./Less.tsx";
import { MissedLine, SpinningIcon } from "./Refresh.tsx";
import { ChooseAi, ScoreNext, ScoringLine } from "./Scoring.tsx";
import { FIELD, SheetFrame, SUBMIT, WAITING } from "./sheet.tsx";
import { Loading, Unreachable } from "./states.tsx";

type Band = NonNullable<InboxJob["score"]>["band"];
// A band is an icon whose shape says it (owner pick C3) beside its word in the muted grey: colour is never alone.
const BAND_ICON: Record<Band, { icon: "bandStrong" | "bandWorth" | "bandWeak"; tone: string }> = {
  strong: { icon: "bandStrong", tone: "text-band-strong" },
  worth_a_look: { icon: "bandWorth", tone: "text-band-worth" },
  weak: { icon: "bandWeak", tone: "text-band-weak" },
};
// A job the latest check found: a blue dot before its title, the same mark the "New" heading wears, so every row in
// that group has it and no other row does. In forced colours it keeps a shape as text colour.
const NEW_DOT = "size-2.5 shrink-0 rounded-full bg-new forced-colors:bg-[CanvasText]";
// The job pane's inset from the seam and the window's edge, shared by the loaded pane and its skeleton.
const PANE_INSET = "ps-3 pe-8 pb-10";
// The band word sits at the row's inline end on one line, in a column as wide as the longest band word in either
// language, so icons and words line up row to row. When the list is narrow or shows alone (ONE_PANE) it moves onto the
// title's first line, at its inline end, so the eye meets it with the title (taste review: on the third line it sat
// across the row from the title it scores).
const BAND_PLACE = "flex min-w-32 shrink-0 justify-end text-meta whitespace-nowrap @max-[26rem]/list:hidden max-[64rem]:hidden";
const BAND_ON_TITLE = "ms-auto hidden h-[1lh] shrink-0 items-center text-row whitespace-nowrap @max-[26rem]/list:inline-flex max-[64rem]:inline-flex [&>*]:text-meta";
// The reading measure of the job's longer text. In em, not ch: ch is a digit's width, so 65ch gave English about 89
// characters a line. 31em keeps a line near 70 in either page language (posting-measure in shots.ts).
const MEASURE = "max-w-[31em]";
const REASONS: readonly SkipReason[] = ["salary", "location", "seniority", "company", "role_type", "other"];
// A job shown this long in the detail pane counts as opened.
const SEEN_AFTER_MS = 1000;
// Below this width (a half-screen window) the list and the job do not fit side by side: a 420px job beside the list
// leaves the list too narrow for a title, so the list shows alone and a job opens in its place, with a way back.
const ONE_PANE = "(max-width: 63.99rem)";

// How a triage was asked for: a key acts at once (DESIGN §2: 100+/day keyboard actions do not animate); a press lets
// the row leave.
type How = { by: "key" } | { by: "press" };

const escape = (id: string) => (typeof CSS !== "undefined" ? CSS.escape(id) : id);

export function InboxList({ status, empty }: { status: Status; empty: ReactNode }) {
  const { t } = useLang();
  const query = useQuery({ queryKey: INBOX_KEY, queryFn: getInbox });
  if (query.isError) return <Unreachable title={t("state.failed.inbox")} retry={() => query.refetch()} />;
  if (!query.data) return <Loading shape={<SkeletonJobs />} />;
  if (query.data.length === 0) return empty;
  return <Triaging jobs={query.data} status={status} />;
}

function Triaging({ jobs: all, status }: { jobs: InboxJob[]; status: Status }) {
  const { t, dir, lang } = useLang();
  const queries = useQueryClient();
  // Each "Same job?" card sits just above the first of its two jobs in the list, so the question is asked where those
  // jobs are; a pair with neither job in the Inbox (both saved or passed on since) heads the list. While it is open the
  // card stands for its second job, which leaves the list (and the keys) until the answer: "Different jobs" brings it
  // back, "Same job" merges it (taste review: the duplicate showed twice while being asked about).
  const duplicates = useQuery({ queryKey: DUPLICATES_KEY, queryFn: getDuplicates });
  const asked = new Map<string, DuplicatePair[]>();
  // The same rule the server counts the bar's number by, so the two always agree (taste review: 5 beside "New 4").
  const held = heldBack(all, duplicates.data ?? []);
  for (const pair of duplicates.data ?? []) {
    const at = all.find((j) => pair.jobs.some((p) => p.id === j.id))?.id ?? "top";
    asked.set(at, [...(asked.get(at) ?? []), pair]);
  }
  const jobs = held.size ? all.filter((j) => !held.has(j.id)) : all;
  // Rows label only the exception: with nothing scored yet the status line says so once, and no row repeats it
  // (taste review: "Not scored yet" on every row under "4 jobs not scored").
  const labelUnscored = jobs.some((j) => j.score);
  const act = useAct();
  const listRef = useRef<HTMLDivElement>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const onePane = useMedia(ONE_PANE);
  // In one pane, whether the job is open in place of the list.
  const [reading, setReading] = useState(false);
  const [skipping, setSkipping] = useState<{ job: InboxJob; how: How } | null>(null);
  const returnTo = useRef<string | null>(null);
  const selected = jobs.find((j) => j.id === selectedId) ?? jobs[0];
  // Only a job the user picked counts: the one the pane shows by itself on arrival stays new.
  const shown = selectedId ? selected : undefined;
  // Jobs on their way out, so a second press during the exit does not save or skip them again.
  const leaving = useRef(new Set<string>());

  // A job counts as opened once it has stayed in view a moment, so passing over it with the keys does not.
  useEffect(() => {
    if (!shown || shown.seen) return;
    const timer = setTimeout(() => void markSeen(shown.id).catch(() => {}), SEEN_AFTER_MS);
    return () => clearTimeout(timer);
  }, [shown]);

  const rowOf = (id: string) => listRef.current?.querySelector<HTMLElement>(`[data-job="${escape(id)}"]`) ?? null;
  const focusRow = (id: string | null) => {
    if (id && listRef.current?.contains(document.activeElement)) rowOf(id)?.querySelector<HTMLElement>("[data-row-button]")?.focus();
  };
  const select = (id: string | null) => {
    setSelectedId(id);
    focusRow(id);
    if (id) rowOf(id)?.scrollIntoView({ block: "nearest" });
    if (!id) setReading(false);
  };
  // Opening a job: beside the list it is only selecting it; in one pane the job takes the list's place, from its top.
  const open = (id: string) => {
    select(id);
    if (!onePane) return;
    setReading(true);
    scrollTo({ top: 0 });
    requestAnimationFrame(() => document.querySelector<HTMLElement>("[data-action=back-to-list]")?.focus({ preventScroll: true }));
  };
  const back = () => {
    setReading(false);
    requestAnimationFrame(() => {
      const row = rowOf(selected?.id ?? "")?.querySelector<HTMLElement>("[data-row-button]");
      row?.focus({ preventScroll: true });
      row?.scrollIntoView({ block: "center" });
    });
  };

  // Takes the job out of the list (and the Inbox count) for the server to confirm; a failure puts it back. After a
  // press, a group header that goes with its last row lets the rows below close up too.
  const commit = async (job: InboxJob, change: Parameters<typeof setJobStatus>[1], said: MessageKey, how: How) => {
    const next = nextAfter(jobs, job.id);
    const before = how.by === "key" ? null : snapshot(listRef.current);
    queries.setQueryData<InboxJob[]>(INBOX_KEY, (list) => list?.filter((j) => j.id !== job.id));
    queries.setQueryData<Status>(STATUS_KEY, (s) => s && { ...s, newJobs: Math.max(0, s.newJobs - 1), freshJobs: Math.max(0, s.freshJobs - (job.fresh ? 1 : 0)) });
    if (before) requestAnimationFrame(() => closeGap(listRef.current, before));
    if (selected?.id === job.id) select(next);
    const done = await act(() => setJobStatus(job.id, change));
    leaving.current.delete(job.id);
    if (!done) return void queries.invalidateQueries();
    toaster(t(said), {
      id: "triage",
      action: {
        label: t("inbox.undo"),
        onAction: async () => {
          await act(() => setJobStatus(job.id, { status: "new" }));
          setSelectedId(job.id);
          void queries.invalidateQueries();
        },
      },
    });
  };

  // The row leaves first when a press asked, with the rows below closing its gap as it goes.
  const exit = async (job: InboxJob, toward: Triage, how: How) => {
    const row = rowOf(job.id);
    if (!row || how.by === "key") return;
    const before = snapshot(listRef.current);
    const going = leave(row, toward, dir);
    closeGap(listRef.current, before);
    await going;
  };

  const save = async (job: InboxJob, how: How) => {
    if (leaving.current.has(job.id)) return;
    leaving.current.add(job.id);
    await exit(job, "save", how);
    await commit(job, { status: "saved" }, "inbox.saved", how);
  };

  // Skipping asks why first.
  const askSkip = (job: InboxJob, how: How) => {
    if (leaving.current.has(job.id)) return;
    leaving.current.add(job.id);
    returnTo.current = job.id;
    setSkipping({ job, how });
  };
  const skipJob = async (reasons: SkipReason[], note: string) => {
    if (!skipping) return;
    const { job, how } = skipping;
    returnTo.current = nextAfter(jobs, job.id);
    setSkipping(null);
    if (how.by === "press") await exit(job, "skip", how);
    await commit(job, { status: "skipped", reasons: reasons as [SkipReason, ...SkipReason[]], note: note || undefined }, "inbox.skipped", how);
  };
  const keepJob = () => {
    if (skipping) leaving.current.delete(skipping.job.id);
    setSkipping(null);
  };

  // The keys act only while focus is in the Inbox, on the row that has it, or on the job the detail pane shows; arrows
  // move between rows only from a row, so elsewhere they still scroll. Single keys outside the Inbox type nothing
  // here (WCAG 2.1.4).
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const action = keyAction(e.nativeEvent);
    // A "Same job?" card's own buttons are not a job: the triage keys pass it by.
    if (!action || skipping || (e.target as Element).closest("[data-slot=same-job]")) return;
    const inList = listRef.current?.contains(e.target as Node) ?? false;
    if (e.code.startsWith("Arrow") && !inList) return;
    const rowId = inList ? (e.target as Element).closest<HTMLElement>("li[data-job]")?.dataset.job : undefined;
    const current = jobs.find((j) => j.id === rowId) ?? selected;
    if (!current) return;
    const i = jobs.indexOf(current);
    e.preventDefault();
    if (action === "next") select(jobs[Math.min(jobs.length - 1, i + 1)]!.id);
    else if (action === "previous") select(jobs[Math.max(0, i - 1)]!.id);
    else if (action === "save") void save(current, { by: "key" });
    else if (action === "skip") askSkip(current, { by: "key" });
    else open(current.id);
  };

  const { fresh, earlier } = groups(jobs);
  // Mark all seen takes its own button away with the line, and its rows move to Earlier (new elements): once the list
  // has regrouped, focus goes to the first row rather than being lost to the page.
  const marked = useRef(false);
  useEffect(() => {
    if (!marked.current || fresh.length) return;
    marked.current = false;
    listRef.current?.querySelector<HTMLElement>("li[data-job] [data-row-button]")?.focus();
  }, [fresh.length]);
  const focusable = selected?.id ?? jobs[0]?.id;
  const rows = (list: InboxJob[]) =>
    list.map((job) => (
      <JobRow
        key={job.id}
        job={job}
        // In one pane no job shows beside the list, so no row is marked as the one shown; focus marks where the keys are.
        selected={!onePane && job.id === selected?.id}
        focusable={job.id === focusable}
        labelUnscored={labelUnscored}
        onOpen={() => open(job.id)}
      >
        {/* A "Same job?" question is one line folded into the row of the job it asks about (taste review: a card
            repeating the whole job above the same job's row). */}
        {(asked.get(job.id) ?? []).map((pair) => (
          <SameJobLine key={pair.id} pair={pair} job={job} />
        ))}
      </JobRow>
    ));
  // The rows sit on the page itself, so the job beside them is the one lighter surface. Narrowed below 26rem (a
  // half-screen window), a row puts its band word on its date line so the title keeps the width.
  // What scoring and "Less of this" have to say share one muted line heading the list column, each fact with its own
  // text action (taste review: a sentence and an outlined button repeating it, stacked 130px tall above "New"), 48px
  // between facts so each reads with its own action (taste review: 33px ran the pairs together). Three facts never
  // share two rows raggedly: each takes its own row, start-aligned (taste review: two pairs on one row, the third
  // alone under them). It sits outside `listRef`, so arrow keys there do not move rows, and empty it takes no room.
  const list = (
    <div className="@container/list flex flex-col gap-3">
      <div data-slot="inbox-line" className="flex flex-wrap items-center gap-x-12 px-1 text-body text-text-muted empty:hidden [&:has(>:nth-child(3))]:flex-col [&:has(>:nth-child(3))]:items-start">
        <NewLine
          status={status}
          count={fresh.length}
          onMarked={() => {
            marked.current = true;
          }}
        />
        <MissedLine status={status} />
        <ScoringLine scoring={status.scoring} besideJob={!onePane} />
        <LessNudge status={status} />
      </div>
      <div ref={listRef} className="flex flex-col gap-3">
        {asked.has("top") && (
          <ul className="border-y border-border">
            {asked.get("top")!.map((pair) => (
              <SameJob key={pair.id} pair={pair} />
            ))}
          </ul>
        )}
        {[
        { key: "fresh", label: t("inbox.group.fresh"), list: fresh },
        { key: "earlier", label: t("inbox.group.earlier"), list: earlier },
      ]
        .filter((g) => g.list.length)
        .map((g) => (
          <section key={g.key} aria-labelledby={`group-${g.key}`} data-job={`group-${g.key}`} className="flex flex-col gap-2">
            <h2 id={`group-${g.key}`} className="flex min-h-11 items-center gap-2.5 px-1 text-body font-medium text-text-muted">
              {/* The heading wears the rows' blue dot, so the dot's meaning is said in words beside it. The New group's
                  count is in the status line above it ("4 new since Sunday"), so the heading does not say it again. */}
              {g.key === "fresh" && <span aria-hidden="true" className={NEW_DOT} />}
              <span>{g.label}</span>
              {g.key === "earlier" && <span className="tabular-nums">{formatNumber(g.list.length, lang)}</span>}
            </h2>
            {/* Clipped across, so a row leaving toward the pane stays inside its list. */}
            <ul aria-label={g.label} className="relative overflow-x-clip border-y border-border">
              {rows(g.list)}
            </ul>
          </section>
        ))}
      </div>
    </div>
  );
  const actions = (job: InboxJob) => ({
    onSave: () => void save(job, { by: "press" }),
    onSkip: () => askSkip(job, { by: "press" }),
  });
  // Where focus lands when the sheet closes: the next row once the job is skipped, its own row when it is kept.
  const surfaceOf = () => rowOf(returnTo.current ?? "")?.querySelector<HTMLElement>("[data-row-button]") ?? null;

  return (
    <div data-slot="inbox" onKeyDown={onKeyDown}>
      {onePane ? (
        reading && selected ? (
          <div data-slot="job-alone" className="flex max-w-190 flex-col gap-2">
            <button type="button" data-action="back-to-list" onClick={back} className="-ms-2 inline-flex min-h-10 items-center gap-1.5 self-start rounded-full ps-2 pe-3.5 text-body font-medium hover:bg-hover pressable">
              <Icon name="back" size={20} />
              {t("inbox.backToList")}
            </button>
            <JobDetail key={selected.id} job={selected} scoring={status.scoring} alone {...actions(selected)} />
          </div>
        ) : (
          list
        )
      ) : (
      <Split
        list={list}
        handle={
          // The seam is the pane's own edge; the grip shows in the middle of the window on hover and on focus.
          // It stays as tall as the window under the bar, so the whole drawn seam can be grabbed however short the list.
          <ResizableHandle
            aria-label={t("inbox.resize")}
            className="group/handle sticky top-28 flex h-[calc(100dvh-7rem)] w-11 shrink-0 cursor-col-resize justify-center self-start outline-none"
          >
            <span
              aria-hidden="true"
              data-slot="pane-grip"
              className="h-10 w-1 self-center rounded-full bg-border-strong opacity-0 transition-opacity duration-(--dur-fast) group-hover/handle:opacity-100 group-focus-visible/handle:bg-focus group-focus-visible/handle:opacity-100 forced-colors:bg-[CanvasText]"
            />
          </ResizableHandle>
        }
        detail={selected && <JobDetail key={selected.id} job={selected} scoring={status.scoring} {...actions(selected)} />}
      />
      )}
      <SkipSheet job={skipping?.job ?? null} onSkip={skipJob} onKeep={keepJob} finalFocus={surfaceOf} />
    </div>
  );
}


function posted(job: InboxJob, t: (key: MessageKey) => string, lang: "en" | "ar") {
  const when = (iso: string) => formatDayAgo(new Date(iso), new Date(), lang);
  return job.postedAt ? t("inbox.posted").replace("{when}", when(job.postedAt)) : t("inbox.postedUnknown");
}

// The pay in the page's language when a source read it as numbers; otherwise as the posting wrote it, which keeps
// its own language like the title does. Null when the posting states none.
function pay(job: InboxJob, t: (key: MessageKey) => string, lang: "en" | "ar"): { text: string; own: boolean } | null {
  const s = job.salary;
  if (!s) return job.salaryText ? { text: job.salaryText, own: true } : null;
  const fill = (template: string, values: Record<string, string>) =>
    Object.entries(values).reduce((out, [k, v]) => out.replace(`{${k}}`, v), template).replace(/\s+/g, " ").trim();
  const common = { currency: s.currency ? currencySymbol(s.currency, lang) : "", period: s.period ? t(`salary.period.${s.period}`) : "" };
  const text =
    s.min !== null && s.max !== null && s.min !== s.max
      ? fill(t("salary.range"), { ...common, min: formatNumber(s.min, lang), max: formatNumber(s.max, lang) })
      : fill(t("salary.amount"), { ...common, amount: formatNumber((s.max ?? s.min)!, lang) });
  return { text, own: false };
}

// One job: the title, then who and where, then when and the pay, and its band word at the inline end, or the muted
// "Not scored yet" where other rows are scored (`labelUnscored`): one rule for the whole list, so a job never reads
// "Not scored yet" in one list and nothing in another. `children` are lines folded into the row ("Same job?").
function JobRow({ job, selected, focusable, labelUnscored, onOpen, children }: {
  job: InboxJob;
  selected: boolean;
  focusable: boolean;
  labelUnscored: boolean;
  onOpen: () => void;
  children?: ReactNode;
}) {
  const { t, lang } = useLang();
  const band = job.score?.band;
  const salary = pay(job, t, lang);
  const place = [job.location && placeName(job.location, lang), job.remote ? t("inbox.remote") : null].filter(Boolean) as string[];
  // Drawn in both places; CSS shows the one that fits the width, so a resize never re-renders the list.
  const mark = (where: string) =>
    band ? (
      <span className={where}>
        <BandMark band={band} size={16} />
      </span>
    ) : labelUnscored ? (
      <span className={`${where} text-text-muted`}>
        <span data-slot="not-scored">{t("inbox.notScored")}</span>
      </span>
    ) : null;
  return (
    // The row shown beside the list keeps its fill across a line folded under it.
    <li data-job={job.id} className="relative overflow-hidden border-border not-last:border-b has-[[aria-current=true]]:bg-fill">
      <button
        type="button"
        data-row
        data-row-button
        tabIndex={focusable ? 0 : -1}
        aria-current={selected ? "true" : undefined}
        onClick={onOpen}
        className="relative flex min-h-22 w-full items-center gap-x-4 gap-y-1 bg-bg px-4 py-3.5 text-start outline-offset-[-2px] select-none hover:bg-hover aria-[current=true]:bg-fill forced-colors:aria-[current=true]:outline-2"
      >
        <span className="flex w-full min-w-0 flex-1 flex-col gap-1">
          <span className="flex items-start gap-2.5">
            {/* Centred on the title's first line, however many lines it takes. */}
            {job.fresh && (
              <span aria-hidden="true" className="flex h-[1lh] shrink-0 items-center text-row">
                <span data-slot="new-dot" className={NEW_DOT} />
              </span>
            )}
            {job.fresh && <span className="sr-only">{t("inbox.group.fresh")}</span>}
            <span dir="auto" data-slot="row-title" className="line-clamp-2 text-row font-medium break-words">
              {job.title}
            </span>
            {mark(BAND_ON_TITLE)}
          </span>
          {(job.company || place.length > 0) && (
            <span className="flex flex-wrap gap-x-3 text-meta text-text-muted">
              {job.company && <bdi className="min-w-0 break-words">{job.company}</bdi>}
              {place.map((p) => (
                <bdi key={p}>{p}</bdi>
              ))}
            </span>
          )}
          <span className="flex flex-wrap gap-x-3 text-meta text-text-muted">
            <span data-slot="posted">{posted(job, t, lang)}</span>
            {salary && (
              <bdi dir={salary.own ? "auto" : undefined} data-slot="salary" className="whitespace-nowrap">
                {salary.text}
              </bdi>
            )}
          </span>
        </span>
        {mark(BAND_PLACE)}
      </button>
      {children}
    </li>
  );
}

// "Same job?" folded into the row of the job it asks about: one line naming the other posting only by what the row
// does not already say (its title when it differs, its date), then the two answers. One press answers, and the server
// keeps the answer, so the pair never comes back. "Same job" keeps the fuller posting and the other leaves the list;
// "Different jobs" keeps both. Focus goes on to the job that stays, so it is never lost with the line.
function SameJobLine({ pair, job }: { pair: DuplicatePair; job: InboxJob }) {
  const { t, lang } = useLang();
  const answer = useAnswer(pair);
  const id = useId();
  const other = pair.jobs.find((j) => j.id !== job.id) ?? pair.jobs[1];
  const sameTitle = other.title.trim().toLowerCase() === job.title.trim().toLowerCase();
  const when = other.postedAt ? formatDayAgo(new Date(other.postedAt), new Date(), lang) : null;
  const key = sameTitle ? (when ? "same.like" : "same.likeUndated") : when ? "same.likeTitle" : "same.likeTitleUndated";
  const [lead, rest] = t(key).replace("{when}", when ?? "").split("{title}");
  return (
    // Lined up with the title it asks about, under the row's own words; part of the row, so row-sized answers.
    <section aria-labelledby={`${id}-title`} data-row data-slot="same-job" className={`-mt-1.5 flex flex-wrap items-center gap-x-5 gap-y-2 pe-4 pb-3.5 ${job.fresh ? "ps-9" : "ps-4"}`}>
      <h3 id={`${id}-title`} className="sr-only">
        {t("same.title")}
      </h3>
      <p data-slot="same-job-line" className="min-w-0 text-body text-pretty text-text-muted">
        {lead}
        {rest !== undefined && <bdi dir="auto">{other.title}</bdi>}
        {rest}
      </p>
      {/* On the selected row's fill the hairline nearly vanishes, so there the answers take the strong edge (3:1). */}
      <div className="flex flex-wrap gap-3">
        <Button data-action="same-job" onClick={() => answer("same")} pendingAnnouncement={t("action.pending")} className={`${OUTLINE} [li:has([aria-current=true])_&]:border-border-strong`}>
          {t("same.same")}
        </Button>
        <Button data-action="different-jobs" onClick={() => answer("different")} pendingAnnouncement={t("action.pending")} className={`${OUTLINE} [li:has([aria-current=true])_&]:border-border-strong`}>
          {t("same.different")}
        </Button>
      </div>
    </section>
  );
}

function useAnswer(pair: DuplicatePair) {
  const { t } = useLang();
  const act = useAct();
  const queries = useQueryClient();
  return async (said: "same" | "different") => {
    const done = await act(() => answerDuplicate(pair.id, said));
    if (!done) return;
    const result = done.value;
    queries.setQueryData<DuplicatePair[]>(DUPLICATES_KEY, (list) => list?.filter((p) => p.id !== pair.id));
    if (result.answer === "same") queries.setQueryData<InboxJob[]>(INBOX_KEY, (list) => list?.filter((j) => j.id !== result.merged));
    // The held job is back in the list, or gone into the kept one: either way the bar's count changes.
    void queries.invalidateQueries({ queryKey: STATUS_KEY });
    toaster(t(said === "same" ? "same.merged" : "same.kept"), { id: "same-job" });
    const stays = result.answer === "same" ? result.kept : pair.jobs[0].id;
    requestAnimationFrame(() => document.querySelector<HTMLElement>(`li[data-job="${escape(stays)}"] [data-row-button]`)?.focus());
  };
}

// The New group's count in the Inbox's status line, with "Mark all as read", which empties the group and the bar's
// count, and offers Undo. One phrasing whether or not the user has marked before (taste review: "since yesterday" in
// one state and "from the last check" in the other read as two features).
function NewLine({ status, count, onMarked }: { status: Status; count: number; onMarked: () => void }) {
  const { t, lang } = useLang();
  const act = useAct();
  const queries = useQueryClient();
  if (count === 0) return null;
  const said = t(`inbox.new.${pluralForm(count, lang)}`);
  const mark = async (at: "now" | string | null) => {
    const done = await act(() => markInbox(at));
    if (!done) return null;
    queries.setQueryData<Status>(STATUS_KEY, (s) => s && { ...s, newSince: done.value.at, freshJobs: at === "now" ? 0 : s.freshJobs });
    void queries.invalidateQueries({ queryKey: INBOX_KEY });
    void queries.invalidateQueries({ queryKey: STATUS_KEY });
    return done;
  };
  const before = status.newSince;
  return (
    <p data-slot="new-line" className="inline-flex min-h-10 flex-wrap items-center gap-x-4">
      <span className="tabular-nums">{said.replace("{n}", formatNumber(count, lang))}</span>
      <Button
        data-action="mark-seen"
        onClick={async () => {
          if (!(await mark("now"))) return;
          onMarked();
          toaster(t("inbox.markedSeen"), { id: "mark-seen", action: { label: t("inbox.undo"), onAction: () => void mark(before) } });
        }}
        pendingAnnouncement={t("action.pending")}
        className={TEXT}
      >
        {t("inbox.markSeen")}
      </Button>
    </p>
  );
}

// Two postings that look like one job when neither is in the list any more (both saved or passed on since): a card at
// the list's head names both, since there is no row to fold the question into.
function SameJob({ pair }: { pair: DuplicatePair }) {
  const { t, lang } = useLang();
  const id = useId();
  const answer = useAnswer(pair);
  const when = (iso: string | null) => (iso ? t("inbox.posted").replace("{when}", formatDayAgo(new Date(iso), new Date(), lang)) : t("inbox.postedUnknown"));
  return (
    <li data-row data-slot="same-job" className="border-border bg-surface not-last:border-b">
      <section aria-labelledby={`${id}-title`} className="flex flex-col gap-3 px-4 py-4">
        <h3 id={`${id}-title`} className="text-body font-medium">
          {t("same.title")}
        </h3>
        <ul className="flex flex-col gap-2.5">
          {pair.jobs.map((job) => (
            <li key={job.id} data-slot="same-job-item" className="flex flex-col gap-0.5">
              <span dir="auto" className="text-body break-words">
                {job.title}
              </span>
              <span className="flex flex-wrap gap-x-3 text-meta text-text-muted">
                {job.company && <bdi>{job.company}</bdi>}
                {job.location && <bdi>{placeName(job.location, lang)}</bdi>}
                <span>{when(job.postedAt)}</span>
              </span>
            </li>
          ))}
        </ul>
        <div className="flex flex-wrap gap-3">
          <Button data-action="same-job" onClick={() => answer("same")} pendingAnnouncement={t("action.pending")} className={OUTLINE}>
            {t("same.same")}
          </Button>
          <Button data-action="different-jobs" onClick={() => answer("different")} pendingAnnouncement={t("action.pending")} className={OUTLINE}>
            {t("same.different")}
          </Button>
        </div>
      </section>
    </li>
  );
}

function BandMark({ band, size }: { band: Band; size: number }) {
  const { t } = useLang();
  const { icon, tone } = BAND_ICON[band];
  return (
    <span data-band={band} className="inline-flex items-center gap-2 whitespace-nowrap text-text-muted">
      <span className={`inline-flex shrink-0 ${tone} forced-colors:text-[CanvasText]`}>
        <Icon name={icon} size={size} />
      </span>
      {t(`inbox.band.${band}`)}
    </span>
  );
}

// The job beside the list: what it is, how well it fits and why, the actions, then the posting in its own language.
function JobDetail({ job, scoring, alone = false, onSave, onSkip }: { job: InboxJob; scoring: Status["scoring"]; alone?: boolean; onSave: () => void; onSkip: () => void }) {
  const { t, lang } = useLang();
  const detail = useQuery({ queryKey: jobKey(job.id), queryFn: () => getJob(job.id) });
  const edges = useScrollEdges<HTMLElement>("y");
  const score = job.score;
  const salary = pay(job, t, lang);
  const facts: [string, ReactNode][] = [
    [t("inbox.salary"), salary ? <bdi dir={salary.own ? "auto" : undefined}>{salary.text}</bdi> : t("inbox.salaryNotStated")],
    ...(job.location || job.remote
      ? [[t("inbox.where"), <bdi key="where">{joinPlaces([job.location && placeName(job.location, lang), job.remote ? t("inbox.remote") : null].filter(Boolean) as string[], lang)}</bdi>] as [string, ReactNode]]
      : []),
  ];
  return (
    // The header, the actions and the facts use the pane's width; only reading text (the summary, the reasons and the
    // posting) keeps a reading measure, each from the pane edge where its own lines start (the posting body: see
    // PostingBody).
    // Beside the list the pane scrolls on its own, so it takes focus to scroll from the keyboard.
    <article ref={alone ? undefined : edges} aria-labelledby="job-title" data-slot="job-detail" tabIndex={alone ? undefined : 0} className={`group/pane flex flex-col gap-6 ${alone ? "px-1 pb-10" : `max-h-[calc(100dvh-7rem)] overflow-y-auto overscroll-contain ${PANE_INSET}`}`}>
      {/* Scrolled, the pane's top edge fades its words into the card, so a line it cuts never shows as a stray mark
          (taste review: the foot of a cut line read as a lone hyphen above "Why it fits"). It takes no room: the
          negative margin gives back its height and the gap after it. */}
      {!alone && (
        <div
          aria-hidden="true"
          data-slot="pane-fade"
          className="pointer-events-none sticky top-0 z-1 -mb-16 h-10 shrink-0 bg-linear-to-b from-surface from-25% to-transparent opacity-0 group-data-more-start/pane:opacity-100 forced-colors:hidden"
        />
      )}
      {/* The title leads the pane; who posted it and when follow on one line as two facts (taste review: two loose lines
          pushed the score and the actions down), and the score sits close under them, in the first screenful. */}
      <div className="flex flex-col gap-3">
      <header data-slot="job-head" className="flex flex-col gap-1">
        {/* The block keeps the page's direction, so it lines up with the rest; the title inside keeps its own. */}
        <h2 id="job-title" className="text-heading font-semibold text-balance break-words">
          <bdi dir="auto">{job.title}</bdi>
        </h2>
        <p data-slot="job-meta" className="flex flex-wrap gap-x-4 text-body text-text-muted">
          {job.company && <bdi>{job.company}</bdi>}
          <span data-slot="posted">{posted(job, t, lang)}</span>
        </p>
      </header>
      {score ? (
        <p data-row className="flex items-baseline gap-3">
          <span aria-hidden="true" data-slot="score-number" className="text-heading leading-(--lh-row) font-semibold tabular-nums">
            {formatNumber(score.score, lang)}
          </span>
          <span className="sr-only">{t("inbox.score").replace("{n}", formatNumber(score.score, lang))}</span>
          <span className="text-body">
            <BandMark band={score.band} size={18} />
          </span>
        </p>
      ) : (
        <div data-slot="not-scored-next" className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <p className="text-body text-text-muted">{t("inbox.notScored")}</p>
          <ScoreNext scoring={scoring} />
        </div>
      )}
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" data-row data-action="save" onClick={onSave} className={PRIMARY}>
          {t("inbox.save")}
        </button>
        <button type="button" data-row data-action="skip" onClick={onSkip} className={`${OUTLINE} px-5`}>
          {t("inbox.skip")}
        </button>
        <a href={job.url} target="_blank" rel="noreferrer" className="inline-flex min-h-10 items-center gap-2 rounded-control px-2 text-body font-medium text-text underline-offset-4 hover:underline">
          {t("inbox.openPosting")}
          <Icon name="external" size={18} />
          <span className="sr-only">({t("inbox.newTab")})</span>
        </a>
      </div>
      <dl className="grid grid-cols-[repeat(auto-fit,minmax(10rem,1fr))] gap-x-6 gap-y-4 border-y border-border py-4">
        {facts.map(([label, value]) => (
          <div key={label} className="flex flex-col gap-0.5">
            <dt className="text-body text-text-muted">{label}</dt>
            <dd className="text-body break-words">{value}</dd>
          </div>
        ))}
      </dl>
      {job.summary && (
        <p className={`${MEASURE} text-body text-pretty`}>
          <bdi dir="auto">{job.summary}</bdi>
        </p>
      )}
      {/* Reasons and caveats are neither a band nor company health, so both take the muted grey, never the Strong match
          green or amber (DESIGN: one colour, one meaning); the check and the triangle tell them apart. */}
      {score && score.reasons.length > 0 && <Points title={t("inbox.why")} items={score.reasons} icon="check" tone="text-text-muted" />}
      {score && score.gaps.length > 0 && <Points title={t("inbox.gaps")} items={score.gaps} icon="warning" tone="text-text-muted" />}
      {detail.data?.description && <Posting jobId={job.id} text={detail.data.description} />}
      {detail.isError && <p className="text-body text-text-muted">{t("inbox.detail.failed")}</p>}
    </article>
  );
}

// The posting in its own language, and on demand in the page's. Translate is offered only for a posting in the other
// language; it asks the AI chosen for scoring once, and the server keeps the translation, so pressing it again (here, or
// after coming back to the job) shows it at once. Show original goes back. The original stays on screen while the AI
// works, fails or waits to be chosen, so reading never stops; the line under the heading says which state it is in.
function Posting({ jobId, text }: { jobId: string; text: string }) {
  const { t, lang } = useLang();
  const [wanted, setWanted] = useState(false);
  // Never run by itself: a refetch of everything on screen must not start the AI again.
  const translation = useQuery({ queryKey: translationKey(jobId, lang), queryFn: () => translatePosting(jobId, lang), enabled: false, staleTime: Infinity, retry: false });
  const view = translateView({ other: textLang(text) !== lang, wanted, fetching: translation.isFetching, result: translation.data, failed: translation.isError });
  const ask = () => {
    setWanted(true);
    if (translation.data?.outcome !== "ok") void translation.refetch();
  };
  const action = (key: "translate.action" | "translate.original" | "state.retry", onClick: () => void, name: string) => (
    <Button data-action={name} onClick={onClick} className={TEXT}>
      {t(key)}
    </Button>
  );
  let control: ReactNode = null;
  let line: ReactNode = null;
  switch (view.kind) {
    case "original":
      control = action("translate.action", ask, "translate");
      break;
    case "running":
      line = (
        <>
          <span data-state="working" className="inline-flex">
            <SpinningIcon size={20} />
          </span>
          {t("translate.running")}
        </>
      );
      break;
    case "translated":
      // Show original is the heading's one action; "Translated by AI" is the status line under it, a text line no taller
      // than its words, where "Translating…" stood (taste reviews: beside the action it read as a third, disabled one;
      // alone in a 40px band it held one word).
      control = action("translate.original", () => setWanted(false), "show-original");
      line = <span data-slot="translated-note">{t("translate.from")}</span>;
      break;
    case "not_chosen":
      line = (
        <>
          <span>{t("translate.notChosen")}</span>
          <ChooseAi label={t("translate.choose")} look={TEXT} />
        </>
      );
      break;
    case "failed":
      line = (
        <>
          <span className="inline-flex items-start gap-2.5 text-danger-text">
            <span className="flex h-[1lh] shrink-0 items-center">
              <Icon name="warning" size={20} />
            </span>
            {t(`translate.problem.${view.problem}`)}
          </span>
          {view.problem === "not_installed" ? <ChooseAi label={t("scoring.fix")} look={TEXT} /> : action("state.retry", () => void translation.refetch(), "translate-retry")}
          {/* The text below stays in its own language: said, so the switch of language reads as the fallback it is. */}
          <span data-slot="original-label" className="basis-full">
            {t("translate.showingOriginal")}
          </span>
        </>
      );
      break;
  }
  return (
    <section data-slot="posting" className="flex flex-col gap-3">
      {/* The action sits right after the heading it acts on (taste review: 400px away, at the far edge, it read as orphaned). */}
      <div className="flex flex-wrap items-center gap-x-6">
        <h3 className="flex min-h-10 items-center text-row font-medium">{t("inbox.posting")}</h3>
        {control}
      </div>
      {/* Said once when it changes; the working icon turns only while the AI is at it. */}
      <p data-slot="translate-status" data-state={view.kind} aria-live="polite" className="-mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-body text-text-muted empty:hidden">
        {line}
      </p>
      <PostingBody text={view.kind === "translated" ? view.text : text} translated={view.kind === "translated"} />
    </section>
  );
}

// The posting in its own language: `lang` from its script, so its line height and face follow the text, not the page
// (Latin 1.6 inside an Arabic page, Arabic 1.8), and its plain-text lists as real ones with markers drawn at the
// text's own start edge. Its reading measure sits on the pane's edge where its own lines start (self-start), so an
// English posting in an Arabic pane starts at the pane's left edge like any English text, with no gutter before it
// (taste review: it began 166px inside the pane, a second left edge in one column).
function PostingBody({ text, translated = false }: { text: string; translated?: boolean }) {
  return (
    <div dir="auto" lang={textLang(text)} data-slot="posting-body" data-translated={translated ? "" : undefined} className={`${MEASURE} flex flex-col gap-3 [align-self:self-start] text-body leading-(--lh-read) break-words text-text-muted`}>
      {postingBlocks(text).map((block, i) =>
        block.kind === "heading" ? (
          <h4 key={i} data-slot="posting-head" className={`text-body font-medium text-text ${i ? "-mb-2 pt-2" : "-mb-2"}`}>
            {block.text}
          </h4>
        ) : block.kind === "text" ? (
          <p key={i} className="whitespace-pre-line">
            {block.text}
          </p>
        ) : (
          <ul key={i} className="flex list-disc flex-col gap-1 ps-5 marker:text-text-muted">
            {block.items.map((item, j) => (
              <li key={j}>{item}</li>
            ))}
          </ul>
        ),
      )}
    </div>
  );
}

function Points({ title, items, icon, tone }: { title: string; items: string[]; icon: "check" | "warning"; tone: string }) {
  return (
    <section className={`${MEASURE} flex flex-col gap-3`}>
      <h3 className="text-row font-medium">{title}</h3>
      <ul className="flex flex-col gap-2.5">
        {items.map((item) => (
          <li key={item} className="flex items-start gap-3 text-body">
            <span className={`flex h-[1lh] shrink-0 items-center ${tone}`}>
              <Icon name={icon} size={20} />
            </span>
            <span dir="auto" className="text-pretty">
              {item}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

// Why a job is not for the user: one or more reasons, and a note if they want. Skipping needs a reason, since the
// reasons are what "Less of this" learns from.
function SkipSheet({ job, onSkip, onKeep, finalFocus }: {
  job: InboxJob | null;
  onSkip: (reasons: SkipReason[], note: string) => Promise<void>;
  onKeep: () => void;
  finalFocus?: () => HTMLElement | null;
}) {
  const { t } = useLang();
  const [reasons, setReasons] = useState<SkipReason[]>([]);
  const [note, setNote] = useState("");
  useEffect(() => {
    setReasons([]);
    setNote("");
  }, [job?.id]);
  return (
    <Dialog open={job !== null} onOpenChange={(open) => !open && onKeep()} presentation="dialog">
      <SheetFrame title={t("skip.title")} finalFocus={finalFocus}>
        <form
          data-slot="skip-sheet"
          onSubmit={(e) => {
            e.preventDefault();
            if (reasons.length) void onSkip(reasons, note.trim());
          }}
          className="flex flex-col gap-5"
        >
          {job && (
            <p className="-mt-2 text-body text-text-muted">
              <bdi dir="auto">{job.title}</bdi>
            </p>
          )}
          <CheckboxGroup aria-label={t("skip.reasons")} value={reasons} onValueChange={(v) => setReasons(v as SkipReason[])} className="flex flex-wrap gap-2.5">
            {REASONS.map((r) => (
              <label key={r} className="inline-flex">
                <Checkbox
                  value={r}
                  className="group/chip inline-flex min-h-10 cursor-pointer items-center gap-2 rounded-full bg-fill ps-3 pe-4 text-body font-medium pressable hover:bg-fill-hover data-checked:bg-accent-solid data-checked:text-on-accent forced-colors:border forced-colors:data-checked:outline-2"
                >
                  {/* A plus that turns to a check, so a chip keeps its width when it is picked. */}
                  <span className="inline-flex group-data-checked/chip:hidden">
                    <Icon name="plus" size={18} />
                  </span>
                  <CheckboxIndicator className="inline-flex">
                    <Icon name="check" size={18} />
                  </CheckboxIndicator>
                  {t(`skip.reason.${r}`)}
                </Checkbox>
              </label>
            ))}
          </CheckboxGroup>
          <Field className="flex flex-col gap-2">
            <FieldLabel className="text-body font-medium">{t("skip.note")}</FieldLabel>
            <Textarea value={note} onValueChange={setNote} rows={2} dir="auto" maxLength={1000} className={`${FIELD} py-3`} />
          </Field>
          <Button type="submit" data-action="skip-submit" disabled={reasons.length === 0} focusableWhenDisabled className={`${PRIMARY} ${WAITING} ${SUBMIT}`}>
            {t("skip.submit")}
          </Button>
        </form>
      </SheetFrame>
    </Dialog>
  );
}

// The list beside the detail pane, split where the user last left it. The minimum sizes still fit a half-screen
// window. The loading skeleton uses the same split, so nothing moves when the jobs arrive.
// The pane's surface runs the whole inline-end side of the window, top to bottom under the floating bar, from the
// middle of the handle to the window's edge. It is drawn fixed behind the page and follows the handle as the split
// moves or the window resizes; the pane's content scrolls on it. The position is written straight to the surface,
// so it keeps up with a drag frame by frame without a React render.
function Split({ list, handle, detail }: { list: ReactNode; handle: ReactNode; detail: ReactNode }) {
  const { dir } = useLang();
  const pane = useRef<HTMLDivElement>(null);
  const surface = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = pane.current;
    if (!el) return;
    // Half the handle's width: the seam is its middle.
    const half = (el.previousElementSibling?.getBoundingClientRect().width ?? 0) / 2;
    const measure = () => {
      const r = el.getBoundingClientRect();
      // Measured from the root's own box, so a scrollbar on either side does not shift the seam.
      const root = document.documentElement.getBoundingClientRect();
      const start = Math.round((dir === "rtl" ? root.right - r.right : r.left - root.left) - half);
      if (surface.current) surface.current.style.insetInlineStart = `${start}px`;
    };
    measure();
    const resized = new ResizeObserver(measure);
    resized.observe(el);
    addEventListener("resize", measure);
    return () => {
      resized.disconnect();
      removeEventListener("resize", measure);
    };
  }, [dir]);
  return (
    <Resizable autoSaveId="inbox-split" data-split className="flex items-start">
      <div ref={surface} aria-hidden="true" data-slot="detail-surface" className="pointer-events-none fixed inset-y-0 end-0 -z-10 border-s border-border bg-surface" />
      <ResizablePanel id="list" defaultSize={46} minSize="18rem" className="min-w-0 pe-1">
        {list}
      </ResizablePanel>
      {handle}
      <ResizablePanel ref={pane} id="detail" minSize="20rem" className="sticky top-28 min-w-0 self-start">
        {detail}
      </ResizablePanel>
    </Resizable>
  );
}

const BONE = "rounded-full bg-fill";

// Rows at their real height while the list loads: the group's heading, then rows with a title bar, two fact lines and
// at the inline end the band's icon and word; beside the outline of a job's detail, inset as the loaded pane is. Only
// the bones are hidden from assistive technology. In one pane only the list shows, as it does once loaded.
export function SkeletonJobs() {
  const onePane = useMedia(ONE_PANE);
  const list = (
    <div aria-hidden="true" className="late-appear flex flex-col gap-2">
      <div className="flex min-h-11 items-center px-1">
        <span className={`h-4 w-20 ${BONE}`} />
      </div>
      <ul data-slot="skeleton-rows" className="border-y border-border">
        {[0, 1, 2, 3].map((i) => (
          <li key={i} className="flex min-h-22 items-center gap-x-4 border-border px-4 py-3.5 not-last:border-b">
            <span className="flex w-full flex-1 flex-col gap-2.5">
              <span className={`h-4 w-1/2 ${BONE}`} />
              <span className={`h-3 w-1/3 ${BONE}`} />
              {/* In one pane the band waits on the date line's inline end, as a loaded row has it. */}
              <span className="flex items-center justify-between gap-4">
                <span className={`h-3 w-1/4 ${BONE}`} />
                <span className={`hidden h-3 w-20 max-[64rem]:block ${BONE}`} />
              </span>
            </span>
            <span className="flex items-center gap-1.5 max-[64rem]:hidden">
              <span className="size-4 rounded-full bg-fill" />
              <span className={`h-3 w-14 ${BONE}`} />
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
  if (onePane) return <div data-slot="skeleton">{list}</div>;
  return (
    <div data-slot="skeleton">
      <Split
        list={list}
        handle={<span className="w-11 shrink-0" />}
        detail={
          <span aria-hidden="true" className={`late-appear flex flex-col gap-6 ${PANE_INSET}`}>
            <span className="flex flex-col gap-3">
              <span className={`h-6 w-3/5 ${BONE}`} />
              <span className={`h-3.5 w-32 ${BONE}`} />
              <span className={`h-3.5 w-24 ${BONE}`} />
            </span>
            <span className={`h-6 w-28 ${BONE}`} />
            <span className="flex gap-3">
              <span className="h-10 w-24 rounded-control bg-fill" />
              <span className="h-10 w-28 rounded-control bg-fill" />
            </span>
            <span className="flex flex-col gap-2.5 border-y border-border py-4">
              <span className={`h-3.5 w-20 ${BONE}`} />
              <span className={`h-3.5 w-40 ${BONE}`} />
            </span>
          </span>
        }
      />
    </div>
  );
}
