import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { useArrivals } from "../lib/arrivals.ts";
import { langOf } from "../inbox/List.tsx";
import { ApiError, tagOf, type CompanySuggestion, type Followed, type RefreshRun, type Task } from "../lib/api.ts";
import { formatRelative, isolate } from "../lib/format.ts";
import { useLang } from "../lib/i18n.tsx";
import { hrefFor, onLinkClick } from "../lib/nav.ts";
import { useNow } from "../lib/now.ts";
import { Button, TextLink } from "../ui/Button.tsx";
import { FIND_ICON, Icon } from "../ui/Icon.tsx";
import { ActionMenu, type MenuAction } from "../ui/Menu.tsx";
import { Scroll } from "../ui/Scroll.tsx";
import { Skeleton, State } from "../ui/State.tsx";
import { pageIn } from "../../server/text.ts";
import { InterestSection } from "./Interest.tsx";
import { Picker, type Pick } from "./Picker.tsx";
import {
  AGENT_CAN_READ, asQuery, aToZ, byLetter, choicesOf, detailOf, DIGITS, doubtSaid, endOf, failureOf, isLink, lineOf, needsAttention, offersLinkedIn, pendingFollows, PROBLEMS, readNotes,
  relinkKey, rowState, sourceLine, summary, type Fix, type FollowTask, type Line, type RowState,
} from "./model.ts";
import type { Doubt } from "../../server/discover/careers_check.ts";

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
  // Reads this company on LinkedIn only from the next check on: for a careers page the app cannot use.
  onLinkedInOnly: (company: Followed) => void;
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
// With no AI chosen, the field says that a description needs one. After "Give a page instead" the words are back in the
// field, and a line under it asks for the page's link. The list holds the text, which is what puts the words back.
function Add({ onFollow, field, aiChosen, text, onText, askingPage }: {
  onFollow: (query: string) => Promise<unknown>;
  field: RefObject<HTMLInputElement | null>;
  aiChosen: boolean;
  text: string;
  onText: (next: string) => void;
  askingPage: boolean;
}) {
  const { t } = useLang();
  const [busy, setBusy] = useState(false);
  // What went wrong, with the words it went wrong for: it goes away as soon as the field holds other words.
  const [failed, setFailed] = useState<{ kind: "files" | "offline" | "stopped"; text: string } | null>(null);
  const failure = failed?.text === text ? failed.kind : null;
  const submit = async () => {
    const { query } = asQuery(text);
    if (!query || busy) return;
    setBusy(true);
    setFailed(null);
    try {
      await onFollow(query);
      onText("");
      // The button goes disabled with the field empty: focus goes back to the field, never to the page.
      field.current?.focus();
    } catch (err) {
      setFailed({ text, kind: err instanceof ApiError && err.code === "bad_files" ? "files" : err instanceof ApiError && err.code === "offline" ? "offline" : "stopped" });
    } finally {
      setBusy(false);
    }
  };
  const pageHint = aiChosen && askingPage && !pageIn(text);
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
          aria-describedby={[failure ? "co-add-error" : "", aiChosen ? "" : "co-add-hint", pageHint ? "co-page-hint" : ""].filter(Boolean).join(" ") || undefined}
          onChange={(e) => onText(e.target.value)}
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
      {pageHint && (
        <p id="co-page-hint" className="co-cover" data-hint="give-page">
          {t("companies.add.pageHint")}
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

// Failures a description ends in that a page the person gives can answer: the search refused, nothing it found fits, or
// no page could be read.
const GIVES_PAGE = new Set(["describe_refused", "no_fit", "page_unread"]);
const RETRIES = new Set(["stopped", "ai_failed", "search_refused", "describe_refused", "page_unread"]);

// A follow that is not a company yet: finding or reading its careers page, or stopped, with why and what to do.
function Pending({ task, handlers, onUseLink, onGivePage }: { task: FollowTask; handlers: FollowedHandlers; onUseLink: () => void; onGivePage: (words: string) => void }) {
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
            {RETRIES.has(failure) && (
              <Button size="sm" onClick={() => handlers.onRetry(task)} data-action="retry">
                {t("companies.failed.retry")}
              </Button>
            )}
            {offersLinkedIn(failure) && (
              <Button size="sm" onClick={() => handlers.onFollowLinkedIn(task)} data-action="follow-linkedin">
                {t("companies.failed.followLinkedin")}
              </Button>
            )}
            {GIVES_PAGE.has(failure) && (
              <Button
                size="sm"
                onClick={() => {
                  handlers.onDismiss(task);
                  onGivePage(pageIn(subject)?.words ?? subject);
                }}
                data-action="give-page"
              >
                {t("companies.failed.givePage")}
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

// What line two says, from a string that marks each name or host in it with `isolate` (so the tip and a screen reader get
// the same string whole). A value is a box of its own with its own direction: when the line is too narrow, it is cut at its
// own end ("Riyadh Dig...", "careers.exam..."). Left in the sentence, a Latin name in an Arabic line is cut at its start,
// and the ellipsis sits inside it. The words around a value are boxes of their own that keep their spaces and never shrink.
const MARKED = /\u2068([^\u2069]*)\u2069/;
function Said({ text, className = "co-text" }: { text: string; className?: string }) {
  const { lang } = useLang();
  const bits = text.split(MARKED);
  if (bits.length === 1) return <span className={className}>{text}</span>;
  return (
    <span className={`${className} co-words`}>
      {bits.map((bit, i) =>
        i % 2 === 1 ? (
          <bdi key={i} className="co-val" dir="auto" lang={langOf(bit, lang)}>
            {bit}
          </bdi>
        ) : bit ? (
          <span key={i}>{bit}</span>
        ) : null,
      )}
    </span>
  );
}

// A small underlined action on line two, at the height of its text, so the row keeps its height. `item` names the row
// for a screen reader, since every row has its own "Try again".
function Act({ children, onClick, action, item, describedBy }: { children: string; onClick: () => void; action: string; item: string; describedBy?: string }) {
  const { t } = useLang();
  return (
    <button type="button" className="co-act" onClick={onClick} data-action={action} aria-label={t("common.forItem", { action: children, title: item })} aria-describedby={describedBy}>
      {children}
    </button>
  );
}

type Row = { company: Followed; state: RowState; line: Line; relinkFailed: Task | null };

// One followed company, always two lines at one height. Line one: the name, then at its end what the company has in the
// Inbox (or Look now) and the "..." menu. Line two: one thing about it, with the one action that answers it. What the last
// read found and how sits behind line two, for whoever points at it; the menu holds every other action.
function CompanyRow({ row, isNew, index, handlers }: { row: Row; isNew: boolean; index: number; handlers: FollowedHandlers }) {
  const { t, lang, count } = useLang();
  const now = useNow();
  const { company, state, line, relinkFailed } = row;
  const inbox = `/?q=${encodeURIComponent(company.name)}`;
  const busy = line.kind === "looking";
  // A company with no careers page is read on LinkedIn alone: it has no page to open, and a link can be added.
  const { careersUrl } = company;
  const linkedinOnly = careersUrl === null;
  const held = company.page?.state === "held";
  // A page the check doubts, held or already read before it was judged, can be kept as it is.
  const keepable = held || company.page?.doubt != null;
  const behindId = `co-behind-${index}`;
  const forRow = (action: string) => t("common.forItem", { action, title: company.name });
  const menu: MenuAction[] = [
    ...(busy ? [] : [{ id: "look", label: t("companies.menu.look"), icon: FIND_ICON, onSelect: () => handlers.onLook(company) }]),
    // A doubted page can be kept from the menu, also when a problem has line two.
    ...(busy || !keepable ? [] : [{ id: "confirm", label: t("companies.page.use"), icon: "check" as const, onSelect: () => handlers.onConfirm(company) }]),
    ...(careersUrl === null ? [] : [{ id: "open", label: t("companies.menu.open"), icon: "arrow-square-out" as const, onSelect: () => window.open(careersUrl, "_blank", "noopener,noreferrer") }]),
    // The choice only shows while LinkedIn is on, and only for a company that has a careers page to fall back on.
    ...(busy || careersUrl === null ? [] : company.source.linkedin
      ? [{ id: "linkedin-off", label: t("companies.menu.linkedinOff"), icon: "eye-slash" as const, onSelect: () => handlers.onLinkedIn(company, false) }]
      : company.source.optedOut ? [{ id: "linkedin-on", label: t("companies.menu.linkedinOn"), icon: "eye" as const, onSelect: () => handlers.onLinkedIn(company, true) }] : []),
    // Dropping the careers page for LinkedIn alone, for a page the app cannot use; also only while LinkedIn is on.
    ...(busy || careersUrl === null || !(company.source.linkedin || company.source.optedOut) ? [] : [{ id: "linkedin-only", label: t("companies.menu.linkedinOnly"), icon: "globe" as const, onSelect: () => handlers.onLinkedInOnly(company) }]),
    ...(busy ? [] : [{ id: "relink", label: t(linkedinOnly ? "companies.menu.addLink" : "companies.menu.relink"), icon: "link-simple" as const, onSelect: () => handlers.onRelink(company) }]),
    // The careers finder looks again from the company's name, for a page the app is not sure of.
    ...(busy || !company.page ? [] : [{ id: "find", label: t("companies.menu.find"), icon: FIND_ICON, onSelect: () => handlers.onFind(company) }]),
    ...(busy ? [] : [{ id: "rename", label: t("companies.menu.rename"), icon: "pencil-simple" as const, onSelect: () => handlers.onRename(company) }]),
    ...(busy || !company.robotsAllowed ? [] : [{ id: "robots-off", label: t("companies.menu.robotsOff"), icon: "eye-slash" as const, onSelect: () => handlers.onAllowRobots(company, false) }]),
    "separator",
    { id: "unfollow", label: t("companies.menu.unfollow"), icon: "minus", onSelect: () => handlers.onUnfollow(company) },
  ];
  const act: Record<Fix, ReactNode> = {
    retry: <Act item={company.name} onClick={() => handlers.onLook(company)} action="retry">{t("companies.fix.retry")}</Act>,
    relink: <Act item={company.name} onClick={() => handlers.onRelink(company)} action="relink">{t(linkedinOnly ? "companies.fix.addLink" : "companies.fix.relink")}</Act>,
    settings: (
      <a className="co-act" href={hrefFor(SETTINGS)} onClick={onLinkClick(SETTINGS)} data-action="open-settings">
        {t(line.kind === "problem" && line.problem === "linkedin_off" ? "companies.fix.settings" : "companies.fix.openSettings")}
      </a>
    ),
    allow: (
      <Act item={company.name} onClick={() => handlers.onAllowRobots(company, true)} action="allow-robots" describedBy={behindId}>
        {t("companies.fix.allow")}
      </Act>
    ),
    open: careersUrl && (
      <a className="co-act" href={careersUrl} target="_blank" rel="noopener noreferrer" data-action="open">
        {t("companies.fix.open")}
      </a>
    ),
  };

  // What sits behind line two: the sources when they are not the usual two, what the last read found and how, and for a
  // problem what it means for the person, the site's own error, and when it last worked.
  const behind: string[] = [];
  const source = sourceLine(company);
  if (source) behind.push(t(source));
  if (line.kind === "problem") {
    if (line.problem === "needs_visible") behind.push(t("companies.problem.needs_visible.how"));
    // Reading it anyway is the person's choice, and what it risks is said before they make it.
    if (line.fix === "allow") behind.push(t("companies.robots.ask"));
    if (PROBLEMS[line.problem].unread) behind.push(t(linkedinOnly && line.problem === "linkedin_off" ? "companies.cover.linkedinOff" : "companies.cover.none"));
    // A site that keeps the app's browser out can still be read by the person's AI agent, in its own browser.
    if (!linkedinOnly && AGENT_CAN_READ.has(line.problem)) behind.push(t("companies.ask.agent"));
    const detail = detailOf(company);
    if (detail?.kind === "http") behind.push(t("companies.read.http", { status: detail.status }));
    if (detail?.kind === "raw") behind.push(`${t("companies.read.detail")} ${detail.text}`);
    if (line.lastReachedAt) behind.push(t("companies.cover.lastRead", { when: formatRelative(new Date(line.lastReachedAt), now, lang) }));
    // A company that keeps failing is read once a day (server/rotation.ts); a calm row says so on line two itself.
    if (company.held === "failing") behind.push(t("companies.row.held.failing"));
  } else if (line.kind !== "looking") {
    behind.push(...readNotes(company).map((n) => (n.n === undefined ? t(n.key, n.vars) : count(n.key, n.n, n.vars))));
    if (line.kind !== "ok" && state.kind === "ok") behind.push(t("companies.row.looked", { when: formatRelative(new Date(state.checkedAt), now, lang) }));
  }
  const detail = line.kind === "problem" ? detailOf(company)?.kind : undefined;
  // A held page, or a read one the check doubts, says which site it doubts and why: a short sentence on line two, and a
  // fuller one, naming the company's own site or the job site's owner, leading what sits behind it.
  const doubted = line.kind === "held" || (line.kind === "from" && line.doubt) ? doubtSaid(line.doubt) : null;
  const named = doubted && (line.kind === "held" || line.kind === "from")
    ? { host: isolate(line.host), ...(doubted.vars.site && { site: isolate(doubted.vars.site) }), ...(doubted.vars.owner && { owner: isolate(doubted.vars.owner) }) }
    : {};
  // The sentence line two says when something asks for the person. A narrow row cuts it short, so it also leads what
  // sits behind the line. Without a careers page, "did not answer" is LinkedIn's doing.
  const said =
    line.kind === "relinkFailed" ? t("companies.relink.failed")
    : line.kind === "problem" ? t(linkedinOnly && line.problem === "no_answer" ? "companies.problem.no_answer.linkedin" : `companies.problem.${line.problem}`)
    : doubted ? t(doubted.key, named)
    : null;
  const lead = doubted?.why ? [t(doubted.why, named), ...(company.page?.waiting ? [t("companies.page.why.note")] : [])] : said ? [said] : [];
  const tip = [...lead, ...behind];

  const two = (() => {
    switch (line.kind) {
      case "looking":
        return (
          <span className="co-say" role="status">
            <Icon name="circle-notch" size={14} className="spin" />
            <span className="co-text">{t(line.what === "relink" ? "companies.row.relinking" : "companies.row.looking")}</span>
          </span>
        );
      case "relinkFailed":
        return (
          <>
            <Icon name="warning-circle" size={15} />
            <span className="co-text">{said}</span>
            {act.relink}
            <Act item={company.name} onClick={() => handlers.onDismiss(relinkFailed!)} action="dismiss">{t("companies.failed.dismiss")}</Act>
          </>
        );
      case "problem":
        return (
          <>
            {line.problem !== "busy" && <Icon name="warning-circle" size={15} />}
            <span className="co-text">{said}</span>
            {act[line.fix]}
          </>
        );
      // Which site it doubts and why, with the ways out: look at the page, or give another link. Using it as it is
      // stays in the menu. A read page the check doubts says the same, its jobs still shown.
      case "held":
      case "from":
        if (!doubted) return (
          <>
            <span className="co-text" data-parts="">
              {state.kind === "ok" && <span>{t("companies.row.looked", { when: formatRelative(new Date(state.checkedAt), now, lang) })}</span>}
              <Said className="co-part" text={t("companies.page.from", { host: isolate(line.host) })} />
            </span>
            <Act item={company.name} onClick={() => handlers.onRelink(company)} action="relink">{t("companies.page.change")}</Act>
          </>
        );
        return (
          <>
            <Icon name="warning-circle" size={15} />
            <Said text={said!} />
            {act.open}
            {act.relink}
          </>
        );
      case "interest":
        return <span className="co-text">{t("companies.row.interest")}</span>;
      case "new":
        return <span className="co-text">{t(line.held === "later" ? "companies.row.held.later" : "companies.row.new")}</span>;
      case "ok":
        return (
          <span className="co-text" data-parts="">
            <span>{t("companies.row.looked", { when: formatRelative(new Date(line.checkedAt), now, lang) })}</span>
            {line.held && <span data-held={line.held}>{t(`companies.row.held.${line.held}`)}</span>}
          </span>
        );
    }
  })();

  const end = endOf(company, state);
  return (
    <li
      className="co-row"
      data-company={company.name}
      data-state={state.kind}
      data-line={line.kind}
      data-attention={needsAttention(line) ? "" : undefined}
      data-page={line.kind === "held" ? "held" : line.kind === "from" ? "unsure" : undefined}
      data-new={isNew ? "" : undefined}
      style={{ "--i": index } as CSSProperties}
    >
      <bdi className="co-name" lang={langOf(company.name, lang)} title={company.name}>
        {company.name}
      </bdi>
      <div className="co-end">
        {end.kind === "jobs" ? (
          <a className="co-jobs" href={hrefFor(inbox)} onClick={onLinkClick(inbox)} aria-label={count("companies.row.inboxLabel", end.n, { name: company.name })} data-action="jobs">
            {count("companies.row.inbox", end.n)}
            <Icon name="arrow-right" size={15} />
          </a>
        ) : end.kind === "nothing" ? (
          <span className="co-nothing">{t("companies.row.nothing")}</span>
        ) : end.kind === "look" ? (
          <button type="button" className="co-look" onClick={() => handlers.onLook(company)} aria-label={forRow(t("companies.row.lookNow"))} data-action="look">
            {t("companies.row.lookNow")}
          </button>
        ) : null}
        <ActionMenu label={t("companies.menu.label", { name: company.name })} actions={menu} />
      </div>
      <div
        className="co-line"
        data-tone={needsAttention(line) ? "attention" : undefined}
        data-held={company.held ?? undefined}
        data-read={behind.length > 0 ? "" : undefined}
        data-detail={detail}
        data-robots-ask={line.kind === "problem" && line.fix === "allow" ? "" : undefined}
        title={tip.length > 0 ? tip.join("\n") : undefined}
      >
        {two}
        {/* The same, for the keyboard and screen readers: read in order after line two, and shown under the row while
            focus is in it, without changing the row's height. */}
        {tip.length > 0 && (
          <>
            <span className="sr-only" id={behindId}>
              {tip.join(" ")}
            </span>
            <span className="co-behind" aria-hidden="true">
              {tip.map((s) => (
                <span key={s}>{s}</span>
              ))}
            </span>
          </>
        )}
      </div>
    </li>
  );
}

// The letters down the list's far side, only those the list has, in its order. One stop in the tab order: the arrows,
// Home and End move along it, Enter or a click brings that letter's companies to the top.
function Rail({ letters, scroller }: { letters: string[]; scroller: RefObject<HTMLDivElement | null> }) {
  const { t } = useLang();
  const [current, setCurrent] = useState(0);
  const [focus, setFocus] = useState(0);
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);

  useEffect(() => {
    const box = scroller.current;
    if (!box) return;
    const onScroll = () => {
      // The letter whose names are at the top: the last group that starts at or above it.
      const groups = [...box.querySelectorAll<HTMLElement>(".co-group")];
      const top = box.getBoundingClientRect().top;
      let at = 0;
      groups.forEach((g, i) => {
        if (g.getBoundingClientRect().top - top <= 2) at = i;
      });
      setCurrent(at);
    };
    onScroll();
    box.addEventListener("scroll", onScroll, { passive: true });
    return () => box.removeEventListener("scroll", onScroll);
  }, [scroller, letters.length]);

  // A click glides to the letter; Enter or Space jumps, as keyboard actions do not animate.
  const go = (i: number, keyboard: boolean) => {
    // The group, not its letter: a letter held at the top is already "in view" and would not move.
    const group = scroller.current?.querySelectorAll<HTMLElement>(".co-group")[i];
    if (!group) return;
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    group.scrollIntoView({ block: "start", behavior: still || keyboard ? "auto" : "smooth" });
    setCurrent(i);
  };
  const move = (e: KeyboardEvent) => {
    const next = e.key === "ArrowDown" ? focus + 1 : e.key === "ArrowUp" ? focus - 1 : e.key === "Home" ? 0 : e.key === "End" ? letters.length - 1 : null;
    if (next === null) return;
    e.preventDefault();
    const i = Math.max(0, Math.min(letters.length - 1, next));
    setFocus(i);
    buttons.current[i]?.focus();
  };

  return (
    <div className="co-rail" role="toolbar" aria-orientation="vertical" aria-label={t("companies.rail.label")} onKeyDown={move}>
      {letters.map((l, i) => (
        <button
          key={l}
          ref={(el) => {
            buttons.current[i] = el;
          }}
          type="button"
          tabIndex={i === focus ? 0 : -1}
          aria-label={l === DIGITS ? t("companies.rail.digits") : t("companies.rail.item", { l })}
          aria-current={i === current ? "true" : undefined}
          lang={script(l) === "arab" ? "ar" : undefined}
          data-gap={i > 0 && script(l) !== script(letters[i - 1]!) ? "" : undefined}
          onFocus={() => setFocus(i)}
          onClick={(e) => go(i, e.detail === 0)}
        >
          {l}
        </button>
      ))}
    </div>
  );
}

const script = (l: string) => (l === DIGITS ? "#" : /[A-Z]/.test(l) ? "latn" : "arab");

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
  const { t, count, lang } = useLang();
  const field = useRef<HTMLInputElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const [only, setOnly] = useState(false);
  const [text, setText] = useState("");
  // "Give a page instead" put the description back in the field: the hint under it asks for the page's link.
  const [askingPage, setAskingPage] = useState(false);

  const relinkFailed = (name: string) => {
    const task = tasks.find((x) => x.key === relinkKey(name));
    return task?.finished && !task.finished.ok && !dismissed.has(tagOf(task)) ? task : null;
  };
  const pending = pendingFollows(tasks, { suggestions, dismissed });
  const all: Row[] = aToZ(companies, lang).map((company) => {
    const state = rowState(company, { refresh, tasks });
    const failed = relinkFailed(company.name);
    return { company, state, line: lineOf(company, state, !!failed), relinkFailed: failed };
  });
  const head = summary(all.map((r) => r.line));
  // The filter turns itself off once nothing needs the person.
  const filtering = only && !!head?.attention;
  const rows = filtering ? all.filter((r) => needsAttention(r.line)) : all;
  // The filter shows its few rows as one run, with no letters over them.
  const grouped = !filtering;
  const groups = byLetter(rows);

  // Rows stagger in once, on the first paint. After that only a company new to the list (a follow, an Undo) animates.
  const [first, setFirst] = useState(true);
  useEffect(() => {
    const timer = setTimeout(() => setFirst(false), 900);
    return () => clearTimeout(timer);
  }, []);
  const isNew = useArrivals(companies.map((c) => c.name));

  const onText = (next: string) => {
    setText(next);
    if (!next.trim()) setAskingPage(false);
  };
  const givePage = (words: string) => {
    setText(`${words} `);
    setAskingPage(true);
    field.current?.focus();
  };

  let index = 0;
  const companyRow = (row: Row) => <CompanyRow key={row.company.name} row={row} isNew={isNew(row.company.name)} index={index++} handlers={handlers} />;

  return (
    <>
      <header className="co-head">
        <div className="co-count">
          <h2>{companies.length ? count("companies.count", companies.length) : t("companies.title")}</h2>
          {head?.attention ? (
            <button type="button" className="co-attn" aria-pressed={filtering} onClick={() => setOnly(!filtering)} data-action="attention">
              {count(head.key, head.n!)}
              {filtering && <Icon name="x" size={14} />}
            </button>
          ) : (
            head && <p>{head.n === undefined ? t(head.key) : count(head.key, head.n)}</p>
          )}
        </div>
        <Add onFollow={handlers.onFollow} field={field} aiChosen={aiChosen} text={text} onText={onText} askingPage={askingPage} />
      </header>
      <div className="co-body" data-rail={grouped && groups.length > 1 ? "" : undefined}>
        {grouped && groups.length > 1 && <Rail letters={groups.map((g) => g.letter)} scroller={scroller} />}
        <Scroll ref={scroller} data-first={first ? "" : undefined}>
          {companies.length === 0 && pending.length === 0 ? (
            <div className="co-empty">
              <State title={t("companies.empty.title")} body={t("companies.empty.body")} />
            </div>
          ) : (
            <>
              {!filtering && <InterestSection companies={all.map((r) => r.company)} onChange={handlers.onInterest} />}
              {pending.length > 0 && !filtering && (
                <ul className="co-rows co-pending">
                  {pending.map((task) => {
                    const choices = choicesOf(task);
                    return choices ? (
                      <Picker key={`task-${task.id}`} task={task} choices={choices} onPick={handlers.onPick} onDismiss={handlers.onDismiss} />
                    ) : (
                      <Pending key={`task-${task.id}`} task={task} handlers={handlers} onUseLink={() => field.current?.focus()} onGivePage={givePage} />
                    );
                  })}
                </ul>
              )}
              {grouped ? (
                <div className="co-groups" aria-label={t("companies.list.label")} role="group">
                  {groups.map((g) => (
                    <section key={g.letter} className="co-group" aria-labelledby={`co-letter-${g.letter}`}>
                      <h3 className="co-letter" id={`co-letter-${g.letter}`} aria-label={g.letter === DIGITS ? t("companies.rail.digits") : undefined}>
                        {g.letter}
                        <span className="co-rule" aria-hidden="true" />
                      </h3>
                      <ul className="co-rows">{g.rows.map(companyRow)}</ul>
                    </section>
                  ))}
                </div>
              ) : (
                rows.length > 0 && (
                  <ul className="co-rows" aria-label={t("companies.list.label")}>
                    {rows.map(companyRow)}
                  </ul>
                )
              )}
            </>
          )}
        </Scroll>
      </div>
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
