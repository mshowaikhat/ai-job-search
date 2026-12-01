import type { MouseEvent, ReactNode } from "react";
import type { Status } from "../lib/api.ts";
import { useLang } from "../lib/i18n.tsx";
import type { ScreenId } from "../screens.ts";
import { OUTLINE, PRIMARY } from "./actions.ts";
import { CompaniesBody } from "./Companies.tsx";
import { InboxList, SkeletonJobs } from "./Inbox.tsx";
import { LessBody } from "./Less.tsx";
import { NoiseArt } from "./NoiseArt.tsx";
import { hasNoSources, isRunning, lastCheckMissed, RefreshButton } from "./Refresh.tsx";
import { SettingsBody } from "./Settings.tsx";
import { Loading, Unreachable } from "./states.tsx";
import { TrackerBody } from "./Tracker.tsx";

export type Go = (event: MouseEvent<HTMLAnchorElement>, to: string) => void;
// What the shell knows from the server: the status once it answers, or that it is still asking, or that it failed.
export type Loaded = { status: Status | null; pending: boolean; failed: boolean; retry: () => unknown };
type Props = Loaded & { go: Go };
export function ScreenBody({ id, ...props }: Props & { id: ScreenId }) {
  switch (id) {
    case "inbox":
      return <InboxBody {...props} />;
    case "tracker":
      return <TrackerBody go={props.go} />;
    case "companies":
      // The backdrop is the screen's in every state; it keeps to the open space around whatever the state draws.
      return (
        <>
          <NoiseArt />
          <CompaniesBody status={props.status} />
        </>
      );
    case "less":
      return <LessBody {...props} />;
    case "settings":
      return <SettingsBody status={props.status} />;
  }
}

function InboxBody({ status, pending, failed, retry, go }: Props) {
  const { t } = useLang();
  if (failed) return <Unreachable title={t("state.failed.inbox")} retry={retry} />;
  if (pending) return <Loading shape={<SkeletonJobs />} />;
  const follow = (label: string, look = PRIMARY) => (
    <a href="/companies" data-row={look === OUTLINE ? "" : undefined} onClick={(e) => go(e, "/companies")} className={look}>
      {label}
    </a>
  );
  if (hasNoSources(status)) return <NoJobs slot="inbox-no-sources" line={t("inbox.none.sources")}>{follow(t("inbox.noSources.action"))}</NoJobs>;
  // With no jobs the Inbox is one line saying what that means and the one next step, in the same place whatever the
  // reason (taste review: a blank job pane beside an empty list, and "New jobs appear here." with nothing to do).
  // While a check runs the bar's button counts the companies, so the line says only what this check found so far, and
  // its step is an outlined button: the check is the thing under way, so following more is the quieter of the two, but
  // still a button like every empty state's next step (DESIGN §5; taste review: bare bold words read as no action).
  // Before the first check, checking is the next step. After a check that could not read some companies, checking
  // again is: the bar's button already says the failure in red, so the line says what it means and the page owns the
  // one Check all again. After one that read them all, an empty Inbox means the net is too small.
  const missed = lastCheckMissed(status);
  const empty = isRunning(status) ? (
    <NoJobs slot="inbox-checking" line={t("inbox.none.checking")}>{follow(t("inbox.empty.more"), OUTLINE)}</NoJobs>
  ) : missed ? (
    <NoJobs slot="inbox-missed" line={t(`inbox.missed.${missed}`)} error>
      <RefreshButton label={t("refresh.again")} />
    </NoJobs>
  ) : status !== null && !status.lastRun ? (
    <NoJobs slot="inbox-first" line={t("inbox.none.first")}>
      <RefreshButton />
    </NoJobs>
  ) : (
    <NoJobs slot="inbox-empty" line={t("inbox.none.checked")}>{follow(t("inbox.empty.more"))}</NoJobs>
  );
  return status ? <InboxList status={status} empty={empty} /> : empty;
}

// An Inbox with no jobs to show: its one muted line, then its next step, at the list's start edge.
function NoJobs({ slot, line, error = false, children }: { slot: string; line: string; error?: boolean; children: ReactNode }) {
  return (
    <section aria-label={line} data-slot={slot} data-state={error ? "error" : undefined} className="flex w-full max-w-140 flex-col items-start gap-4 px-1">
      <p data-slot="no-jobs-line" className="text-pretty text-text-muted">
        {line}
      </p>
      {children}
    </section>
  );
}
