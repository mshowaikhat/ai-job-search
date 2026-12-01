import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { Button } from "@ui-sdk/react/button";
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@ui-sdk/react/popover";
import { COMPANIES_KEY, getCompanies, runRefresh, STATUS_KEY, type Followed, type RefreshRun, type Status } from "../lib/api.ts";
import { formatNumber, formatRelative, pluralForm, type Lang } from "../lib/format.ts";
import { useLang } from "../lib/i18n.tsx";
import { useScrollEdges } from "../lib/media.ts";
import type { MessageKey } from "../messages/en.ts";
import { BAR, PRIMARY, TEXT, useAct } from "./actions.ts";
import { failureLook, HEALTH_LOOK } from "./health.ts";
import { Icon } from "./icons.tsx";

type SourceState = "waiting" | "working" | "done" | "failed";
// Why a read failed, in words a person can act on. `gone` is the one a better careers link fixes.
type Reason = "timeout" | "offline" | "gone" | "other";
// One line of the per-company list. `company` is the followed company's name, so Try again can check it alone;
// LinkedIn and the job sites have none and are tried again with the whole check.
type SourceRow = { key: string; name: string; state: SourceState; reason: Reason | null; company: string | null };

// What the bar's one Refresh button can say. `last` is the last finished check and stays while a new one runs.
// `failed` lists what the last check could not read: from this server's run when it ran one, otherwise from the
// companies whose last read failed; `problem` is true when the server says something failed, even with no list.
export type RefreshView =
  | { kind: "loading" }
  | { kind: "unknown" }
  | { kind: "nothing" }
  | { kind: "idle"; last: Date | null; failed: SourceRow[]; problem: boolean; total: number }
  | { kind: "running"; last: Date | null; rows: SourceRow[]; done: number };

// A followed company runs as `company:<name>`; LinkedIn and the job-site portals run under their folder name.
function sourceName(source: string): { name: string; company: string | null } {
  if (source.startsWith("company:")) {
    const name = source.slice("company:".length);
    return { name, company: name };
  }
  if (source === "linkedin-search") return { name: "LinkedIn", company: null };
  const name = source.replace(/-search$/, "");
  return { name: name.charAt(0).toUpperCase() + name.slice(1), company: null };
}

export function reasonOf(error: string): Reason {
  if (/timed? ?out|timeout/i.test(error)) return "timeout";
  if (/ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ENETUNREACH|getaddrinfo|network|offline|fetch failed|unable to connect/i.test(error)) return "offline";
  if (/\b(404|410)\b|not found|no jobs page/i.test(error)) return "gone";
  return "other";
}

function sourceRows(run: RefreshRun): SourceRow[] {
  return run.sources.map((s) => {
    const failed = s.state === "done" && s.report.outcome === "error";
    return {
      key: s.source,
      ...sourceName(s.source),
      state: s.state === "done" ? (failed ? "failed" : "done") : s.state === "running" ? "working" : "waiting",
      reason: s.state === "done" && s.report.outcome === "error" ? reasonOf(s.report.error) : null,
    };
  });
}

// The companies whose last read failed, when this server has no run of its own to tell.
function unreachable(companies: readonly Followed[] | undefined): SourceRow[] {
  return (companies ?? [])
    .filter((c) => c.health.state === "cant_reach")
    .map((c) => ({ key: `company:${c.name}`, name: c.name, company: c.name, state: "failed" as const, reason: null }));
}

// The last check the page heard, kept so that while the server is slow or out of reach the button still says when
// it last checked instead of nothing.
const KNOWN_KEY = "lastStatus";
type Known = Pick<Status, "lastRun">;

export function rememberStatus({ lastRun }: Status) {
  try {
    localStorage.setItem(KNOWN_KEY, JSON.stringify({ lastRun } satisfies Known));
  } catch {}
}

function lastKnown(): Known | null {
  try {
    const known = JSON.parse(localStorage.getItem(KNOWN_KEY) ?? "null") as Known | null;
    return known?.lastRun ? known : null;
  } catch {
    return null;
  }
}

export function refreshView(status: Status | null, failed: boolean, companies?: readonly Followed[]): RefreshView {
  if (!status) {
    const known = lastKnown();
    if (!known) return failed ? { kind: "unknown" } : { kind: "loading" };
    const okAt = known.lastRun!.okAt === undefined ? known.lastRun!.at : known.lastRun!.okAt;
    return { kind: "idle", last: okAt ? new Date(okAt) : null, failed: [], problem: false, total: 0 };
  }
  if (hasNoSources(status)) return { kind: "nothing" };
  // "Checked" is when a read last worked: after a check whose every read failed, that is the check before it.
  const last = status.lastRun?.okAt ? new Date(status.lastRun.okAt) : null;
  const run = status.refresh;
  if (run && !run.finished && run.sources.length) {
    const rows = sourceRows(run);
    return { kind: "running", last, rows, done: rows.filter((r) => r.state === "done" || r.state === "failed").length };
  }
  // A run this server finished tells exactly what failed; without one, the companies' own last reads do.
  const ran = run?.finished && run.sources.length ? sourceRows(run) : null;
  const failedRows = ran ? ran.filter((r) => r.state === "failed") : status.lastRun && !status.lastRun.ok ? unreachable(companies) : [];
  const problem = failedRows.length > 0 || (status.lastRun !== null && !status.lastRun.ok);
  return { kind: "idle", last, failed: failedRows, problem, total: ran?.length ?? 0 };
}

// "Checking N of M" counts the company being checked: with one done and the second under way it is the second of two
// (taste review: "1 of 2" while the second was being read). Never past the total.
export const checkingAt = (view: { rows: readonly SourceRow[]; done: number }) => Math.min(view.rows.length, view.done + 1);

// With no company followed and LinkedIn off, there is nothing to check.
export function hasNoSources(status: Status | null): boolean {
  return status !== null && status.followedCompanies === 0 && !status.linkedin;
}

export const isRunning = (status: Status | null) => !!status?.refresh && !status.refresh.finished;

// Whether the last finished check could not read some companies, or any: "all" when this server's own run says every
// read failed, "some" for any other failed check. Null when the last check read everything, or there was none.
export function lastCheckMissed(status: Status | null): "all" | "some" | null {
  if (!status?.lastRun || status.lastRun.ok || isRunning(status)) return null;
  const run = status.refresh;
  const all = !!run?.finished && run.sources.length > 0 && run.sources.every((s) => s.state === "done" && s.report.outcome === "error");
  return all ? "all" : "some";
}

// How many of the page's own Check all again buttons are on screen. Where the page offers one (the empty Inbox after a
// failed check), the page owns the action and the bar's list leaves it out; elsewhere the list's footer is the one
// place to check every company again (nothing said twice, and never nowhere).
let pageAgain = 0;
const againListeners = new Set<() => void>();
function countPageAgain(change: 1 | -1) {
  pageAgain += change;
  for (const l of againListeners) l();
}
const subscribeAgain = (l: () => void) => (againListeners.add(l), () => void againListeners.delete(l));
const usePageAgain = () => useSyncExternalStore(subscribeAgain, () => pageAgain > 0, () => false);

const count = (template: string, values: Record<string, number>, lang: Lang) =>
  Object.entries(values).reduce((out, [k, v]) => out.replace(`{${k}}`, formatNumber(v, lang)), template);

const STATE_TONE: Record<SourceState, string> = { waiting: "text-text-muted", working: "text-text", done: "text-text-muted", failed: "text-danger-text" };
const STATE_ICON: Record<SourceState, "clock" | "check" | null> = { waiting: "clock", working: null, done: "check", failed: null };

export function SpinningIcon({ size }: { size: number }) {
  return (
    <span data-spin className="inline-flex">
      <Icon name="refresh" size={size} />
    </span>
  );
}

// Refreshing is one button in the bar (DESIGN, owner 2026-12-01). At rest it says when the last check was, and
// pressing it checks now and opens the per-company list. While a check runs it counts the companies and opens the
// same list; after a check that could not read some, it says how many with a warning, and the list says why.
export function RefreshControl({ status, failed = false }: { status: Status | null; failed?: boolean }) {
  const { t, lang } = useLang();
  const act = useAct();
  const queries = useQueryClient();
  const companies = useQuery({ queryKey: COMPANIES_KEY, queryFn: getCompanies, enabled: !!status && status.lastRun?.ok === false && !status.refresh });
  const view = refreshView(status, failed, companies.data);
  const [open, setOpen] = useState(false);
  // Opened or closed from the keyboard, the list appears and leaves at once.
  const [instant, setInstant] = useState(false);
  const [starting, setStarting] = useState(false);
  const said = useFinishedAnnouncement(status);

  if (view.kind === "loading") {
    // The button's outline and icon, with a line the height of its words to come: the bar keeps its shape when the
    // status arrives, and nothing can be pressed yet.
    return (
      <span data-slot="refresh-status" aria-hidden="true" className="flex min-h-12 items-center gap-2.5 rounded-full px-3 text-text-muted inset-ring inset-ring-border xl:ps-3.5 xl:pe-4.5">
        <Icon name="refresh" size={20} />
        <span className="late-appear h-3 w-28 rounded-full bg-fill" />
      </span>
    );
  }
  if (view.kind === "nothing") {
    return (
      <span data-row data-slot="refresh-status" className="flex min-h-12 items-center px-3 text-meta whitespace-nowrap text-text-muted">
        {t("status.nothing")}
      </span>
    );
  }

  const now = new Date();
  const running = view.kind === "running";
  const problem = view.kind === "idle" && view.problem;
  const last = view.kind !== "unknown" ? view.last : null;
  // With nothing ever read, a check that failed has not checked anything yet; with no check at all, pressing checks.
  const checked = last ? t("status.checked").replace("{when}", formatRelative(last, now, lang)) : problem ? t("status.never") : t("refresh.checkNow");
  // In a half-screen window the label drops "Checked" and shortens the time, so the failure keeps its words.
  const short = last ? formatRelative(last, now, lang, "short") : checked;
  const failures = view.kind === "idle" ? view.failed.length : 0;
  const label = running ? count(t("refresh.running"), { at: checkingAt(view), total: view.rows.length }, lang) : checked;
  const warning = problem ? (failures ? count(t(`refresh.failed.${pluralForm(failures, lang)}`), { n: failures }, lang) : t("refresh.someFailed")) : null;
  // The name says what pressing does, and holds the visible words so speech control finds it by what it shows.
  const name = running || problem ? `${t("refresh.showList")}. ${label}${warning ? `. ${warning}` : ""}` : `${t("refresh.action")}. ${label}`;

  // The app itself did not answer: the screen offers the one Try again, so the bar keeps its last known time as plain
  // words in the button's outline, with nothing to press (a check would fail the same way). With no check remembered it
  // shows nothing: a bare icon reads as a button disabled for no stated reason, and "Check now" offers what cannot be done.
  // The slot stays reserved at the loading outline's width, so the bar's group keeps its shape and the gear its place
  // when the server fails while the bar waits on it.
  if (failed && !status) {
    if (!last) return <span aria-hidden="true" data-slot="refresh-slot" className="flex min-h-12 w-41.5 shrink-0 xl:w-43.5" />;
    return (
      <span data-row data-slot="refresh-status" className="flex min-h-12 min-w-0 items-center gap-2.5 rounded-full px-3 whitespace-nowrap text-text-muted inset-ring inset-ring-border xl:ps-3.5 xl:pe-4.5">
        <Icon name="refresh" size={20} />
        <span data-fact="last" className="min-w-0 truncate tabular-nums">
          <span className="max-[56rem]:hidden">{label}</span>
          <span className="min-[56rem]:hidden">{short}</span>
        </span>
      </span>
    );
  }

  // Until the server says the check has begun, the list says it is starting rather than showing the last one.
  const start = async () => {
    setStarting(true);
    await act(() => quietWhenListed(queries, runRefresh));
    setStarting(false);
  };
  return (
    <div data-slot="refresh-status" className="flex min-w-0 items-center">
      <Popover
        open={open}
        onOpenChange={(next, details) => {
          setInstant(details.source === "keyboard");
          // At rest with nothing to show, pressing checks now; the list then opens on the run it started.
          if (next && (view.kind === "unknown" || (view.kind === "idle" && !view.problem))) void start();
          setOpen(next);
        }}
      >
        <PopoverTrigger
          data-action="refresh"
          data-working={running ? "" : undefined}
          data-problem={problem ? "" : undefined}
          aria-label={name}
          // A capsule outlined in the hairline (options page A2), so open, hovered or running it never reads as the
          // selected tab, which is a filled capsule.
          className={`${BAR} refresh-button min-w-0 gap-2.5 whitespace-nowrap inset-ring inset-ring-border aria-expanded:bg-transparent`}
        >
          {running ? <SpinningIcon size={20} /> : <Icon name="refresh" size={20} />}
          {/* In a half-screen window a failure needs the room: the time gives way (the name still says it), the failure
              keeps its words beside its icon. */}
          <span data-fact={running ? "progress" : "last"} className={`min-w-0 truncate tabular-nums ${warning ? "max-[56rem]:hidden" : ""}`}>
            {running ? (
              label
            ) : (
              <>
                <span className="max-[56rem]:hidden">{label}</span>
                <span className="min-[56rem]:hidden">{short}</span>
              </>
            )}
          </span>
          {warning && (
            // With little room (a half-screen window at a larger text size) its words end in an ellipsis inside the
            // button rather than run under the gear; the button's name keeps them whole.
            <span data-fact="failed" className="flex min-w-0 items-center gap-1.5 border-s border-border ps-2.5 text-danger-text tabular-nums">
              <span className="inline-flex shrink-0">
                <Icon name="warning" size={18} />
              </span>
              <span className="min-w-0 truncate">{warning}</span>
            </span>
          )}
        </PopoverTrigger>
        <PopoverContent
          data-surface="popover"
          data-instant={instant ? "" : undefined}
          side="bottom"
          align="end"
          sideOffset={8}
          collisionPadding={16}
          data-refresh-list=""
          // Never narrower than its button, so a wide button (one with a failure beside its time) does not overhang
          // the list's far edge (taste review: 16px past it in Arabic).
          className="popover glass z-30 flex max-h-[calc(100dvh-7rem)] w-[min(24rem,calc(100vw-2rem))] min-w-(--anchor-width) flex-col rounded-group text-text"
        >
          <SourceList view={starting && view.kind !== "running" ? { kind: "loading" } : view} onAgain={() => void start()} />
        </PopoverContent>
      </Popover>
      <span role="status" className="sr-only">
        {said}
      </span>
    </div>
  );
}

// A check whose reads failed has already said so, source by source, in the list; only a check that could not start
// at all (no sources read) is a failure to toast.
async function quietWhenListed(queries: QueryClient, check: () => Promise<RefreshRun>): Promise<RefreshRun | null> {
  try {
    return await check();
  } catch (error) {
    if (queries.getQueryData<Status>(STATUS_KEY)?.refresh?.sources.length) return null;
    throw error;
  }
}

// Says once, to assistive technology, that a check this page watched has finished and how it went.
function useFinishedAnnouncement(status: Status | null): string {
  const { t, lang } = useLang();
  const [said, setSaid] = useState("");
  const watched = useRef<number | null>(null);
  const run = status?.refresh ?? null;
  useEffect(() => {
    if (!run) return;
    if (!run.finished) {
      watched.current = run.id;
      return;
    }
    if (watched.current !== run.id) return;
    watched.current = null;
    const failed = run.sources.filter((s) => s.state === "done" && s.report.outcome === "error").length;
    setSaid(failed ? count(t("refresh.finishedFailed"), { n: failed }, lang) : t("refresh.finished"));
  }, [run, t, lang]);
  return said;
}

const REASON: Record<Reason, MessageKey> = { timeout: "refresh.reason.timeout", offline: "refresh.reason.offline", gone: "refresh.reason.gone", other: "refresh.reason.other" };

// A1's per-company list: each source with where it got to, and for one that failed, why and what to do.
function SourceList({ view, onAgain }: { view: RefreshView; onAgain: () => void }) {
  const { t, lang } = useLang();
  const act = useAct();
  const queries = useQueryClient();
  const pageHasAgain = usePageAgain();
  // Rows keep the companies' own order while a check runs, so none jumps as it finishes and "Checking 2 of 2" reads
  // down the list (taste review: the row being checked listed first read as out of order).
  const rows = view.kind === "running" ? view.rows : view.kind === "idle" ? view.failed : [];
  const title =
    view.kind === "running" ? count(t("refresh.running"), { at: checkingAt(view), total: view.rows.length }, lang)
    : view.kind === "idle" && view.total ? count(t("refresh.listDone"), { done: view.total - view.failed.length, total: view.total }, lang)
    : view.kind === "idle" && view.problem ? t("refresh.listFailed")
    : t("refresh.starting");
  const offline = rows.length > 1 && rows.every((r) => r.state === "failed" && r.reason === "offline");
  const edges = useScrollEdges<HTMLUListElement>("y");
  return (
    <>
      {/* The button it opens from already says how far the check got and what failed, so the title names the list for
          assistive technology only; while a check is starting, with no rows yet, it is the list's one line. */}
      <PopoverTitle className={rows.length ? "sr-only" : "shrink-0 px-5 pt-4 pb-2 text-meta text-text-muted"}>{title}</PopoverTitle>
      {offline && <p data-slot="refresh-offline" className="shrink-0 px-5 pt-4 pb-2 text-body text-text">{t("refresh.offline")}</p>}
      {rows.length > 0 && (
        // Focusable, so a long list scrolls from the keyboard even while no row has a button. Its ends fade where
        // there is more to scroll to, so a row cut by the edge reads as more below, not as a broken row.
        <ul ref={edges} data-slot="refresh-sources" tabIndex={0} aria-label={title} className={`scroll-fade min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 pb-2 ${offline ? "" : "pt-2"}`}>
          {rows.map((s) => {
            const icon = STATE_ICON[s.state];
            return (
              // Tight inside an entry, a hairline and room between entries, so each company reads as one group (taste
              // review: 31 and 36px inside an entry against 54px between them blurred the six together).
              <li key={s.key} data-row data-state={s.state} className="flex flex-col gap-0.5 border-border px-3 py-4 not-last:border-b">
                <div className="flex min-h-7 items-start justify-between gap-4">
                  <bdi className="line-clamp-2 min-w-0 text-body break-words">{s.name}</bdi>
                  {/* After a check the list holds only what failed, and the button already says so: each row keeps its
                      reason and drops a red word that would repeat on every line. */}
                  {view.kind === "running" && (
                    <span data-slot="source-state" className={`flex shrink-0 items-center gap-1.5 pt-0.5 text-meta ${s.state === "failed" ? HEALTH_LOOK[failureLook(s.reason)].tone : STATE_TONE[s.state]}`}>
                      {s.state === "working" ? <SpinningIcon size={16} /> : s.state === "failed" ? <Icon name={HEALTH_LOOK[failureLook(s.reason)].icon} size={16} /> : icon && <Icon name={icon} size={16} />}
                      {t(`refresh.source.${s.state}`)}
                    </span>
                  )}
                </div>
                {s.state === "failed" && (
                  <>
                    {/* After the check the row has no state word, so its reason wears the icon and colour Companies gives
                        the company now: a gone page needs a look, anything else could not reach it. */}
                    <p data-slot="reason" className="flex items-start gap-1.5 text-meta text-text-muted">
                      {view.kind === "idle" && (
                        <span data-health={failureLook(s.reason)} className={`flex h-[1lh] shrink-0 items-center ${HEALTH_LOOK[failureLook(s.reason)].tone}`}>
                          <Icon name={HEALTH_LOOK[failureLook(s.reason)].icon} size={16} />
                        </span>
                      )}
                      {t(s.reason ? REASON[s.reason] : "refresh.source.failed")}
                    </p>
                    {view.kind === "idle" && (
                      // Their 40px targets reach into the space around them, so the words sit close under the reason.
                      <div data-slot="source-actions" className="-my-2 flex flex-wrap items-center gap-x-6">
                        {/* A gone page is fixed by a new link, so that comes first. Both are text actions, so six failed
                            rows are not six rows of outlined buttons. */}
                        {s.company && (s.reason === "gone" || s.reason === null) && (
                          <a
                            href="/companies"
                            data-action="fix-link"
                            onClick={(e) => {
                              if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
                              e.preventDefault();
                              history.pushState(null, "", `/companies${location.search}`);
                              dispatchEvent(new PopStateEvent("popstate"));
                            }}
                            className={TEXT}
                          >
                            {t("companies.fixLink")}
                          </a>
                        )}
                        <Button
                          data-action="source-retry"
                          onClick={() => act(() => quietWhenListed(queries, () => runRefresh(s.company ?? undefined)))}
                          pendingAnnouncement={t("action.pending")}
                          className={TEXT}
                        >
                          {t("state.retry")}
                        </Button>
                      </div>
                    )}
                  </>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {/* The list grows to the window first; past that, a hairline marks its lower edge while more rows wait below it,
          so a cut row reads as more to scroll to (taste review: six failed, four shown, and no cue). */}
      {rows.length > 0 && <span aria-hidden="true" data-slot="scroll-edge" className="mx-3 h-px shrink-0 bg-border-strong opacity-0 transition-opacity duration-(--dur-fast)" />}
      {(view.kind === "idle" || view.kind === "unknown") && !pageHasAgain && (
        <div className="shrink-0 border-t border-border p-3">
          <Button data-action="refresh-again" onClick={async () => onAgain()} className={`${PRIMARY} w-full`}>
            {t("refresh.again")}
          </Button>
        </div>
      )}
    </>
  );
}

// With jobs in the Inbox after a check that read none of the companies, the list stays and the failure is its part of
// the Inbox's status line, the same words as the empty Inbox's, with the page's one Check all again as a text action
// (owner, 2026-12-01: one retry-all, owned by the page; taste review: the jobs vanished behind the failure). While it
// shows, the bar's list leaves its own Check all again out. When only some failed, the bar's red button already says
// so and its list names them, so a line here would say it twice.
export function MissedLine({ status }: { status: Status }) {
  const { t } = useLang();
  if (lastCheckMissed(status) !== "all") return null;
  return (
    <p data-slot="missed-line" className="inline-flex min-h-10 flex-wrap items-center gap-x-4">
      <span className="text-pretty">{t("inbox.missed.all")}</span>
      <RefreshButton label={t("refresh.again")} look={TEXT} />
    </p>
  );
}

// The Inbox's own first step when nothing was ever checked, or checking again after a check that missed companies:
// the same action, filled. While it is on screen the page owns the action, so the bar's list leaves its own out.
export function RefreshButton({ running = false, label, look = PRIMARY }: { running?: boolean; label?: string; look?: string }) {
  const { t } = useLang();
  const act = useAct();
  useEffect(() => {
    countPageAgain(1);
    return () => countPageAgain(-1);
  }, []);
  return (
    <Button
      data-action="refresh-first"
      data-working={running ? "" : undefined}
      onClick={() => act(runRefresh)}
      pendingAnnouncement={t("action.pending")}
      className={`whitespace-nowrap data-pending:opacity-100 ${look}`}
    >
      <SpinningIcon size={20} />
      <span>{label ?? t("inbox.refresh")}</span>
    </Button>
  );
}
