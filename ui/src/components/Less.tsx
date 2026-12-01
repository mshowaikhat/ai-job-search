// "Less of this": rules that lower the score of jobs like the ones the user passed on. The AI chosen for scoring
// proposes them; the user approves, edits or turns each down, then switches an approved one on or off and sets how
// much it lowers. A rule never hides a job, and the screen says so once.
import { useState, type FormEvent, type MouseEvent, type ReactNode } from "react";
import { useMutation, useMutationState, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@ui-sdk/react/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "@ui-sdk/react/collapsible";
import { Dialog, DialogTrigger } from "@ui-sdk/react/dialog";
import { Field, FieldLabel } from "@ui-sdk/react/field";
import { Input } from "@ui-sdk/react/input";
import { Switch, SwitchThumb } from "@ui-sdk/react/switch";
import { GlassTabs } from "@/components/liquid-glass/glass-tabs";
import {
  changeRule, getRules, INBOX_KEY, proposeRules, RULES_KEY, STATUS_KEY, type ProposeOutcome, type Rule, type RuleChange, type Status, type Strength,
} from "../lib/api.ts";
import { formatNumber, pluralForm } from "../lib/format.ts";
import { useLang } from "../lib/i18n.tsx";
import { OUTLINE, PRIMARY, SEGMENTED, SEGMENTED_LENS, TEXT, toaster, useAct } from "./actions.ts";
import { Icon } from "./icons.tsx";
import { SpinningIcon } from "./Refresh.tsx";
import { ChooseAi, scoringView } from "./Scoring.tsx";
import type { Loaded } from "./Screens.tsx";
import { FIELD, SheetFrame, WAITING } from "./sheet.tsx";
import { Empty, GROUP, Loading, Unreachable } from "./states.tsx";

// A quiet action beside a filled or outlined one: no edge until hovered.
const GHOST = OUTLINE.replace("border-border", "border-transparent");
const ROW = "flex flex-col gap-3 border-border px-4 py-3.5 not-last:border-b";
const HEADING = "flex min-h-11 items-center gap-2.5 px-1 text-body font-medium text-text-muted";
const STRENGTHS: readonly Strength[] = ["low", "medium", "high"];
const MATCH_FIELDS = ["title", "company", "location"] as const;
type MatchField = (typeof MATCH_FIELDS)[number];

const PROPOSE_KEY = ["propose-rules"] as const;

// Where proposing stands, from the last run this page started: running, failed, or done with nothing to propose.
// "not_chosen" never sticks: the screen offers to set up scoring from the status alone.
type ProposeView = "idle" | "running" | "failed" | "none";

function viewOf(last: { status: string; data: ProposeOutcome | undefined } | undefined): ProposeView {
  if (!last) return "idle";
  if (last.status === "pending") return "running";
  if (last.status === "error" || last.data?.outcome === "error") return "failed";
  if (last.data?.outcome === "ok" && last.data.proposed.length === 0) return "none";
  return "idle";
}

// One run at a time, shared by the Inbox and this screen. The run outlives the component that started it, so leaving
// the Inbox while the AI works still lands its rules, and its state shows wherever the user is.
function useProposal() {
  const queries = useQueryClient();
  const mutation = useMutation({ mutationKey: PROPOSE_KEY, mutationFn: proposeRules, onSettled: () => queries.invalidateQueries() });
  const last = useMutationState({ filters: { mutationKey: PROPOSE_KEY }, select: (m) => ({ status: m.state.status, data: m.state.data as ProposeOutcome | undefined }) }).at(-1);
  return { start: () => mutation.mutate(), view: viewOf(last) };
}

// The App listens for popstate, so a link outside the bar moves between screens without a reload.
function goTo(event: MouseEvent<HTMLAnchorElement>, to: string) {
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  history.pushState(null, "", to + location.search);
  dispatchEvent(new PopStateEvent("popstate"));
}

function useCount() {
  const { t, lang } = useLang();
  return (key: "less.source" | "less.passed" | "less.suggested", n: number) => t(`${key}.${pluralForm(n, lang)}`).replace("{n}", formatNumber(n, lang));
}

// One line, never a card: what proposing is doing, or the nudge, and its one next step. `inline` is its part of the
// Inbox's status line (`inbox-line` in Inbox.tsx), muted words with a text action, beside what scoring says.
// A `tone` sets its words apart (a failure in red); without one they take the line's own colour.
function Line({ state, tone = "", inline = false, children, action }: { state: string; tone?: string; inline?: boolean; children: ReactNode; action?: ReactNode }) {
  if (inline) {
    return (
      <p data-slot="less-line" data-state={state} className="inline-flex min-h-10 flex-wrap items-center gap-x-4">
        <span className={`inline-flex flex-wrap items-center gap-x-2.5 text-pretty ${tone}`}>{children}</span>
        {action}
      </p>
    );
  }
  return (
    <div data-slot="less-line" data-state={state} className="flex flex-wrap items-center gap-x-5 gap-y-2 px-1">
      <p className={`flex min-h-10 flex-wrap items-center gap-x-2.5 text-body text-pretty ${tone || "text-text"}`}>{children}</p>
      {action}
    </div>
  );
}

function Running({ inline = false }: { inline?: boolean }) {
  const { t } = useLang();
  return (
    <Line state="running" inline={inline}>
      <span data-state="working" className="inline-flex text-text-muted">
        <SpinningIcon size={20} />
      </span>
      <span role="status">{t("less.running")}</span>
    </Line>
  );
}

function Failed({ retry, inline = false }: { retry: () => void; inline?: boolean }) {
  const { t } = useLang();
  return (
    <Line
      state="failed"
      tone="text-danger-text"
      inline={inline}
      action={
        <button type="button" data-row={inline ? undefined : ""} data-action="propose" onClick={retry} className={inline ? TEXT : OUTLINE}>
          {t("less.retry")}
        </button>
      }
    >
      <Icon name="warning" size={20} />
      <span role="alert">{t("less.failed")}</span>
    </Line>
  );
}

// The nudge in the Inbox, where the skips happen: once five skips wait, one quiet line offers to turn them into rules.
// Proposing runs in place, so triage goes on while the AI works; then the line says how many were suggested, with
// Review. It is a part of the Inbox's one status line. With no AI chosen, scoring's part already offers to set one
// up, so this says nothing rather than say it twice.
export function LessNudge({ status }: { status: Status }) {
  const { t } = useLang();
  const count = useCount();
  const { start, view } = useProposal();
  const { nudge, proposed, unreviewedSkips } = status.lessOfThis;
  if (view === "running") return <Running inline />;
  if (view === "failed") return <Failed retry={start} inline />;
  if (proposed > 0) {
    return (
      <Line
        state="review"
        inline
        action={
          <a href="/less" data-action="review-rules" onClick={(e) => goTo(e, "/less")} className={TEXT}>
            {t("less.review")}
          </a>
        }
      >
        {count("less.suggested", proposed)}
      </Line>
    );
  }
  if (view === "none") return <Line state="none" inline>{t("less.none")}</Line>;
  if (!nudge) return null;
  if (!status.scoring.chosen && scoringView(status.scoring).kind === "not_chosen") return null;
  return (
    <Line state="nudge" inline action={<SuggestButton chosen={status.scoring.chosen} start={start} look={TEXT} />}>
      {count("less.passed", unreviewedSkips)}
    </Line>
  );
}

// Proposing needs the AI the user chose for scoring; with none chosen it offers to set one up, never a default.
function SuggestButton({ chosen, start, look }: { chosen: boolean; start: () => void; look: string }) {
  const { t } = useLang();
  if (!chosen) return <ChooseAi label={t("scoring.choose")} look={look} />;
  return (
    <button type="button" data-row={look === OUTLINE ? "" : undefined} data-action="propose" onClick={start} className={look}>
      {t("less.suggest")}
    </button>
  );
}

export function LessBody({ status, pending, failed, retry }: Loaded) {
  const { t } = useLang();
  const query = useQuery({ queryKey: RULES_KEY, queryFn: getRules });
  const { start, view } = useProposal();
  if (failed || query.isError) return <Unreachable title={t("state.failed.less")} retry={() => (failed ? retry() : query.refetch())} />;
  if (pending || !status || !query.data) return <Loading />;
  const rules = query.data;
  const { unreviewedSkips } = status.lessOfThis;
  const chosen = status.scoring.chosen;

  if (rules.length === 0) return <NoRules view={view} start={start} unreviewed={unreviewedSkips} chosen={chosen} />;

  // While suggested rules wait to be reviewed, they are the next step: no line above them offers to suggest more.
  const waiting = rules.some((r) => r.state === "proposed");
  let line: ReactNode = null;
  if (view === "running") line = <Running />;
  else if (view === "failed") line = <Failed retry={start} />;
  else if (unreviewedSkips > 0 && !waiting) line = <PassedLine n={unreviewedSkips} chosen={chosen} start={start} />;
  else if (view === "none") line = <Line state="none" tone="text-text-muted">{t("less.none")}</Line>;

  return (
    <div data-slot="less" className="flex w-full max-w-190 flex-col gap-8">
      <div className="flex flex-col gap-2">
        <p data-slot="less-lead" className="px-1 text-pretty text-text-muted">
          {t("less.lead")}
        </p>
        {line}
      </div>
      <Rules rules={rules} />
    </div>
  );
}

function PassedLine({ n, chosen, start }: { n: number; chosen: boolean; start: () => void }) {
  const count = useCount();
  return (
    <Line state="nudge" action={<SuggestButton chosen={chosen} start={start} look={OUTLINE} />}>
      {count("less.passed", n)}
    </Line>
  );
}

// With no rules yet, the screen is one of the empty states, each with its next step as a button.
function NoRules({ view, start, unreviewed, chosen }: { view: ProposeView; start: () => void; unreviewed: number; chosen: boolean }) {
  const { t } = useLang();
  const inbox = (
    <a href="/" data-action="open-inbox" onClick={(e) => goTo(e, "/")} className={PRIMARY}>
      {t("less.empty.action")}
    </a>
  );
  if (view === "running") {
    // Rows with no words yet sit under the line, so the screen reads as filling up rather than stuck.
    return (
      <div data-slot="less-running" className="flex w-full max-w-190 flex-col gap-8">
        <Empty title={t("less.running")} body={t("less.running.body")} />
        <SkeletonRules />
      </div>
    );
  }
  if (view === "failed") {
    return (
      <Empty title={t("less.failed.title")} body={t("less.failed.body")} failed>
        <button type="button" data-action="propose" onClick={start} className={PRIMARY}>
          {t("less.retry")}
        </button>
      </Empty>
    );
  }
  if (unreviewed > 0) {
    return (
      <Empty title={t("less.empty.title")} body={t(chosen ? "less.ready.body" : "less.notChosen.body")}>
        <SuggestButton chosen={chosen} start={start} look={PRIMARY} />
      </Empty>
    );
  }
  if (view === "none") {
    return (
      <Empty title={t("less.none.title")} body={t("less.none.body")}>
        {inbox}
      </Empty>
    );
  }
  return (
    <Empty title={t("less.empty.title")} body={t("less.empty.body")}>
      {inbox}
    </Empty>
  );
}

function SkeletonRules() {
  return (
    <ul aria-hidden="true" data-slot="skeleton" className={`${GROUP} late-appear`}>
      {[0, 1, 2].map((i) => (
        <li key={i} className={`${ROW} min-h-21`}>
          <span className="h-3.5 w-1/2 rounded-full bg-fill" />
          <span className="h-3 w-1/3 rounded-full bg-fill" />
        </li>
      ))}
    </ul>
  );
}

// Changes a rule at once on screen and then on the server, and puts it back if the server refuses. Scores change with
// it, so the Inbox and the status are read again.
function useChangeRule() {
  const queries = useQueryClient();
  const act = useAct();
  return async (rule: Rule, change: RuleChange) => {
    const before = queries.getQueryData<Rule[]>(RULES_KEY);
    queries.setQueryData<Rule[]>(RULES_KEY, (list) => list?.map((r) => (r.id === rule.id ? { ...r, ...change, match: change.match ?? r.match } : r)));
    const done = await act(() => changeRule(rule.id, change));
    if (!done) queries.setQueryData(RULES_KEY, before);
    void queries.invalidateQueries({ queryKey: RULES_KEY });
    void queries.invalidateQueries({ queryKey: STATUS_KEY });
    void queries.invalidateQueries({ queryKey: INBOX_KEY });
    return done !== null;
  };
}

// A row that leaves its list takes focus with it; focus moves to what is left to review, or the next section.
function refocus() {
  // Two frames, so the list has re-rendered without the row first.
  requestAnimationFrame(() =>
    requestAnimationFrame(() => document.querySelector<HTMLElement>('[data-rules="proposed"] [data-action="approve"], #rules-approved, #rules-rejected')?.focus()),
  );
}

function Rules({ rules }: { rules: Rule[] }) {
  const { t, lang } = useLang();
  const by = (state: Rule["state"]) => rules.filter((r) => r.state === state);
  const proposed = by("proposed");
  const approved = by("approved");
  const rejected = by("rejected");
  return (
    <>
      {proposed.length > 0 && (
        <section aria-labelledby="rules-proposed" className="flex flex-col gap-2">
          <h2 id="rules-proposed" tabIndex={-1} className={HEADING}>
            {t("less.section.proposed")}
          </h2>
          <ul data-rules="proposed" className={GROUP}>
            {proposed.map((r) => (
              <ProposedRule key={r.id} rule={r} />
            ))}
          </ul>
        </section>
      )}
      {approved.length > 0 && (
        <section aria-labelledby="rules-approved" className="flex flex-col gap-2">
          <h2 id="rules-approved" tabIndex={-1} className={HEADING}>
            {t("less.section.approved")}
          </h2>
          <ul data-rules="approved" className={GROUP}>
            {approved.map((r) => (
              <ApprovedRule key={r.id} rule={r} />
            ))}
          </ul>
        </section>
      )}
      {rejected.length > 0 && (
        <Collapsible render={<section aria-labelledby="rules-rejected" className="flex flex-col gap-2" />}>
          <CollapsibleTrigger id="rules-rejected" data-action="show-rejected" className={`group ${HEADING.replace("min-h-11", "min-h-10")} self-start rounded-control hover:text-text`}>
            <span>{t("less.section.rejected")}</span>
            <span className="tabular-nums">{formatNumber(rejected.length, lang)}</span>
            <span className="inline-flex transition-transform duration-(--dur-base) ease-(--ease-out) group-data-open:rotate-180 motion-reduce:transition-none">
              <Icon name="chevronDown" size={20} />
            </span>
          </CollapsibleTrigger>
          <CollapsiblePanel className="h-(--collapsible-panel-height) overflow-hidden transition-[height] duration-(--dur-base) ease-(--ease-out) data-ending-style:h-0 data-starting-style:h-0 motion-reduce:transition-none">
            <ul data-rules="rejected" className={GROUP}>
              {rejected.map((r) => (
                <RejectedRule key={r.id} rule={r} />
              ))}
            </ul>
          </CollapsiblePanel>
        </Collapsible>
      )}
    </>
  );
}

// The phrase as the AI or the user wrote it, in its own direction, and where it came from.
function Said({ rule, muted = false }: { rule: Rule; muted?: boolean }) {
  const count = useCount();
  return (
    <div data-row className="flex min-w-0 flex-1 flex-col gap-0.5">
      <p id={`rule-${rule.id}`} className={`text-body font-medium text-pretty break-words ${muted ? "text-text-muted" : "text-text"}`}>
        <bdi>{rule.phrase}</bdi>
      </p>
      <p className="text-meta text-text-muted">{count("less.source", rule.source.jobIds.length)}</p>
    </div>
  );
}

function ProposedRule({ rule }: { rule: Rule }) {
  const { t } = useLang();
  const change = useChangeRule();
  const decide = async (state: "approved" | "rejected") => {
    refocus();
    if (await change(rule, { state })) toaster(t(state === "approved" ? "less.approved" : "less.rejected"));
  };
  return (
    <li data-rule={rule.id} data-state="proposed" className={ROW}>
      <div className="flex items-center justify-between gap-6">
        <Said rule={rule} />
        <div className="flex shrink-0 items-center gap-1">
          <Button data-row data-action="approve" onClick={() => decide("approved")} aria-describedby={`rule-${rule.id}`} className={`${OUTLINE} gap-2`}>
            <Icon name="check" size={18} />
            {t("less.approve")}
          </Button>
          <EditRule rule={rule} />
          <Button data-row data-action="reject" onClick={() => decide("rejected")} aria-describedby={`rule-${rule.id}`} className={GHOST}>
            {t("less.reject")}
          </Button>
        </div>
      </div>
    </li>
  );
}

function ApprovedRule({ rule }: { rule: Rule }) {
  const { t } = useLang();
  const change = useChangeRule();
  const options = STRENGTHS.map((value) => ({ value, label: t(`less.strength.${value}`) }));
  return (
    <li data-rule={rule.id} data-state="approved" data-enabled={rule.enabled ? "" : undefined} className={ROW}>
      <div className="flex items-start justify-between gap-6">
        <Said rule={rule} muted={!rule.enabled} />
        <Switch
          data-action="rule-switch"
          checked={rule.enabled}
          onCheckedChange={(enabled) => void change(rule, { enabled })}
          aria-labelledby={`rule-${rule.id}`}
          className="mt-0.5 inline-flex h-7 w-12 shrink-0 items-center rounded-full border border-border-strong bg-fill p-0.5 transition-colors duration-(--dur-fast) ease-(--ease-hover) data-checked:border-accent-solid data-checked:bg-accent-solid forced-colors:border-[CanvasText] forced-colors:data-checked:bg-[Highlight]"
        >
          <SwitchThumb className="size-5.5 rounded-full bg-text-muted transition-transform duration-(--dur-base) ease-(--ease-out) data-checked:translate-x-5 data-checked:bg-on-accent motion-reduce:transition-none rtl:data-checked:-translate-x-5 forced-colors:bg-[CanvasText]" />
        </Switch>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        {/* A rule that is off lowers nothing, so it offers no strength to set; turning it on brings its own back. */}
        {rule.enabled ? (
          <div data-row className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <span id={`strength-${rule.id}`} className="text-meta text-text-muted">
              {t("less.strength")}
            </span>
            <GlassTabs
              aria-label={`${t("less.strength")}: ${rule.phrase}`}
              value={rule.strength}
              onValueChange={(strength) => void change(rule, { strength })}
              options={options}
              size="lg"
              highlightClassName={SEGMENTED_LENS}
              className={SEGMENTED}
            />
          </div>
        ) : (
          <p data-row data-slot="rule-off" className="flex min-h-10 items-center text-meta text-text-muted">
            {t("less.off")}
          </p>
        )}
        <EditRule rule={rule} />
      </div>
    </li>
  );
}

function RejectedRule({ rule }: { rule: Rule }) {
  const { t } = useLang();
  const change = useChangeRule();
  const approve = async () => {
    refocus();
    if (await change(rule, { state: "approved" })) toaster(t("less.approved"));
  };
  return (
    <li data-rule={rule.id} data-state="rejected" className={ROW}>
      <div className="flex items-center justify-between gap-6">
        <Said rule={rule} muted />
        <Button data-row data-action="approve" onClick={approve} aria-describedby={`rule-${rule.id}`} className={`${GHOST} shrink-0`}>
          {t("less.approve")}
        </Button>
      </div>
    </li>
  );
}

// Terms are typed as a list with commas, Latin or Arabic.
const termsOf = (text: string) => [...new Set(text.split(/[,،]/).map((s) => s.trim()).filter(Boolean))];

// The phrase and what the rule matches, in plain words: title words, companies and places. Saving a proposed rule
// approves it, since editing it is choosing it.
function EditRule({ rule }: { rule: Rule }) {
  const { t, lang, dir } = useLang();
  const change = useChangeRule();
  const join = (terms: string[] | undefined) => (terms ?? []).join(lang === "ar" ? "، " : ", ");
  const initial = () => ({ phrase: rule.phrase, ...Object.fromEntries(MATCH_FIELDS.map((f) => [f, join(rule.match[f])])) }) as Record<"phrase" | MatchField, string>;
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState(initial);
  const match: RuleChange["match"] = Object.fromEntries(MATCH_FIELDS.map((f) => [f, termsOf(form[f])] as const).filter(([, terms]) => terms.length));
  const ready = form.phrase.trim() !== "" && Object.keys(match!).length > 0;
  const proposed = rule.state === "proposed";

  const onSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!ready) return;
    if (proposed) refocus();
    const saved = await change(rule, { phrase: form.phrase.trim(), match, ...(proposed ? { state: "approved" as const } : {}) });
    if (!saved) return;
    setOpen(false);
    if (proposed) toaster(t("less.approved"));
  };
  const input = (key: "phrase" | MatchField, label: string, example?: string) => (
    <Field className="flex flex-col gap-2">
      <FieldLabel data-row className="text-meta font-medium">
        {label}
      </FieldLabel>
      <Input
        required={key === "phrase"}
        dir={form[key] ? "auto" : dir}
        autoComplete="off"
        placeholder={example}
        value={form[key]}
        onValueChange={(value) => setForm((f) => ({ ...f, [key]: value }))}
        className={FIELD}
      />
    </Field>
  );
  return (
    <Dialog open={open} onOpenChange={(next) => (setForm(initial()), setOpen(next))} presentation="dialog">
      <DialogTrigger data-row data-action="edit-rule" aria-describedby={`rule-${rule.id}`} className={GHOST}>
        {t("less.edit")}
      </DialogTrigger>
      <SheetFrame title={t("less.editTitle")}>
        <form onSubmit={onSubmit} className="flex flex-col gap-4">
          {input("phrase", t("less.field.phrase"))}
          <p className="text-pretty text-text-muted">{t("less.field.hint")}</p>
          {input("title", t("less.field.title"), t("less.field.example"))}
          {input("company", t("less.field.company"))}
          {input("location", t("less.field.location"))}
          <Button type="submit" data-action="save-rule" disabled={!ready} focusableWhenDisabled pendingAnnouncement={t("action.pending")} className={`${PRIMARY} ${WAITING}`}>
            {t(proposed ? "less.saveApprove" : "less.save")}
          </Button>
        </form>
      </SheetFrame>
    </Dialog>
  );
}
