import { Fragment, useState, type ReactNode } from "react";
import { Button } from "@ui-sdk/react/button";
import { Dialog, DialogTrigger } from "@ui-sdk/react/dialog";
import { startScoring, type ScoringProblem, type Status } from "../lib/api.ts";
import { formatNumber, pluralForm } from "../lib/format.ts";
import { useLang } from "../lib/i18n.tsx";
import { OUTLINE, useAct } from "./actions.ts";
import { Icon } from "./icons.tsx";
import { SpinningIcon } from "./Refresh.tsx";
import { SheetFrame } from "./sheet.tsx";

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

// A message with {placeholders} filled by nodes, so a product name or a command keeps its own direction.
function fill(message: string, parts: Record<string, ReactNode>): ReactNode {
  return message.split(/(\{\w+\})/).map((piece, i) => <Fragment key={i}>{parts[piece.slice(1, -1)] ?? piece}</Fragment>);
}

// One line of text under the Inbox title, never a card: what scoring is doing, or why it is not, and the one next step.
export function ScoringLine({ scoring }: { scoring: Status["scoring"] }) {
  const { t, lang } = useLang();
  const act = useAct();
  const view = scoringView(scoring);
  if (view.kind === "none") return null;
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

// Settings is still to come, so choosing an AI is setup's question: this says where to answer it.
export function ChooseAi({ label, look = OUTLINE }: { label: string; look?: string }) {
  const { t } = useLang();
  const [open, setOpen] = useState(false);
  const name = (text: string) => <bdi className="font-medium">{text}</bdi>;
  return (
    <Dialog open={open} onOpenChange={setOpen} presentation="dialog">
      <DialogTrigger data-row data-action="choose-ai" className={look}>
        {label}
      </DialogTrigger>
      <SheetFrame title={t("choose.title")}>
        <div className="flex flex-col gap-3 text-body">
          <p className="text-pretty">{fill(t("choose.body"), { claude: name("Claude Code"), opencode: name("OpenCode"), setup: name("/setup") })}</p>
          <p className="text-pretty text-text-muted">{t("choose.after")}</p>
        </div>
      </SheetFrame>
    </Dialog>
  );
}
