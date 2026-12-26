import { useId, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { answerRecheck, RECHECK_KEY, runRecheck, type Recheck, type RecheckGroup, type RecheckId } from "../lib/api.ts";
import { useLang } from "../lib/i18n.tsx";
import { Button } from "../ui/Button.tsx";
import { Icon } from "../ui/Icon.tsx";
import { toast } from "../ui/Toast.tsx";
import { canRun, cardStage, companiesSaid, costSaid, standing, ticked, type Ticks } from "./recheck.ts";

type Props = {
  recheck: Recheck;
  // Whether the list shows only the jobs that came back, and the press that changes it. Null when there is no list.
  back: { on: boolean; onChange: (on: boolean) => void } | null;
  // The card left the page: the list takes the focus the pressed button had.
  onGone: () => void;
};

// What an earlier version hid or lost, group by group, at the head of the list after an update. The person ticks what to
// check again; nothing runs before they press the button.
export function RecheckCard({ recheck: { groups }, back, onGone }: Props) {
  const words = useLang();
  const { t } = words;
  const client = useQueryClient();
  const id = useId();
  const [ticks, setTicks] = useState<Ticks>({});
  const [sending, setSending] = useState(false);
  const stage = cardStage(groups);
  const over = stage === "over";
  const picked = groups.filter((g) => ticked(g, ticks)).map((g) => g.id);

  const failed = () => {
    toast({ title: t("error.action"), icon: "warning-circle" });
    void client.invalidateQueries();
  };
  const show = (next: Recheck | null) => client.setQueryData<Recheck | null>(RECHECK_KEY, next);
  const run = async () => {
    setSending(true);
    try {
      show(await runRecheck(picked));
      setTicks({});
    } catch {
      failed();
    } finally {
      setSending(false);
    }
  };
  const answer = async (to: "later" | "never", said: "recheck.later.toast" | "recheck.never.toast" | null) => {
    try {
      show(await answerRecheck(to));
      back?.onChange(false);
      onGone();
      if (said) toast({ title: t(said), actions: [{ label: t("common.undo"), onAction: () => void answerRecheck(null).then(show, failed) }] });
    } catch {
      failed();
    }
  };

  return (
    <section className="recheck" aria-labelledby={`${id}-title`} data-stage={stage}>
      <h3 id={`${id}-title`} className="recheck-title">
        {t("recheck.title")}
      </h3>
      <ul className="recheck-groups">
        {groups.map((g) => (
          <Group key={g.id} group={g} back={back} checked={ticked(g, ticks)} onCheck={(on) => setTicks((was) => ({ ...was, [g.id]: on }))} />
        ))}
      </ul>
      <div className="recheck-actions">
        {/* One button through every stage, so the focus stays on it as the work it started ends. */}
        <Button
          size="sm"
          variant={over ? "outline" : "primary"}
          busy={sending || stage === "running"}
          busyLabel={t("recheck.running")}
          disabled={stage === "pick" && picked.length === 0}
          onClick={() => void (over ? answer("never", null) : run())}
          data-action={over ? "recheck-close" : "recheck-run"}
        >
          {t(over ? "recheck.close" : "recheck.run")}
        </Button>
        {!over && (
          <>
            <button type="button" className="text-btn" onClick={() => void answer("later", "recheck.later.toast")} data-action="recheck-later">
              {t("recheck.later")}
            </button>
            {stage === "pick" && (
              <button type="button" className="text-btn" onClick={() => void answer("never", "recheck.never.toast")} data-action="recheck-never">
                {t("recheck.never")}
              </button>
            )}
          </>
        )}
      </div>
    </section>
  );
}

const RUN: Record<RecheckId, "recheck.moved.run" | "recheck.cities.run" | "recheck.years.run"> = { moved: "recheck.moved.run", cities: "recheck.cities.run", years: "recheck.years.run" };

function Group({ group: g, back, checked, onCheck }: { group: RecheckGroup; back: Props["back"]; checked: boolean; onCheck: (on: boolean) => void }) {
  const words = useLang();
  const { t, count } = words;
  const id = useId();
  const says = standing(g, words);
  return (
    <li className="recheck-group" data-group={g.id} data-state={g.state}>
      <p className="recheck-what">{count(`recheck.${g.id}.title`, g.count)}</p>
      {g.id === "cities" && <p className="recheck-names">{companiesSaid(g.companies, words)}</p>}
      {g.id === "cities" && <p className="recheck-body">{t("recheck.cities.body")}</p>}
      {g.id === "moved" && (
        <p className="recheck-body">
          {count("recheck.moved.body", g.count)}
          {back && g.jobs.length > 0 && (
            <>
              {" "}
              <button type="button" className="link" onClick={() => back.onChange(!back.on)} data-action="recheck-show">
                {back.on ? t("inbox.programs.clear") : count("recheck.moved.show", g.jobs.length)}
              </button>
            </>
          )}
        </p>
      )}
      {/* Said aloud as it changes: the group's own progress, then its end. */}
      <p className="recheck-state" role="status" hidden={says === null}>
        {g.state === "running" && <Icon name="circle-notch" size={16} className="spin" />}
        {g.state === "done" && <Icon name="check" size={16} />}
        {says}
      </p>
      {canRun(g) && (
        <div className="recheck-choice">
          <input id={id} type="checkbox" checked={checked} onChange={(e) => onCheck(e.target.checked)} aria-describedby={`${id}-cost`} />
          <span>
            <label htmlFor={id}>{g.state === "stopped" ? count("recheck.goOn", g.left) : count(RUN[g.id], g.count)}</label>
            <span id={`${id}-cost`} className="recheck-cost">
              {[costSaid(g, words), g.id === "cities" && t("recheck.cities.why")].filter(Boolean).join(" ")}
            </span>
          </span>
        </div>
      )}
    </li>
  );
}
