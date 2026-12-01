import type { ReactNode } from "react";
import { Button } from "@ui-sdk/react/button";
import { startScoring, type ScoringProblem, type Status } from "../lib/api.ts";
import { formatNumber, pluralForm } from "../lib/format.ts";
import { useLang } from "../lib/i18n.tsx";
import { OUTLINE, TEXT, useAct } from "./actions.ts";
import { Icon } from "./icons.tsx";
import { SpinningIcon } from "./Refresh.tsx";

// What the Inbox says about scoring, from the status alone. Nothing is said when nothing waits for a score.
export type ScoringView =
  | { kind: "none" }
  | { kind: "running"; jobs: number; read: number }
  | { kind: "not_chosen" }
  | { kind: "waiting"; jobs: number }
  | { kind: "problem"; problem: ScoringProblem; jobs: number };

export function scoringView(scoring: Status["scoring"]): ScoringView {
  const { run, chosen, waiting } = scoring;
  if (run && !run.finished) return { kind: "running", jobs: run.jobs, read: run.read };
  if (waiting === 0) return { kind: "none" };
  if (!chosen) return { kind: "not_chosen" };
  if (run?.finished?.outcome === "error") return { kind: "problem", problem: run.finished.problem, jobs: waiting };
  return { kind: "waiting", jobs: waiting };
}

// What scoring is doing, or why it is not, and the one next step, as one part of the Inbox's status line (`inbox-line`
// in Inbox.tsx): muted words with a text action that never repeats them. With a job open beside the list
// (`besideJob`), that job's own "Not scored yet" carries Set up scoring, so the line does not say it a second time.
export function ScoringLine({ scoring, besideJob = false }: { scoring: Status["scoring"]; besideJob?: boolean }) {
  const { t, lang } = useLang();
  const act = useAct();
  const view = scoringView(scoring);
  if (view.kind === "none" || (view.kind === "not_chosen" && besideJob)) return null;
  const n = (count: number) => formatNumber(count, lang);
  const counted = (key: "scoring.running" | "scoring.unscored", count: number) =>
    t(`${key}.${pluralForm(count, lang)}`).replace("{n}", n(count));
  const score = (label: string) => (
    <Button data-action="score" onClick={() => act(startScoring)} pendingAnnouncement={t("action.pending")} className={TEXT}>
      {label}
    </Button>
  );

  let line: ReactNode = null;
  let action: ReactNode = null;
  let tone = "";
  // What a screen reader hears: one sentence per state, not every "read N of M" tick.
  let said = "";
  switch (view.kind) {
    case "running":
      said = counted("scoring.running", view.jobs);
      line = (
        <>
          <span data-state="working" className="inline-flex">
            <SpinningIcon size={20} />
          </span>
          <span>{counted("scoring.running", view.jobs)}</span>
          <span>{view.read ? t("scoring.read").replace("{read}", n(view.read)).replace("{n}", n(view.jobs)) : t("scoring.starting")}</span>
        </>
      );
      break;
    case "not_chosen":
      line = <span>{counted("scoring.unscored", scoring.waiting)}</span>;
      action = <ChooseAi label={t("scoring.choose")} look={TEXT} />;
      break;
    case "waiting":
      line = <span>{counted("scoring.unscored", view.jobs)}</span>;
      action = score(t("scoring.scoreNow"));
      break;
    case "problem":
      tone = "text-danger-text";
      said = t(`scoring.problem.${view.problem}`);
      line = (
        <>
          <Icon name="warning" size={20} />
          <span>{said}</span>
        </>
      );
      action = view.problem === "not_installed" ? <ChooseAi label={t("scoring.fix")} look={TEXT} /> : score(t("scoring.retry"));
      break;
  }
  return (
    <p data-slot="scoring-status" data-state={view.kind} className="inline-flex min-h-10 flex-wrap items-center gap-x-4">
      <span aria-live="polite" className="sr-only">
        {said}
      </span>
      <span className={`inline-flex flex-wrap items-center gap-x-2.5 text-pretty ${tone}`}>{line}</span>
      {action}
    </p>
  );
}

// The next step beside a job's "Not scored yet": start scoring, or set it up when no AI is chosen (never a model picked
// for the user). Nothing while a run is under way; the line above the list already says how far it got. A text action,
// so Save stays the job's one strong button (taste review: an outlined Set up scoring competed with Save).
export function ScoreNext({ scoring }: { scoring: Status["scoring"] }) {
  const { t } = useLang();
  const act = useAct();
  const view = scoringView(scoring);
  if (view.kind === "not_chosen") return <ChooseAi label={t("scoring.choose")} look={TEXT} />;
  if (view.kind !== "waiting" && view.kind !== "problem") return null;
  return (
    <Button data-action="score-from-job" onClick={() => act(startScoring)} pendingAnnouncement={t("action.pending")} className={TEXT}>
      {t("scoring.startOne")}
    </Button>
  );
}

// Choosing the AI happens in Settings, so Set up scoring goes there (no model is ever picked for the user).
export function ChooseAi({ label, look = OUTLINE }: { label: string; look?: string }) {
  return (
    <a
      href="/settings"
      data-row
      data-action="choose-ai"
      onClick={(e) => {
        if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        e.preventDefault();
        history.pushState(null, "", `/settings${location.search}`);
        dispatchEvent(new PopStateEvent("popstate"));
      }}
      className={look}
    >
      {label}
    </a>
  );
}
