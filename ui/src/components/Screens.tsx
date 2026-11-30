import { useId, useState, type FormEvent, type MouseEvent, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@ui-sdk/react/button";
import { Dialog, DialogBackdrop, DialogClose, DialogContent, DialogTitle, DialogTrigger } from "@ui-sdk/react/dialog";
import { Field, FieldLabel } from "@ui-sdk/react/field";
import { Input } from "@ui-sdk/react/input";
import { GlassTabs } from "@/components/liquid-glass/glass-tabs";
import { addCompany, COMPANIES_KEY, getCompanies, suggestCompanies, type CompanySuggestion, type Followed, type Status } from "../lib/api.ts";
import { formatNumber, type Lang } from "../lib/format.ts";
import { useLang } from "../lib/i18n.tsx";
import type { ScreenId } from "../screens.ts";
import { BAR, PRIMARY, ROUND, TINTED, toaster, useAct } from "./actions.ts";
import { GlassIconButton } from "./glass.tsx";
import { Icon } from "./icons.tsx";
import { RefreshButton } from "./Refresh.tsx";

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
      return <CompaniesBody />;
    case "less":
      return <LessEmpty {...props} />;
    case "settings":
      return <SettingsBody />;
  }
}

// Every screen's content keeps to this column, so a title, a list and an empty screen share one leading edge.
const COLUMN = "w-full max-w-170";
// A solid inset list: one surface per group, hairlines between rows, a modest corner.
const GROUP = "overflow-hidden rounded-group border border-border bg-surface";
const LABEL = "px-1 text-meta font-semibold text-text-muted";

// What an empty screen says and offers, written on the page itself rather than boxed in a card: what this place is,
// then its next step as a button. Space groups it; the list surface arrives with the first row.
function Empty({ title, body, children }: { title: string; body: string; children: ReactNode }) {
  return (
    <section aria-labelledby="empty-title" className={`${COLUMN} flex flex-col gap-5 px-1`}>
      <div className="flex max-w-120 flex-col gap-1">
        <h2 id="empty-title" className="text-section font-semibold text-balance">
          {title}
        </h2>
        <p className="text-pretty text-text-muted">{body}</p>
      </div>
      <div className="flex flex-wrap items-center gap-3">{children}</div>
    </section>
  );
}

// Until the server answers, a screen says only that, rather than showing an empty state that may be untrue.
function Loading() {
  const { t } = useLang();
  return (
    <p role="status" className={`${COLUMN} late-appear px-1 text-text-muted`}>
      {t("state.loading")}
    </p>
  );
}

function Unreachable({ retry }: { retry: () => unknown }) {
  const { t } = useLang();
  return (
    <Empty title={t("state.offline.title")} body={t("api.offline")}>
      <Button onClick={async () => void (await retry())} pendingAnnouncement={t("action.pending")} className={PRIMARY}>
        {t("state.retry")}
      </Button>
    </Empty>
  );
}

export function hasNoSources(status: Status | null): boolean {
  return status !== null && status.followedCompanies === 0 && !status.linkedin;
}

function InboxBody({ status, pending, failed, retry, go }: Props) {
  const { t } = useLang();
  if (failed) return <Unreachable retry={retry} />;
  if (pending) return <Loading />;
  if (hasNoSources(status)) {
    return (
      <Empty title={t("inbox.noSources.title")} body={t("inbox.noSources.body")}>
        <a href="/companies" onClick={(e) => go(e, "/companies")} className={PRIMARY}>
          {t("inbox.noSources.action")}
        </a>
      </Empty>
    );
  }
  // Before the first check, checking is the next step. After one, an empty Inbox means the net is too small.
  return (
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

// The companies themselves, then a way to find more. Adding one by name is the screen's action in the bar.
function CompaniesBody() {
  const { t } = useLang();
  const act = useAct();
  const companies = useQuery({ queryKey: COMPANIES_KEY, queryFn: getCompanies });
  const queries = useQueryClient();
  const [suggestions, setSuggestions] = useState<CompanySuggestion[]>([]);
  const [followed, setFollowed] = useState<readonly string[]>([]);

  if (companies.isError) return <Unreachable retry={() => companies.refetch()} />;
  if (companies.isPending) return <Loading />;

  const onSuggest = async () => {
    const result = await act(suggestCompanies);
    if (!result) return;
    setSuggestions(result.value);
    if (result.value.length === 0) toaster(t("companies.suggest.none"));
  };

  const onFollow = async (s: CompanySuggestion) => {
    const result = await act(() => addCompany(s.careersUrl ?? s.name, s.name));
    if (!result) return;
    setFollowed((names) => [...names, s.name]);
    void queries.invalidateQueries();
    toaster(t("companies.added").replace("{name}", result.value.name));
  };

  const suggest = (
    <Button onClick={onSuggest} pendingAnnouncement={t("action.pending")} className={PRIMARY}>
      {t("companies.suggest")}
    </Button>
  );

  return (
    <>
      {companies.data.length === 0 ? (
        <Empty title={t("companies.empty.title")} body={t("companies.empty.body")}>
          {suggest}
        </Empty>
      ) : (
        <section aria-labelledby="following-title" className={`${COLUMN} flex flex-col gap-3`}>
          <h2 id="following-title" className={LABEL}>
            {t("companies.followingTitle")}
          </h2>
          <ul className={GROUP}>
            {companies.data.map((c) => (
              <CompanyRow key={c.careersUrl} company={c} />
            ))}
          </ul>
          {suggestions.length === 0 && <div className="pt-5">{suggest}</div>}
        </section>
      )}
      {/* The list is on the page before it has rows, so a screen reader hears them arrive. */}
      <section aria-labelledby={suggestions.length ? "suggested-title" : undefined} className={`${COLUMN} flex flex-col gap-3`}>
        {suggestions.length > 0 && (
          <h2 id="suggested-title" className={LABEL}>
            {t("companies.suggested")}
          </h2>
        )}
        <ul aria-live="polite" data-slot="suggestions" className={suggestions.length ? GROUP : ""}>
          {suggestions.map((s) => (
            <SuggestionRow key={s.name} suggestion={s} followed={followed.includes(s.name)} onFollow={() => onFollow(s)} />
          ))}
        </ul>
      </section>
    </>
  );
}

// A company's first letter on a quiet tile, in place of a logo the app does not have.
function Monogram({ name }: { name: string }) {
  return (
    <span aria-hidden="true" className="flex size-11 shrink-0 items-center justify-center rounded-tile bg-fill text-row font-semibold">
      {[...name][0]}
    </span>
  );
}

const ROW = "flex min-h-18 items-center gap-3.5 border-border px-4 py-3 not-last:border-b";

function CompanyRow({ company: c }: { company: Followed }) {
  return (
    <li data-row className={ROW}>
      <Monogram name={c.name} />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-row leading-(--lh-name) font-semibold break-words">
          <bdi>{c.name}</bdi>
        </span>
        <span dir="ltr" className="truncate text-start text-meta text-text-muted">
          {URL.canParse(c.careersUrl) ? new URL(c.careersUrl).host : c.careersUrl}
        </span>
      </span>
    </li>
  );
}

function SuggestionRow({ suggestion: s, followed, onFollow }: { suggestion: CompanySuggestion; followed: boolean; onFollow: () => Promise<void> }) {
  const { t, lang } = useLang();
  const id = useId();
  return (
    <li data-row className={ROW}>
      <Monogram name={s.name} />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span id={`${id}-name`} className="text-row leading-(--lh-name) font-semibold break-words">
          <bdi>{s.name}</bdi>
        </span>
        <span className="flex flex-wrap gap-x-3 text-meta text-text-muted tabular-nums">
          <span>{t("companies.suggestion.open").replace("{n}", formatNumber(s.open, lang))}</span>
          <span>{t("companies.suggestion.matches").replace("{n}", formatNumber(s.matches, lang))}</span>
        </span>
      </span>
      {/* Once followed the button stays, unavailable, so the keyboard focus that pressed it has somewhere to rest. */}
      <Button
        id={`${id}-follow`}
        aria-labelledby={`${id}-follow ${id}-name`}
        onClick={onFollow}
        disabled={followed}
        focusableWhenDisabled
        pendingAnnouncement={t("action.pending")}
        className={`${TINTED} data-disabled:bg-transparent data-disabled:px-2 data-disabled:text-save-text`}
      >
        {followed && <Icon name="check" size={18} />}
        {t(followed ? "companies.follow.done" : "companies.follow")}
      </Button>
    </li>
  );
}

// Companies' action: a labelled button in the bar on wide screens, a round glass + beside the title on a phone.
export function AddCompany({ look }: { look: "bar" | "glass" }) {
  const { t } = useLang();
  const act = useAct();
  const queries = useQueryClient();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");

  const onSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const value = name.trim();
    const result = value && (await act(() => addCompany(value)));
    if (!result) return;
    setName("");
    setOpen(false);
    void queries.invalidateQueries();
    toaster(t("companies.added").replace("{name}", result.value.name));
  };

  return (
    <Dialog open={open} onOpenChange={setOpen} presentation="auto">
      {look === "bar" ? (
        <DialogTrigger data-action="add-company" className={BAR}>
          <Icon name="plus" size={20} />
          <span className="max-lg:sr-only">{t("companies.add")}</span>
        </DialogTrigger>
      ) : (
        <GlassIconButton label={t("companies.add")} action="add-company" popup="dialog" onClick={async () => setOpen(true)}>
          <Icon name="plus" />
        </GlassIconButton>
      )}
      <DialogBackdrop className="dialog-backdrop" />
      <DialogContent className="dialog-sheet data-[presentation=dialog]:w-[min(26rem,calc(100vw-2rem))]">
        <div
          data-surface="sheet"
          className="glass flex max-h-[calc(100dvh-2rem)] flex-col overflow-hidden rounded-sheet text-start text-text [--color-glass:var(--color-glass-sheet)]"
        >
          <span aria-hidden="true" className="mx-auto mt-2.5 hidden h-1.25 w-9 shrink-0 rounded-full bg-border-strong in-data-[presentation=sheet]:block" />
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 pb-5">
            <div data-surface="sheet" data-progressive="sheet" aria-hidden="true" className="progressive-sheet pointer-events-none sticky top-0 z-1 -mx-5 -mb-5 h-5" />
            <form onSubmit={onSubmit} className="flex flex-col gap-4 pt-5 in-data-[presentation=sheet]:pt-2">
              <div className="flex items-center justify-between gap-3">
                <DialogTitle className="text-section font-semibold">{t("companies.add")}</DialogTitle>
                <DialogClose aria-label={t("dialog.close")} className={ROUND}>
                  <Icon name="close" size={20} />
                </DialogClose>
              </div>
              <Field className="flex flex-col gap-2">
                <FieldLabel data-row className="text-meta font-medium">
                  {t("companies.add.label")}
                </FieldLabel>
                <Input
                  required
                  dir="auto"
                  autoComplete="off"
                  value={name}
                  onValueChange={setName}
                  className="min-h-13 w-full rounded-field border border-border-strong bg-surface px-4 text-body"
                />
              </Field>
              <Button type="submit" pendingAnnouncement={t("action.pending")} className={PRIMARY}>
                {t("companies.add.submit")}
              </Button>
            </form>
          </div>
        </div>
      </DialogContent>
    </Dialog>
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
    <ul data-slot="settings" className={`${COLUMN} ${GROUP}`}>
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
