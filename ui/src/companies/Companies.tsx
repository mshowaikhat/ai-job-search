import { useCallback, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { leaveRow } from "../inbox/motion.ts";
import {
  allowRobots, ApiError, COMPANIES_KEY, getCompanies, getSuggestions, markInterest, refollowCompany, renameCompany, setLinkedInOnly, setLinkedInRead, skipSuggestion, startRefresh, STATUS_KEY, SUGGESTIONS_KEY, unfollowCompany,
  type CompanySuggestion, type Followed, type Status, type SuggestionsView, type Task,
} from "../lib/api.ts";
import { useLang } from "../lib/i18n.tsx";
import { Button } from "../ui/Button.tsx";
import { Frame, OpenSpace, Panel } from "../ui/Frame.tsx";
import { State } from "../ui/State.tsx";
import { toast, ToastSlot } from "../ui/Toast.tsx";
import { FollowedList, FollowedSkeleton, rowOf } from "./Followed.tsx";
import { doorView, interestChange, linkedinOnlyName, suggestionQuery, type FollowTask, type InterestTask } from "./model.ts";
import type { Pick } from "./Picker.tsx";
import { Relink } from "./Relink.tsx";
import { Rename } from "./Rename.tsx";
import { Suggestions } from "./Suggestions.tsx";
import { begin, dismiss, useDismissed, useTasks } from "../lib/tasks.ts";

const NO_SUGGESTIONS: CompanySuggestion[] = [];

export function Companies({ status }: { status: Status | null }) {
  const { t } = useLang();
  const client = useQueryClient();
  // The list the page opened with (main.tsx) is shown as it answered, a failure included: asking again on mount would show
  // the skeleton for one more round trip and then the same failure. Retry asks again.
  const companies = useQuery({ queryKey: COMPANIES_KEY, queryFn: getCompanies, retryOnMount: false });
  const found = useQuery({ queryKey: SUGGESTIONS_KEY, queryFn: getSuggestions });
  const tasks = useTasks();
  const dismissed = useDismissed();
  const [relinking, setRelinking] = useState<Followed | null>(null);
  const [renaming, setRenaming] = useState<Followed | null>(null);
  const suggestions = found.data?.suggestions ?? NO_SUGGESTIONS;

  const failed = useCallback(() => {
    toast({ title: t("error.action"), icon: "warning-circle" });
    void client.invalidateQueries();
  }, [client, t]);

  // Stop following: the row leaves, and a toast says so with the way back. Undo puts the company back where it was.
  const unfollow = useCallback(
    async (company: Followed) => {
      await leaveRow(rowOf(company.name), "removed");
      client.setQueryData<Followed[]>(COMPANIES_KEY, (list) => list?.filter((c) => c.name !== company.name));
      client.setQueryData<Status>(STATUS_KEY, (s) => s && { ...s, followedCompanies: Math.max(0, s.followedCompanies - 1) });
      try {
        const gone = await unfollowCompany(company.name);
        const undo = () => {
          refollowCompany(gone)
            .then(() => client.invalidateQueries())
            .catch(failed);
        };
        toast({ title: t("companies.toast.unfollowed"), what: company.name, icon: "minus", actions: [{ label: t("common.undo"), onAction: undo }] });
      } catch (err) {
        // A company already taken off the list elsewhere is simply gone.
        if (err instanceof ApiError && err.code === "not_found") void client.invalidateQueries();
        else failed();
      }
    },
    [client, failed, t],
  );

  // The row shows the new name at once, in the place it had; the lists that name the company are read again.
  const rename = useCallback(
    async (company: Followed, name: string) => {
      const renamed = await renameCompany(company.name, name);
      client.setQueryData<Followed[]>(COMPANIES_KEY, (list) => list?.map((c) => (c.name === company.name ? renamed : c)));
      void client.invalidateQueries();
      toast({ title: t("companies.toast.renamed"), what: renamed.name, icon: "check" });
    },
    [client, t],
  );

  // Reads one company now. A look already under way is joined, and covers this company or it does not.
  const look = useCallback(
    async (company: Followed) => {
      try {
        const run = await startRefresh(company.name);
        client.setQueryData<Status>(STATUS_KEY, (s) => s && { ...s, refresh: run });
      } catch {
        toast({ title: t("companies.toast.lookFailed"), icon: "warning-circle" });
      }
    },
    [client, t],
  );

  // "Read anyway" allows this one company and looks again at once; stopping only takes the allowance back. A check
  // under way refuses it, and the toast says to try when it is done.
  const robots = useCallback(
    async (company: Followed, allow: boolean) => {
      try {
        const changed = await allowRobots(company.name, allow);
        client.setQueryData<Followed[]>(COMPANIES_KEY, (list) => list?.map((c) => (c.name === company.name ? changed : c)));
        if (allow) await look(company);
        else toast({ title: t("companies.toast.robotsOff"), what: company.name, icon: "check" });
      } catch (err) {
        toast({ title: t(err instanceof ApiError && err.code === "busy" ? "companies.toast.robotsBusy" : "companies.toast.robotsFailed"), icon: "warning-circle" });
      }
    },
    [client, look, t],
  );

  // The task shows its new state at once; a mark that could not be saved is put back by reading the list again. A skip
  // says so in a toast with the way back, so it needs no question first.
  const interest = useCallback(
    async (company: Followed, task: InterestTask, next: InterestTask["state"]): Promise<void> => {
      client.setQueryData<Followed[]>(COMPANIES_KEY, (list) =>
        list?.map((c) => (c.name === company.name ? { ...c, interest: c.interest.map((x) => (x.url === task.url ? { ...x, state: next } : x)) } : c)));
      try {
        await markInterest(company.name, task.url, interestChange(task, next));
      } catch {
        return failed();
      }
      if (next !== "skipped") return;
      const undo = () => void interest(company, { ...task, state: "skipped" }, "todo");
      toast({ title: t("companies.toast.taskSkipped"), what: doorView(task).where, icon: "minus", actions: [{ label: t("common.undo"), onAction: undo }] });
    },
    [client, failed, t],
  );

  // A skipped suggestion leaves the list at once and is never suggested again; the toast's Undo, or "Suggest again" in the
  // skipped list, takes the skip back and puts it where it was.
  const skip = useCallback(
    async (name: string, skipped: boolean): Promise<void> => {
      if (skipped) {
        client.setQueryData<SuggestionsView | null>(SUGGESTIONS_KEY, (found) =>
          found && { ...found, suggestions: found.suggestions.filter((s) => s.name !== name), skipped: [...found.skipped, name] });
      }
      try {
        client.setQueryData<SuggestionsView | null>(SUGGESTIONS_KEY, await skipSuggestion(name, skipped));
      } catch {
        return failed();
      }
      const undo = () => void skip(name, !skipped);
      toast({ title: t(skipped ? "companies.toast.sugSkipped" : "companies.toast.sugBack"), what: name, icon: skipped ? "minus" : "check", actions: skipped ? [{ label: t("common.undo"), onAction: undo }] : [] });
    },
    [client, failed, t],
  );

  // "Don't read on LinkedIn" and "Read on LinkedIn too": the row shows its new source line at once; the choice applies
  // from the next check.
  const linkedin = useCallback(
    async (company: Followed, read: boolean) => {
      try {
        const changed = await setLinkedInRead(company.name, read);
        client.setQueryData<Followed[]>(COMPANIES_KEY, (list) => list?.map((c) => (c.name === company.name ? changed : c)));
      } catch {
        failed();
      }
    },
    [client, failed],
  );

  // "Read on LinkedIn only": the careers link goes, the row shows LinkedIn as its one source at once, and the toast's Undo
  // puts the company back as it was, careers link and place in the list included.
  const linkedinOnly = useCallback(
    async (company: Followed) => {
      try {
        const { company: changed, before } = await setLinkedInOnly(company.name);
        client.setQueryData<Followed[]>(COMPANIES_KEY, (list) => list?.map((c) => (c.name === company.name ? changed : c)));
        const undo = () => {
          unfollowCompany(company.name, { undo: true })
            .then(() => refollowCompany(before))
            .then(() => client.invalidateQueries())
            .catch(failed);
        };
        toast({ title: t("companies.toast.linkedinOnly"), what: company.name, icon: "check", actions: [{ label: t("common.undo"), onAction: undo }] });
      } catch {
        failed();
      }
    },
    [client, failed, t],
  );

  const follow = useCallback(
    (query: string, name?: string, linkedinOnly?: true) => begin(client, { kind: "follow", query, ...(name ? { name } : {}), ...(linkedinOnly ? { linkedinOnly } : {}) }),
    [client],
  );
  // A suggestion is a company already, so one with no careers link is followed by its name with no AI call.
  const followSuggestion = useCallback(
    (s: CompanySuggestion) => (s.careersUrl ? follow(s.careersUrl, s.name) : begin(client, { kind: "follow", query: s.name, name: s.name, pick: true })).catch(failed),
    [client, failed, follow],
  );
  // The companies ticked among a description's: each is a follow of its own, by name through the careers finder.
  const followPicks = useCallback(
    (task: FollowTask, picks: Pick[]) => {
      dismiss(task);
      for (const p of picks) void begin(client, { kind: "follow", query: p.name, pick: true }).catch(failed);
    },
    [client, failed],
  );
  // No careers page was found for the name, and LinkedIn is on: follow it there, by the name that was typed.
  const followOnLinkedIn = useCallback((task: FollowTask) => follow(linkedinOnlyName(task), undefined, true).catch(failed), [failed, follow]);
  const followSuggestionOnLinkedIn = useCallback((s: CompanySuggestion) => follow(s.name, s.name, true).catch(failed), [failed, follow]);
  const search = useCallback(() => begin(client, { kind: "suggest" }).catch(failed), [client, failed]);
  const retry = useCallback(
    (task: Task) => {
      dismiss(task);
      if (task.kind === "follow") void follow(task.subject ?? task.key.slice("follow:".length)).catch(failed);
    },
    [failed, follow],
  );

  const list = companies.isPending ? (
    <Panel className="co-list" aria-busy="true">
      <FollowedSkeleton />
    </Panel>
  ) : companies.isError && !companies.data ? (
    <Panel className="co-list co-solo">
      <State tone="error" title={t(`error.${errorKind(companies.error)}.title`)} body={t(`error.${errorKind(companies.error)}.body`)}>
        <Button variant="primary" onClick={() => void companies.refetch()}>
          {t("common.retry")}
        </Button>
      </State>
    </Panel>
  ) : (
    <Panel className="co-list" aria-label={t("companies.list.label")}>
      <FollowedList
        companies={companies.data ?? []}
        refresh={status?.refresh}
        tasks={tasks}
        suggestions={suggestions}
        dismissed={dismissed}
        handlers={{ onFollow: follow, onUnfollow: (c) => void unfollow(c), onLook: (c) => void look(c), onRelink: setRelinking, onConfirm: (c) => c.careersUrl && begin(client, { kind: "relink", name: c.name, careersUrl: c.careersUrl }), onFind: (c) => c.careersUrl && begin(client, { kind: "relink", name: c.name, careersUrl: c.careersUrl, find: true }), onRename: setRenaming, onAllowRobots: (c, allow) => void robots(c, allow), onInterest: (c, task, next) => void interest(c, task, next), onLinkedIn: (c, read) => void linkedin(c, read), onLinkedInOnly: (c) => void linkedinOnly(c), onRetry: retry, onFollowLinkedIn: (task) => void followOnLinkedIn(task), onPick: followPicks, onDismiss: dismiss }}
        aiChosen={status?.scoring.chosen ?? true}
      />
      <ToastSlot />
    </Panel>
  );

  return (
    <Frame scene="companies" className="companies">
      {list}
      <Panel className="co-suggest" aria-label={t("companies.sug.title")} aria-busy={found.isPending || undefined}>
        <Suggestions found={found.data} loading={found.isPending} tasks={tasks} dismissed={dismissed} onSearch={() => void search()} onFollow={(s) => void followSuggestion(s)} onFollowLinkedIn={(s) => void followSuggestionOnLinkedIn(s)} onSkip={(name, skipped) => void skip(name, skipped)} onDismiss={dismiss} />
      </Panel>
      <OpenSpace />
      <Relink company={relinking} onClose={() => setRelinking(null)} onSave={(company, careersUrl) => begin(client, { kind: "relink", name: company.name, careersUrl })} />
      <Rename company={renaming} onClose={() => setRenaming(null)} onSave={rename} />
    </Frame>
  );
}

const errorKind = (error: unknown) => (error instanceof ApiError && error.code === "offline" ? "offline" : error instanceof ApiError && error.code === "bad_files" ? "files" : "generic");
