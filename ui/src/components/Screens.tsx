import { useState, type FormEvent, type MouseEvent, type ReactNode } from "react";
import { Button } from "@ui-sdk/react/button";
import { Dialog, DialogBackdrop, DialogClose, DialogContent, DialogTitle, DialogTrigger } from "@ui-sdk/react/dialog";
import { Field, FieldLabel } from "@ui-sdk/react/field";
import { Input } from "@ui-sdk/react/input";
import { GlassTabs } from "@/components/liquid-glass/glass-tabs";
import { addCompany, runRefresh, suggestCompanies, type CompanySuggestion, type Status } from "../lib/api.ts";
import { formatRelative, type Lang } from "../lib/format.ts";
import { useLang } from "../lib/i18n.tsx";
import type { ScreenId } from "../screens.ts";
import { PRIMARY, SECONDARY, useAct } from "./actions.ts";
import { Icon, type IconName } from "./icons.tsx";

export type Go = (event: MouseEvent<HTMLAnchorElement>, to: string) => void;
type Props = { status: Status | null; go: Go };

export function ScreenBody({ id, ...props }: Props & { id: ScreenId }) {
  switch (id) {
    case "inbox":
      return <InboxEmpty {...props} />;
    case "tracker":
      return <TrackerEmpty {...props} />;
    case "companies":
      return <CompaniesEmpty />;
    case "less":
      return <LessEmpty />;
    case "settings":
      return <SettingsBody />;
  }
}

function Empty({ icon, title, body, children }: { icon: IconName; title: string; body: string; children?: ReactNode }) {
  return (
    <section
      aria-labelledby="empty-title"
      className="mx-auto mt-2 flex w-full max-w-xl flex-col items-center gap-2 rounded-section border border-glass-edge bg-surface px-8 py-12 text-center shadow-card md:mt-14"
    >
      <span className="mb-3 flex text-accent-solid">
        <Icon name={icon} size={44} />
      </span>
      <h2 id="empty-title" className="text-xl font-semibold text-balance">
        {title}
      </h2>
      <p className="text-lg leading-(--lh-body) text-text-muted text-balance">{body}</p>
      {children}
    </section>
  );
}

const ACTIONS = "mt-4 flex flex-wrap justify-center gap-2";

export function hasNoSources(status: Status | null): boolean {
  return status !== null && status.followedCompanies === 0 && !status.linkedin;
}

function InboxEmpty({ status, go }: Props) {
  const { t, lang } = useLang();
  const act = useAct();
  if (hasNoSources(status)) {
    return (
      <Empty icon="inbox" title={t("inbox.noSources.title")} body={t("inbox.noSources.body")}>
        <div className={ACTIONS}>
          <a href="/companies" onClick={(e) => go(e, "/companies")} className={PRIMARY}>
            {t("inbox.noSources.action")}
          </a>
        </div>
      </Empty>
    );
  }
  return (
    <Empty icon="inbox" title={t("inbox.empty.title")} body={t("inbox.empty.body")}>
      <div className={ACTIONS}>
        <Button onClick={() => act(runRefresh)} pendingAnnouncement={t("action.pending")} className={PRIMARY}>
          {t("inbox.check")}
        </Button>
      </div>
      {status?.lastRun && <p className="mt-2 text-sm text-text-muted">{lastRunLine(status.lastRun.at, t("inbox.lastRun"), lang)}</p>}
    </Empty>
  );
}

function lastRunLine(at: string, template: string, lang: Lang) {
  return template.replace("{when}", formatRelative(new Date(at), new Date(), lang));
}

function TrackerEmpty({ go }: Props) {
  const { t } = useLang();
  return (
    <Empty icon="tracker" title={t("tracker.empty.title")} body={t("tracker.empty.body")}>
      <div className={ACTIONS}>
        <a href="/" onClick={(e) => go(e, "/")} className={PRIMARY}>
          {t("tracker.empty.action")}
        </a>
      </div>
    </Empty>
  );
}

function CompaniesEmpty() {
  const { t } = useLang();
  const act = useAct();
  const [suggestions, setSuggestions] = useState<CompanySuggestion[]>([]);

  const onSuggest = async () => {
    const result = await act(suggestCompanies);
    if (result) setSuggestions(result.value);
  };

  return (
    <Empty icon="companies" title={t("companies.empty.title")} body={t("companies.empty.body")}>
      <div className={ACTIONS}>
        <Button onClick={onSuggest} pendingAnnouncement={t("action.pending")} className={PRIMARY}>
          {t("companies.suggest")}
        </Button>
        <AddCompany />
      </div>
      <ul aria-live="polite" data-slot="suggestions" className="flex w-full flex-col gap-2">
        {suggestions.map((s) => (
          <li key={s.careersUrl} dir="auto" className="text-start font-medium">
            <bdi>{s.name}</bdi>
          </li>
        ))}
      </ul>
    </Empty>
  );
}

function AddCompany() {
  const { t } = useLang();
  const act = useAct();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");

  const onSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const value = name.trim();
    if (!value || !(await act(() => addCompany(value)))) return;
    setName("");
    setOpen(false);
  };

  return (
    <Dialog open={open} onOpenChange={setOpen} presentation="auto">
      <DialogTrigger className={SECONDARY}>{t("companies.add")}</DialogTrigger>
      <DialogBackdrop className="dialog-backdrop" />
      <DialogContent
        data-surface="sheet"
        className="dialog-sheet glass flex max-h-[calc(100dvh-2rem)] flex-col rounded-panel text-start text-text data-[presentation=dialog]:w-[min(30rem,calc(100vw-2rem))]"
      >
        <span aria-hidden="true" className="mx-auto mt-2 hidden h-1.5 w-9 shrink-0 rounded-full bg-border-strong in-data-[presentation=sheet]:block" />
        <div className="min-h-0 flex-1 overflow-y-auto px-6 pb-[max(1.5rem,env(safe-area-inset-bottom))]">
          <div data-surface="sheet" data-progressive="sheet" aria-hidden="true" className="progressive-sheet pointer-events-none sticky top-0 z-1 -mx-6 -mb-6 h-6" />
          <form onSubmit={onSubmit} className="flex flex-col gap-5 pt-6 in-data-[presentation=sheet]:pt-3">
            <DialogTitle className="text-xl font-semibold">{t("companies.add")}</DialogTitle>
            <Field className="flex flex-col gap-2">
              <FieldLabel className="text-base font-medium text-text-muted">{t("companies.add.label")}</FieldLabel>
              <Input
                required
                dir="auto"
                autoComplete="off"
                value={name}
                onValueChange={setName}
                className="min-h-13 w-full rounded-item border border-border-strong bg-surface px-4 text-base"
              />
            </Field>
            <div className="flex flex-wrap justify-end gap-2">
              <DialogClose className={SECONDARY}>{t("companies.add.cancel")}</DialogClose>
              <Button type="submit" pendingAnnouncement={t("action.pending")} className={PRIMARY}>
                {t("companies.add.submit")}
              </Button>
            </div>
          </form>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function LessEmpty() {
  const { t } = useLang();
  return <Empty icon="less" title={t("less.empty.title")} body={t("less.empty.body")} />;
}

// Each name is written in its own language, so it reads the same whichever language the page is in.
const ENDONYMS: Record<Lang, string> = { en: "English", ar: "العربية" };
const LANGUAGES = (["en", "ar"] as const).map((value) => ({ value, label: <span lang={value}>{ENDONYMS[value]}</span> }));

// GlassTabs sizes its items for dense UIs, greys its labels below 4.5:1 on the fill and adds its own focus ring;
// these give 48px targets that grow with the text, body-size text, role-token colours and the app's focus outline.
const TABS =
  "!bg-fill max-w-full [&_[role=radio]]:!h-auto [&_[role=radio]]:min-h-12 [&_[role=radio]]:min-w-0 [&_[role=radio]]:!px-5 [&_[role=radio]]:!text-base [&_[role=radio]]:!whitespace-normal [&_[role=radio]]:focus-visible:!ring-0 [&_[aria-checked=false]]:!text-text-muted [&_[aria-checked=true]]:!text-text";

function SettingsBody() {
  const { t, lang, setLang } = useLang();
  return (
    <section className="w-full max-w-2xl rounded-section border border-glass-edge bg-surface p-2 shadow-card">
      <div data-row className="flex min-h-15 flex-wrap items-center justify-between gap-3 ps-4">
        <span className="text-base font-semibold">
          {t("settings.language")}
        </span>
        <GlassTabs
          aria-label={t("settings.language")}
          value={lang}
          onValueChange={setLang}
          options={LANGUAGES}
          size="lg"
          highlightClassName="bg-selected shadow-pill forced-colors:outline-2 forced-colors:outline-[Highlight]"
          className={TABS}
        />
      </div>
    </section>
  );
}
