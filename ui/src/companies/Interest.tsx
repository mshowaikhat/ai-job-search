import { useId, useState } from "react";
import { langOf } from "../inbox/List.tsx";
import type { Followed } from "../lib/api.ts";
import { useLang } from "../lib/i18n.tsx";
import { TextLink } from "../ui/Button.tsx";
import { Icon } from "../ui/Icon.tsx";

type Task = Followed["interest"][number];
type Entry = { company: Followed; task: Task };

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
// for the person: open it, do it by hand, mark it done. One folded section above the list holds them all, so the rows stay
// about the jobs. A done task leaves the list; the people who want it back find it under "Show done".
export function InterestSection({ companies, onDone }: { companies: readonly Followed[]; onDone: (company: Followed, task: Task, done: boolean) => void }) {
  const { t, lang, count } = useLang();
  const body = useId();
  const [open, setOpen] = useState(wasOpen);
  const [showDone, setShowDone] = useState(false);
  const all: Entry[] = companies.flatMap((company) => company.interest.map((task) => ({ company, task })));
  if (all.length === 0) return null;
  const pending = all.filter((e) => e.task.state === "todo");
  const done = all.filter((e) => e.task.state !== "todo");
  const toggle = () => {
    remember(!open);
    setOpen(!open);
  };
  const line = ({ company, task }: Entry) => (
    <li key={`${company.name}\n${task.url}`} className="co-task" data-task={company.name} data-done={task.state === "done" ? "" : undefined}>
      <bdi className="co-task-name" lang={langOf(company.name, lang)}>
        {company.name}
      </bdi>
      <TextLink
        href={task.url}
        {...(task.how === "form" ? { target: "_blank", rel: "noopener noreferrer" } : {})}
        icon={task.how === "form" ? "arrow-square-out" : "envelope-simple"}
        data-action="interest-open"
      >
        {task.how === "mailbox" ? t("companies.interest.writeTo", { address: task.label }) : t("companies.interest.openForm")}
      </TextLink>
      <button
        type="button"
        className="text-btn co-quiet co-task-end"
        onClick={() => onDone(company, task, task.state !== "done")}
        aria-label={t("common.forItem", { action: t(task.state === "done" ? "common.undo" : "companies.interest.done"), title: company.name })}
        data-action={task.state === "done" ? "interest-undo" : "interest-done"}
      >
        {t(task.state === "done" ? "common.undo" : "companies.interest.done")}
      </button>
    </li>
  );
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
          {done.length > 0 && (
            <>
              <button type="button" className="text-btn co-quiet co-show-done" aria-expanded={showDone} onClick={() => setShowDone(!showDone)} data-action="interest-show-done">
                {t(showDone ? "companies.interest.hideDone" : "companies.interest.showDone", { n: done.length })}
              </button>
              {showDone && <ul>{done.map(line)}</ul>}
            </>
          )}
        </div>
      </div>
    </section>
  );
}
