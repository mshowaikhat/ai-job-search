import { useState } from "react";
import { Button } from "@ui-sdk/react/button";
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@ui-sdk/react/popover";
import { runRefresh, type RefreshRun, type Status } from "../lib/api.ts";
import { formatDayAhead, formatNumber, formatRelative, formatTime, type Lang } from "../lib/format.ts";
import { useLang } from "../lib/i18n.tsx";
import type { MessageKey } from "../messages/en.ts";
import { BAR, PRIMARY, useAct } from "./actions.ts";
import { GlassIconButton } from "./glass.tsx";
import { Icon } from "./icons.tsx";

type SourceState = "waiting" | "working" | "done" | "failed";
type SourceRow = { name: string; state: SourceState };

// What the bar can say about refreshing. `last` is the last finished check and stays while a new one runs; `next` is
// the installed schedule's next run, "none" when no schedule is installed, null when the page cannot know; `run` is
// the check this server ran or is running, source by source.
type RefreshView =
  | { kind: "loading" }
  | { kind: "unknown" }
  | { kind: "nothing" }
  | { kind: "ready"; last: { at: Date; ok: boolean } | null; next: Date | "none" | null; run: { running: boolean; sources: SourceRow[] } | null };

// A followed company runs as `company:<name>`; LinkedIn and the job-site portals run under their folder name.
function sourceName(source: string): string {
  if (source.startsWith("company:")) return source.slice("company:".length);
  if (source === "linkedin-search") return "LinkedIn";
  const name = source.replace(/-search$/, "");
  return name.charAt(0).toUpperCase() + name.slice(1);
}

function sourceRows(run: RefreshRun): SourceRow[] {
  return run.sources.map((s) => ({
    name: sourceName(s.source),
    state: s.state === "done" ? (s.report?.outcome === "error" ? "failed" : "done") : s.state === "running" ? "working" : "waiting",
  }));
}

// The last and next check the page last heard, kept so that while the server is slow or out of reach the status
// still says when it last checked instead of "unknown".
const KNOWN_KEY = "lastStatus";
type Known = Pick<Status, "lastRun" | "nextRun">;

export function rememberStatus({ lastRun, nextRun }: Status) {
  try {
    localStorage.setItem(KNOWN_KEY, JSON.stringify({ lastRun, nextRun } satisfies Known));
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

export function refreshView(status: Status | null, failed: boolean): RefreshView {
  if (!status) {
    const known = lastKnown();
    if (!known) return failed ? { kind: "unknown" } : { kind: "loading" };
    const next = known.nextRun && Date.parse(known.nextRun) > Date.now() ? new Date(known.nextRun) : null;
    return { kind: "ready", last: { at: new Date(known.lastRun!.at), ok: known.lastRun!.ok }, next, run: null };
  }
  if (hasNoSources(status)) return { kind: "nothing" };
  const run = status.refresh;
  return {
    kind: "ready",
    last: status.lastRun ? { at: new Date(status.lastRun.at), ok: status.lastRun.ok } : null,
    next: status.nextRun ? new Date(status.nextRun) : "none",
    run: run && run.sources.length ? { running: !run.finished, sources: sourceRows(run) } : null,
  };
}

// With no company followed and LinkedIn off, there is nothing to check.
export function hasNoSources(status: Status | null): boolean {
  return status !== null && status.followedCompanies === 0 && !status.linkedin;
}

export const isRunning = (status: Status | null) => !!status?.refresh && !status.refresh.finished;

function facts(view: Extract<RefreshView, { kind: "ready" }>, t: (key: MessageKey) => string, lang: Lang, now: Date) {
  const lead = view.last ? t("status.checked").replace("{when}", formatRelative(view.last.at, now, lang)) : t("status.never");
  const day = view.next instanceof Date ? formatDayAhead(view.next, now, lang) : null;
  const next =
    view.next === null ? null
    : view.next === "none" ? t("status.noSchedule")
    : (day ? t("status.nextLater").replace("{day}", day) : t("status.nextToday")).replace("{time}", formatTime(view.next, lang));
  if (view.run?.running) {
    const done = view.run.sources.filter((s) => s.state === "done" || s.state === "failed").length;
    const progress = t("status.progress").replace("{done}", formatNumber(done, lang)).replace("{total}", formatNumber(view.run.sources.length, lang));
    return { lead, next, third: progress, problem: false };
  }
  if (view.last && !view.last.ok) return { lead, next, third: t("status.problem"), problem: true };
  return { lead, next, third: null, problem: false };
}

const STATE_TONE: Record<SourceState, string> = { waiting: "text-text-muted", working: "text-accent-text", done: "text-save-text", failed: "text-danger-text" };

// The last and next check as words, one weight and one colour, each fact its own element. While a check runs the
// last one stays and the second fact counts the sources; when there is a check to show source by source, the line
// opens a popover that lists them.
export function RefreshStatus({ status, failed = false, className = "" }: { status: Status | null; failed?: boolean; className?: string }) {
  const { t, lang } = useLang();
  const view = refreshView(status, failed);
  // Opened or closed from the keyboard, the list appears and leaves at once.
  const [instant, setInstant] = useState(false);
  const LINE = `flex-wrap items-center gap-x-5 text-meta font-medium text-text-muted ${className}`;

  if (view.kind === "loading") {
    return (
      <p data-row data-slot="refresh-status" aria-hidden="true" className={LINE}>
        {/* As wide as a real status ("Checked 2 hours ago"), so the bar does not shift when it lands. */}
        <span className="late-appear h-[1lh] w-35 max-w-full rounded-tile bg-fill" />
      </p>
    );
  }
  // With the server out of reach and no check remembered, nothing true can be said here; the screen says what to do.
  if (view.kind === "unknown") return null;
  if (view.kind === "nothing") {
    return (
      <p data-row data-slot="refresh-status" className={LINE}>
        <span className="whitespace-nowrap">{t("status.nothing")}</span>
      </p>
    );
  }

  const { lead, next, third, problem } = facts(view, t, lang, new Date());
  const line = (
    <>
      <span data-fact="last" className="whitespace-nowrap text-text">{lead}</span>
      {next && <span data-fact="next" className="whitespace-nowrap">{next}</span>}
      {third && !problem && <span data-fact="progress" className="whitespace-nowrap">{third}</span>}
    </>
  );
  // The pages that could not be read belong to companies, so the words lead to them. The link keeps a 44px target
  // without making the line taller.
  const failing = problem && (
    <a
      href="/companies"
      data-action="failing-companies"
      onClick={(e) => {
        if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        e.preventDefault();
        history.pushState(null, "", `/companies${location.search}`);
        dispatchEvent(new PopStateEvent("popstate"));
      }}
      className="-mx-2 -my-3 inline-flex min-h-11 items-center rounded-full px-2 whitespace-nowrap text-danger-text underline decoration-1 underline-offset-4 hover:decoration-2"
    >
      {third}
    </a>
  );
  if (!view.run) {
    return (
      <p data-row data-slot="refresh-status" className={LINE}>
        {line}
        {failing}
      </p>
    );
  }
  const run = view.run;
  return (
    <div data-slot="refresh-status" className={LINE}>
      <Popover onOpenChange={(_, details) => setInstant(details.source === "keyboard")}>
        <PopoverTrigger
          data-row
          data-action="refresh-sources"
          className="-mx-3 inline-flex min-h-11 flex-wrap items-center gap-x-5 rounded-full px-3 text-start hover:bg-hover pressable"
        >
          {line}
        </PopoverTrigger>
        <PopoverContent
          data-surface="popover"
          data-instant={instant ? "" : undefined}
          side="bottom"
          align="end"
          sideOffset={8}
          collisionPadding={16}
          className="popover glass z-30 w-[min(22rem,calc(100vw-2rem))] rounded-group p-2 text-text"
        >
          <PopoverTitle className="px-3 pt-2 pb-1 text-meta font-semibold text-text-muted">{run.running ? third : lead}</PopoverTitle>
          <ul data-slot="refresh-sources">
            {run.sources.map((s) => (
              <li key={s.name} data-row className="flex min-h-11 items-center justify-between gap-4 px-3 py-1.5">
                <bdi className="min-w-0 text-body break-words">{s.name}</bdi>
                <span data-state={s.state} className={`flex shrink-0 items-center gap-1.5 text-meta font-medium ${STATE_TONE[s.state]}`}>
                  {s.state === "working" && <SpinningIcon size={16} />}
                  {s.state === "done" && <Icon name="check" size={16} />}
                  {t(`refresh.source.${s.state}`)}
                </span>
              </li>
            ))}
          </ul>
        </PopoverContent>
      </Popover>
      {failing}
    </div>
  );
}

export function SpinningIcon({ size }: { size: number }) {
  return (
    <span data-spin className="inline-flex">
      <Icon name="refresh" size={size} />
    </span>
  );
}

// One refresh control per layout, always in the same place: in the bar from md up, a glass button beside the title
// on a phone. A first check that has never run is also the Inbox's own next step, so that screen offers it filled.
// While a check runs, from here or from anywhere else, the button keeps its label and its icon turns.
// In the bar, Refresh, whose arrow reads on its own, gives up its word below 100rem on every screen alike, so the bar
// keeps room for the status and for Add a company; its word stays its accessible name and its target stays 48px.
export function RefreshButton({ look, running = false }: { look: "primary" | "bar" | "glass"; running?: boolean }) {
  const { t } = useLang();
  const act = useAct();
  const working = running ? "" : undefined;
  if (look === "glass") {
    return (
      <GlassIconButton label={t("inbox.refresh")} pending={t("action.pending")} action="refresh" working={running} onClick={() => act(runRefresh)}>
        <SpinningIcon size={22} />
      </GlassIconButton>
    );
  }
  return (
    <Button
      data-action="refresh"
      data-working={working}
      onClick={() => act(runRefresh)}
      pendingAnnouncement={t("action.pending")}
      className={`whitespace-nowrap data-pending:opacity-100 ${look === "bar" ? BAR : PRIMARY}`}
    >
      <SpinningIcon size={20} />
      <span className={look === "bar" ? "max-[100rem]:sr-only" : ""}>{t("inbox.refresh")}</span>
    </Button>
  );
}
