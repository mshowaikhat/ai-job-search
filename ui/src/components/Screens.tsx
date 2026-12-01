import type { MouseEvent } from "react";
import { GlassTabs } from "@/components/liquid-glass/glass-tabs";
import type { Status } from "../lib/api.ts";
import { formatDayAhead, formatTime, type Lang } from "../lib/format.ts";
import { useLang } from "../lib/i18n.tsx";
import type { MessageKey } from "../messages/en.ts";
import type { ScreenId } from "../screens.ts";
import { PRIMARY } from "./actions.ts";
import { CompaniesBody } from "./Companies.tsx";
import { InboxList, SkeletonJobRows, SkeletonJobs } from "./Inbox.tsx";
import { hasNoSources, isRunning, RefreshButton } from "./Refresh.tsx";
import { Empty, GROUP, Loading, Unreachable } from "./states.tsx";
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
  // While a check runs, nothing new may still be on its way, so the Inbox says it is looking. Before the first check,
  // checking is the next step. After one, an empty Inbox means the net is too small.
  // Rows with no words yet sit under the line, so the Inbox reads as filling up rather than empty.
  const empty = isRunning(status) ? (
    <div data-slot="inbox-checking" className="flex flex-col gap-8">
      <Empty title={t("inbox.checking.title")} body={t("inbox.checking.body")} />
      <div className="w-full max-w-190">
        <SkeletonJobRows />
      </div>
    </div>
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
  "!bg-fill max-w-full [&_[role=radio]]:!h-auto [&_[role=radio]]:min-h-11 [&_[role=radio]]:min-w-0 [&_[role=radio]]:!px-4.5 [&_[role=radio]]:!text-body [&_[role=radio]]:!font-medium [&_[role=radio]]:!whitespace-normal [&_[role=radio]]:focus-visible:!ring-0 [&_[aria-checked=false]]:!text-text-muted [&_[aria-checked=true]]:!text-text";

// When the scheduled check runs next, as words; null while the server has not said.
function nextCheck(status: Status | null, t: (key: MessageKey) => string, lang: Lang): string | null {
  if (!status) return null;
  if (!status.nextRun) return t("status.noSchedule");
  const next = new Date(status.nextRun);
  const day = formatDayAhead(next, new Date(), lang);
  return (day ? t("status.nextLater").replace("{day}", day) : t("status.nextToday")).replace("{time}", formatTime(next, lang));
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
