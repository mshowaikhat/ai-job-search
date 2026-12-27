import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  getJob, jobKey, picturePath, translateKey, translateTask, type InboxDetail, type InboxEntry, type ScoringQueue, type ScoringRun, type Status,
} from "../lib/api.ts";
import { currencySymbol, formatDayAgo, formatLongDate, formatNumber, postedDay, type Lang } from "../lib/format.ts";
import { useLang } from "../lib/i18n.tsx";
import { hrefFor, onLinkClick } from "../lib/nav.ts";
import { useNow } from "../lib/now.ts";
import { joinPlaces, placeName } from "../lib/places.ts";
import { postingBlocks, textLang } from "../lib/posting.ts";
import { begin, useTasks } from "../lib/tasks.ts";
import { Button, TextLink } from "../ui/Button.tsx";
import { FitMark } from "../ui/FitMark.tsx";
import { Icon } from "../ui/Icon.tsx";
import { ActionMenu, type MenuAction } from "../ui/Menu.tsx";
import { Scroll } from "../ui/Scroll.tsx";
import { Skeleton, State } from "../ui/State.tsx";
import { ToastSlot } from "../ui/Toast.tsx";
import { dayOf, daysUntil } from "../tracker/model.ts";
import { causeOf } from "../../server/scoring/cause.ts";
import { stopWords } from "../shell/findStatus.ts";
import { AgencyMark, langOf, ProgramMark } from "./List.tsx";
import { asideReason, foundOn, isRemoved, readsTexts, scoreState } from "./model.ts";

function salaryText(job: InboxEntry, lang: Lang, t: ReturnType<typeof useLang>["t"]): string {
  const s = job.salary;
  if (!s) return job.salaryText ?? t("pane.notStated");
  const currency = s.currency ? currencySymbol(s.currency, lang) : "";
  const n = (v: number) => formatNumber(v, lang);
  const amount =
    s.min !== null && s.max !== null && s.min !== s.max ? t("pane.salary.range", { currency, min: n(s.min), max: n(s.max) })
    : s.min !== null ? (s.max === null ? t("pane.salary.from", { currency, min: n(s.min) }) : `${currency} ${n(s.min)}`.trim())
    : t("pane.salary.upTo", { currency, max: n(s.max!) });
  return s.period ? t(`pane.salary.${s.period}`, { amount: amount.trim() }) : amount.trim();
}

// A job's facts in a row, its last day to apply among them. `applyBy` is that day as the screen knows it (the Tracker's
// own), else the one the posting states.
export function Facts({ job, applyBy = job.closesOn }: { job: InboxEntry; applyBy?: string | null }) {
  const { t, lang } = useLang();
  const now = useNow();
  const where = [job.location, ...job.places].filter((p): p is string => !!p).map((p) => placeName(p, lang));
  const posted = postedDay(job.postedAt);
  const facts: [string, string][] = [];
  if (where.length) facts.push([t("pane.where"), joinPlaces(where.length > 1 ? where.map((p) => p.split(/[,،]/)[0]!.trim()) : where, lang)]);
  facts.push(
    posted
      ? [t("pane.posted"), formatLongDate(posted, lang, now)]
      : [t("pane.found"), formatDayAgo(new Date(job.firstSeen), now, lang).replace(/^./, (c) => c.toUpperCase())],
  );
  if (job.employmentType) facts.push([t("pane.type"), t(`type.${job.employmentType}`)]);
  if (job.workMode) facts.push([t("pane.mode"), t(`work.${job.workMode}`)]);
  facts.push([t("pane.salary"), salaryText(job, lang, t)]);
  if (applyBy) {
    const day = formatLongDate(dayOf(applyBy), lang, now);
    facts.push([t("pane.applyBy"), daysUntil(applyBy, now) < 0 ? t("pane.applyBy.closed", { day }) : day]);
  }
  return (
    <dl className="facts">
      {facts.map(([k, v]) => (
        <div key={k}>
          <dt>{k}</dt>
          <dd>
            <bdi>{v}</bdi>
          </dd>
        </div>
      ))}
    </dl>
  );
}

// A scored job's fit: the number, its band, why it fits and what is missing. `reveal` lets it rise into place.
export function Fit({ job, reveal = false, children }: { job: InboxEntry; reveal?: boolean; children?: ReactNode }) {
  const { t, lang } = useLang();
  if (!job.score) return null;
  const { fit } = job.score;
  // The reasons in the page's language: the Arabic ones on the Arabic page, when the score has them.
  const said = lang === "ar" && job.score.ar ? job.score.ar : job.score;
  const li = (text: string, icon: "check" | "minus") => (
    <li key={text}>
      <Icon name={icon} size={15} />
      <span dir="auto">{text}</span>
    </li>
  );
  return (
    <section className="score" data-reveal={reveal ? "" : undefined} aria-label={t(`fit.${fit}`)}>
      <div className="score-top">
        <span className="score-num">{job.score.score}</span>
        <span className="score-band">
          <FitMark fit={fit} size={18} />
          {t(`fit.${fit}`)}
        </span>
      </div>
      {job.score.held && (
        <p className="score-status">
          {t("score.held", { score: job.score.held.score, asked: job.score.held.asked, limit: job.score.held.limit })}{" "}
          {!job.setAside && (
            <a className="link" href={hrefFor("/preferences")} onClick={onLinkClick("/preferences")}>
              {t("score.heldChange")}
            </a>
          )}
        </p>
      )}
      {said.reasons.length + said.gaps.length > 0 ? (
        <div className="reasons">
          {/* A heading with nothing under it reads as broken: each column shows only with something in it. */}
          {said.reasons.length > 0 && (
            <div>
              <h3>{t("score.fits")}</h3>
              <ul>{said.reasons.map((r) => li(r, "check"))}</ul>
            </div>
          )}
          {said.gaps.length > 0 && (
            <div className="gaps">
              <h3>{t("score.gaps")}</h3>
              <ul>{said.gaps.map((g) => li(g, "minus"))}</ul>
            </div>
          )}
        </div>
      ) : (
        <p className="score-status">{t("score.noReasons")}</p>
      )}
      {children}
    </section>
  );
}

// The score, shown in place: the number and reasons, or exactly where scoring stands and the one thing to do next.
// `kept` is a job in the Tracker, which says nothing of why the Inbox would have set it aside.
export function Score({ job, queue, run, status, onScore, kept = false }: {
  job: InboxEntry; queue: ScoringQueue | undefined; run: ScoringRun | null | undefined; status: Status | null; onScore: (job: InboxEntry) => void; kept?: boolean;
}) {
  const words = useLang();
  const { t } = words;
  const state = scoreState(job, queue, run, readsTexts(status), kept);
  const aside = kept ? null : asideReason(job);
  // A score that arrives while the job is open rises into place; one already there does not.
  const before = useRef({ id: job.id, scored: state.kind === "scored" });
  const reveal = state.kind === "scored" && before.current.id === job.id && !before.current.scored;
  useEffect(() => {
    before.current = { id: job.id, scored: state.kind === "scored" };
  });

  // A job the user removed says so, and how long it stays; one the app set aside says why, with the way to change that.
  const asideNote = kept ? null : isRemoved(job) ? (
    <p className="score-status" data-tone="strong">
      {t("aside.removed.note")}
    </p>
  ) : (
    aside && (
      <p className="score-status" data-tone="strong">
        {t("aside.note", { reason: t(aside.key, aside.vars) })}{" "}
        <a className="link" href={hrefFor(`/preferences?job=${encodeURIComponent(job.id)}`)} onClick={onLinkClick(`/preferences?job=${encodeURIComponent(job.id)}`)}>
          {t("aside.change")}
        </a>
      </p>
    )
  );

  if (state.kind === "scored" && job.score) {
    return (
      <Fit job={job} reveal={reveal}>
        {asideNote}
      </Fit>
    );
  }
  if (aside) return <section className="score" data-plain="">{asideNote}</section>;
  // A posting that closed before its text was read, or one with no text to read (a post that is only a picture), is
  // never read, so it is never scored: the posting says why.
  if (state.kind === "waiting_text" && (job.text.state === "closed" || job.text.state === "empty")) return null;
  if (status && !status.scoring.chosen) {
    return (
      <section className="score" data-plain="">
        <p className="score-status">
          {t("score.notChosen")}{" "}
          <a className="link" href={hrefFor("/settings")} onClick={onLinkClick("/settings")}>
            {t("score.choose")}
          </a>
        </p>
      </section>
    );
  }
  const busy = state.kind === "scoring" || state.kind === "queued";
  // A failure of the AI program itself says its cause in plain words, with the program's last line under it: for this
  // job, or for the run that stopped while this job waited in it.
  const failedSaid = state.kind === "failed" && state.reason === "failed" ? (queue?.failed.find((f) => f.id === job.id)?.detail ?? null) : null;
  const ended = run?.finished?.outcome === "error" && job.id in run.states ? run.finished : null;
  const stopped = state.kind === "none" && ended ? stopWords(ended.problem, ended.error, words) : null;
  const says =
    state.kind === "scoring" ? t("score.reading")
    : state.kind === "queued" ? t("score.queued")
    // Only a text not tried yet is read by a search; one the app tried and did not get waits on something else.
    : state.kind === "waiting_text" ? t(state.read === "now" ? "score.textNow" : state.read === "next" ? "score.textNext" : "score.noText")
    : state.kind === "failed" && state.reason === "failed" ? t("score.failed.cause", { cause: t(`cause.${causeOf(failedSaid ?? "")}`) })
    : state.kind === "failed" ? t(`score.failed.${state.reason}`)
    : stopped ? `${stopped.title}. ${stopped.body}`
    : t("score.notYet");
  const said = failedSaid ? stopWords("failed", failedSaid, words).detail : stopped?.detail;
  return (
    <section className="score" data-plain="" data-score-state={state.kind}>
      {state.kind !== "waiting_text" && (
        <Button icon="sparkle" busy={busy} busyLabel={t("score.scoring")} onClick={() => onScore(job)} data-action="score">
          {state.kind === "failed" ? t("score.again") : t("score.now")}
        </Button>
      )}
      <p className="score-status" role="status">
        {says}
      </p>
      {said && (
        <p className="score-said" dir="auto">
          {t("cause.said", { said })}
        </p>
      )}
    </section>
  );
}

function Prose({ text, swap }: { text: string; swap?: boolean }) {
  const lang = textLang(text);
  // A posting may say one part in the other language (an Arabic paragraph under an English one): that part reads in
  // its own direction and face. A part with no letters follows the rest.
  const own = (part: string) => {
    const mine = /\p{L}/u.test(part) ? textLang(part) : lang;
    return mine === lang ? undefined : ({ dir: mine === "ar" ? "rtl" : "ltr", lang: mine } as const);
  };
  return (
    <div className="prose" dir={lang === "ar" ? "rtl" : "ltr"} lang={lang} data-swap={swap ? "" : undefined}>
      {postingBlocks(text).map((block, i) =>
        block.kind === "heading" ? (
          <h3 key={i} {...own(block.text)}>
            {block.text}
          </h3>
        ) : block.kind === "list" ? (
          <ul key={i} {...own(block.items.join(" "))}>
            {block.items.map((item, n) => (
              <li key={n}>{item}</li>
            ))}
          </ul>
        ) : (
          <p key={i} {...own(block.text)}>
            {block.text}
          </p>
        ),
      )}
    </div>
  );
}

// The posting, in its own language and direction, with a way to read it in the page's language.
export function Posting({ job }: { job: InboxDetail }) {
  const { t, lang } = useLang();
  const text = job.description?.trim() ?? "";
  const other = text !== "" && textLang(text) !== lang;
  const [wanted, setWanted] = useState(false);
  const [failed, setFailed] = useState(false);
  const client = useQueryClient();
  const tasks = useTasks(wanted);
  const task = wanted ? tasks.find((x) => x.key === translateKey(job.id, lang) && x.kind === "translate") : undefined;
  const result = task?.kind === "translate" && task.finished?.ok ? task.finished.result : null;
  const running = wanted && !failed && (!task || !task.finished);
  const broke = failed || (task?.finished ? !task.finished.ok : false) || result?.outcome === "error";
  const translated = wanted && result?.outcome === "ok" ? result.text : null;

  const translate = async () => {
    setWanted(true);
    setFailed(false);
    try {
      await begin(client, translateTask(job.id, lang));
    } catch {
      setFailed(true);
    }
  };

  return (
    <section className="posting" aria-labelledby="posting-title">
      <div className="posting-head">
        <h2 id="posting-title">{t("posting.title")}</h2>
        {other &&
          (translated ? (
            <button type="button" className="text-btn" onClick={() => setWanted(false)}>
              {t("posting.original")}
            </button>
          ) : (
            <Button size="sm" icon="translate" busy={running} busyLabel={t("posting.translating")} onClick={() => void translate()} data-action="translate">
              {t(`posting.translate.${lang}`)}
            </Button>
          ))}
      </div>
      {translated && <p className="posting-note">{t("posting.translated")}</p>}
      {wanted && result?.outcome === "not_chosen" && (
        <p className="posting-note" role="status">
          {t("posting.translate.notChosen")}{" "}
          <a className="link" href={hrefFor("/settings")} onClick={onLinkClick("/settings")}>
            {t("score.choose")}
          </a>
        </p>
      )}
      {wanted && broke && (
        <p className="posting-note" data-tone="error" role="alert">
          {t("posting.translate.failed")}
        </p>
      )}
      {job.picture && (
        // A link to the saved file, so the picture opens larger in its own tab; its room is kept before it loads.
        <a className="post-picture" href={picturePath(job.id)} target="_blank" rel="noreferrer" style={{ "--w": job.picture.width, "--h": job.picture.height } as CSSProperties}>
          <img src={picturePath(job.id)} width={job.picture.width} height={job.picture.height} alt={t("posting.picture")} />
        </a>
      )}
      {text ? (
        <Prose key={translated ? "translated" : "original"} text={translated ?? text} swap={translated !== null} />
      ) : job.pictureOnly ? (
        <p className="prose" data-empty="">
          {t("posting.none.picture")}{" "}
          <a className="link" href={job.url} target="_blank" rel="noreferrer">
            {t("posting.openPost")}
          </a>
        </p>
      ) : job.linkedinOff ? (
        <p className="prose" data-empty="">
          {t("posting.none.linkedinOff")}{" "}
          <a className="link" href={hrefFor("/settings")} onClick={onLinkClick("/settings")} data-action="open-settings">
            {t("posting.linkedinOn")}
          </a>
        </p>
      ) : (
        <p className="prose" data-empty="">
          {t(`posting.none.${job.text.state === "ready" ? "empty" : job.text.state}`)}{" "}
          {job.text.state !== "gone" && (
            <a className="link" href={job.url} target="_blank" rel="noreferrer">
              {t("posting.readThere")}
            </a>
          )}
        </p>
      )}
    </section>
  );
}

export type PaneHandlers = {
  onSave: (job: InboxEntry) => void;
  onRemove: (job: InboxEntry) => void;
  onBringBack: (job: InboxEntry) => void;
  onScore: (job: InboxEntry) => void;
  menuFor: (job: InboxEntry) => MenuAction[];
};

type PaneProps = {
  // The open job as the list has it: shown at once, while its posting text loads.
  job: InboxEntry | null;
  // Which way the selection moved: 1 down the list, -1 up, 0 for no entrance.
  from: number;
  queue: ScoringQueue | undefined;
  run: ScoringRun | null | undefined;
  status: Status | null;
  handlers: PaneHandlers;
};

export function Pane({ job, from, queue, run, status, handlers }: PaneProps) {
  const { t, lang } = useLang();
  const detail = useQuery({ queryKey: jobKey(job?.id ?? ""), queryFn: () => getJob(job!.id), enabled: job !== null });
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    box.current?.scrollTo({ top: 0 });
  }, [job?.id]);

  if (!job) {
    return (
      <>
        <div className="pane-state">
          <State title={t("pane.empty.title")} body={t("pane.empty.body")} />
        </div>
        <ToastSlot />
      </>
    );
  }
  // The list's copy is the freshest for everything but the posting text, which only the detail has.
  const full = detail.data && detail.data.id === job.id ? detail.data : null;
  return (
    <>
      <Scroll ref={box}>
        <div className="pane-inner" key={job.id} data-enter={from ? "" : undefined} style={{ "--from": from } as CSSProperties}>
          <div className="eyebrow">
            <bdi className="company" lang={job.company ? langOf(job.company, lang) : undefined}>
              {job.company}
            </bdi>
            {job.program && <ProgramMark kind={job.program} />}
            {job.agency && <AgencyMark />}
            <span className="found">{t(`pane.foundOn.${foundOn(job)}`)}</span>
            <ActionMenu label={t("common.more")} actions={handlers.menuFor(job)} />
          </div>
          <h2 className="title" data-long={job.title.length > 44 ? "" : undefined} dir="auto" lang={langOf(job.title, lang)}>
            {job.title}
          </h2>
          <Facts job={job} />
          <Score job={job} queue={queue} run={run} status={status} onScore={handlers.onScore} />
          {full ? (
            <Posting key={job.id} job={full} />
          ) : detail.isError ? (
            <section className="posting">
              <p className="posting-note" data-tone="error" role="alert">
                {t("posting.none.failed")}{" "}
                <button type="button" className="link" onClick={() => void detail.refetch()}>
                  {t("common.retry")}
                </button>
              </p>
            </section>
          ) : (
            <div className="pane-skeleton" aria-hidden="true">
              <Skeleton width="62%" />
              <Skeleton width="78%" />
              <Skeleton width="54%" />
            </div>
          )}
        </div>
      </Scroll>
      <ToastSlot />
      <footer className="actions">
        {isRemoved(job) ? (
          <>
            <Button variant="primary" icon="arrow-u-up-left" onClick={() => handlers.onBringBack(job)} data-action="bring-back">
              {t("action.bringBack")}
            </Button>
            <Button icon="bookmark-simple" onClick={() => handlers.onSave(job)} data-action="save">
              {t("action.save")}
            </Button>
          </>
        ) : (
          <>
            <Button variant="primary" icon="bookmark-simple" onClick={() => handlers.onSave(job)} data-action="save">
              {t("action.save")}
            </Button>
            <Button onClick={() => handlers.onRemove(job)} data-action="not-for-me">
              {t("action.notForMe")}
            </Button>
          </>
        )}
        <span className="spacer" />
        <TextLink href={job.url} icon="arrow-square-out" target="_blank" rel="noreferrer">
          {t("action.open")}
        </TextLink>
      </footer>
    </>
  );
}

export function PaneSkeleton() {
  return (
    <div className="pane-skeleton" aria-hidden="true">
      <Skeleton width={140} />
      <Skeleton width="56%" height={40} />
      <Skeleton width="40%" />
      <Skeleton width="72%" />
      <Skeleton width="64%" />
    </div>
  );
}
