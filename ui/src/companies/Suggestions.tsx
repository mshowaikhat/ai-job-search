import { useState } from "react";
import { useArrivals } from "../lib/arrivals.ts";
import { langOf } from "../inbox/List.tsx";
import type { CompanySuggestion, SuggestionsView, Task } from "../lib/api.ts";
import { formatRelative } from "../lib/format.ts";
import { useLang } from "../lib/i18n.tsx";
import { useNow } from "../lib/now.ts";
import { Button, IconButton } from "../ui/Button.tsx";
import { Icon } from "../ui/Icon.tsx";
import { Scroll } from "../ui/Scroll.tsx";
import { Skeleton } from "../ui/State.tsx";
import { offersLinkedIn, searchState, suggestionGroups, suggestionState, type SearchState } from "./model.ts";

// One suggested company: its name, why it is suggested, Follow, and Skip for one the person does not want. A follow
// under way keeps the button busy; one that failed says why in the row's own place.
function Suggestion({ s, tasks, dismissed, isNew, onFollow, onFollowLinkedIn, onSkip, onDismiss }: {
  s: CompanySuggestion; tasks: readonly Task[]; dismissed: ReadonlySet<string>; isNew: boolean;
  onFollow: (s: CompanySuggestion) => void; onFollowLinkedIn: (s: CompanySuggestion) => void; onSkip: (name: string, skipped: boolean) => void; onDismiss: (task: Task) => void;
}) {
  const { t, lang, count } = useLang();
  const state = suggestionState(s, tasks, dismissed);
  return (
    <li className="sug-row" data-suggestion={s.name} data-new={isNew ? "" : undefined}>
      <div className="sug-main">
        <bdi className="co-name" lang={langOf(s.name, lang)}>
          {s.name}
        </bdi>
        <p className="co-fact">
          <span>{s.matches > 0 ? count("companies.sug.matches", s.matches) : count("companies.sug.open", s.open)}</span>
          {s.sector && <span>{t(`companies.sector.${s.sector}`)}</span>}
          {s.city && <span>{t(`companies.city.${s.city}`)}</span>}
        </p>
      </div>
      <div className="sug-actions">
        <button type="button" className="text-btn co-quiet" aria-label={t("companies.sug.skipName", { name: s.name })} onClick={() => onSkip(s.name, true)} data-action="skip-suggestion">
          {t("companies.sug.skip")}
        </button>
        <Button
          size="sm"
          busy={state.kind === "following"}
          busyLabel={t("companies.sug.following")}
          aria-label={t("companies.sug.followName", { name: s.name })}
          onClick={() => onFollow(s)}
          data-action="follow-suggestion"
        >
          {t("companies.sug.follow")}
        </Button>
      </div>
      {state.kind === "failed" && (
        <div className="sug-failed">
          <p className="co-trouble">
            <Icon name="warning-circle" size={16} />
            <span>{t(`companies.failed.${state.failure}`)}</span>
          </p>
          {offersLinkedIn(state.failure) && (
            <Button size="sm" onClick={() => onFollowLinkedIn(s)} data-action="follow-linkedin">
              {t("companies.failed.followLinkedin")}
            </Button>
          )}
          <button type="button" className="text-btn co-quiet" onClick={() => onDismiss(state.task)} data-action="dismiss">
            {t("companies.failed.dismiss")}
          </button>
        </div>
      )}
    </li>
  );
}

// The search under way: it takes about two minutes, so it says so, says when it began, and asks for no waiting.
function Searching({ startedAt, quiet }: { startedAt: string; quiet: boolean }) {
  const { t, lang } = useLang();
  const now = useNow();
  return (
    <div className="sug-working" role="status" data-quiet={quiet ? "" : undefined}>
      <p className="sug-working-title">
        <Icon name="circle-notch" size={16} className="spin" />
        {t("companies.sug.working")}
        <span className="sug-when">{t("companies.sug.started", { when: formatRelative(new Date(startedAt), now, lang) })}</span>
      </p>
      <span className="sug-bar" aria-hidden="true" />
      {!quiet && <p className="sug-note">{t("companies.sug.working.body")}</p>}
    </div>
  );
}

// The companies the person skipped, folded under the suggestions: how many, and Suggest again for each.
function Skipped({ names, onSkip }: { names: readonly string[]; onSkip: (name: string, skipped: boolean) => void }) {
  const { t, lang } = useLang();
  const [open, setOpen] = useState(false);
  return (
    <div className="sug-skipped">
      <button type="button" className="text-btn co-quiet" aria-expanded={open} onClick={() => setOpen(!open)} data-action="show-skipped">
        {t(open ? "companies.sug.hideSkipped" : "companies.sug.showSkipped", { n: names.length })}
      </button>
      {open && (
        <ul>
          {names.map((name) => (
            <li key={name} data-skipped={name}>
              <bdi lang={langOf(name, lang)}>{name}</bdi>
              <button type="button" className="text-btn co-quiet" aria-label={t("companies.sug.unskipName", { name })} onClick={() => onSkip(name, false)} data-action="unskip-suggestion">
                {t("companies.sug.unskip")}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Failed({ state, onSearch, onDismiss }: { state: Extract<SearchState, { kind: "failed" }>; onSearch: () => void; onDismiss: (task: Task) => void }) {
  const { t } = useLang();
  return (
    <div className="sug-problem" role="alert">
      <p className="co-trouble">
        <Icon name="warning-circle" size={16} />
        <span>{t("companies.sug.failed.title")}</span>
      </p>
      <p className="sug-note">{t(state.failure === "files" ? "companies.sug.failed.files" : "companies.sug.failed.stopped")}</p>
      {state.failure !== "files" && state.error && (
        <p className="sug-note sug-reported" dir="auto">
          {t("companies.sug.failed.reported", { error: state.error })}
        </p>
      )}
      <div className="co-fixes">
        <Button size="sm" icon="arrows-clockwise" onClick={onSearch} data-action="search-again">
          {t("companies.sug.again")}
        </Button>
        <button type="button" className="text-btn co-quiet" onClick={() => onDismiss(state.task)} data-action="dismiss">
          {t("companies.failed.dismiss")}
        </button>
      </div>
    </div>
  );
}

type Props = {
  // What the last search found; null before the first search, undefined while it is being read.
  found: SuggestionsView | null | undefined;
  loading: boolean;
  tasks: readonly Task[];
  dismissed: ReadonlySet<string>;
  onSearch: () => void;
  onFollow: (s: CompanySuggestion) => void;
  // Follows a suggestion no careers page was found for on LinkedIn alone, when LinkedIn is on.
  onFollowLinkedIn: (s: CompanySuggestion) => void;
  // Skips a suggested company for good, or takes the skip back.
  onSkip: (name: string, skipped: boolean) => void;
  onDismiss: (task: Task) => void;
};

export function Suggestions({ found, loading, tasks, dismissed, onSearch, onFollow, onFollowLinkedIn, onSkip, onDismiss }: Props) {
  const { t, lang } = useLang();
  const now = useNow();
  const state = searchState(tasks, dismissed);
  const working = state.kind === "working";
  const list = found?.suggestions ?? [];
  const { matching, others } = suggestionGroups(list);

  // A company new to the list (a search that just ended) rises into place; the list a page opens with does not.
  const isNew = useArrivals(list.map((s) => s.name), found !== undefined);

  const rows = (items: CompanySuggestion[]) =>
    items.map((s) => <Suggestion key={s.name} s={s} tasks={tasks} dismissed={dismissed} isNew={isNew(s.name)} onFollow={onFollow} onFollowLinkedIn={onFollowLinkedIn} onSkip={onSkip} onDismiss={onDismiss} />);

  return (
    <>
      <header className="sug-head">
        <div className="sug-title">
          <h2>{t("companies.sug.title")}</h2>
          {found && !working && <p>{t("companies.sug.found", { when: formatRelative(new Date(found.foundAt), now, lang) })}</p>}
        </div>
        {found && !working && <IconButton icon="arrows-clockwise" label={t("companies.sug.again")} onClick={onSearch} data-action="search-again" />}
      </header>
      {loading ? (
        <div className="sug-skeleton" aria-hidden="true">
          <Skeleton width="72%" height={12} />
          <Skeleton width="54%" height={12} />
        </div>
      ) : (
        <Scroll>
          {working && <Searching startedAt={state.startedAt} quiet={list.length > 0} />}
          {state.kind === "failed" && <Failed state={state} onSearch={onSearch} onDismiss={onDismiss} />}
          {!found && state.kind === "idle" && (
            <div className="sug-intro">
              <p className="sug-note">{t("companies.sug.intro")}</p>
              <Button icon="sparkle" onClick={onSearch} data-action="search">
                {t("companies.sug.find")}
              </Button>
            </div>
          )}
          {found && list.length === 0 && state.kind === "idle" && (
            <div className="sug-intro">
              <p className="sug-none">{t("companies.sug.none.title")}</p>
              <p className="sug-note">{t("companies.sug.none.body")}</p>
            </div>
          )}
          {matching.length > 0 && (
            <>
              <h3 className="sug-sect">
                {t("companies.sug.matching")}
                <span className="sug-n">{matching.length}</span>
              </h3>
              <ul className="sug-rows" aria-label={t("companies.sug.matching")}>
                {rows(matching)}
              </ul>
            </>
          )}
          {others.length > 0 && (
            <>
              <h3 className="sug-sect">
                {t("companies.sug.others")}
                <span className="sug-n">{others.length}</span>
              </h3>
              <ul className="sug-rows" aria-label={t("companies.sug.others")}>
                {rows(others)}
              </ul>
            </>
          )}
          {found && found.skipped.length > 0 && <Skipped names={found.skipped} onSkip={onSkip} />}
        </Scroll>
      )}
    </>
  );
}
