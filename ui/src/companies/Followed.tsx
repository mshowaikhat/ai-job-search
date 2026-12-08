import { useEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from "react";
import { useArrivals } from "../lib/arrivals.ts";
import { langOf } from "../inbox/List.tsx";
import { ApiError, tagOf, type CompanySuggestion, type Followed, type RefreshRun, type Task } from "../lib/api.ts";
import { formatRelative } from "../lib/format.ts";
import { useLang } from "../lib/i18n.tsx";
import { hrefFor, onLinkClick } from "../lib/nav.ts";
import { useNow } from "../lib/now.ts";
import { Button, TextLink } from "../ui/Button.tsx";
import { FIND_ICON, Icon } from "../ui/Icon.tsx";
import { ActionMenu, type MenuAction } from "../ui/Menu.tsx";
import { Scroll } from "../ui/Scroll.tsx";
import { Skeleton, State } from "../ui/State.tsx";
import { InterestSection } from "./Interest.tsx";
import { Picker, type Pick } from "./Picker.tsx";
import { asQuery, choicesOf, detailOf, failureOf, inOrder, isLink, offersLinkedIn, pendingFollows, PROBLEMS, readNotes, relinkKey, rowState, sourceLine, summary, type Fix, type FollowTask, type RowState } from "./model.ts";

const SETTINGS = "/settings";

export const rowOf = (name: string) => document.querySelector<HTMLElement>(`[data-company="${CSS.escape(name)}"]`);

export type FollowedHandlers = {
  onFollow: (query: string) => Promise<unknown>;
  onUnfollow: (company: Followed) => void;
  onLook: (company: Followed) => void;
  onRelink: (company: Followed) => void;
  // Keeps a careers page the app was not sure of as the person's own: its held jobs reach the Inbox.
  onConfirm: (company: Followed) => void;
  // Runs the careers finder again for the company, from its name.
  onFind: (company: Followed) => void;
  onRename: (company: Followed) => void;
  // Allows (or stops allowing) reading this company despite its robots.txt; allowing also looks again.
  onAllowRobots: (company: Followed, allow: boolean) => void;
  // Marks a register-interest task done or skipped, or puts it back to do.
  onInterest: (company: Followed, task: Followed["interest"][number], next: Followed["interest"][number]["state"]) => void;
  // Reads this company on LinkedIn too (true) or on its careers page only (false), from the next check on.
  onLinkedIn: (company: Followed, read: boolean) => void;
  onRetry: (task: Task) => void;
  // Follows the companies ticked among the ones a description found, each by name, and puts the list away.
  onPick: (task: FollowTask, picks: Pick[]) => void;
  // Follows a company no careers page was found for on LinkedIn alone, by the name that was typed.
  onFollowLinkedIn: (task: FollowTask) => void;
  onDismiss: (task: Task) => void;
};

// A line of a row that says something is being done, with the turning mark.
function Working({ children }: { children: string }) {
  return (
    <p className="co-fact" role="status">
      <Icon name="circle-notch" size={14} className="spin" />
      {children}
    </p>
  );
}

// A line that says what went wrong, in words, with the mark that goes with it.
function Trouble({ children }: { children: ReactNode }) {
  return (
    <p className="co-trouble">
      <Icon name="warning-circle" size={16} />
      <span>{children}</span>
    </p>
  );
}

// The field that follows a company by its name or by the link to its careers page. The follow itself runs in the
// background and shows as a row at the top of the list; only a start the app refused is said here.
// With no AI chosen, the field says that a description needs one.
function Add({ onFollow, field, aiChosen }: { onFollow: (query: string) => Promise<unknown>; field: RefObject<HTMLInputElement | null>; aiChosen: boolean }) {
  const { t } = useLang();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<"files" | "offline" | "stopped" | null>(null);
  const submit = async () => {
    const { query } = asQuery(text);
    if (!query || busy) return;
    setBusy(true);
    setFailure(null);
    try {
      await onFollow(query);
      setText("");
      // The button goes disabled with the field empty: focus goes back to the field, never to the page.
      field.current?.focus();
    } catch (err) {
      setFailure(err instanceof ApiError && err.code === "bad_files" ? "files" : err instanceof ApiError && err.code === "offline" ? "offline" : "stopped");
    } finally {
      setBusy(false);
    }
  };
  return (
    <form
      className="co-add"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <div className="co-add-row">
        <input
          ref={field}
          className="input"
          value={text}
          dir="auto"
          autoComplete="off"
          spellCheck={false}
          placeholder={t("companies.add.placeholder")}
          aria-label={t("companies.add.label")}
          aria-invalid={failure ? true : undefined}
          aria-describedby={[failure ? "co-add-error" : "", aiChosen ? "" : "co-add-hint"].filter(Boolean).join(" ") || undefined}
          onChange={(e) => {
            setText(e.target.value);
            setFailure(null);
          }}
        />
        <Button variant="primary" icon="plus" busy={busy} busyLabel={t("companies.add.busy")} disabled={!text.trim()} onClick={() => void submit()} data-action="follow">
          {t("companies.add.action")}
        </Button>
      </div>
      {failure && (
        <p id="co-add-error" className="field-error" role="alert">
          {t(`companies.add.failed.${failure}`)}
        </p>
      )}
      {!aiChosen && (
        <p id="co-add-hint" className="co-cover" data-hint="needs-ai">
          {t("companies.add.needsAi")}{" "}
          <TextLink href={hrefFor(SETTINGS)} onClick={onLinkClick(SETTINGS)} data-action="open-settings">
            {t("companies.fix.openSettings")}
          </TextLink>
        </p>
      )}
    </form>
  );
}

// A follow that is not a company yet: finding or reading its careers page, or stopped, with why and what to do.
function Pending({ task, handlers, onUseLink }: { task: FollowTask; handlers: FollowedHandlers; onUseLink: () => void }) {
  const { t, lang } = useLang();
  const subject = task.subject ?? "";
  const link = isLink(task) && /^https?:\/\//i.test(subject);
  const failure = task.finished && !task.finished.ok ? failureOf(task.finished.code) : null;
  return (
    <li className="co-row" data-pending={failure ? "failed" : "working"} data-new="">
      <div className="co-main">
        <bdi className="co-name" dir={link ? "ltr" : "auto"} lang={langOf(subject, lang)}>
          {link ? subject.replace(/^https?:\/\/(?:www\.)?/i, "").replace(/\/$/, "") : subject}
        </bdi>
        {!failure && <Working>{t(isLink(task) ? "companies.pending.link" : task.stage === "asking" ? "companies.pending.asking" : "companies.pending.name")}</Working>}
      </div>
      {failure && (
        <div className="co-more">
          <Trouble>{t(`companies.failed.${failure}`)}</Trouble>
          <div className="co-fixes">
            {(failure === "stopped" || failure === "ai_failed" || failure === "search_refused") && (
              <Button size="sm" onClick={() => handlers.onRetry(task)} data-action="retry">
                {t("companies.failed.retry")}
              </Button>
            )}
            {offersLinkedIn(failure) && (
              <Button size="sm" onClick={() => handlers.onFollowLinkedIn(task)} data-action="follow-linkedin">
                {t("companies.failed.followLinkedin")}
              </Button>
            )}
            {(failure === "not_found" || failure === "posting" || failure === "search_refused" || offersLinkedIn(failure)) && (
              <Button
                size="sm"
                onClick={() => {
                  handlers.onDismiss(task);
                  onUseLink();
                }}
                data-action="use-link"
              >
                {t("companies.failed.useLink")}
              </Button>
            )}
            <button type="button" className="text-btn co-quiet" onClick={() => handlers.onDismiss(task)} data-action="dismiss">
              {t("companies.failed.dismiss")}
            </button>
          </div>
        </div>
      )}
    </li>
  );
}

// What a row says under the company's name. `held`: why the last look left it for later (server/rotation.ts).
function Fact({ state, todo, linkedinOnly, held }: { state: RowState; todo: boolean; linkedinOnly: boolean; held: Followed["held"] }) {
  const { t, lang } = useLang();
  const now = useNow();
  // A register-interest task still to do is said once, at the end of the muted line; the task itself is in the section above the list.
  const more = todo ? <span>{t("companies.row.interestTodo")}</span> : null;
  const later = held && <span data-held={held}>{t(`companies.row.held.${held}`)}</span>;
  switch (state.kind) {
    case "looking":
      return <Working>{t(state.what === "relink" ? "companies.row.relinking" : "companies.row.looking")}</Working>;
    case "ok":
      return <p className="co-fact">{t("companies.row.looked", { when: formatRelative(new Date(state.checkedAt), now, lang) })}{later}{more}</p>;
    case "new":
      return <p className="co-fact">{t("companies.row.new")}{later}{more}</p>;
    case "interest":
      return <p className="co-fact">{t("companies.row.interest")}{more}</p>;
    case "problem":
      // Without a careers page, "did not answer" is LinkedIn's doing.
      return (
        <>
          <Trouble>{t(linkedinOnly && state.problem === "no_answer" ? "companies.problem.no_answer.linkedin" : `companies.problem.${state.problem}`)}</Trouble>
          {later && <p className="co-fact">{later}</p>}
        </>
      );
  }
}

function Row({ company, state, relinkFailed, isNew, index, handlers }: {
  company: Followed; state: RowState; relinkFailed: Task | null; isNew: boolean; index: number; handlers: FollowedHandlers;
}) {
  const { t, lang, count } = useLang();
  const now = useNow();
  const inbox = `/?q=${encodeURIComponent(company.name)}`;
  const busy = state.kind === "looking";
  // A company with no careers page is read on LinkedIn alone: it has no page to open, and a link can be added.
  const { careersUrl } = company;
  const linkedinOnly = careersUrl === null;
  const menu: MenuAction[] = [
    ...(busy ? [] : [{ id: "look", label: t("companies.menu.look"), icon: FIND_ICON, onSelect: () => handlers.onLook(company) }]),
    ...(careersUrl === null ? [] : [{ id: "open", label: t("companies.menu.open"), icon: "arrow-square-out" as const, onSelect: () => window.open(careersUrl, "_blank", "noopener,noreferrer") }]),
    // The choice only shows while LinkedIn is on, and only for a company that has a careers page to fall back on.
    ...(busy || careersUrl === null ? [] : company.source.linkedin
      ? [{ id: "linkedin-off", label: t("companies.menu.linkedinOff"), icon: "eye-slash" as const, onSelect: () => handlers.onLinkedIn(company, false) }]
      : company.source.optedOut ? [{ id: "linkedin-on", label: t("companies.menu.linkedinOn"), icon: "eye" as const, onSelect: () => handlers.onLinkedIn(company, true) }] : []),
    ...(busy ? [] : [{ id: "relink", label: t(linkedinOnly ? "companies.menu.addLink" : "companies.menu.relink"), icon: "link-simple" as const, onSelect: () => handlers.onRelink(company) }]),
    // The careers finder looks again from the company's name, for a page the app is not sure of.
    ...(busy || !company.page ? [] : [{ id: "find", label: t("companies.menu.find"), icon: FIND_ICON, onSelect: () => handlers.onFind(company) }]),
    ...(busy ? [] : [{ id: "rename", label: t("companies.menu.rename"), icon: "pencil-simple" as const, onSelect: () => handlers.onRename(company) }]),
    ...(busy || !company.robotsAllowed ? [] : [{ id: "robots-off", label: t("companies.menu.robotsOff"), icon: "eye-slash" as const, onSelect: () => handlers.onAllowRobots(company, false) }]),
    "separator",
    { id: "unfollow", label: t("companies.menu.unfollow"), icon: "minus", onSelect: () => handlers.onUnfollow(company) },
  ];
  const fix: Record<Fix, ReactNode> = {
    retry: (
      <Button key="retry" size="sm" icon="arrows-clockwise" onClick={() => handlers.onLook(company)} data-action="retry">
        {t("companies.fix.retry")}
      </Button>
    ),
    relink: (
      <Button key="relink" size="sm" icon="link-simple" onClick={() => handlers.onRelink(company)} data-action="relink">
        {t(linkedinOnly ? "companies.fix.addLink" : "companies.fix.relink")}
      </Button>
    ),
    settings: (
      <TextLink key="settings" href={hrefFor(SETTINGS)} onClick={onLinkClick(SETTINGS)} icon="arrow-right" data-action="open-settings">
        {t(state.kind === "problem" && state.problem === "linkedin_off" ? "companies.fix.settings" : "companies.fix.openSettings")}
      </TextLink>
    ),
    allow: (
      <Button key="allow" size="sm" icon="eye" onClick={() => handlers.onAllowRobots(company, true)} data-action="allow-robots">
        {t("companies.fix.allow")}
      </Button>
    ),
    open: careersUrl && (
      <TextLink key="open" href={careersUrl} target="_blank" rel="noopener noreferrer" icon="arrow-square-out" data-action="open">
        {t("companies.fix.open")}
      </TextLink>
    ),
  };
  // What the problem means for the person: whether the company's jobs still arrive, and when it last worked. With no
  // careers page there is no other source: LinkedIn is the only place its jobs come from.
  const cover =
    state.kind === "problem" && (PROBLEMS[state.problem].unread || company.source.linkedin)
      ? [
          t(linkedinOnly ? (state.problem === "linkedin_off" ? "companies.cover.linkedinOff" : "companies.cover.none") : company.source.linkedin ? "companies.cover.linkedin" : "companies.cover.none"),
          ...(state.lastReachedAt ? [t("companies.cover.lastRead", { when: formatRelative(new Date(state.lastReachedAt), now, lang) })] : []),
        ].join(" ")
      : null;
  const notes = readNotes(company);
  const detail = detailOf(company);
  return (
    <li className="co-row" data-company={company.name} data-state={state.kind} data-new={isNew ? "" : undefined} style={{ "--i": index } as CSSProperties}>
      <div className="co-main">
        <bdi className="co-name" lang={langOf(company.name, lang)}>
          {company.name}
        </bdi>
        <Fact state={state} todo={company.interest.some((task) => task.state === "todo")} linkedinOnly={linkedinOnly} held={company.held} />
      </div>
      <div className="co-end">
        {company.inbox > 0 ? (
          <a className="co-jobs" href={hrefFor(inbox)} onClick={onLinkClick(inbox)} data-action="jobs">
            {count("companies.row.inbox", company.inbox)}
            <Icon name="arrow-right" size={15} />
          </a>
        ) : state.kind === "ok" && company.page?.state !== "held" ? (
          <span className="co-nothing">{t("companies.row.nothing")}</span>
        ) : state.kind === "new" ? (
          <Button size="sm" onClick={() => handlers.onLook(company)} data-action="look">
            {t("companies.row.lookNow")}
          </Button>
        ) : null}
        <ActionMenu label={t("companies.menu.label", { name: company.name })} actions={menu} />
      </div>
      {state.kind !== "looking" && (
        <div className="co-more" data-read="">
          <p className="co-cover" data-source="">
            {t(sourceLine(company))}
          </p>
          {notes.length > 0 && <p className="co-cover">{notes.map((n) => (n.n === undefined ? t(n.key, n.vars) : count(n.key, n.n, n.vars))).join(" ")}</p>}
        </div>
      )}
      {state.kind === "problem" && (
        <div className="co-more">
          {detail?.kind === "http" && (
            <p className="co-cover" data-detail="http">
              {t("companies.read.http", { status: detail.status })}
            </p>
          )}
          {detail?.kind === "slow" && (
            <p className="co-cover" data-detail="slow">
              {t("companies.read.slow")}
            </p>
          )}
          {detail?.kind === "raw" && (
            <p className="co-cover" data-detail="raw">
              {t("companies.read.detail")} <bdi dir="ltr" lang="en">{detail.text}</bdi>
            </p>
          )}
          {cover && <p className="co-cover">{cover}</p>}
          {state.problem === "robots" && !company.robotsAllowed && <p className="co-cover" data-robots-ask="">{t("companies.robots.ask")}</p>}
          <div className="co-fixes">{PROBLEMS[state.problem].fixes.filter((f) => f !== "allow" || !company.robotsAllowed).map((f) => fix[f])}</div>
        </div>
      )}
      {company.page?.state === "unsure" && state.kind !== "looking" && (
        <div className="co-more" data-page="unsure">
          <p className="co-cover">
            {t("companies.page.from", { host: company.page.host })}{" "}
            <button type="button" className="text-btn co-quiet" onClick={() => handlers.onRelink(company)} data-action="relink">
              {t("companies.page.change")}
            </button>
          </p>
        </div>
      )}
      {company.page?.state === "held" && state.kind !== "looking" && (
        <div className="co-more" data-page="held">
          {/* Each sentence is isolated, so a count after a name in another script stays in its own sentence. */}
          <Trouble>
            <bdi>{t("companies.page.held", { host: company.page.host, name: company.name })}</bdi>
            {company.page.waiting > 0 && (
              <>
                {" "}
                <bdi>{count("companies.page.waiting", company.page.waiting)}</bdi>
              </>
            )}
          </Trouble>
          <div className="co-fixes">
            <Button size="sm" icon="check" onClick={() => handlers.onConfirm(company)} data-action="confirm">
              {t("companies.page.use")}
            </Button>
            <Button size="sm" icon="link-simple" onClick={() => handlers.onRelink(company)} data-action="relink">
              {t("companies.page.change")}
            </Button>
            {fix.open}
          </div>
        </div>
      )}
      {relinkFailed && state.kind !== "looking" && (
        <div className="co-more">
          <Trouble>{t("companies.relink.failed")}</Trouble>
          <div className="co-fixes">
            {fix.relink}
            <button type="button" className="text-btn co-quiet" onClick={() => handlers.onDismiss(relinkFailed)} data-action="dismiss">
              {t("companies.failed.dismiss")}
            </button>
          </div>
        </div>
      )}
    </li>
  );
}

type Props = {
  companies: Followed[];
  refresh: RefreshRun | null | undefined;
  tasks: readonly Task[];
  suggestions: readonly CompanySuggestion[];
  dismissed: ReadonlySet<string>;
  handlers: FollowedHandlers;
  aiChosen: boolean;
};

export function FollowedList({ companies, refresh, tasks, suggestions, dismissed, handlers, aiChosen }: Props) {
  const { t, count } = useLang();
  const field = useRef<HTMLInputElement>(null);
  const pending = pendingFollows(tasks, { suggestions, dismissed });
  const rows = inOrder(companies).map((company) => ({ company, state: rowState(company, { refresh, tasks }) }));
  const line = summary(rows.map((r) => r.state));

  // Rows stagger in once, on the first paint. After that only a company new to the list (a follow, an Undo) animates.
  const [first, setFirst] = useState(true);
  useEffect(() => {
    const timer = setTimeout(() => setFirst(false), 900);
    return () => clearTimeout(timer);
  }, []);
  const isNew = useArrivals(companies.map((c) => c.name));

  const relinkFailed = (name: string) => {
    const task = tasks.find((x) => x.key === relinkKey(name));
    return task?.finished && !task.finished.ok && !dismissed.has(tagOf(task)) ? task : null;
  };

  return (
    <>
      <header className="co-head">
        <div className="co-count">
          <h2>{companies.length ? count("companies.count", companies.length) : t("companies.title")}</h2>
          {line && <p>{line.n === undefined ? t(line.key) : count(line.key, line.n)}</p>}
        </div>
        <Add onFollow={handlers.onFollow} field={field} aiChosen={aiChosen} />
      </header>
      <Scroll data-first={first ? "" : undefined}>
        {companies.length === 0 && pending.length === 0 ? (
          <div className="co-empty">
            <State title={t("companies.empty.title")} body={t("companies.empty.body")} />
          </div>
        ) : (
          <>
            <InterestSection companies={rows.map((r) => r.company)} onChange={handlers.onInterest} />
            <ul className="co-rows" aria-label={t("companies.list.label")}>
              {pending.map((task) => {
                const choices = choicesOf(task);
                return choices ? (
                  <Picker key={`task-${task.id}`} task={task} choices={choices} onPick={handlers.onPick} onDismiss={handlers.onDismiss} />
                ) : (
                  <Pending key={`task-${task.id}`} task={task} handlers={handlers} onUseLink={() => field.current?.focus()} />
                );
              })}
              {rows.map(({ company, state }, i) => (
                <Row
                  key={company.name}
                  company={company}
                  state={state}
                  relinkFailed={relinkFailed(company.name)}
                  isNew={isNew(company.name)}
                  index={i}
                  handlers={handlers}
                />
              ))}
            </ul>
          </>
        )}
      </Scroll>
    </>
  );
}

export function FollowedSkeleton() {
  return (
    <>
      <header className="co-head">
        <Skeleton width={170} height={30} />
        <Skeleton width="100%" height={36} />
      </header>
      <div className="co-skeleton" aria-hidden="true">
        {[34, 26, 40, 30, 36].map((w) => (
          <div key={w}>
            <Skeleton width={`${w}%`} height={14} />
            <Skeleton width={`${w - 12}%`} height={11} />
          </div>
        ))}
      </div>
    </>
  );
}
