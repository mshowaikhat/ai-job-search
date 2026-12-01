import type { MouseEvent } from "react";
import type { Status } from "../lib/api.ts";
import { useLang } from "../lib/i18n.tsx";
import type { ScreenId } from "../screens.ts";
import { PRIMARY } from "./actions.ts";
import { CompaniesBody } from "./Companies.tsx";
import { InboxList, SkeletonJobs } from "./Inbox.tsx";
import { hasNoSources, isRunning, lastCheckMissed, RefreshButton } from "./Refresh.tsx";
import { SettingsBody } from "./Settings.tsx";
import { Empty, Loading, Unreachable } from "./states.tsx";
import { TrackerBody } from "./Tracker.tsx";

export type Go = (event: MouseEvent<HTMLAnchorElement>, to: string) => void;
// What the shell knows from the server: the status once it answers, or that it is still asking, or that it failed.
export type Loaded = { status: Status | null; pending: boolean; failed: boolean; retry: () => unknown };
type Props = Loaded & { go: Go };
// The checking line in one pane (the ONE_PANE width in Inbox.tsx): the bar's source list opens over the end of the
// page, so the line keeps to the room at the start beside it and wraps there (taste review: the list covered it). The
// list is 24rem wide and opens from the bar's Refresh, whose end sits about 5.5rem in from the window's end: 29rem in
// all, less the page's own 1.5rem inset, plus a 1rem gap.
const CHECKING_LINE = "max-[64rem]:max-w-[calc(100%-29rem)]";

export function ScreenBody({ id, ...props }: Props & { id: ScreenId }) {
  switch (id) {
    case "inbox":
      return <InboxBody {...props} />;
    case "tracker":
      return <TrackerBody go={props.go} />;
    case "companies":
      return <CompaniesBody status={props.status} />;
    case "less":
      return <LessEmpty {...props} />;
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
  // job frame the jobs will fill (the bar's button already counts the companies). In one pane the open source list
  // covers the bar's end of the page, so there the line wraps short of it (CHECKING_LINE). Before
  // the first check, checking is the next step. After a check that could not read some companies, checking again is;
  // after one that read them all, an empty Inbox means the net is too small.
  const missed = lastCheckMissed(status);
  const empty = isRunning(status) ? (
    <div data-slot="inbox-checking">
      <SkeletonJobs line={<p data-slot="checking-line" className={`flex min-h-10 items-center px-1 text-body text-text-muted ${CHECKING_LINE}`}>{t("inbox.checking.body")}</p>} />
    </div>
  ) : missed ? (
    <Empty title={t(`inbox.missed.${missed}`)} body={t("inbox.missed.body")} failed>
      <RefreshButton label={t("refresh.again")} />
    </Empty>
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

function LessEmpty({ go }: Props) {
  const { t } = useLang();
  return (
    <Empty title={t("less.empty.title")} body={t("less.empty.body")}>
      <a href="/" onClick={(e) => go(e, "/")} className={PRIMARY}>
        {t("less.empty.action")}
      </a>
    </Empty>
  );
}
