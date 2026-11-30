import { useId, useState, type FormEvent, type MouseEvent, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@ui-sdk/react/button";
import { Dialog, DialogBackdrop, DialogClose, DialogContent, DialogTitle, DialogTrigger } from "@ui-sdk/react/dialog";
import { Field, FieldLabel } from "@ui-sdk/react/field";
import { Input } from "@ui-sdk/react/input";
import { GlassTabs } from "@/components/liquid-glass/glass-tabs";
import { addCompany, COMPANIES_KEY, getCompanies, suggestCompanies, SUGGESTIONS_KEY, type CompanySuggestion, type Followed, type Status } from "../lib/api.ts";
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

// A solid inset list: one surface per group, hairlines between rows, a modest corner.
const GROUP = "overflow-hidden rounded-group border border-border bg-surface";
const LABEL = "px-1 text-meta font-semibold text-text-muted";
const ROW = "flex min-h-18 items-center gap-3.5 border-border px-4 py-3 not-last:border-b";

// What an empty screen says and offers, on the page itself rather than in a card: a measured block about a third of
// the way down on the title's leading edge, what this place is, then its next step as a button. `after` is content
// that belongs under it.
function Empty({ title, body, children, after }: { title: string; body?: string; children: ReactNode; after?: ReactNode }) {
  return (
    <section aria-labelledby="empty-title" className="flex w-full max-w-140 flex-col gap-12 px-1 pt-[10dvh]">
      <div className="flex flex-col items-start gap-5">
        <div className="flex flex-col gap-1.5">
          <h2 id="empty-title" className="text-section font-semibold text-balance">
            {title}
          </h2>
          {body && <p className="text-pretty text-text-muted">{body}</p>}
        </div>
        <div className="flex flex-wrap items-center gap-3">{children}</div>
      </div>
      {after}
    </section>
  );
}

// Rows at their real height while the server answers, so nothing jumps when they arrive. Shown only once a wait
// outlasts a blink.
function SkeletonRows() {
  return (
    <ul aria-hidden="true" data-slot="skeleton" className={`${GROUP} late-appear`}>
      {[0, 1, 2].map((i) => (
        <li key={i} className={ROW}>
          <span className="size-11 shrink-0 rounded-tile bg-fill" />
          <span className="flex flex-1 flex-col gap-2.5">
            <span className="h-3.5 w-2/5 rounded-full bg-fill" />
            <span className="h-3 w-1/4 rounded-full bg-fill" />
          </span>
        </li>
      ))}
    </ul>
  );
}

// Until the server answers, a screen shows the shape of what is coming rather than an empty state that may be untrue.
function Loading() {
  const { t } = useLang();
  return (
    <div className="flex flex-col">
      <p role="status" className="sr-only">
        {t("state.loading")}
      </p>
      <SkeletonRows />
    </div>
  );
}

function Unreachable({ title, retry }: { title: string; retry: () => unknown }) {
  const { t } = useLang();
  return (
    <Empty title={title}>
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
  if (failed) return <Unreachable title={t("state.failed.inbox")} retry={retry} />;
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

// The companies followed beside the ones suggested: two kinds of content, side by side where the window has room.
// With none followed, suggestions load at once under the empty state, because following one is the next step.
// Otherwise they wait for a press, because finding them reads every suggested company's jobs page.
function CompaniesBody() {
  const { t } = useLang();
  const act = useAct();
  const companies = useQuery({ queryKey: COMPANIES_KEY, queryFn: getCompanies });
  const none = companies.data?.length === 0;
  const suggestions = useQuery({ queryKey: SUGGESTIONS_KEY, queryFn: suggestCompanies, enabled: none, staleTime: Infinity, retry: false });
  const queries = useQueryClient();
  const [followed, setFollowed] = useState<readonly string[]>([]);

  if (companies.isError) return <Unreachable title={t("state.failed.companies")} retry={() => companies.refetch()} />;
  if (companies.isPending) return <Loading />;

  const onFollow = async (s: CompanySuggestion) => {
    const result = await act(() => addCompany(s.careersUrl ?? s.name, s.name));
    if (!result) return;
    setFollowed((names) => [...names, s.name]);
    void queries.invalidateQueries({ predicate: (q) => q.queryKey[0] !== SUGGESTIONS_KEY[0] });
    toaster(t("companies.added").replace("{name}", result.value.name));
  };
  const onSuggest = async () => {
    const result = await suggestions.refetch();
    if (result.isError) toaster(t("api.failed"));
  };

  const list = suggestions.data;
  const suggested = (
    <section aria-labelledby="suggested-title" className="flex flex-col gap-3">
      <div data-row className="flex min-h-11 items-center justify-between gap-3">
        <h2 id="suggested-title" className={LABEL}>
          {t("companies.suggested")}
        </h2>
        {!list && !suggestions.isFetching && (
          <Button data-action="suggest" onClick={onSuggest} pendingAnnouncement={t("action.pending")} className={TINTED}>
            {t("companies.suggest")}
          </Button>
        )}
      </div>
      {suggestions.isFetching && !list && <SkeletonRows />}
      {list?.length === 0 && <p className="px-1 text-text-muted">{t("companies.suggest.none")}</p>}
      {/* The list is on the page before it has rows, so a screen reader hears them arrive. */}
      <ul aria-live="polite" data-slot="suggestions" className={list?.length ? GROUP : ""}>
        {list?.map((s) => (
          <SuggestionRow key={s.name} suggestion={s} followed={followed.includes(s.name)} onFollow={() => onFollow(s)} />
        ))}
      </ul>
    </section>
  );

  if (companies.data.length === 0) {
    return (
      <Empty title={t("companies.empty.title")} body={t("companies.empty.body")} after={suggested}>
        <AddCompany look="primary" />
      </Empty>
    );
  }
  return (
    <div className="grid items-start gap-x-8 gap-y-10 xl:grid-cols-2">
      <section aria-labelledby="following-title" className="flex flex-col gap-3">
        <div data-row className="flex min-h-11 items-center">
          <h2 id="following-title" className={LABEL}>
            {t("companies.followingTitle")}
          </h2>
        </div>
        <ul className={GROUP}>
          {companies.data.map((c) => (
            <CompanyRow key={c.careersUrl} company={c} />
          ))}
        </ul>
      </section>
      {suggested}
    </div>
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

function CompanyRow({ company: c }: { company: Followed }) {
  return (
    <li data-row className={ROW}>
      <Monogram name={c.name} />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-row leading-(--lh-name) font-semibold break-words">
          <bdi>{c.name}</bdi>
        </span>
        <span className="truncate text-meta text-text-muted">
          <bdi dir="ltr">{URL.canParse(c.careersUrl) ? new URL(c.careersUrl).host : c.careersUrl}</bdi>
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

// Companies' action: a labelled button in the bar on wide screens, a round glass + beside the title on a phone, and
// the empty screen's own filled button.
export function AddCompany({ look }: { look: "bar" | "glass" | "primary" }) {
  const { t, dir } = useLang();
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
      {look === "glass" ? (
        <GlassIconButton label={t("companies.add")} action="add-company" popup="dialog" onClick={async () => setOpen(true)}>
          <Icon name="plus" />
        </GlassIconButton>
      ) : (
        <DialogTrigger data-action="add-company" className={look === "bar" ? BAR : PRIMARY}>
          {look === "bar" && <Icon name="plus" size={20} />}
          <span className={look === "bar" ? "max-lg:sr-only" : ""}>{t("companies.add")}</span>
        </DialogTrigger>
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
                {/* Empty, the field takes the page's direction, so the Arabic example with its Latin link reads in order;
                    typed text then follows its own language. */}
                <Input
                  required
                  dir={name ? "auto" : dir}
                  autoComplete="off"
                  placeholder={t("companies.add.example")}
                  value={name}
                  onValueChange={setName}
                  className="min-h-13 w-full rounded-field border border-border-strong bg-surface px-4 text-body placeholder:text-text-muted"
                />
              </Field>
              {/* Unavailable until there is something to add, and still reachable by Tab next to the field it waits on. */}
              <Button type="submit" disabled={!name.trim()} focusableWhenDisabled pendingAnnouncement={t("action.pending")} className={`${PRIMARY} data-disabled:bg-fill data-disabled:text-text-muted`}>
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
    <ul data-slot="settings" className={GROUP}>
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
