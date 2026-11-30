import { Button } from "@ui-sdk/react/button";
import { runRefresh, type Status } from "../lib/api.ts";
import { formatDayAhead, formatNumber, formatRelative, formatTime } from "../lib/format.ts";
import { useLang } from "../lib/i18n.tsx";
import { useAct } from "./actions.ts";
import { GlassIconButton } from "./glass.tsx";
import { Icon } from "./icons.tsx";

export type RefreshState =
  | { kind: "running"; done: number; total: number }
  | { kind: "never"; next: Date | null }
  | { kind: "checked"; at: Date; ok: boolean; next: Date | null };

export function refreshState(status: Status): RefreshState {
  const run = status.refresh;
  if (run && !run.finished) return { kind: "running", done: run.sources.filter((s) => s.state === "done").length, total: run.sources.length };
  const next = status.nextRun ? new Date(status.nextRun) : null;
  return status.lastRun ? { kind: "checked", at: new Date(status.lastRun.at), ok: status.lastRun.ok, next } : { kind: "never", next };
}

// The last and next check as words. Each fact is its own element, so a narrow screen wraps between facts.
export function RefreshStatus({ status, className = "" }: { status: Status | null; className?: string }) {
  const { t, lang } = useLang();
  if (!status) return null;
  const state = refreshState(status);
  const now = new Date();

  const lead =
    state.kind === "running"
      ? state.total > 1
        ? t("status.progress").replace("{done}", formatNumber(state.done, lang)).replace("{total}", formatNumber(state.total, lang))
        : t("status.running")
      : state.kind === "checked"
        ? t("status.checked").replace("{when}", formatRelative(state.at, now, lang))
        : t("status.never");
  const failed = state.kind === "checked" && !state.ok;
  const next = state.kind !== "running" && !failed ? state.next : null;
  const day = next && formatDayAhead(next, now, lang);

  return (
    <p data-row data-slot="refresh-status" className={`flex-wrap gap-x-3 text-meta text-text-muted ${className}`}>
      <span className="font-medium whitespace-nowrap text-text">{lead}</span>
      {failed && <span className="font-medium whitespace-nowrap text-danger-text">{t("status.problem")}</span>}
      {next && (
        <span className="whitespace-nowrap">
          {(day ? t("status.nextLater").replace("{day}", day) : t("status.nextToday")).replace("{time}", formatTime(next, lang))}
        </span>
      )}
    </p>
  );
}

const LOOKS = {
  primary: "min-h-13 bg-accent-solid px-6 text-on-accent hover:bg-accent-hover md:min-h-12",
  // In the bar: a quiet capsule on the lens tint, which drops to its icon where the bar has no room for words.
  bar: "min-h-12 min-w-12 bg-lens px-3 text-text shadow-lens hover:bg-surface-raised xl:ps-4 xl:pe-5",
};

// One refresh control per layout, always in the same place: in the bar from md up, a glass button beside the title
// on a phone. A first check that has never run is also the Inbox's own next step, so that screen offers it filled.
export function RefreshButton({ look }: { look: keyof typeof LOOKS | "glass" }) {
  const { t } = useLang();
  const act = useAct();
  if (look === "glass") {
    return (
      <GlassIconButton label={t("inbox.refresh")} pending={t("action.pending")} onClick={() => act(runRefresh)}>
        <Icon name="refresh" />
      </GlassIconButton>
    );
  }
  return (
    <Button
      onClick={() => act(runRefresh)}
      pendingAnnouncement={t("action.pending")}
      className={`inline-flex items-center justify-center gap-2 rounded-full text-body font-semibold whitespace-nowrap transition-[scale,background-color] duration-(--dur-press) ease-out active:scale-(--press-scale) data-pending:opacity-70 motion-reduce:active:scale-100 ${LOOKS[look]}`}
    >
      <Icon name="refresh" size={20} />
      <span className={look === "bar" ? "max-xl:sr-only" : ""}>{t("inbox.refresh")}</span>
    </Button>
  );
}
