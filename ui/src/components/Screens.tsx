import type { MouseEvent } from "react";
import type { Status } from "../lib/api.ts";
import { useLang } from "../lib/i18n.tsx";
import type { ScreenId } from "../screens.ts";
import { PRIMARY } from "./actions.ts";
import { CompaniesBody } from "./Companies.tsx";
import { InboxList, SkeletonJobs } from "./Inbox.tsx";
import { LessBody } from "./Less.tsx";
import { hasNoSources, isRunning, lastCheckMissed, RefreshButton } from "./Refresh.tsx";
import { SettingsBody } from "./Settings.tsx";
import { Empty, Loading, Unreachable } from "./states.tsx";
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
      return <CompaniesBody status={props.status} />;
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
  if (hasNoSources(status)) {
    return (
      <Empty title={t("inbox.noSources.title")} body={t("inbox.noSources.body")}>
        <a href="/companies" onClick={(e) => go(e, "/companies")} className={PRIMARY}>
          {t("inbox.noSources.action")}
        </a>
      </Empty>
    );
  }
  // While a check runs, nothing new may still be on its way, so the Inbox says it is looking: one line, in the list and
  // job frame the jobs will fill (the bar's button already counts the companies), across the list's whole width. Before
  // the first check, checking is the next step. After a check that could not read some companies, checking again is:
  // the bar's button already says the failure in red, so the page says what it means in one muted line and owns the
  // one Check all again. After one that read them all, an empty Inbox means the net is too small.
  const missed = lastCheckMissed(status);
  const empty = isRunning(status) ? (
    <div data-slot="inbox-checking">
      <SkeletonJobs line={<p data-slot="checking-line" className="flex min-h-10 items-center px-1 text-body text-text-muted">{t("inbox.checking.body")}</p>} />
    </div>
  ) : missed ? (
    <section aria-label={t(`inbox.missed.${missed}`)} data-state="error" data-slot="inbox-missed" className="flex w-full max-w-140 flex-col items-start gap-5 px-1">
      <p className="text-pretty text-text-muted">{t(`inbox.missed.${missed}`)}</p>
      <RefreshButton label={t("refresh.again")} />
    </section>
  ) : (
    <Empty title={t("inbox.empty.title")} body={t("inbox.empty.body")}>
      {status !== null && !status.lastRun ? (
        <RefreshButton />
      ) : (
        <a href="/companies" onClick={(e) => go(e, "/companies")} className={PRIMARY}>
          {t("inbox.empty.more")}
        </a>
      )}
    </Empty>
  );
  return status ? <InboxList status={status} empty={empty} /> : empty;
}
