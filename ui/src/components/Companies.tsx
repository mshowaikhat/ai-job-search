import { useId, useState, type FormEvent, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@ui-sdk/react/button";
import { Dialog, DialogTrigger } from "@ui-sdk/react/dialog";
import { Field, FieldLabel } from "@ui-sdk/react/field";
import { Input } from "@ui-sdk/react/input";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@ui-sdk/react/menu";
import {
  addCompany, COMPANIES_KEY, getCompanies, runRefresh, setCompanyLink, suggestCompanies, SUGGESTIONS_KEY, unfollowCompany,
  type CompanySuggestion, type Followed, type Status,
} from "../lib/api.ts";
import { formatNumber, formatRelative, isolate, pluralForm, type Lang } from "../lib/format.ts";
import { useLang } from "../lib/i18n.tsx";
import { textLang } from "../lib/posting.ts";
import type { MessageKey } from "../messages/en.ts";
import { OUTLINE, PRIMARY, ROUND, toaster, useAct } from "./actions.ts";
import { Icon, type IconName } from "./icons.tsx";
import { HEALTH_LOOK } from "./health.ts";
import { FIELD, SheetFrame, SUBMIT, WAITING } from "./sheet.tsx";
import { Empty, Loading, Unreachable } from "./states.tsx";

// A card is content, so it stays solid: one surface, a hairline edge, the content corner.
// min-w-0: a grid item is otherwise as wide as its longest unbroken line, and a long link would widen the column.
const CARD = "min-w-0 rounded-group border border-border bg-surface";
// Suggestions sit below the companies you follow and below an empty state's own title, so their heading is body size
// (taste review: at section size "Suggested for you" outweighed "No companies yet", the next step).
const HEADING = "text-body font-medium";
// A small card's one action: outlined like every secondary action, at the 36px floor so it fits the card's fact line
// (taste review: Follow as bare words read as a link, not a button).
const COMPACT = OUTLINE.replace("min-h-10", "min-h-9").replace("px-4", "px-3");
// Followed companies: three cards across at 1440, two in a half-screen window. Cards in a row share its height (the
// grid stretches them), so the grid reads as rows, not masonry; inside, the status sits under the name and the action,
// when there is one, keeps to the bottom edge.
const GRID = "grid gap-4 md:grid-cols-2 xl:grid-cols-3";
// Suggested companies (owner pick F2): a row of smaller, quieter cards, four across at 1440 and two at 720. Follow sits
// under the name, so a name keeps two lines at four across (taste review: three across broke F2).
const SUGGEST_GRID = "grid gap-3 grid-cols-2 xl:grid-cols-4";

type Health = Followed["health"];
// What a card shows about how a company is being read. `checking` is a check of it under way right now.
type Shown = Health["state"] | "checking";

const STATUS: Record<Shown, { icon: IconName; tone: string }> = HEALTH_LOOK;

// The one thing a card offers when there is something to do: a new link when reading finds no jobs, another try when
// the site did not answer, a first check when it was never read.
const ACTION: Partial<Record<Health["state"], "fix" | "retry" | "check">> = { needs_look: "fix", cant_reach: "retry", unchecked: "check" };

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
  const { t, lang } = useLang();
  const companies = useQuery({ queryKey: COMPANIES_KEY, queryFn: getCompanies });
  const none = companies.data?.length === 0;

  if (companies.isError) return <Unreachable title={t("state.failed.companies")} retry={() => companies.refetch()} />;
  if (companies.isPending) {
    return (
      <Loading
        shape={
          <div className="flex flex-col gap-4">
            {/* The count and its summary, at their real height. */}
            <span aria-hidden="true" className="late-appear flex min-h-12 items-center gap-6 px-1">
              <span className="h-5 w-32 rounded-full bg-fill" />
              <span className="h-3 w-64 rounded-full bg-fill" />
              <span className="ms-auto h-10 w-36 rounded-control bg-fill" />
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
  // The bar already says when the last check worked; a card repeats its own time only when it differs.
  const okAt = status?.lastRun?.okAt;
  const lastCheck = okAt ? formatRelative(new Date(okAt), new Date(), lang) : null;
  return (
    <div className="flex flex-col gap-14">
      <section aria-labelledby="following-title" className="flex flex-col gap-4">
        <Summary companies={companies.data} />
        <ul className={GRID}>
          {companies.data.map((c) => (
            <CompanyCard key={c.name} company={c} checking={now.has(c.name)} lastCheck={lastCheck} />
          ))}
        </ul>
      </section>
      <Suggested auto={false} />
    </div>
  );
}

// "6 companies", beside it the one fact to act on ("2 need attention": the companies with a health problem, a link to
// fix or a site out of reach; one not checked yet is waiting, not a problem, taste review), and at the line's inline
// end the way to add another. The cards say what each needs, so the line does not list it again.
// The count is regular weight: its size carries the hierarchy (medium read as semibold in Arabic at this size).
function Summary({ companies }: { companies: readonly Followed[] }) {
  const { t, lang } = useLang();
  const acting = companies.filter((c) => c.health.state === "needs_look" || c.health.state === "cant_reach").length;
  return (
    <div data-slot="companies-header" className="flex min-h-12 flex-wrap items-center gap-x-6 gap-y-2 px-1">
      <h2 id="following-title" tabIndex={-1} className="text-heading font-normal outline-none">
        {t(`companies.count.${pluralForm(companies.length, lang)}`).replace("{n}", formatNumber(companies.length, lang))}
      </h2>
      <p data-row className="text-body text-text-muted tabular-nums">
        {acting ? t(`companies.summary.acting.${pluralForm(acting, lang)}`).replace("{n}", formatNumber(acting, lang)) : t("companies.summary.allWorking")}
      </p>
      <span className="ms-auto">
        <AddCompany look="outline" />
      </span>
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
      className={`flex shrink-0 items-center justify-center rounded-tile bg-fill font-medium ${small ? "size-10 text-body" : "size-12 text-row"}`}
    >
      {initial(name)}
    </span>
  );
}

// The facts under a card's status, each its own element: what was found, and when only if that differs from the
// last check the bar names (`lastCheck`, as the bar words it), or what went wrong.
function healthFacts(health: Health, t: (key: MessageKey) => string, lang: Lang, lastCheck: string | null): string[] {
  const when = (iso: string) => formatRelative(new Date(iso), new Date(), lang);
  switch (health.state) {
    case "working":
      return [
        t(`companies.openJobs.${pluralForm(health.openJobs, lang)}`).replace("{n}", formatNumber(health.openJobs, lang)),
        ...(when(health.checkedAt) === lastCheck ? [] : [t("status.checked").replace("{when}", when(health.checkedAt))]),
      ];
    case "needs_look":
      return [t(`companies.fact.${health.reason}`)];
    case "cant_reach":
      return [health.lastReachedAt ? t("companies.fact.lastReached").replace("{when}", when(health.lastReachedAt)) : t("companies.fact.neverReached")];
    // "Not checked yet" and its Check now say it all (taste review: "refresh" three times on one card).
    case "unchecked":
      return [];
  }
}

function CompanyCard({ company: c, checking, lastCheck }: { company: Followed; checking: boolean; lastCheck: string | null }) {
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
  const facts = healthFacts(health, t, lang, lastCheck);

  return (
    <li data-row data-slot="company" data-health={shown} className={`${CARD} flex flex-col gap-4 p-5`}>
      <div className="flex items-start gap-3.5">
        <Monogram name={c.name} />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5 pt-0.5">
          <h3 id={`${id}-name`} className="text-row leading-(--lh-name) font-medium text-balance break-words">
            <bdi>{c.name}</bdi>
          </h3>
          {/* A link reads left to right in both languages; in Arabic it keeps to the page's start edge and is cut at its end. */}
          <p dir="ltr" title={readFromText(c)} className="truncate text-meta text-text-muted rtl:text-end">
            {readFromText(c)}
          </p>
        </div>
        <CompanyMenu company={c} onChangeLink={() => setLinkOpen(true)} />
      </div>
      {/* The status and its facts sit right under the name they describe; only the action, when there is one, keeps to
          the bottom edge, so cards in a row line their buttons up (taste review: a status pinned to the foot left 100px
          between it and its company). */}
      <div data-slot="card-status" className="flex flex-col gap-1">
        <p data-slot="health" data-working={checking ? "" : undefined} className={`flex items-center gap-2 text-body font-medium ${tone}`}>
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
        <div data-slot="card-action" className="mt-auto flex">
          {action === "fix" ? (
            <Button data-action="fix-link" aria-describedby={`${id}-name`} disabled={checking} focusableWhenDisabled onClick={async () => setLinkOpen(true)} className={`${OUTLINE} ${UNAVAILABLE}`}>
              {t("companies.fixLink")}
            </Button>
          ) : (
            <Button
              data-action={action === "retry" ? "try-again" : "check-now"}
              aria-describedby={`${id}-name`}
              disabled={checking}
              focusableWhenDisabled
              onClick={() => act(() => runRefresh(c.name))}
              pendingAnnouncement={t("action.pending")}
              className={`${OUTLINE} ${UNAVAILABLE}`}
            >
              {t(action === "retry" ? "state.retry" : "refresh.checkNow")}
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
    toaster(t("companies.unfollowed").replace("{name}", isolate(c.name)), {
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
      <MenuTrigger data-action="company-menu" aria-label={t("companies.menu").replace("{name}", isolate(c.name))} className={`${ROUND} -me-2 -mt-1 bg-transparent hover:bg-hover`}>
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
  "flex min-h-10 cursor-default items-center rounded-control px-3 text-body outline-none data-highlighted:bg-accent-solid data-highlighted:text-on-accent forced-colors:data-highlighted:outline-2";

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
    toaster(t("companies.link.saved").replace("{name}", isolate(c.name)));
    void act(() => runRefresh(c.name));
  };
  return (
    <Dialog open={open} onOpenChange={(next) => (setLink(c.careersUrl), onOpenChange(next))} presentation="dialog">
      <SheetFrame title={t("companies.link.title").replace("{name}", isolate(c.name))}>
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
          <Button type="submit" disabled={!link.trim()} focusableWhenDisabled pendingAnnouncement={t("action.pending")} className={`${PRIMARY} ${WAITING} ${SUBMIT}`}>
            {t("companies.link.submit")}
          </Button>
        </form>
      </SheetFrame>
    </Dialog>
  );
}

// Unavailable while a check of its company runs, an outlined button keeps its shape and fades.
const UNAVAILABLE = "data-disabled:opacity-35";

// Companies' action: an outlined button at the end of the list's header line, and the empty screen's own filled
// button. The bar holds only the sections, the Inbox count, Refresh and Settings.
export function AddCompany({ look }: { look: "outline" | "primary" }) {
  const { t, dir } = useLang();
  const act = useAct();
  const queries = useQueryClient();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  // Pressed with nothing typed: the field says what it needs, in place, until something is typed.
  const [missing, setMissing] = useState(false);
  const whyId = useId();

  const onSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const value = name.trim();
    if (!value) {
      setMissing(true);
      (event.currentTarget.querySelector("input") as HTMLInputElement | null)?.focus();
      return;
    }
    const result = await act(() => addCompany(value));
    if (!result) return;
    setName("");
    setOpen(false);
    void queries.invalidateQueries();
    toaster(t("companies.added").replace("{name}", isolate(result.value.name)));
  };

  return (
    <Dialog open={open} onOpenChange={(next) => (setOpen(next), setMissing(false))} presentation="dialog">
      <DialogTrigger data-action="add-company" data-row={look === "outline" ? "" : undefined} className={look === "outline" ? `${OUTLINE} gap-2` : PRIMARY}>
        {look === "outline" && <Icon name="plus" size={18} />}
        <span className="whitespace-nowrap">{t("companies.add")}</span>
      </DialogTrigger>
      <SheetFrame title={t("companies.add")}>
        <form noValidate onSubmit={onSubmit} className="flex flex-col gap-4">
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
              onValueChange={(v) => (setName(v), v.trim() && setMissing(false))}
              aria-invalid={missing || undefined}
              aria-describedby={missing ? whyId : undefined}
              className={`${FIELD} aria-invalid:border-danger-text`}
            />
            {missing && (
              <p id={whyId} role="alert" data-row data-slot="field-why" className="flex items-center gap-2 text-meta text-danger-text">
                <Icon name="warning" size={16} />
                {t("companies.add.missing")}
              </p>
            )}
          </Field>
          {/* Always pressable: pressed too early, the field says what it needs (taste review: a grey-on-grey Add read
              as broken). */}
          <Button type="submit" data-action="add-submit" pendingAnnouncement={t("action.pending")} className={`${PRIMARY} ${SUBMIT}`}>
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
    <ul aria-hidden="true" data-slot="skeleton" className={`late-appear ${small ? SUGGEST_GRID : GRID}`}>
      {Array.from({ length: count }, (_, i) =>
        small ? (
          // A suggestion: tile, the name, then sector and city with Follow at the line's end.
          <li key={i} className={`${CARD} flex items-start gap-3 p-3`}>
            <span className="size-10 shrink-0 rounded-tile bg-fill" />
            <span className="flex flex-1 flex-col gap-2 pt-1">
              <span className="h-3.5 w-3/4 rounded-full bg-fill" />
              <span className="flex min-h-10 items-center justify-between">
                <span className="h-3 w-1/2 rounded-full bg-fill" />
                <span className="h-3 w-12 rounded-full bg-fill" />
              </span>
            </span>
          </li>
        ) : (
          <li key={i} className={`${CARD} flex flex-col gap-5 p-5`}>
            <span className="flex items-center gap-3.5">
              <span className="size-12 shrink-0 rounded-tile bg-fill" />
              <span className="flex flex-1 flex-col gap-2.5">
                <span className="h-3.5 w-3/5 rounded-full bg-fill" />
                <span className="h-3 w-2/5 rounded-full bg-fill" />
              </span>
            </span>
            <span className="flex flex-col gap-2.5 py-1">
              <span className="h-4 w-1/3 rounded-full bg-fill" />
              <span className="h-3 w-1/2 rounded-full bg-fill" />
            </span>
            <span className="h-11 w-24 rounded-control bg-fill" />
          </li>
        ),
      )}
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
    toaster(t("companies.added").replace("{name}", isolate(result.value.name)));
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
      <ul aria-live="polite" data-slot="suggestions" className={list?.length ? SUGGEST_GRID : ""}>
        {list?.map((s) => (
          <SuggestionCard key={s.name} suggestion={s} followed={followed.includes(s.name)} onFollow={() => onFollow(s)} />
        ))}
      </ul>
    </section>
  );
}

function SuggestionCard({ suggestion: s, followed, onFollow }: { suggestion: CompanySuggestion; followed: boolean; onFollow: () => Promise<void> }) {
  const { t, dir } = useLang();
  const id = useId();
  // Four across at 1440 (owner pick F2), so Follow leaves the name's line: the name takes up to two lines beside the
  // tile (taste review: a name cut to "Kingdom Adva…" cannot be acted on), and under it what the company does and
  // where, each its own element, on one line, with Follow at that line's inline end. Cards in a row share its height
  // (the grid stretches them), with that line at the bottom.
  const facts = [s.sector && t(`companies.sector.${s.sector}`), s.city && t(`companies.city.${s.city}`)].filter((f): f is string => !!f);
  // The clamp sits on the name's own direction, so a cut name keeps its first letters and ends in its own ellipsis
  // (taste review: "…anufacturing" in an Arabic page); a name in the other script aligns to its end, which is the
  // page's start edge, beside the tile (start-edge in shots.ts).
  const nameDir = textLang(s.name) === "ar" ? "rtl" : "ltr";
  return (
    <li data-row data-slot="suggestion" className={`${CARD} flex items-start gap-3 p-3`}>
      <Monogram name={s.name} small />
      <div className="flex min-w-0 flex-1 flex-col gap-1 self-stretch">
        <span
          id={`${id}-name`}
          dir={nameDir}
          title={s.name}
          className={`line-clamp-2 min-w-0 text-body leading-(--lh-name) font-medium break-words ${nameDir === dir ? "text-start" : "text-end"}`}
        >
          {s.name}
        </span>
        <div className="mt-auto flex min-h-10 items-center justify-between gap-x-3">
          {facts.length > 0 && (
            <span data-slot="sector" className="flex gap-x-2.5 text-meta whitespace-nowrap text-text-muted">
              {facts.map((f) => (
                <span key={f}>{f}</span>
              ))}
            </span>
          )}
          {/* Once followed the button stays, unavailable, so the keyboard focus that pressed it has somewhere to rest. */}
          <Button
            id={`${id}-follow`}
            aria-labelledby={`${id}-follow ${id}-name`}
            onClick={onFollow}
            disabled={followed}
            focusableWhenDisabled
            pendingAnnouncement={t("action.pending")}
            className={`${COMPACT} ms-auto shrink-0 data-disabled:text-save-text`}
          >
            {followed && <Icon name="check" size={18} />}
            {t(followed ? "companies.follow.done" : "companies.follow")}
          </Button>
        </div>
      </div>
    </li>
  );
}
