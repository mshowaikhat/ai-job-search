import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ApiError, COMPANIES_KEY, getCompanies, getInbox, INBOX_KEY, joinMerged, markSeen, markUnseen, setJobStatus, splitMerged, startRefresh, STATUS_KEY, type InboxEntry,
  type InboxGroups, type Status,
} from "../lib/api.ts";
import { MAX_SKIP_NOTE } from "../../server/choices.ts";
import { useLang } from "../lib/i18n.tsx";
import { useListKeys } from "../lib/listKeys.ts";
import { navigate, setParam, useParam } from "../lib/nav.ts";
import { useOnePane } from "../lib/onePane.ts";
import { useScoring } from "../lib/scoring.ts";
import { useSettings } from "../lib/settings.ts";
import { Button } from "../ui/Button.tsx";
import { FIND_ICON, Icon } from "../ui/Icon.tsx";
import { Frame, OpenSpace, Panel } from "../ui/Frame.tsx";
import type { MenuAction } from "../ui/Menu.tsx";
import { State } from "../ui/State.tsx";
import { toast } from "../ui/Toast.tsx";
import { List, ListSkeleton, type ProgramFilter } from "./List.tsx";
import { allJobs, holdOf, holdOrder, isRemoved, nextAfter, PROGRAM_ONLY, programsOnly, removedTo, removeReasons, search, sections, without, withSeen, type HeldOrder } from "./model.ts";
import { leaveRow, rowOf } from "./motion.ts";
import { stopWords } from "../shell/findStatus.ts";
import { Pane, PaneSkeleton } from "./Pane.tsx";

const EMPTY: InboxGroups = { main: [], lower: [], setAside: [] };

export function Inbox({ status }: { status: Status | null }) {
  const words = useLang();
  const { t, count } = words;
  const client = useQueryClient();
  const inbox = useQuery({ queryKey: INBOX_KEY, queryFn: getInbox });
  const { queue, run, score: startScore, stop: stopScore } = useScoring(status);
  // What the reasons offered on a removal must not contradict: the person's choices and the companies they follow.
  const { settings } = useSettings();
  const companies = useQuery({ queryKey: COMPANIES_KEY, queryFn: getCompanies });
  const followed = useMemo(() => (companies.data ?? []).map((c) => c.name), [companies.data]);

  // The order is decided when the list loads and again when a scoring run ends, never while the person reads: a score
  // arriving mid-read leaves every row where it was (holdOrder). At a run's end the list is fetched once more, so the
  // last scores are in it, and then re-sorted.
  const [held, setHeld] = useState<HeldOrder | null>(null);
  useEffect(() => {
    if (!held && inbox.data) setHeld(holdOf(inbox.data));
  }, [held, inbox.data]);
  const ended = run?.finished ? run.id : null;
  const lastEnded = useRef(ended);
  useEffect(() => {
    if (ended === null || ended === lastEnded.current) return;
    lastEnded.current = ended;
    void client.refetchQueries({ queryKey: INBOX_KEY }).then(() => setHeld(null));
  }, [client, ended]);
  const all = useMemo(() => (inbox.data ? holdOrder(inbox.data, held) : EMPTY), [held, inbox.data]);
  // The search is the address's ?q=, so a link from another screen opens the list already searched ("3 jobs in your
  // Inbox" on a company does), a reload keeps it, and the address never names a search the field no longer holds.
  const query = useParam("q") ?? "";
  const setQuery = useCallback((text: string) => setParam("q", text), []);
  const [open, setOpen] = useState({ lower: false, setAside: false });
  // Programmes only: the address's ?only=graduate|tamheer|programs, like the search, so a reload keeps it. A kind is
  // offered while the list holds it or the person asked for it, never after they set it aside.
  const onlyParam = useParam("only");
  const only = PROGRAM_ONLY.find((o) => o === onlyParam) ?? null;
  const filters = useSettings().settings?.filters;
  const programs = useMemo((): ProgramFilter => {
    const jobs = allJobs(all);
    const counts = { graduate: 0, tamheer: 0, programs: 0 };
    for (const j of jobs) if (j.program) (counts[j.program]++, counts.programs++);
    const asked = { graduate: filters?.graduatePrograms ?? null, tamheer: filters?.tamheer ?? null };
    const kinds = (["graduate", "tamheer"] as const).filter((k) => only === k || only === "programs" || (asked[k] !== false && (asked[k] === true || counts[k] > 0)));
    return { kinds, only, counts, onChange: (next) => setParam("only", next ?? "") };
  }, [all, filters?.graduatePrograms, filters?.tamheer, only]);
  const groups = useMemo(() => search(only ? programsOnly(all, only) : all, query), [all, only, query]);
  // A search or the programmes filter narrows the list, and opens every group that holds a result.
  const searching = query.trim() !== "" || only !== null;

  // The rows a person can reach, in the order they are drawn.
  const visible = useMemo(() => {
    const { today, earlier } = sections(groups.main, new Date());
    const shown = (key: "lower" | "setAside") => (searching ? groups[key].length > 0 : open[key]);
    return [...today, ...earlier, ...(shown("lower") ? groups.lower : []), ...(shown("setAside") ? groups.setAside : [])];
  }, [groups, open, searching]);

  const [selected, setSelected] = useState<string | null>(null);
  const [from, setFrom] = useState(0);
  const scroller = useRef<HTMLDivElement>(null);
  const job = useMemo(() => allJobs(all).find((j) => j.id === selected) ?? null, [all, selected]);
  const pane = useOnePane();

  const patchInbox = useCallback((change: (groups: InboxGroups) => InboxGroups) => client.setQueryData<InboxGroups>(INBOX_KEY, (g) => g && change(g)), [client]);
  const failed = useCallback(() => {
    toast({ title: t("error.action"), icon: "warning-circle" });
    void client.invalidateQueries();
  }, [client, t]);

  // Opening a job marks it read, as opening an email does.
  const read = useCallback(
    (id: string) => {
      patchInbox((g) => withSeen(g, id, true));
      markSeen(id).catch(() => {});
    },
    [patchInbox],
  );

  const select = useCallback(
    (id: string, { mark = true, reveal = false, still = false }: { mark?: boolean; reveal?: boolean; still?: boolean } = {}) => {
      const order = visible.map((j) => j.id);
      // A step by arrow key swaps the pane at once: a key held down must never show a blank pane mid-fade.
      setFrom(still || selected === null || id === selected ? 0 : order.indexOf(id) > order.indexOf(selected) ? 1 : -1);
      setSelected(id);
      if (mark && allJobs(all).some((j) => j.id === id && !j.seen)) read(id);
      if (reveal) requestAnimationFrame(() => rowOf(id)?.scrollIntoView({ block: "nearest" }));
    },
    [all, read, selected, visible],
  );

  // The first job opens by itself so the pane is never blank, but it is not marked read until it is chosen. A job
  // that has left the list hands over to the first one too.
  useEffect(() => {
    if (!inbox.data) return;
    if (selected && job) return;
    const first = visible[0]?.id ?? null;
    if (first !== selected) {
      setFrom(0);
      setSelected(first);
    }
  }, [inbox.data, job, selected, visible]);

  const order = useMemo(() => visible.map((j) => j.id), [visible]);
  useListKeys(order, selected, useCallback((id: string) => select(id, { reveal: true, still: true }), [select]));

  // Save and "Not for me": the row leaves, the next job opens, and a toast says where it went, with the way back.
  // A removed job is not gone: it heads Set aside, where "Bring back" lists it again.
  const moveOut = useCallback(
    async (j: InboxEntry, to: "saved" | "removed") => {
      const next = j.id === selected ? nextAfter(visible.map((v) => v.id), j.id) : selected;
      await leaveRow(rowOf(j.id), to);
      patchInbox((g) => (to === "saved" ? without(g, j.id) : removedTo(g, j.id)));
      if (to === "saved") client.setQueryData<Status>(STATUS_KEY, (s) => s && { ...s, savedJobs: (s.savedJobs ?? 0) + 1 });
      // The next job opens but stays unread: the removal moved onto it, the person did not choose it.
      if (j.id === selected) {
        setFrom(1);
        setSelected(next);
      }
      const undo = async () => {
        try {
          await setJobStatus(j.id, { status: "new" });
          await client.invalidateQueries({ queryKey: INBOX_KEY });
          void client.invalidateQueries({ queryKey: STATUS_KEY });
          if (j.group !== "main") setOpen((o) => ({ ...o, [j.group === "lower" ? "lower" : "setAside"]: true }));
          setFrom(0);
          setSelected(j.id);
          requestAnimationFrame(() => rowOf(j.id)?.scrollIntoView({ block: "nearest" }));
        } catch {
          failed();
        }
      };
      // A removal opens its reason window: the server learns nothing from it until a reason comes or the toast goes,
      // so the Preferences dot is decided once, not shown and then taken back.
      const sent = setJobStatus(j.id, to === "saved" ? { status: "saved" } : { status: "skipped", reasons: ["other"], asking: true });
      // "Why?": optional, one press or a few typed words, sent after the removal itself so the removal never overwrites it.
      const reasons = to === "removed" ? removeReasons(j, settings?.filters ?? null, followed) : [];
      let closed = false;
      const close = (change: Extract<Parameters<typeof setJobStatus>[1], { status: "skipped" }>) => {
        if (closed) return;
        closed = true;
        void sent
          .then(() => setJobStatus(j.id, change))
          .then(() => client.invalidateQueries({ queryKey: STATUS_KEY }), failed);
      };
      toast({
        ...(to === "removed" && { onClose: () => close({ status: "skipped", reasons: ["other"] }) }),
        title: t(to === "saved" ? "toast.saved" : "toast.removed"),
        what: j.title,
        icon: to === "saved" ? "bookmark-simple-fill" : "eye-slash",
        actions: [
          {
            label: t("common.undo"),
            onAction: () => {
              closed = true;
              void undo();
            },
          },
          ...(to === "saved" ? [{ label: t("toast.openTracker"), onAction: () => navigate(`/tracker?job=${encodeURIComponent(j.id)}`) }] : []),
        ],
        ...(to === "removed" && {
          ask: {
            label: t("toast.why"),
            name: t("toast.reasons"),
            done: t("toast.noted"),
            choices: reasons.map((r) => ({ label: t(r.key), onAction: () => close({ status: "skipped", reasons: [r.reason] }) })),
            other: {
              label: t("toast.other"),
              field: t("toast.otherField"),
              max: MAX_SKIP_NOTE,
              quote: (text: string) => t("toast.quoted", { text }),
              onSave: (note: string) => close({ status: "skipped", reasons: ["other"], note }),
            },
          },
        }),
      });
      try {
        await sent;
        // What was removed may have taught the app something: the bar's dot on Preferences reads the status.
        if (to === "removed") void client.invalidateQueries({ queryKey: STATUS_KEY });
      } catch (err) {
        // A job already handled elsewhere is simply gone; anything else puts the list back as the server has it.
        if (!(err instanceof ApiError && err.code === "not_found")) failed();
        else void client.invalidateQueries();
      }
    },
    [client, failed, followed, patchInbox, selected, settings, t, visible],
  );

  // "Bring back": a job the user removed is listed as new again, where it was.
  const bringBack = useCallback(
    async (j: InboxEntry) => {
      const put = async (change: Parameters<typeof setJobStatus>[1]) => {
        await setJobStatus(j.id, change);
        await client.invalidateQueries({ queryKey: INBOX_KEY });
      };
      try {
        await put({ status: "new" });
      } catch {
        return failed();
      }
      setFrom(0);
      setSelected(j.id);
      requestAnimationFrame(() => rowOf(j.id)?.scrollIntoView({ block: "nearest" }));
      toast({
        title: t("toast.broughtBack"),
        what: j.title,
        icon: "arrow-u-up-left",
        actions: [{ label: t("common.undo"), onAction: () => void put({ status: "skipped", reasons: ["other"] }).catch(failed) }],
      });
    },
    [client, failed, t],
  );

  const setRead = useCallback(
    (j: InboxEntry, seen: boolean) => {
      patchInbox((g) => withSeen(g, j.id, seen));
      (seen ? markSeen(j.id) : markUnseen(j.id)).catch(failed);
    },
    [failed, patchInbox],
  );

  const score = useCallback((ids?: string[]) => void startScore(ids).catch(failed), [failed, startScore]);
  const stop = useCallback(() => void stopScore().catch(failed), [failed, stopScore]);

  // "These are different jobs": every job merged into this one without asking is listed on its own again.
  const split = useCallback(
    async (j: InboxEntry) => {
      try {
        for (const m of j.merged) await splitMerged(m.id);
        await client.invalidateQueries({ queryKey: INBOX_KEY });
      } catch {
        return failed();
      }
      const undo = async () => {
        try {
          for (const m of j.merged) await joinMerged(m.id, j.id, m.kind);
          await client.invalidateQueries({ queryKey: INBOX_KEY });
        } catch {
          failed();
        }
      };
      toast({ title: t("toast.split"), what: j.title, icon: "arrows-split", actions: [{ label: t("common.undo"), onAction: () => void undo() }] });
    },
    [client, failed, t],
  );

  const menuFor = useCallback(
    (j: InboxEntry): MenuAction[] => [
      ...(isRemoved(j) ? ([{ id: "bring-back", label: t("action.bringBack"), icon: "arrow-u-up-left", onSelect: () => void bringBack(j) }] as MenuAction[]) : []),
      { id: "save", label: t("action.save"), icon: "bookmark-simple", onSelect: () => void moveOut(j, "saved") },
      ...(isRemoved(j) ? [] : ([{ id: "not-for-me", label: t("action.notForMe"), icon: "x", onSelect: () => void moveOut(j, "removed") }] as MenuAction[])),
      "separator",
      { id: "open", label: t("action.open"), icon: "arrow-square-out", onSelect: () => window.open(j.url, "_blank", "noopener,noreferrer") },
      j.seen
        ? { id: "unread", label: t("action.markUnread"), icon: "envelope-simple", onSelect: () => setRead(j, false) }
        : { id: "read", label: t("action.markRead"), icon: "check", onSelect: () => setRead(j, true) },
      { id: "fewer", label: t("action.fewer"), icon: "sliders-horizontal", onSelect: () => navigate(`/preferences?job=${encodeURIComponent(j.id)}`) },
      ...(j.score ? ([{ id: "score-again", label: t("action.scoreAgain"), icon: "arrows-clockwise", onSelect: () => score([j.id]) }] as MenuAction[]) : []),
      ...(j.merged.length ? (["separator", { id: "split", label: t("action.split"), icon: "arrows-split", onSelect: () => void split(j) }] as MenuAction[]) : []),
    ],
    [bringBack, moveOut, score, setRead, split, t],
  );

  const find = () => startRefresh().catch(failed);

  if (inbox.isPending) {
    return (
      <Frame scene="inbox" className="inbox">
        <Panel className="list" aria-busy="true">
          <ListSkeleton />
        </Panel>
        <Panel className="pane" aria-busy="true">
          <PaneSkeleton />
        </Panel>
        <OpenSpace />
      </Frame>
    );
  }
  if (inbox.isError && !inbox.data) {
    const kind = inbox.error instanceof ApiError && inbox.error.code === "offline" ? "offline" : inbox.error instanceof ApiError && inbox.error.code === "bad_files" ? "files" : "generic";
    return (
      <Frame scene="inbox" className="inbox">
        <Panel className="inbox-solo">
          <State tone="error" title={t(`error.${kind}.title`)} body={t(`error.${kind}.body`)}>
            <Button variant="primary" onClick={() => void inbox.refetch()}>
              {t("common.retry")}
            </Button>
          </State>
        </Panel>
        <OpenSpace />
      </Frame>
    );
  }

  const total = all.main.length + all.lower.length + all.setAside.length;
  const looking = status ? status.activity.phase === "checking" || status.activity.phase === "reading" : false;
  const noSources = status ? status.followedCompanies === 0 && !status.linkedin : false;
  // Where "Find new jobs" looks, as the person set it up: LinkedIn only when it is on.
  const looksAt = !status || (status.linkedin && status.followedCompanies > 0) ? "both" : status.linkedin ? "linkedin" : "companies";

  // Nothing to list at all: say why, and offer the step that fills the list.
  if (total === 0) {
    return (
      <Frame scene="inbox" className="inbox">
        <Panel className="inbox-solo" data-empty={looking ? "looking" : noSources ? "no-sources" : status?.lastRun ? "done" : "first"}>
          {looking ? (
            <State title={t("empty.looking.title")} body={t("empty.looking.body")} />
          ) : noSources ? (
            <State title={t("empty.noSources.title")} body={t("empty.noSources.body")}>
              <Button variant="primary" icon="plus" onClick={() => navigate("/companies")}>
                {t("empty.noSources.action")}
              </Button>
            </State>
          ) : (
            <State title={t(status?.lastRun ? "empty.done.title" : "empty.first.title")} body={t(status?.lastRun ? "empty.done.body" : `empty.first.body.${looksAt}`)}>
              <Button variant="primary" icon={FIND_ICON} onClick={() => void find()}>
                {t("find.action")}
              </Button>
            </State>
          )}
        </Panel>
        <OpenSpace />
      </Frame>
    );
  }

  // What is left to score, and the one press that scores it. Jobs waiting for their posting text are read by the
  // next look, so they are counted but offer nothing to press.
  const waiting = status?.scoring.waiting ?? queue?.queued.length ?? 0;
  const waitingText = status?.scoring.waitingText ?? queue?.waitingText.length ?? 0;
  const scoring = !!run && !run.finished;
  const stopping = scoring && run.stopping;
  // The last run stopped on a problem: it says why in place of the count, until a later run works. The run this page
  // watched says so first; after the app was closed and opened again, the failure the app kept does.
  const stopped = run?.finished?.outcome === "error" ? run.finished : (status?.failures.find((f) => f.kind === "scoring") ?? null);
  const stoppedOn = stopped ? stopWords(stopped.problem, stopped.error, words) : null;
  const note =
    status && !status.scoring.chosen && waiting + waitingText > 0 ? (
      <p className="list-note">{t("inbox.chooseAi")}</p>
    ) : waiting > 0 ? (
      <p className="list-note" data-tone={stoppedOn && !scoring ? "error" : undefined}>
        {stoppedOn && !scoring ? (
          <span className="list-note-text" title={stoppedOn.detail && t("cause.said", { said: stoppedOn.detail })}>
            {stoppedOn.text}
          </span>
        ) : (
          <span className="list-note-text">{count("inbox.notScored", waiting)}</span>
        )}
        <span className="list-note-actions">
          {/* A run can be stopped; it ends after the batch in flight is saved. While it stops, "Score N more" keeps it going. */}
          {scoring && (
            <Button size="sm" icon="stop" busy={stopping} busyLabel={t("find.stoppingScoring")} onClick={stop} data-action="stop-scoring">
              {t("find.stopScoring")}
            </Button>
          )}
          <Button size="sm" icon="sparkle" busy={scoring && !stopping} busyLabel={t("score.scoring")} onClick={() => score()} data-action="score-more">
            {stoppedOn && !scoring ? t("score.tryAgain") : count("inbox.scoreMore", waiting)}
          </Button>
        </span>
      </p>
    ) : waitingText > 0 ? (
      <p className="list-note">{count("inbox.waitingText", waitingText)}</p>
    ) : null;

  const found = groups.main.length + groups.lower.length + groups.setAside.length;
  const empty =
    only && found === 0 ? (
      <div className="list-empty">
        <State title={t("empty.programs.title")} body={t("empty.programs.body")}>
          <Button onClick={() => programs.onChange(null)}>{t("inbox.programs.clear")}</Button>
        </State>
      </div>
    ) : searching && found === 0 ? (
      <div className="list-empty">
        <State title={t("empty.search.title", { query: query.trim() })} body={t("empty.search.body")}>
          <Button onClick={() => setQuery("")}>{t("inbox.search.clear")}</Button>
        </State>
      </div>
    ) : !searching && all.main.length === 0 ? (
      <div className="list-empty">
        <State title={t("empty.mainOnly.title")} body={t("empty.mainOnly.body")}>
          <Button icon={FIND_ICON} onClick={() => void find()}>
            {t("find.action")}
          </Button>
        </State>
      </div>
    ) : null;

  return (
    <Frame scene="inbox" className="inbox" view={pane.view}>
      <Panel className="list" aria-label={t("inbox.title")}>
        <List
          groups={groups}
          all={all}
          selected={selected}
          query={query}
          onQuery={setQuery}
          programs={programs}
          open={open}
          onToggle={(key) => setOpen((o) => ({ ...o, [key]: !o[key] }))}
          queue={queue}
          run={run}
          handlers={{ onOpen: (j) => {
              select(j.id);
              pane.open();
            }, onRemove: (j) => void moveOut(j, "removed"), onBringBack: (j) => void bringBack(j), menuFor }}
          note={note}
          empty={empty}
          scroller={scroller}
        />
      </Panel>
      <Panel className="pane" aria-label={job?.title}>
        {pane.view === "job" && (
          <button type="button" className="text-btn pane-back" onClick={pane.back}>
            <Icon name="arrow-left" size={16} />
            {t("inbox.back")}
          </button>
        )}
        <Pane
          job={job}
          from={from}
          queue={queue}
          run={run}
          status={status}
          handlers={{ onSave: (j) => void moveOut(j, "saved"), onRemove: (j) => void moveOut(j, "removed"), onBringBack: (j) => void bringBack(j), onScore: (j) => score([j.id]), menuFor }}
        />
      </Panel>
      <OpenSpace />
    </Frame>
  );
}
