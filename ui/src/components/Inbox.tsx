import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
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
import { closeGap, comeBack, leave, settle, snapshot } from "../lib/motion.ts";
import { groups, keyAction, nextAfter, rubberBand, swipeOutcome, type Triage } from "../lib/triage.ts";
import type { MessageKey } from "../messages/en.ts";
import { OUTLINE, PRIMARY, toaster, useAct } from "./actions.ts";
import { Icon } from "./icons.tsx";
import { ScoringLine } from "./Scoring.tsx";
import { FIELD, SheetFrame, WAITING } from "./sheet.tsx";
import { GROUP, Loading, Unreachable } from "./states.tsx";

type Band = NonNullable<InboxJob["score"]>["band"];
// Colour only beside its word: the band name carries the meaning.
const BAND_TONE: Record<Band, string> = { strong: "text-save-text", worth_a_look: "text-attention-text", weak: "text-text-muted" };
const REASONS: readonly SkipReason[] = ["salary", "location", "seniority", "company", "role_type", "other"];
// A job shown this long in the detail pane counts as opened.
const SEEN_AFTER_MS = 1000;
const WIDE = "(min-width: 56.25rem)";

// How a triage was asked for: a key acts at once (DESIGN §2: 100+/day keyboard actions do not animate); a press or a
// swipe lets the row leave, a swipe from where the finger let go and at its speed.
type How = { by: "key" } | { by: "press" } | { by: "swipe"; from: number; speed: number };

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
  const wide = useMedia(WIDE);
  const queries = useQueryClient();
  const act = useAct();
  const listRef = useRef<HTMLDivElement>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [skipping, setSkipping] = useState<{ job: InboxJob; how: How } | null>(null);
  const returnTo = useRef<string | null>(null);
  const selected = jobs.find((j) => j.id === selectedId) ?? (wide ? jobs[0] : undefined);
  const opened = jobs.find((j) => j.id === openId);
  // Only a job the user picked counts: the one the wide layout shows by itself on arrival stays new.
  const shown = wide ? (selectedId ? selected : undefined) : opened;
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
    if (id && listRef.current?.contains(document.activeElement)) rowOf(id)?.querySelector<HTMLElement>("[data-swipe-surface]")?.focus();
  };
  const select = (id: string | null) => {
    setSelectedId(id);
    focusRow(id);
    if (id) rowOf(id)?.scrollIntoView({ block: "nearest" });
  };

  // Takes the job out of the list (and the Inbox count) for the server to confirm; a failure puts it back. After a
  // press or a swipe, a group header that goes with its last row lets the rows below close up too.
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

  // The row leaves first when a press or a swipe asked, with the rows below closing its gap as it goes.
  const exit = async (job: InboxJob, toward: Triage, how: How) => {
    const row = rowOf(job.id);
    if (!row || how.by === "key") return;
    const before = snapshot(listRef.current);
    const going = leave(row, toward, dir, how.by === "swipe" ? how.from : 0, how.by === "swipe" ? how.speed : 0);
    closeGap(listRef.current, before);
    await going;
  };

  const save = async (job: InboxJob, how: How) => {
    if (leaving.current.has(job.id)) return;
    leaving.current.add(job.id);
    setOpenId(null);
    await exit(job, "save", how);
    await commit(job, { status: "saved" }, "inbox.saved", how);
  };

  // Skipping asks why first. A swiped row has already left and waits outside for the answer.
  const askSkip = (job: InboxJob, how: How) => {
    if (leaving.current.has(job.id)) return;
    leaving.current.add(job.id);
    setOpenId(null);
    if (how.by === "swipe") void exit(job, "skip", how);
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
    if (skipping?.how.by === "swipe") {
      const row = rowOf(skipping.job.id);
      const before = snapshot(listRef.current);
      if (row) comeBack(row, dir);
      closeGap(listRef.current, before);
    }
    setSkipping(null);
  };

  // The keys act only while focus is in the Inbox, on the row that has it, or on the job the detail pane shows; arrows
  // move between rows only from a row, so elsewhere they still scroll. Single keys outside the Inbox type nothing
  // here (WCAG 2.1.4).
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const action = keyAction(e.nativeEvent);
    if (!action || skipping || openId) return;
    const inList = listRef.current?.contains(e.target as Node) ?? false;
    if (e.code.startsWith("Arrow") && !inList) return;
    const rowId = inList ? (e.target as Element).closest<HTMLElement>("li[data-job]")?.dataset.job : undefined;
    const current = jobs.find((j) => j.id === rowId) ?? (wide ? selected : undefined);
    if (!current) return;
    const i = jobs.indexOf(current);
    e.preventDefault();
    if (action === "next") select(jobs[Math.min(jobs.length - 1, i + 1)]!.id);
    else if (action === "previous") select(jobs[Math.max(0, i - 1)]!.id);
    else if (action === "save") void save(current, { by: "key" });
    else if (action === "skip") askSkip(current, { by: "key" });
    else if (!wide) setOpenId(current.id);
  };

  const { fresh, earlier } = groups(jobs);
  const focusable = selected?.id ?? jobs[0]?.id;
  const rows = (list: InboxJob[]) =>
    list.map((job) => (
      <JobRow
        key={job.id}
        job={job}
        selected={wide && job.id === selected?.id}
        focusable={job.id === focusable}
        onOpen={() => (wide ? select(job.id) : setOpenId(job.id))}
        onSwipe={(outcome, from, speed) => (outcome === "save" ? void save(job, { by: "swipe", from, speed }) : askSkip(job, { by: "swipe", from, speed }))}
      />
    ));
  const list = (
    <div ref={listRef} className="flex flex-col gap-3">
      {[
        { key: "fresh", label: t("inbox.group.fresh"), list: fresh },
        { key: "earlier", label: t("inbox.group.earlier"), list: earlier },
      ]
        .filter((g) => g.list.length)
        .map((g) => (
          <section key={g.key} aria-labelledby={`group-${g.key}`} data-job={`group-${g.key}`} className="flex flex-col gap-2">
            <h2 id={`group-${g.key}`} className="flex min-h-11 items-center gap-2.5 px-1 text-body font-semibold text-text-muted">
              <span>{g.label}</span>
              <span className="tabular-nums">{formatNumber(g.list.length, lang)}</span>
            </h2>
            <ul aria-label={g.label} className={`${GROUP} relative`}>
              {rows(g.list)}
            </ul>
          </section>
        ))}
    </div>
  );
  const actions = (job: InboxJob) => ({
    onSave: () => void save(job, { by: "press" }),
    onSkip: () => askSkip(job, { by: "press" }),
  });
  // Where focus lands when the sheet closes: the next row once the job is skipped, its own row when it is kept.
  const surfaceOf = () => rowOf(returnTo.current ?? "")?.querySelector<HTMLElement>("[data-swipe-surface]") ?? null;

  return (
    <div data-slot="inbox" onKeyDown={onKeyDown} className="flex flex-col gap-4">
      <ScoringLine scoring={status.scoring} />
      {wide ? (
        <Split
          list={list}
          handle={
            <ResizableHandle
              aria-label={t("inbox.resize")}
              className="group/handle sticky top-28 flex w-11 shrink-0 cursor-col-resize justify-center self-stretch outline-none"
            >
              <span aria-hidden="true" className="h-full w-px bg-border group-hover/handle:bg-border-strong group-focus-visible/handle:w-0.5 group-focus-visible/handle:bg-focus" />
            </ResizableHandle>
          }
          detail={selected && <JobDetail key={selected.id} job={selected} {...actions(selected)} />}
        />
      ) : (
        list
      )}
      {!wide && (
        <Dialog open={!!opened} onOpenChange={(open) => !open && setOpenId(null)} presentation="auto">
          {opened && (
            <SheetFrame title={opened.title}>
              <JobDetail job={opened} inSheet {...actions(opened)} />
            </SheetFrame>
          )}
        </Dialog>
      )}
      <SkipSheet job={skipping?.job ?? null} onSkip={skipJob} onKeep={keepJob} finalFocus={surfaceOf} />
    </div>
  );
}


function posted(job: InboxJob, t: (key: MessageKey) => string, lang: "en" | "ar") {
  const when = (iso: string) => formatDayAgo(new Date(iso), new Date(), lang);
  return job.postedAt ? t("inbox.posted").replace("{when}", when(job.postedAt)) : t("inbox.found").replace("{when}", when(job.firstSeen));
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

// A touch drag along the row: it follows the finger, past 40% or with a flick it lands (save toward the inline end,
// skip toward the inline start), and short of that it springs back. Vertical drags stay the page's scroll.
function useSwipe(onLand: (outcome: Triage, from: number, speed: number) => void) {
  const { dir } = useLang();
  const dragged = useRef(false);
  const onPointerDown = (e: ReactPointerEvent<HTMLElement>) => {
    if (e.pointerType !== "touch") return;
    const surface = e.currentTarget;
    const row = surface.parentElement!;
    const width = surface.getBoundingClientRect().width;
    // A finger that lands on a row still springing back catches it where it is, and drags on from there.
    const caught = new DOMMatrixReadOnly(getComputedStyle(surface).transform === "none" ? undefined : getComputedStyle(surface).transform).m41;
    for (const a of surface.getAnimations()) a.cancel();
    surface.style.transform = caught ? `translateX(${caught}px)` : "";
    const x0 = e.clientX - caught;
    const y0 = e.clientY;
    let along: boolean | null = null;
    let x = caught;
    const samples: [number, number][] = [[e.timeStamp, e.clientX]];
    dragged.current = false;
    const move = (ev: PointerEvent) => {
      const dx = ev.clientX - x0;
      if (along === null) {
        if (Math.hypot(dx, ev.clientY - y0) < 8) return;
        along = Math.abs(dx) > Math.abs(ev.clientY - y0);
        if (!along) {
          end();
          return caught && settle(surface, caught);
        }
        // A pointer the page made up (tests, automation) cannot be captured; a real one can.
        try {
          surface.setPointerCapture(ev.pointerId);
        } catch {}
        dragged.current = true;
      }
      x = rubberBand(dx, width);
      surface.style.transform = `translateX(${x}px)`;
      row.dataset.reveal = (dir === "rtl" ? -x : x) > 0 ? "save" : "skip";
      samples.push([ev.timeStamp, ev.clientX]);
      if (samples.length > 6) samples.shift();
    };
    const up = (ev: PointerEvent) => {
      end();
      if (!along) return caught && settle(surface, caught);
      const [t0, xa] = samples.find(([at]) => ev.timeStamp - at < 100) ?? samples[0]!;
      const vx = ev.timeStamp > t0 ? (ev.clientX - xa) / (ev.timeStamp - t0) : 0;
      const outcome = ev.type === "pointerup" ? swipeOutcome(x, vx, width, dir) : null;
      if (outcome) return onLand(outcome, x, Math.abs(vx));
      delete row.dataset.reveal;
      settle(surface, x, vx);
    };
    const end = () => {
      surface.removeEventListener("pointermove", move);
      surface.removeEventListener("pointerup", up);
      surface.removeEventListener("pointercancel", up);
    };
    surface.addEventListener("pointermove", move);
    surface.addEventListener("pointerup", up);
    surface.addEventListener("pointercancel", up);
  };
  // The click that ends a drag is not a tap.
  const onClickCapture = (e: { preventDefault(): void; stopPropagation(): void }) => {
    if (!dragged.current) return;
    dragged.current = false;
    e.preventDefault();
    e.stopPropagation();
  };
  return { onPointerDown, onClickCapture };
}

// One job: the title, then who and where, then when and the pay, and its band word at the inline end. A job not
// opened yet carries a dot and a heavier title. Behind it, the action a swipe would take shows as it uncovers.
function JobRow({ job, selected, focusable, onOpen, onSwipe }: {
  job: InboxJob;
  selected: boolean;
  focusable: boolean;
  onOpen: () => void;
  onSwipe: (outcome: Triage, from: number, speed: number) => void;
}) {
  const { t, lang } = useLang();
  const swipe = useSwipe(onSwipe);
  const band = job.score?.band;
  const salary = pay(job, t, lang);
  const place = [job.location, job.remote ? t("inbox.remote") : null].filter(Boolean) as string[];
  return (
    <li data-job={job.id} className="group/row relative overflow-hidden border-border not-last:border-b data-[reveal=save]:bg-save-soft data-[reveal=skip]:bg-fill">
      <div aria-hidden="true" data-row className="absolute inset-0 flex items-center justify-between px-6 text-meta font-semibold">
        <span className="invisible text-save-text group-data-[reveal=save]/row:visible">{t("inbox.swipe.save")}</span>
        <span className="invisible text-text group-data-[reveal=skip]/row:visible">{t("inbox.swipe.skip")}</span>
      </div>
      <button
        type="button"
        data-row
        data-swipe-surface
        tabIndex={focusable ? 0 : -1}
        aria-current={selected ? "true" : undefined}
        onClick={onOpen}
        {...swipe}
        className="relative flex min-h-22 w-full touch-pan-y items-center gap-4 bg-surface px-5 py-3.5 text-start outline-offset-[-2px] select-none hover:bg-hover aria-[current=true]:bg-fill forced-colors:aria-[current=true]:outline-2"
      >
        <span className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="flex items-baseline gap-2.5">
            {!job.seen && <span aria-hidden="true" className="size-2.5 shrink-0 translate-y-[-0.1em] self-center rounded-full bg-accent-solid" />}
            {!job.seen && <span className="sr-only">{t("inbox.unseen")}</span>}
            <span dir="auto" className={`line-clamp-2 text-row break-words ${job.seen ? "font-medium" : "font-semibold"}`}>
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
            <span className={job.fresh ? "font-semibold text-text" : ""}>{posted(job, t, lang)}</span>
            {salary && (
              <bdi dir={salary.own ? "auto" : undefined} data-slot="salary" className="whitespace-nowrap">
                {salary.text}
              </bdi>
            )}
          </span>
        </span>
        {band ? (
          <span className={`max-w-28 shrink-0 text-end text-meta font-semibold text-balance ${BAND_TONE[band]}`}>{t(`inbox.band.${band}`)}</span>
        ) : (
          <span data-slot="not-scored" className="max-w-28 shrink-0 text-end text-meta text-balance text-text-muted">{t("inbox.notScored")}</span>
        )}
      </button>
    </li>
  );
}

// The job beside the list: what it is, how well it fits and why, the actions, then the posting in its own language.
function JobDetail({ job, inSheet = false, onSave, onSkip }: { job: InboxJob; inSheet?: boolean; onSave: () => void; onSkip: () => void }) {
  const { t, lang } = useLang();
  const detail = useQuery({ queryKey: jobKey(job.id), queryFn: () => getJob(job.id) });
  const score = job.score;
  const salary = pay(job, t, lang);
  const facts: [string, ReactNode][] = [
    [t("inbox.salary"), salary ? <bdi dir={salary.own ? "auto" : undefined}>{salary.text}</bdi> : t("inbox.salaryNotStated")],
    ...(job.location || job.remote ? [[t("inbox.where"), <bdi key="where">{[job.location, job.remote ? t("inbox.remote") : null].filter(Boolean).join(", ")}</bdi>] as [string, ReactNode]] : []),
  ];
  return (
    <article aria-labelledby={inSheet ? undefined : "job-title"} data-slot="job-detail" className={`flex flex-col gap-6 ${inSheet ? "" : "max-h-[calc(100dvh-8rem)] overflow-y-auto overscroll-contain pe-2 pb-8"}`}>
      <header className="flex flex-col gap-2">
        <p className="text-body text-text-muted">{posted(job, t, lang)}</p>
        {!inSheet && (
          // The block keeps the page's direction, so it lines up with the rest; the title inside keeps its own.
          <h2 id="job-title" className="text-heading font-semibold text-balance break-words">
            <bdi dir="auto">{job.title}</bdi>
          </h2>
        )}
        {job.company && (
          <p className="text-body text-text-muted">
            <bdi>{job.company}</bdi>
          </p>
        )}
      </header>
      {score ? (
        <p data-row className="flex items-baseline gap-3">
          <span aria-hidden="true" className="text-heading leading-(--lh-row) font-semibold tabular-nums">
            {formatNumber(score.score, lang)}
          </span>
          <span className="sr-only">{t("inbox.score").replace("{n}", formatNumber(score.score, lang))}</span>
          <span className={`text-body font-semibold ${BAND_TONE[score.band]}`}>{t(`inbox.band.${score.band}`)}</span>
        </p>
      ) : (
        <p className="text-body text-text-muted">{t("inbox.notScored")}</p>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" data-row data-action="save" onClick={onSave} className={PRIMARY}>
          {t("inbox.save")}
        </button>
        <button type="button" data-row data-action="skip" onClick={onSkip} className={`${OUTLINE} min-h-13 px-5 md:min-h-12`}>
          {t("inbox.skip")}
        </button>
        <a href={job.url} target="_blank" rel="noreferrer" className="inline-flex min-h-11 items-center gap-2 rounded-control px-2 text-body font-semibold text-text underline-offset-4 hover:underline">
          {t("inbox.openPosting")}
          <Icon name="external" size={18} />
          <span className="sr-only">({t("inbox.newTab")})</span>
        </a>
      </div>
      <dl className="grid grid-cols-[repeat(auto-fit,minmax(10rem,1fr))] gap-x-6 gap-y-4 border-y border-border py-4">
        {facts.map(([label, value]) => (
          <div key={label} className="flex flex-col gap-0.5">
            <dt className="text-body text-text-muted">{label}</dt>
            <dd className="text-body font-medium break-words">{value}</dd>
          </div>
        ))}
      </dl>
      {job.summary && (
        <p className="text-body text-pretty">
          <bdi dir="auto">{job.summary}</bdi>
        </p>
      )}
      {score && score.reasons.length > 0 && <Points title={t("inbox.why")} items={score.reasons} icon="check" tone="text-save-text" />}
      {score && score.gaps.length > 0 && <Points title={t("inbox.gaps")} items={score.gaps} icon="warning" tone="text-attention-text" />}
      {detail.data?.description && (
        <section className="flex flex-col gap-3">
          <h3 className="text-section font-semibold">{t("inbox.posting")}</h3>
          <p dir="auto" className="text-body break-words whitespace-pre-line">
            {detail.data.description}
          </p>
        </section>
      )}
      {detail.isError && <p className="text-body text-text-muted">{t("inbox.detail.failed")}</p>}
    </article>
  );
}

function Points({ title, items, icon, tone }: { title: string; items: string[]; icon: "check" | "warning"; tone: string }) {
  return (
    <section className="flex flex-col gap-3">
      <h3 className="text-section font-semibold">{title}</h3>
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
    <Dialog open={job !== null} onOpenChange={(open) => !open && onKeep()} presentation="auto">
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
                  className="group/chip inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-full bg-fill ps-3 pe-4 text-body font-medium pressable hover:bg-fill-hover data-checked:bg-accent-solid data-checked:text-on-accent forced-colors:border forced-colors:data-checked:outline-2"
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
          <Button type="submit" data-action="skip-submit" disabled={reasons.length === 0} focusableWhenDisabled className={`${PRIMARY} ${WAITING}`}>
            {t("skip.submit")}
          </Button>
        </form>
      </SheetFrame>
    </Dialog>
  );
}

// The list beside the detail pane on a wide screen, split where the user last left it. The loading skeleton uses the
// same split, so nothing moves when the jobs arrive.
function Split({ list, handle, detail }: { list: ReactNode; handle: ReactNode; detail: ReactNode }) {
  return (
    <Resizable autoSaveId="inbox-split" className="flex items-start">
      <ResizablePanel id="list" defaultSize={46} minSize="22rem" className="min-w-0">
        {list}
      </ResizablePanel>
      {handle}
      <ResizablePanel id="detail" minSize="24rem" className="sticky top-28 min-w-0 self-start">
        {detail}
      </ResizablePanel>
    </Resizable>
  );
}

const BONE = "rounded-full bg-fill";

// Rows at their real height while the list loads: a title bar, two fact lines and a band word at the inline end;
// on a wide screen beside the outline of a job's detail.
export function SkeletonJobs() {
  const wide = useMedia(WIDE);
  // The group's heading first, as the loaded list has, then its rows.
  const list = (
    <div className="flex flex-col gap-2">
      <div className="flex min-h-11 items-center px-1">
        <span className={`h-4 w-20 ${BONE}`} />
      </div>
      <ul className={GROUP}>
        {[0, 1, 2, 3].map((i) => (
          <li key={i} className="flex min-h-22 items-center gap-4 border-border px-5 py-3.5 not-last:border-b">
            <span className="flex flex-1 flex-col gap-2.5">
              <span className={`h-4 w-1/2 ${BONE}`} />
              <span className={`h-3 w-1/3 ${BONE}`} />
              <span className={`h-3 w-1/4 ${BONE}`} />
            </span>
            <span className={`h-3 w-16 ${BONE}`} />
          </li>
        ))}
      </ul>
    </div>
  );
  return (
    <div aria-hidden="true" data-slot="skeleton" className="late-appear">
      {wide ? (
        <Split
          list={list}
          handle={
            <span className="flex w-11 shrink-0 justify-center self-stretch">
              <span className="h-full w-px bg-border" />
            </span>
          }
          detail={
            <span className="flex flex-col gap-6">
              <span className="flex flex-col gap-3">
                <span className={`h-3.5 w-24 ${BONE}`} />
                <span className={`h-6 w-3/5 ${BONE}`} />
                <span className={`h-3.5 w-32 ${BONE}`} />
              </span>
              <span className={`h-6 w-28 ${BONE}`} />
              <span className="flex gap-3">
                <span className="h-12 w-24 rounded-control bg-fill" />
                <span className="h-12 w-28 rounded-control bg-fill" />
              </span>
              <span className="flex flex-col gap-2.5 border-y border-border py-4">
                <span className={`h-3.5 w-20 ${BONE}`} />
                <span className={`h-3.5 w-40 ${BONE}`} />
              </span>
            </span>
          }
        />
      ) : (
        list
      )}
    </div>
  );
}
