import type { MouseEvent } from "react";
import { GlassTabs } from "@/components/liquid-glass/glass-tabs";
import type { Status } from "../lib/api.ts";
import type { Lang } from "../lib/format.ts";
import { useLang } from "../lib/i18n.tsx";
import type { ScreenId } from "../screens.ts";
import { PRIMARY } from "./actions.ts";
import { CompaniesBody } from "./Companies.tsx";
import { InboxList, SkeletonJobs } from "./Inbox.tsx";
import { hasNoSources, isRunning, RefreshButton } from "./Refresh.tsx";
import { Empty, GROUP, Loading, Unreachable } from "./states.tsx";

export type Go = (event: MouseEvent<HTMLAnchorElement>, to: string) => void;
// What the shell knows from the server: the status once it answers, or that it is still asking, or that it failed.
export type Loaded = { status: Status | null; pending: boolean; failed: boolean; retry: () => unknown };
type Props = Loaded & { go: Go };

export function ScreenBody({ id, ...props }: Props & { id: ScreenId }) {
  switch (id) {
    case "inbox":
      return <InboxBody {...props} />;
    case "tracker":
      return <TrackerEmpty {...props} />;
    case "companies":
      return <CompaniesBody status={props.status} />;
    case "less":
      return <LessEmpty {...props} />;
    case "settings":
      return <SettingsBody />;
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
  const empty = isRunning(status) ? (
    <Empty title={t("inbox.checking.title")} body={t("inbox.checking.body")} />
  ) : (
    <Empty title={t("inbox.empty.title")} body={t("inbox.empty.body")}>
      {status !== null && !status.lastRun ? (
        <RefreshButton look="primary" />
      ) : (
        <a href="/companies" onClick={(e) => go(e, "/companies")} className={PRIMARY}>
          {t("inbox.empty.more")}
        </a>
      )}
    </Empty>
  );
  return status ? <InboxList status={status} empty={empty} /> : empty;
}

function TrackerEmpty({ go }: Props) {
  const { t } = useLang();
  return (
    <Empty title={t("tracker.empty.title")} body={t("tracker.empty.body")}>
      <a href="/" onClick={(e) => go(e, "/")} className={PRIMARY}>
        {t("tracker.empty.action")}
      </a>
    </Empty>
  );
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

// GlassTabs sizes its items for dense UIs, greys its labels below 4.5:1 on the fill and adds its own focus ring;
// these give 44px targets that grow with the text, body-size text, role-token colours and the app's focus outline.
const TABS =
  "!bg-fill max-w-full [&_[role=radio]]:!h-auto [&_[role=radio]]:min-h-11 [&_[role=radio]]:min-w-0 [&_[role=radio]]:!px-4.5 [&_[role=radio]]:!text-body [&_[role=radio]]:!whitespace-normal [&_[role=radio]]:focus-visible:!ring-0 [&_[aria-checked=false]]:!text-text-muted [&_[aria-checked=true]]:!text-text";

// Settings as an inset list: each row a 56px line with its label at the start and its control at the end.
function SettingsBody() {
  const { t, lang, setLang } = useLang();
  return (
    <ul data-slot="settings" className={`${GROUP} max-w-190`}>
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
