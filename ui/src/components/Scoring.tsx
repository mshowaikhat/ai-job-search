import type { ReactNode } from "react";
import { Button } from "@ui-sdk/react/button";
import { startScoring, type ScoringProblem, type Status } from "../lib/api.ts";
import { formatNumber, pluralForm } from "../lib/format.ts";
import { useLang } from "../lib/i18n.tsx";
import { OUTLINE, useAct } from "./actions.ts";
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

// One line of text over the Inbox list, never a card: what scoring is doing, or why it is not, and the one next step.
// With a job open beside the list (`besideJob`), that job's own "Not scored yet" carries Set up scoring, so the list
// does not say it a second time (taste review: nothing said twice).
export function ScoringLine({ scoring, besideJob = false }: { scoring: Status["scoring"]; besideJob?: boolean }) {
  const { t, lang } = useLang();
  const act = useAct();
  const view = scoringView(scoring);
  if (view.kind === "none" || (view.kind === "not_chosen" && besideJob)) return null;
  const n = (count: number) => formatNumber(count, lang);
  const counted = (key: "scoring.running" | "scoring.start", count: number) =>
    t(`${key}.${pluralForm(count, lang)}`).replace("{n}", n(count));
  const score = (label: string) => (
    <Button data-row data-action="score" onClick={() => act(startScoring)} pendingAnnouncement={t("action.pending")} className={OUTLINE}>
      {label}
    </Button>
  );

  let line: ReactNode = null;
  let action: ReactNode = null;
  let tone = "text-text";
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
          <span className="text-text-muted">{view.read ? t("scoring.read").replace("{read}", n(view.read)).replace("{n}", n(view.jobs)) : t("scoring.starting")}</span>
        </>
      );
      break;
    // Waiting, or with nothing set up to score, the one button says it all; a line beside it would say it twice.
    case "not_chosen":
      action = <ChooseAi label={t("scoring.choose")} />;
      break;
    case "waiting":
      action = score(counted("scoring.start", view.jobs));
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
      action = view.problem === "not_installed" ? <ChooseAi label={t("scoring.fix")} /> : score(t("scoring.retry"));
      break;
  }
  return (
    <div data-slot="scoring-status" data-state={view.kind} className="flex flex-wrap items-center gap-x-5 gap-y-2 px-1">
      <span aria-live="polite" className="sr-only">
        {said}
      </span>
      {line && <p className={`flex min-h-10 flex-wrap items-center gap-x-2.5 text-body ${tone}`}>{line}</p>}
      {action}
    </div>
  );
}

// The next step beside a job's "Not scored yet": start scoring, or set it up when no AI is chosen (never a model picked
// for the user). Nothing while a run is under way; the line above the list already says how far it got.
export function ScoreNext({ scoring }: { scoring: Status["scoring"] }) {
  const { t } = useLang();
  const act = useAct();
  const view = scoringView(scoring);
  if (view.kind === "not_chosen") return <ChooseAi label={t("scoring.choose")} />;
  if (view.kind !== "waiting" && view.kind !== "problem") return null;
  return (
    <Button data-action="score-from-job" onClick={() => act(startScoring)} pendingAnnouncement={t("action.pending")} className={OUTLINE}>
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
