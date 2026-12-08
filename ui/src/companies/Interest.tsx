import { useId, useState } from "react";
import { langOf } from "../inbox/List.tsx";
import type { Followed } from "../lib/api.ts";
import { useLang } from "../lib/i18n.tsx";
import { TextLink } from "../ui/Button.tsx";
import { Icon } from "../ui/Icon.tsx";
import { doorView, type InterestTask } from "./model.ts";

type Entry = { company: Followed; task: InterestTask };

// Whether the section is open is kept in this browser, so it stays as the person left it.
const OPEN_KEY = "companies.interest.open";
const wasOpen = (): boolean => {
  try {
    return localStorage.getItem(OPEN_KEY) === "1";
  } catch {
    return false;
  }
};
const remember = (open: boolean) => {
  try {
    localStorage.setItem(OPEN_KEY, open ? "1" : "0");
  } catch {}
};

// The ways to register interest that the followed companies' careers sites showed (a form, a mailbox), each a one-time job
// for the person: open it, do it by hand, mark it done, or skip it when they will not. One folded section above the list
// holds them all, so the rows stay about the jobs. A row says which company and what kind of door it is, with where it
// leads, so several doors of one company are told apart. A done or skipped task leaves the list; "Show done and skipped"
// lists them with the way back.
export function InterestSection({ companies, onChange }: { companies: readonly Followed[]; onChange: (company: Followed, task: InterestTask, next: InterestTask["state"]) => void }) {
  const { t, lang, count } = useLang();
  const body = useId();
  const [open, setOpen] = useState(wasOpen);
  const [showClosed, setShowClosed] = useState(false);
  const all: Entry[] = companies.flatMap((company) => company.interest.map((task) => ({ company, task })));
  const pending = all.filter((e) => e.task.state === "todo");
  // Nothing left to do by hand: no header at all, rather than one over an empty list.
  if (pending.length === 0) return null;
  const closed = all.filter((e) => e.task.state !== "todo");
  const toggle = () => {
    remember(!open);
    setOpen(!open);
  };
  const line = ({ company, task }: Entry) => {
    const door = doorView(task);
    const kind = t(`companies.interest.kind.${door.kind}`);
    const item = t("companies.interest.item", { company: company.name, kind, where: door.where });
    const button = (action: "done" | "skip" | "undo", next: InterestTask["state"]) => (
      <button
        type="button"
        className="text-btn co-quiet"
        onClick={() => onChange(company, task, next)}
        aria-label={t("common.forItem", { action: t(action === "undo" ? "common.undo" : `companies.interest.${action}`), title: item })}
        data-action={`interest-${action}`}
      >
        {t(action === "undo" ? "common.undo" : `companies.interest.${action}`)}
      </button>
    );
    return (
      <li key={`${company.name}\n${task.url}`} className="co-task" data-task={company.name} data-state={task.state} data-done={task.state === "done" ? "" : undefined}>
        <div className="co-task-what">
          <bdi className="co-task-name" lang={langOf(company.name, lang)}>
            {company.name}
          </bdi>
          <p className="co-task-door">
            <span>{kind}</span>
            <TextLink
              href={task.url}
              {...(task.how === "form" ? { target: "_blank", rel: "noopener noreferrer" } : {})}
              icon={task.how === "form" ? "arrow-square-out" : "envelope-simple"}
              data-action="interest-open"
            >
              {door.where}
            </TextLink>
          </p>
        </div>
        <div className="co-task-end">
          {task.state === "todo" ? (
            <>
              {button("done", "done")}
              {button("skip", "skipped")}
            </>
          ) : (
            <>
              <span className="co-task-state">{t(`companies.interest.state.${task.state}`)}</span>
              {button("undo", "todo")}
            </>
          )}
        </div>
      </li>
    );
  };
  return (
    <section className="co-interest" data-interest="" aria-label={t("companies.interest.title")}>
      <button type="button" className="co-fold" aria-expanded={open} aria-controls={body} onClick={toggle} data-action="interest-fold">
        <Icon name="caret-down" size={14} className="caret" />
        <span>{t("companies.interest.title")}</span>
        <span className="count">{count("companies.interest.todo", pending.length)}</span>
      </button>
      <div className="co-fold-body" id={body} data-open={open ? "" : undefined}>
        <div className="co-tasks" inert={!open}>
          <ul>{pending.map(line)}</ul>
          {closed.length > 0 && (
            <>
              <button type="button" className="text-btn co-quiet co-show-done" aria-expanded={showClosed} onClick={() => setShowClosed(!showClosed)} data-action="interest-show-done">
                {t(showClosed ? "companies.interest.hideClosed" : "companies.interest.showClosed", { n: closed.length })}
              </button>
              {showClosed && <ul>{closed.map(line)}</ul>}
            </>
          )}
        </div>
      </div>
    </section>
  );
}
