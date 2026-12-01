import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@ui-sdk/react/button";
import { Checkbox, CheckboxGroup, CheckboxIndicator } from "@ui-sdk/react/checkbox";
import { Dialog } from "@ui-sdk/react/dialog";
import { Field, FieldLabel } from "@ui-sdk/react/field";
import { Resizable, ResizableHandle, ResizablePanel } from "@ui-sdk/react/resizable";
import { Textarea } from "@ui-sdk/react/textarea";
import {
  getInbox, getJob, INBOX_KEY, jobKey, markSeen, setJobStatus, STATUS_KEY, type InboxJob, type SkipReason, type Status,
} from "../lib/api.ts";
import { currencySymbol, formatDayAgo, formatNumber } from "../lib/format.ts";
import { useLang } from "../lib/i18n.tsx";
import { useMedia } from "../lib/media.ts";
import { joinPlaces, placeName } from "../lib/places.ts";
import { closeGap, leave, snapshot } from "../lib/motion.ts";
import { postingBlocks, textLang } from "../lib/posting.ts";
import { groups, keyAction, nextAfter, type Triage } from "../lib/triage.ts";
import type { MessageKey } from "../messages/en.ts";
import { OUTLINE, PRIMARY, toaster, useAct } from "./actions.ts";
import { Icon } from "./icons.tsx";
import { LessNudge } from "./Less.tsx";
import { ScoreNext, ScoringLine } from "./Scoring.tsx";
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
// date line, at that line's inline end, so a row keeps three lines (taste review: a fourth line for the band alone).
const BAND_PLACE = "flex min-w-32 shrink-0 justify-end text-meta whitespace-nowrap @max-[26rem]/list:hidden max-[64rem]:hidden";
const BAND_ON_DATE = "ms-auto hidden whitespace-nowrap @max-[26rem]/list:inline-flex max-[64rem]:inline-flex";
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

function Triaging({ jobs, status }: { jobs: InboxJob[]; status: Status }) {
  const { t, dir, lang } = useLang();
  const queries = useQueryClient();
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
    queries.setQueryData<Status>(STATUS_KEY, (s) => s && { ...s, newJobs: Math.max(0, s.newJobs - 1) });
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
    if (!action || skipping) return;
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
  const focusable = selected?.id ?? jobs[0]?.id;
  const someScored = jobs.some((j) => j.score);
  const rows = (list: InboxJob[]) =>
    list.map((job) => (
      <JobRow
        key={job.id}
        job={job}
        // In one pane no job shows beside the list, so no row is marked as the one shown; focus marks where the keys are.
        selected={!onePane && job.id === selected?.id}
        focusable={job.id === focusable}
        marksUnscored={someScored}
        onOpen={() => open(job.id)}
      />
    ));
  // The rows sit on the page itself, so the job beside them is the one lighter surface. Narrowed below 26rem (a
  // half-screen window), a row puts its band word on its date line so the title keeps the width.
  // What scoring and "Less of this" have to say share one muted line heading the list column, each fact with its own
  // text action (taste review: a sentence and an outlined button repeating it, stacked 130px tall above "New"). It sits
  // outside `listRef`, so arrow keys there do not move rows, and empty it takes no room.
  const list = (
    <div className="@container/list flex flex-col gap-3">
      <div data-slot="inbox-line" className="flex flex-wrap items-center gap-x-8 px-1 text-body text-text-muted empty:hidden">
        <ScoringLine scoring={status.scoring} besideJob={!onePane} />
        <LessNudge status={status} />
      </div>
      <div ref={listRef} className="flex flex-col gap-3">
        {[
        { key: "fresh", label: t("inbox.group.fresh"), list: fresh },
        { key: "earlier", label: t("inbox.group.earlier"), list: earlier },
      ]
        .filter((g) => g.list.length)
        .map((g) => (
          <section key={g.key} aria-labelledby={`group-${g.key}`} data-job={`group-${g.key}`} className="flex flex-col gap-2">
            <h2 id={`group-${g.key}`} className="flex min-h-11 items-center gap-2.5 px-1 text-body font-medium text-text-muted">
              {/* The heading wears the rows' gold dot, so the dot's meaning is said in words beside it. */}
              {g.key === "fresh" && <span aria-hidden="true" className={NEW_DOT} />}
              <span>{g.label}</span>
              <span className="tabular-nums">{formatNumber(g.list.length, lang)}</span>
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

// One job: the title, then who and where, then when and the pay, and its band word at the inline end. A job not
// opened yet carries the gold dot. "Not scored yet" shows only where it tells this row from scored ones
// (`marksUnscored`); when no row is scored, saying it on every row is noise.
function JobRow({ job, selected, focusable, marksUnscored, onOpen }: { job: InboxJob; selected: boolean; focusable: boolean; marksUnscored: boolean; onOpen: () => void }) {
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
    ) : (
      marksUnscored && <span data-slot="not-scored" className={`${where} text-text-muted`}>{t("inbox.notScored")}</span>
    );
  return (
    <li data-job={job.id} className="relative overflow-hidden border-border not-last:border-b">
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
            {mark(BAND_ON_DATE)}
          </span>
        </span>
        {mark(BAND_PLACE)}
      </button>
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
    // posting) keeps a reading measure, from the same start edge, so a posting in the other language starts where the
    // sections above it do.
    <article aria-labelledby="job-title" data-slot="job-detail" className={`flex flex-col gap-6 ${alone ? "px-1 pb-10" : `max-h-[calc(100dvh-7rem)] overflow-y-auto overscroll-contain ${PANE_INSET}`}`}>
      <header className="flex flex-col gap-2">
        <p data-slot="posted" className="text-body text-text-muted">{posted(job, t, lang)}</p>
        {/* The block keeps the page's direction, so it lines up with the rest; the title inside keeps its own. */}
        <h2 id="job-title" className="text-heading font-semibold text-balance break-words">
          <bdi dir="auto">{job.title}</bdi>
        </h2>
        {job.company && (
          <p className="text-body text-text-muted">
            <bdi>{job.company}</bdi>
          </p>
        )}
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
      {detail.data?.description && (
        <section className={`${MEASURE} flex flex-col gap-3`}>
          <h3 className="text-section font-medium">{t("inbox.posting")}</h3>
          <PostingBody text={detail.data.description} />
        </section>
      )}
      {detail.isError && <p className="text-body text-text-muted">{t("inbox.detail.failed")}</p>}
    </article>
  );
}

// The posting in its own language: `lang` from its script, so its line height and face follow the text, not the page
// (Latin 1.6 inside an Arabic page, Arabic 1.8), and its plain-text lists as real ones with markers drawn at the
// text's own start edge.
function PostingBody({ text }: { text: string }) {
  return (
    <div dir="auto" lang={textLang(text)} data-slot="posting-body" className="flex flex-col gap-3 text-body leading-(--lh-read) break-words text-text-muted">
      {postingBlocks(text).map((block, i) =>
        block.kind === "text" ? (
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
      <h3 className="text-section font-medium">{title}</h3>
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

// Job rows with no words yet: a title, two fact lines, and at the inline end the band's icon and word, as a loaded
// row has. The loading list and the Inbox that waits on a check both use them.
function SkeletonJobRows() {
  return (
    <ul aria-hidden="true" data-slot="skeleton-rows" className="border-y border-border">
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
  );
}

// Rows at their real height while the list loads: a title bar, two fact lines and a band word at the inline end;
// beside the outline of a job's detail, inset as the loaded pane is. Only the bones are hidden from assistive technology.
// With a `line`, the Inbox waits on a check: the line alone heads the list column, as the scoring line does once jobs
// arrive, in the same list and job frame the jobs will fill, so nothing jumps when the check starts or ends. It shows no
// placeholder rows: those promise jobs already on their way, and the line says they come as each company is checked.
// In one pane only the list shows, as it does once loaded.
export function SkeletonJobs({ line }: { line?: ReactNode }) {
  const onePane = useMedia(ONE_PANE);
  // The group's heading first, as the loaded list has, then its rows.
  const list = line ?? (
    <div aria-hidden="true" className="late-appear flex flex-col gap-2">
      <div className="flex min-h-11 items-center px-1">
        <span className={`h-4 w-20 ${BONE}`} />
      </div>
      <SkeletonJobRows />
    </div>
  );
  if (onePane) return <div data-slot="skeleton">{list}</div>;
  return (
    <div data-slot="skeleton">
      <Split
        list={list}
        handle={<span className="w-11 shrink-0" />}
        detail={
          !line && <span aria-hidden="true" className={`late-appear flex flex-col gap-6 ${PANE_INSET}`}>
            <span className="flex flex-col gap-3">
              <span className={`h-3.5 w-24 ${BONE}`} />
              <span className={`h-6 w-3/5 ${BONE}`} />
              <span className={`h-3.5 w-32 ${BONE}`} />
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

