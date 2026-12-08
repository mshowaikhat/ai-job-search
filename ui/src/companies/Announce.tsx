import { useEffect, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { COMPANIES_KEY, tagOf, unfollowCompany, type Task } from "../lib/api.ts";
import { useLang } from "../lib/i18n.tsx";
import { navigate } from "../lib/nav.ts";
import { useTaskList } from "../lib/tasks.ts";
import { toast } from "../ui/Toast.tsx";

// Says when a follow or a search for companies ends, on whatever screen the person is by then: both run in the
// background, the search for about two minutes. On the Companies screen the list itself shows a failure or new
// suggestions, so only a follow that worked is said there, with its Undo. Draws nothing.
export function CompanyNews({ onCompanies }: { onCompanies: boolean }) {
  const { t, count } = useLang();
  const client = useQueryClient();
  const tasks = useTaskList();
  const told = useRef<Set<string> | null>(null);

  useEffect(() => {
    if (!tasks) return;
    // The first list holds what ended before this page opened: old news.
    const first = told.current === null;
    told.current ??= new Set();
    const open = { label: t("companies.toast.open"), onAction: () => navigate("/companies") };
    const why = { label: t("companies.toast.why"), onAction: () => navigate("/companies") };
    const say = (task: Task) => {
      if (!task.finished) return;
      if (task.kind === "follow" && task.finished.ok) {
        const result = task.finished.result;
        // Companies a description found wait on the Companies screen for the person to pick from.
        if (result.kind === "choices") {
          if (!onCompanies) toast({ title: t("companies.toast.choices"), icon: "buildings", actions: [open] });
          return;
        }
        const { name, added, page, fromPosting } = result;
        const undo = () => {
          unfollowCompany(name, { undo: true })
            .catch(() => toast({ title: t("error.action"), icon: "warning-circle" }))
            .finally(() => void client.invalidateQueries({ queryKey: COMPANIES_KEY }));
        };
        // A careers page held as possibly another company's is said in the toast, and its row says what waits. An unsure
        // page is only marked on its row.
        if (added && page?.state === "held") toast({ title: t("companies.toast.followingDoubt"), what: name, icon: "warning-circle", actions: [{ label: t("common.undo"), onAction: undo }, ...(onCompanies ? [] : [open])] });
        else if (added) toast({ title: t(fromPosting ? "companies.toast.followingFromPosting" : "companies.toast.following"), what: name, icon: "check", actions: [{ label: t("common.undo"), onAction: undo }, ...(onCompanies ? [] : [open])] });
        else toast({ title: t("companies.toast.already"), what: name, icon: "info" });
        return;
      }
      if (onCompanies) return;
      if (task.kind === "follow") toast({ title: t("companies.toast.followFailed"), what: task.subject, icon: "warning-circle", actions: [why] });
      if (task.kind === "suggest" && task.finished.ok) {
        const n = task.finished.result.suggestions.length;
        toast({ title: n ? count("companies.toast.suggested", n) : t("companies.toast.suggestedNone"), icon: "buildings", actions: [open] });
      }
      if (task.kind === "suggest" && !task.finished.ok) toast({ title: t("companies.toast.suggestFailed"), icon: "warning-circle", actions: [why] });
    };
    for (const task of tasks) {
      if (!task.finished || told.current.has(tagOf(task))) continue;
      told.current.add(tagOf(task));
      if (!first) say(task);
    }
  }, [client, count, onCompanies, t, tasks]);

  return null;
}
