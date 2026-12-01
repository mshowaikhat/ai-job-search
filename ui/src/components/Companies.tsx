import { useId, useState, type FormEvent, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@ui-sdk/react/button";
import { Dialog, DialogBackdrop, DialogClose, DialogContent, DialogTitle, DialogTrigger } from "@ui-sdk/react/dialog";
import { Field, FieldLabel } from "@ui-sdk/react/field";
import { Input } from "@ui-sdk/react/input";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@ui-sdk/react/menu";
import {
  addCompany, COMPANIES_KEY, getCompanies, runRefresh, setCompanyLink, suggestCompanies, SUGGESTIONS_KEY, unfollowCompany,
  type CompanySuggestion, type Followed, type Status,
} from "../lib/api.ts";
import { formatNumber, formatRelative, pluralForm, type Lang } from "../lib/format.ts";
import { useLang } from "../lib/i18n.tsx";
import type { MessageKey } from "../messages/en.ts";
import { BAR, OUTLINE, PRIMARY, ROUND, toaster, useAct } from "./actions.ts";
import { GlassIconButton } from "./glass.tsx";
import { Icon, type IconName } from "./icons.tsx";
import { Empty, Loading, Unreachable } from "./states.tsx";

// A card is content, so it stays solid: one surface, a hairline edge, the content corner.
// min-w-0: a grid item is otherwise as wide as its longest unbroken line, and a long link would widen the column.
const CARD = "min-w-0 rounded-group border border-border bg-surface";
const HEADING = "text-section font-semibold";
// One column grid for followed and suggested cards, so the two sections line up and a row of suggestions fills it.
const GRID = "grid gap-4 md:grid-cols-2 xl:grid-cols-3";

type Health = Followed["health"];
// What a card shows about how a company is being read. `checking` is a check of it under way right now.
type Shown = Health["state"] | "checking";

const STATUS: Record<Shown, { icon: IconName; tone: string }> = {
  working: { icon: "dot", tone: "text-save-text" },
  needs_look: { icon: "warning", tone: "text-attention-text" },
  cant_reach: { icon: "unreachable", tone: "text-danger-text" },
  unchecked: { icon: "clock", tone: "text-text-muted" },
  checking: { icon: "refresh", tone: "text-text-muted" },
};

// The one thing a card offers when there is something to do: a new link when reading finds no jobs, another try when
// the site did not answer.
const ACTION: Partial<Record<Health["state"], "fix" | "retry">> = { needs_look: "fix", cant_reach: "retry" };

// The ATS names a reader uses, written the way each vendor writes its own name. This is the one screen that names them.
const VENDORS: Record<string, string> = {
  greenhouse: "Greenhouse",
  workable: "Workable",
  smartrecruiters: "SmartRecruiters",
  pinpoint: "Pinpoint",
  successfactors: "SuccessFactors",
  workday: "Workday",
  taleo: "Taleo",
  brassring: "BrassRing",
  eightfold: "Eightfold",
  lever: "Lever",
  ashby: "Ashby",
};

const host = (url: string) => (URL.canParse(url) ? new URL(url).host : url);

// Where a company's jobs come from: its ATS by name, or the careers page's site.
function readFromText({ readFrom, careersUrl }: Followed): string {
  if (readFrom && "vendor" in readFrom) return VENDORS[readFrom.vendor] ?? readFrom.vendor.charAt(0).toUpperCase() + readFrom.vendor.slice(1);
  return host(readFrom?.page ?? careersUrl);
}

// The names of the companies a check is reading right now.
function checking(status: Status | null): ReadonlySet<string> {
  const run = status?.refresh;
  if (!run || run.finished) return new Set();
  return new Set(run.sources.filter((s) => s.state === "running" && s.source.startsWith("company:")).map((s) => s.source.slice("company:".length)));
}

// Followed companies as a grid of cards, each saying whether it is being read and what to do when it is not; then
// companies worth following. With none followed, suggestions load at once under the empty state, because following
// one is the next step. Otherwise they wait for a press, because finding them reads every suggested company's jobs page.
export function CompaniesBody({ status }: { status: Status | null }) {
  const { t } = useLang();
  const companies = useQuery({ queryKey: COMPANIES_KEY, queryFn: getCompanies });
  const none = companies.data?.length === 0;

  if (companies.isError) return <Unreachable title={t("state.failed.companies")} retry={() => companies.refetch()} />;
  if (companies.isPending) {
    return (
      <Loading
        shape={
          <div className="flex flex-col gap-4">
            {/* The count and its summary, at their real height. */}
            <span aria-hidden="true" className="late-appear flex min-h-11 items-center gap-6 px-1">
              <span className="h-5 w-40 rounded-full bg-fill" />
              <span className="h-3 w-64 rounded-full bg-fill" />
            </span>
            <SkeletonCards count={3} />
          </div>
        }
      />
    );
  }
  if (none) {
    return (
      <>
        <Empty title={t("companies.empty.title")} body={t("companies.empty.body")}>
          <AddCompany look="primary" />
        </Empty>
        <Suggested auto />
      </>
    );
  }
  const now = checking(status);
  return (
    <div className="flex flex-col gap-14">
      <section aria-labelledby="following-title" className="flex flex-col gap-4">
        <Summary companies={companies.data} />
        <ul className={GRID}>
          {companies.data.map((c) => (
            <CompanyCard key={c.name} company={c} checking={now.has(c.name)} />
          ))}
        </ul>
      </section>
      <Suggested auto={false} />
    </div>
  );
}

// "6 companies", and quietly beside it how many need something: each state by the word its cards use.
function Summary({ companies }: { companies: readonly Followed[] }) {
  const { t, lang } = useLang();
  const count = (state: Health["state"]) => companies.filter((c) => c.health.state === state).length;
  const parts = (["working", "needs_look", "cant_reach", "unchecked"] as const).filter((s) => count(s) > 0);
  const allWorking = parts.length === 1 && parts[0] === "working";
  return (
    <div className="flex min-h-11 flex-wrap items-baseline gap-x-6 gap-y-1 px-1">
      <h2 id="following-title" tabIndex={-1} className={`${HEADING} outline-none`}>
        {t(`companies.count.${pluralForm(companies.length, lang)}`).replace("{n}", formatNumber(companies.length, lang))}
      </h2>
      <p data-row className="flex flex-wrap gap-x-4 text-meta text-text-muted tabular-nums">
        {allWorking ? (
          <span>{t("companies.summary.allWorking")}</span>
        ) : (
          parts.map((s) => (
            <span key={s}>{t("companies.summary").replace("{state}", t(`companies.health.${s}`)).replace("{n}", formatNumber(count(s), lang))}</span>
          ))
        )}
      </p>
    </div>
  );
}

// The letter a name is known by: in Arabic, past the article "ال", whose alef alone reads as a Latin l.
const initial = (name: string) => [...name.replace(/^ال(?=\p{L}{2})/u, "")][0];

// A company's first letter on a quiet tile, in place of a logo the app does not have.
function Monogram({ name, small = false }: { name: string; small?: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={`flex shrink-0 items-center justify-center rounded-tile bg-fill font-semibold ${small ? "size-10 text-body" : "size-12 text-row"}`}
    >
      {initial(name)}
    </span>
  );
}

// The facts under a card's status, each its own element: what was found and when, or what went wrong.
function healthFacts(health: Health, t: (key: MessageKey) => string, lang: Lang): string[] {
  const when = (iso: string) => formatRelative(new Date(iso), new Date(), lang);
  switch (health.state) {
    case "working":
      return [
        t(`companies.openJobs.${pluralForm(health.openJobs, lang)}`).replace("{n}", formatNumber(health.openJobs, lang)),
        t("status.checked").replace("{when}", when(health.checkedAt)),
      ];
    case "needs_look":
      return [t(`companies.fact.${health.reason}`)];
    case "cant_reach":
      return [health.lastReachedAt ? t("companies.fact.lastReached").replace("{when}", when(health.lastReachedAt)) : t("companies.fact.neverReached")];
    case "unchecked":
      return [];
  }
}

function CompanyCard({ company: c, checking }: { company: Followed; checking: boolean }) {
  const { t, lang } = useLang();
  const act = useAct();
  const id = useId();
  const [linkOpen, setLinkOpen] = useState(false);
  const health = c.health;
  const shown: Shown = checking ? "checking" : health.state;
  const { icon, tone } = STATUS[shown];
  // While it is being read the facts of the last read stay, so nothing moves, and the action stays in place,
  // unavailable, so the focus that pressed it is not dropped.
  const action = ACTION[health.state];
  const facts = healthFacts(health, t, lang);

  return (
    <li data-row data-slot="company" data-health={shown} className={`${CARD} flex flex-col gap-5 p-5`}>
      <div className="flex items-start gap-3.5">
        <Monogram name={c.name} />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5 pt-0.5">
          <h3 id={`${id}-name`} className="text-row leading-(--lh-name) font-semibold text-balance break-words">
            <bdi>{c.name}</bdi>
          </h3>
          {/* A link reads left to right in both languages; in Arabic it keeps to the page's start edge and is cut at its end. */}
          <p dir="ltr" title={readFromText(c)} className="truncate text-meta text-text-muted rtl:text-end">
            {readFromText(c)}
          </p>
        </div>
        <CompanyMenu company={c} onChangeLink={() => setLinkOpen(true)} />
      </div>
      <div className="flex flex-col gap-1">
        <p data-slot="health" data-working={checking ? "" : undefined} className={`flex items-center gap-2 text-body font-semibold ${tone}`}>
          <span data-spin={checking ? "" : undefined} className="inline-flex">
            <Icon name={icon} size={18} />
          </span>
          {t(`companies.health.${shown}`)}
        </p>
        {facts.length > 0 && (
          <p className="flex flex-wrap gap-x-5 text-meta text-text-muted tabular-nums">
            {facts.map((f) => (
              <span key={f}>{f}</span>
            ))}
          </p>
        )}
      </div>
      {action && (
        <div className="mt-auto flex">
          {action === "fix" ? (
            <Button data-action="fix-link" aria-describedby={`${id}-name`} disabled={checking} focusableWhenDisabled onClick={async () => setLinkOpen(true)} className={`${OUTLINE} ${UNAVAILABLE}`}>
              {t("companies.fixLink")}
            </Button>
          ) : (
            <Button
              data-action="try-again"
              aria-describedby={`${id}-name`}
              disabled={checking}
              focusableWhenDisabled
              onClick={() => act(() => runRefresh(c.name))}
              pendingAnnouncement={t("action.pending")}
              className={`${OUTLINE} ${UNAVAILABLE}`}
            >
              {t("state.retry")}
            </Button>
          )}
        </div>
      )}
      <LinkDialog company={c} open={linkOpen} onOpenChange={setLinkOpen} />
    </li>
  );
}

// The card's less frequent actions, out of the way until asked for.
function CompanyMenu({ company: c, onChangeLink }: { company: Followed; onChangeLink: () => void }) {
  const { t } = useLang();
  const act = useAct();
  const queries = useQueryClient();
  // Opened or closed from the keyboard, the menu appears and leaves at once.
  const [instant, setInstant] = useState(false);
  const onUnfollow = async () => {
    if (!(await act(() => unfollowCompany(c.name)))) return;
    // The card and the menu that held focus are about to go; focus rests on the list's heading, or on the page title
    // when this was the last card and the list gives way to the empty state.
    const last = document.querySelectorAll('[data-slot="company"]').length === 1;
    document.querySelector<HTMLElement>(last ? "main h1" : "#following-title")?.focus();
    void queries.invalidateQueries();
    // The one way back stays until it is used or dismissed (F6 reaches it), and a later unfollow replaces it.
    toaster(t("companies.unfollowed").replace("{name}", c.name), {
      id: "unfollowed",
      duration: Infinity,
      cancel: { label: t("dialog.close") },
      action: {
        label: t("companies.undo"),
        onAction: async () => {
          await act(() => addCompany(c.careersUrl, c.name));
          void queries.invalidateQueries();
        },
      },
    });
  };
  return (
    <Menu onOpenChange={(_, details) => setInstant(details.source === "keyboard")}>
      <MenuTrigger data-action="company-menu" aria-label={t("companies.menu").replace("{name}", c.name)} className={`${ROUND} -me-2 -mt-1 bg-transparent hover:bg-hover`}>
        <Icon name="more" size={20} />
      </MenuTrigger>
      <MenuContent
        data-surface="menu"
        data-instant={instant ? "" : undefined}
        side="bottom"
        align="end"
        sideOffset={4}
        collisionPadding={16}
        className="popover glass z-30 min-w-52 rounded-group p-1.5 text-text"
      >
        <MenuItem value="link" onSelect={onChangeLink} className={MENU_ITEM}>
          {t("companies.changeLink")}
        </MenuItem>
        <MenuItem value="unfollow" onSelect={onUnfollow} className={`${MENU_ITEM} text-danger-text`}>
          {t("companies.unfollow")}
        </MenuItem>
      </MenuContent>
    </Menu>
  );
}

// The item under the pointer or the keyboard is inverted, as a system menu marks it, so it reads on any material.
export const MENU_ITEM =
  "flex min-h-11 cursor-default items-center rounded-control px-3 text-body outline-none data-highlighted:bg-accent-solid data-highlighted:text-on-accent forced-colors:data-highlighted:outline-2";

// A company's careers link, to fix or change. Saving reads the company from the new link at once.
function LinkDialog({ company: c, open, onOpenChange }: { company: Followed; open: boolean; onOpenChange: (open: boolean) => void }) {
  const { t } = useLang();
  const act = useAct();
  const queries = useQueryClient();
  const [link, setLink] = useState(c.careersUrl);
  const onSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const typed = link.trim();
    // A link pasted without its scheme is still a link.
    const value = /^https?:\/\//i.test(typed) ? typed : `https://${typed}`;
    if (!typed || !(await act(() => setCompanyLink(c.name, value)))) return;
    onOpenChange(false);
    void queries.invalidateQueries();
    toaster(t("companies.link.saved").replace("{name}", c.name));
    void act(() => runRefresh(c.name));
  };
  return (
    <Dialog open={open} onOpenChange={(next) => (setLink(c.careersUrl), onOpenChange(next))} presentation="auto">
      <SheetFrame title={t("companies.link.title").replace("{name}", c.name)}>
        <form onSubmit={onSubmit} className="flex flex-col gap-4">
          <Field className="flex flex-col gap-2">
            <FieldLabel data-row className="text-meta font-medium">
              {t("companies.link.label")}
            </FieldLabel>
            <Input
              required
              inputMode="url"
              dir="ltr"
              autoComplete="url"
              placeholder={t("companies.link.example")}
              value={link}
              onValueChange={setLink}
              className={FIELD}
            />
          </Field>
          <Button type="submit" disabled={!link.trim()} focusableWhenDisabled pendingAnnouncement={t("action.pending")} className={`${PRIMARY} ${WAITING}`}>
            {t("companies.link.submit")}
          </Button>
        </form>
      </SheetFrame>
    </Dialog>
  );
}

const FIELD = "min-h-13 w-full rounded-field border border-border-strong bg-surface px-4 text-body placeholder:text-text-muted";
// Unavailable while a check of its company runs, an outlined button keeps its shape and fades.
const UNAVAILABLE = "data-disabled:opacity-35";
// The sheet's filled button, until there is something to send: the quiet fill with muted words, so it reads as
// waiting for input rather than broken. A hairline inside keeps its shape where the dark sheet is the fill's own grey.
// It stays focusable next to the field it waits on.
const WAITING = "data-disabled:bg-fill data-disabled:text-text-muted data-disabled:inset-ring data-disabled:inset-ring-border data-disabled:hover:opacity-100";

// The glass sheet a company dialog sits in: a sheet on phones, a centred dialog on wide screens.
export function SheetFrame({ title, children }: { title: string; children: ReactNode }) {
  const { t } = useLang();
  return (
    <>
      <DialogBackdrop className="dialog-backdrop" />
      <DialogContent className="dialog-sheet data-[presentation=dialog]:w-[min(26rem,calc(100vw-2rem))]">
        <div
          data-surface="sheet"
          className="glass flex max-h-[calc(100dvh-2rem)] flex-col overflow-hidden rounded-sheet text-start text-text [--color-glass:var(--color-glass-sheet)]"
        >
          <span aria-hidden="true" className="mx-auto mt-2.5 hidden h-1.25 w-9 shrink-0 rounded-full bg-border-strong in-data-[presentation=sheet]:block" />
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 pb-5">
            <div data-surface="sheet" data-progressive="sheet" aria-hidden="true" className="progressive-sheet pointer-events-none sticky top-0 z-1 -mx-5 -mb-5 h-5" />
            <div className="flex flex-col gap-4 pt-5 in-data-[presentation=sheet]:pt-2">
              <div className="flex items-center justify-between gap-3">
                <DialogTitle className="min-w-0 text-section font-semibold break-words">{title}</DialogTitle>
                <DialogClose aria-label={t("dialog.close")} className={ROUND}>
                  <Icon name="close" size={20} />
                </DialogClose>
              </div>
              {children}
            </div>
          </div>
        </div>
      </DialogContent>
    </>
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
      <SheetFrame title={t("companies.add")}>
        <form onSubmit={onSubmit} className="flex flex-col gap-4">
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
              className={FIELD}
            />
          </Field>
          {/* Unavailable until there is something to add, and still reachable by Tab next to the field it waits on. */}
          <Button type="submit" disabled={!name.trim()} focusableWhenDisabled pendingAnnouncement={t("action.pending")} className={`${PRIMARY} ${WAITING}`}>
            {t("companies.add.submit")}
          </Button>
        </form>
      </SheetFrame>
    </Dialog>
  );
}

// Cards at their real size while the server answers, so nothing jumps when they arrive.
function SkeletonCards({ count, small = false }: { count: number; small?: boolean }) {
  return (
    <ul aria-hidden="true" data-slot="skeleton" className={`late-appear ${GRID}`}>
      {Array.from({ length: count }, (_, i) => (
        <li key={i} className={`${CARD} flex flex-col gap-5 p-5`}>
          <span className="flex items-center gap-3.5">
            <span className={`shrink-0 rounded-tile bg-fill ${small ? "size-10" : "size-12"}`} />
            <span className="flex flex-1 flex-col gap-2.5">
              <span className="h-3.5 w-3/5 rounded-full bg-fill" />
              <span className="h-3 w-2/5 rounded-full bg-fill" />
            </span>
          </span>
          <span className="flex flex-col gap-2.5 py-1">
            <span className="h-4 w-1/3 rounded-full bg-fill" />
            <span className="h-3 w-1/2 rounded-full bg-fill" />
          </span>
          {!small && <span className="h-11 w-24 rounded-control bg-fill" />}
        </li>
      ))}
    </ul>
  );
}

// Companies worth following, as smaller cards. Until asked for, a line says what they would be, beside the button that
// finds them.
function Suggested({ auto }: { auto: boolean }) {
  const { t } = useLang();
  const act = useAct();
  const queries = useQueryClient();
  const suggestions = useQuery({ queryKey: SUGGESTIONS_KEY, queryFn: suggestCompanies, enabled: auto, staleTime: Infinity, retry: false });
  const [followed, setFollowed] = useState<readonly string[]>([]);
  const list = suggestions.data;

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

  return (
    <section aria-labelledby="suggested-title" className="flex flex-col gap-4">
      <h2 id="suggested-title" className={`${HEADING} flex min-h-11 items-center px-1`}>
        {t("companies.suggested")}
      </h2>
      {/* Asked for, the line and its button stay while the button works, so nothing below jumps and focus stays put. */}
      {!list && !(auto && suggestions.isFetching) && (
        <div className="flex flex-wrap items-center gap-x-5 gap-y-3 px-1">
          <p className="max-w-120 text-pretty text-text-muted">{t("companies.suggest.body")}</p>
          <Button data-row data-action="suggest" onClick={onSuggest} pendingAnnouncement={t("action.pending")} className={OUTLINE}>
            {t("companies.suggest")}
          </Button>
        </div>
      )}
      {suggestions.isFetching && !list && <SkeletonCards count={3} small />}
      {list?.length === 0 && <p className="px-1 text-text-muted">{t("companies.suggest.none")}</p>}
      {/* The list is on the page before it has cards, so a screen reader hears them arrive. */}
      <ul aria-live="polite" data-slot="suggestions" className={list?.length ? GRID : ""}>
        {list?.map((s) => (
          <SuggestionCard key={s.name} suggestion={s} followed={followed.includes(s.name)} onFollow={() => onFollow(s)} />
        ))}
      </ul>
    </section>
  );
}

function SuggestionCard({ suggestion: s, followed, onFollow }: { suggestion: CompanySuggestion; followed: boolean; onFollow: () => Promise<void> }) {
  const { t, lang } = useLang();
  const id = useId();
  const facts: [MessageKey, number][] = [
    [`companies.openJobs.${pluralForm(s.open, lang)}`, s.open],
    [`companies.suggestion.matches.${pluralForm(s.matches, lang)}`, s.matches],
  ];
  return (
    <li data-row className={`${CARD} flex flex-col gap-4 p-4`}>
      <div className="flex items-start gap-3">
        <Monogram name={s.name} small />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span id={`${id}-name`} className="text-body leading-(--lh-name) font-semibold break-words">
            <bdi>{s.name}</bdi>
          </span>
          {facts.map(([key, n]) => (
            <span key={key} className="text-meta text-text-muted tabular-nums">
              {t(key).replace("{n}", formatNumber(n, lang))}
            </span>
          ))}
        </div>
      </div>
      {/* Once followed the button stays, unavailable, so the keyboard focus that pressed it has somewhere to rest. */}
      <Button
        id={`${id}-follow`}
        aria-labelledby={`${id}-follow ${id}-name`}
        onClick={onFollow}
        disabled={followed}
        focusableWhenDisabled
        pendingAnnouncement={t("action.pending")}
        className={`${OUTLINE} mt-auto self-start data-disabled:border-transparent data-disabled:text-save-text`}
      >
        {followed && <Icon name="check" size={18} />}
        {t(followed ? "companies.follow.done" : "companies.follow")}
      </Button>
    </li>
  );
}
