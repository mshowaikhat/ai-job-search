import type { Followed } from "../lib/api.ts";
import { useLang } from "../lib/i18n.tsx";
import { Button, TextLink } from "../ui/Button.tsx";

type Task = Followed["interest"][number];

// The ways to register interest that a company's careers site showed (a form, a mailbox), each a one-time job for the
// person: open it, do it by hand, mark it done. A done task stays, quieter, so the person can take the mark back.
export function Interest({ company, onDone }: { company: Followed; onDone: (company: Followed, task: Task, done: boolean) => void }) {
  const { t } = useLang();
  // What is still to do comes first.
  const tasks = [...company.interest].sort((a, b) => Number(a.done) - Number(b.done));
  return (
    <div className="co-more" data-interest="">
      <p className="co-cover">{t("companies.interest.title")}</p>
      {tasks.map((task) => (
        <div key={task.url} className="co-fixes" data-done={task.done ? "" : undefined}>
          <TextLink
            href={task.url}
            {...(task.how === "form" ? { target: "_blank", rel: "noopener noreferrer" } : {})}
            icon={task.how === "form" ? "arrow-square-out" : "envelope-simple"}
            data-action="interest-open"
          >
            {task.how === "mailbox" ? t("companies.interest.writeTo", { address: task.label }) : task.label || t("companies.interest.openForm")}
          </TextLink>
          {task.done ? (
            <>
              <span className="co-nothing">{t("companies.interest.done")}</span>
              <button type="button" className="text-btn co-quiet" onClick={() => onDone(company, task, false)} data-action="interest-undo">
                {t("common.undo")}
              </button>
            </>
          ) : (
            <Button size="sm" icon="check" onClick={() => onDone(company, task, true)} data-action="interest-done">
              {t("companies.interest.done")}
            </Button>
          )}
        </div>
      ))}
    </div>
  );
}
