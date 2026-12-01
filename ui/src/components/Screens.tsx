import type { MouseEvent } from "react";
import { GlassTabs } from "@/components/liquid-glass/glass-tabs";
import type { Status } from "../lib/api.ts";
import { dayAhead, formatDate, formatTime, type Lang } from "../lib/format.ts";
import { useLang } from "../lib/i18n.tsx";
import type { MessageKey } from "../messages/en.ts";
import type { ScreenId } from "../screens.ts";
import { PRIMARY } from "./actions.ts";
import { CompaniesBody } from "./Companies.tsx";
import { InboxList, SkeletonJobs } from "./Inbox.tsx";
import { hasNoSources, isRunning, lastCheckMissed, RefreshButton } from "./Refresh.tsx";
import { Empty, GROUP, Loading, Unreachable } from "./states.tsx";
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

// Each name is written in its own language, so it reads the same whichever language the page is in.
const ENDONYMS: Record<Lang, string> = { en: "English", ar: "العربية" };
const LANGUAGES = (["en", "ar"] as const).map((value) => ({ value, label: <span lang={value}>{ENDONYMS[value]}</span> }));

// GlassTabs sizes its items for dense UIs, sets them semibold (DESIGN keeps semibold for two things), greys its labels below 4.5:1 on the fill and adds its own focus ring;
// these give 44px targets that grow with the text, body-size text, role-token colours and the app's focus outline.
const TABS =
  "!bg-fill max-w-full [&_[role=radio]]:!h-auto [&_[role=radio]]:min-h-10 [&_[role=radio]]:min-w-0 [&_[role=radio]]:!px-4.5 [&_[role=radio]]:!text-body [&_[role=radio]]:!font-medium [&_[role=radio]]:!whitespace-normal [&_[role=radio]]:focus-visible:!ring-0 [&_[aria-checked=false]]:!text-text-muted [&_[aria-checked=true]]:!text-text";

// When the scheduled check runs next, naming its day ("Next: Today 12:26 pm", "Tomorrow", else the date), so a time is
// never read as today when it is tomorrow; null while the server has not said.
function nextCheck(status: Status | null, t: (key: MessageKey) => string, lang: Lang, now = new Date()): string | null {
  if (!status) return null;
  if (!status.nextRun) return t("status.noSchedule");
  const next = new Date(status.nextRun);
  const when = dayAhead(next, now);
  const day = when === "later" ? formatDate(next, lang, now) : t(`status.${when}`);
  return t("status.next").replace("{day}", day).replace("{time}", formatTime(next, lang));
}

// Settings as an inset list: each row a 56px line with its label at the start and its control at the end. The schedule
// lives here only (DESIGN: the schedule is secondary): the task needs the PC on and the user signed in, so the app
// says when it is due and what it depends on, and never promises the time in the bar.
function SettingsBody({ status }: { status: Status | null }) {
  const { t, lang, setLang } = useLang();
  const next = nextCheck(status, t, lang);
  return (
    <ul data-slot="settings" className={`${GROUP} max-w-190`}>
      <li data-row data-slot="checks" className="flex min-h-14 flex-col gap-1 border-b border-border px-4 py-3.5">
        <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
          <span className="text-body">{t("settings.checks")}</span>
          {next && (
            <span data-fact="next" className="text-body text-text-muted tabular-nums">
              {next}
            </span>
          )}
        </div>
        <p className="max-w-[65ch] text-meta text-pretty text-text-muted">{t("settings.checksNote")}</p>
      </li>
      <li data-row data-slot="language" className="flex min-h-14 flex-wrap items-center justify-between gap-3 py-1.5 ps-4 pe-1.5">
        <span className="text-body">{t("settings.language")}</span>
        <GlassTabs
          aria-label={t("settings.language")}
          value={lang}
          onValueChange={setLang}
          options={LANGUAGES}
          size="lg"
          highlightClassName="bg-lens shadow-lens forced-colors:outline-2 forced-colors:outline-[Highlight]"
          className={TABS}
        />
      </li>
    </ul>
  );
}
